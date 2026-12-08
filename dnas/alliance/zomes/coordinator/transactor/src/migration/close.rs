use crate::externs::progenitor_calls::global_definition::get_current_global_definition;
use crate::state::ledger::LedgerCoordinatorFn;
use hdk::prelude::*;
use rave_engine::debug;
use transactor_integrity::prelude::{
    migration::close::ClosingStateSummary, migration::v0_2::*, migration::MigrationError, *,
};

/// Build the closing summary this agent wants to close with: a readiness check
/// (fees cleared) around the close-state generator, pinned to the current
/// chain top, together with the GD's closing pair so the caller knows whom to
/// ask (N) and how many must approve (M).
#[hdk_extern]
fn prepare_closing_summary(target_dna_hash: DnaHash) -> ExternResult<PrepareCloseResponse> {
    // Pre-check the requested target against this network's approved successors
    // before asking any notary. The close validator re-enforces this, but failing
    // here keeps an unapproved target from ever reaching a notary.
    let gd = get_current_global_definition(None)?;
    if !gd.migration.upgrade_targets.contains(&target_dna_hash) {
        return Err(wasm_error!(MigrationError::CloseTargetNotUpgradeTarget
            .message(format!(
                "target DNA {:?} is not in this network's upgrade_targets",
                target_dna_hash
            ))));
    }
    let payload = SummaryStatePayload {
        agent_pubkey: agent_info()?.agent_initial_pubkey,
        source_dna_hash: dna_info()?.hash,
        target_dna_hash,
        closing_state: generate_migration_close_state()?,
        chain_top: current_chain_top()?,
    };
    Ok(PrepareCloseResponse {
        payload,
        closing_notaries: gd.migration.closing_notaries,
        closing_threshold: gd.migration.closing_threshold,
    })
}

/// Ask one notary to check the prepared payload before closing: a single
/// `call_remote` to the notary's `notary_check_closing_summary`, its response
/// returned verbatim.
#[hdk_extern]
fn request_close_check(request: CloseCheckRequest) -> ExternResult<CloseCheckResponse> {
    let response = call_remote(
        request.notary,
        zome_info()?.name,
        "notary_check_closing_summary".into(),
        None,
        request.payload,
    )?;
    match response {
        ZomeCallResponse::Ok(io) => io
            .decode()
            .map_err(|e| wasm_error!("failed to decode notary response: {:?}", e)),
        other => Err(wasm_error!("notary call failed: {:?}", other)),
    }
}

/// Close this agent's chain: commit the `ClosingStateSummary`, then close the
/// chain. The notaries attest it only afterwards. No coordinator-side
/// pre-checks: author-time validation enforces the agent/DNA binding, the
/// chain-top pin, the approved target and the full recompute, and a failed
/// self-validation aborts the whole call atomically (nothing commits), so a
/// stale close errors here without poisoning the chain.
#[hdk_extern]
fn close_agent_chain(payload: SummaryStatePayload) -> ExternResult<ActionHash> {
    let gd = get_current_global_definition(None)?;

    let hash = create_entry(&EntryTypes::ClosingStateSummary(ClosingStateSummary {
        payload,
        global_definition: gd.id.into(),
    }))?;

    // No migration target: the close does not name its successor; the new
    // chain's `open_chain` anchors back to this chain's CloseChain action.
    close_chain(None)?;

    Ok(hash)
}

/// The agent's current chain top (the last action on its source chain): the pin
/// a close must land on.
fn current_chain_top() -> ExternResult<ActionHash> {
    Ok(agent_info()?.chain_head.0)
}

/// Call if you manually want to trigger fee-drop off
/// This is expected to be called before migration
#[hdk_extern]
pub fn drop_off_fees() -> ExternResult<String> {
    let ledger = Ledger::my_state()?;
    debug!("ledger: {:?}", ledger);
    if crate::entries::fees::force_fee_drop_off(&ledger.fees_owed, GetStrategy::Network)? {
        Ok("Fees dropped off".to_string())
    } else {
        Ok("No fees owed".to_string())
    }
}

/// Read the close this agent committed on its own chain: the payload and the
/// CloseChain action that anchors `open_chain` on the successor DNA.
#[hdk_extern]
fn get_migration_close_state() -> ExternResult<CommittedClose> {
    let filter = QueryFilter::new()
        .include_entries(true)
        .action_type(ActionType::Create)
        .entry_type(EntryTypesUnit::ClosingStateSummary.try_into()?)
        .descending();
    let chain = query(filter)?;
    if chain.is_empty() {
        return Err(wasm_error!(
            MigrationError::NoClosingSummary.message("No closing state summary found")
        ));
    }
    let close = ClosingStateSummary::try_from(&chain[0])?;
    let a = QueryFilter::new().action_type(ActionType::CloseChain);
    let last_record = query(a)?;
    let close_action = last_record
        .last()
        .ok_or(wasm_error!(
            MigrationError::NoCloseChainAction.message("no CloseChain action found on chain")
        ))?
        .action_hash()
        .clone();

    Ok(CommittedClose {
        payload: close.payload,
        close_action,
    })
}

#[hdk_extern]
fn preview_migration_state() -> ExternResult<SummaryState> {
    generate_migration_close_state()
}

pub fn generate_migration_close_state() -> ExternResult<SummaryState> {
    let (ledger, opening_state) = Ledger::open_and_close_state()?;
    debug!("Closing ledger: {:?}", ledger);

    if !ledger.fees_owed.is_zero() {
        return Err(wasm_error!(
            "Fees are still owed, please call `drop_off_fees` before trying to migrate"
        ));
    }

    let (opening_balance, opening_carry_forward_units) = match opening_state {
        Some(o) => (
            o.payload.closing_state.opening_balance,
            o.payload.closing_state.opening_carry_forward_units,
        ),
        None => (UnitMap::new(), CarryForwardUnits::new()),
    };

    let (summary_tx, agreement_carry_forward) = read_close_in_stretches()?;

    Ok(SummaryState {
        opening_balance,
        opening_carry_forward_units,
        closing_balance: ledger.balance,
        closing_carry_forward_units: ledger.carry_forward_units,
        summary_tx,
        agreement_carry_forward,
    })
}

/// Actions one call reads while building a close: one batch of its walk.
const CLOSE_STRETCH: u32 = WALK_BATCH;

/// What one stretch of this agent's chain adds to its close: the transactions
/// on it, and the newest run of each agreement it holds with what that run
/// carries, newest first.
#[derive(Serialize, Deserialize, Debug)]
struct CloseStretch {
    summary_tx: SummaryTx,
    newest_runs: Vec<(ActionHash, Option<AgreementCarryForward>)>,
}

/// The close's transactions and carry-forward section, read a stretch at a
/// time, each in a call of its own. A close lists every transaction on the
/// chain and every agreement the agent ran, so one call reading it all would
/// cross Holochain's metering limit on a long enough chain.
fn read_close_in_stretches() -> ExternResult<(SummaryTx, Vec<AgreementCarryForward>)> {
    let zome = zome_info()?.name;
    let mut summary_tx = SummaryTx::default();
    let mut seen = std::collections::BTreeSet::new();
    let mut carried = Vec::new();
    let mut high = Some(agent_info()?.chain_head.1);
    while let Some(top) = high {
        let low = (top + 1).saturating_sub(CLOSE_STRETCH);
        let stretch: CloseStretch = match call(
            CallTargetCell::Local,
            zome.clone(),
            "read_close_stretch".into(),
            None,
            (low, top),
        )? {
            ZomeCallResponse::Ok(io) => io
                .decode()
                .map_err(|e| wasm_error!("failed to decode a stretch of the close: {:?}", e))?,
            other => {
                return Err(wasm_error!(
                    "reading a stretch of the close failed: {:?}",
                    other
                ))
            }
        };
        summary_tx.append(stretch.summary_tx);
        for (agreement, carry) in stretch.newest_runs {
            if seen.insert(agreement) {
                carried.push(carry);
            }
        }
        high = low.checked_sub(1);
    }
    let carried = expected_agreement_carry_forward(carried);
    // Future: we should have this be split into multiple entries if it exceeds the limit,
    // rather than refusing to migrate at all.
    if carried.len() > MAX_CARRY_FORWARD_AGREEMENTS {
        return Err(wasm_error!(
            "Cannot migrate: {} stateful agreements exceed the carry-forward limit of {}",
            carried.len(),
            MAX_CARRY_FORWARD_AGREEMENTS
        ));
    }
    Ok((summary_tx, carried))
}

/// One stretch of this agent's close, from sequence `low` to `top`. Read
/// through `read_close_in_stretches`, which calls it once per stretch.
#[hdk_extern]
fn read_close_stretch((low, top): (u32, u32)) -> ExternResult<CloseStretch> {
    let mut summary_tx = SummaryTx::default();
    let Some(walk) = ChainWalk::own_from(top)? else {
        return Ok(CloseStretch {
            summary_tx,
            newest_runs: Vec::new(),
        });
    };
    let mut runs = Runs::new(walk);
    let mut at = 0;
    while runs.walk().seq_at(at).is_some_and(|seq| seq >= low) {
        let Some(action) = runs.walk().action(at)? else {
            break;
        };
        if let Some(list) = list_for(&mut summary_tx, action.action())? {
            list.push(action.action_address().clone());
        }
        at += 1;
    }
    let newest_runs = runs
        .newest_of_each_down_to(low)?
        .into_iter()
        .map(|(run, rave)| (rave.smart_agreement.clone(), carry_forward_of(run, rave)))
        .collect();
    Ok(CloseStretch {
        summary_tx,
        newest_runs,
    })
}

/// The list of `summary_tx` an action of `action`'s kind belongs on, if any.
/// Telling a parked spend asks the host, whose failure fails the close.
fn list_for<'a>(
    summary_tx: &'a mut SummaryTx,
    action: &Action,
) -> ExternResult<Option<&'a mut Vec<ActionHash>>> {
    Ok(if Proposal::is_declared_by(action) {
        Some(&mut summary_tx.proposals)
    } else if Commitment::is_declared_by(action) {
        Some(&mut summary_tx.commitments)
    } else if Accept::is_declared_by(action) {
        Some(&mut summary_tx.accepts)
    } else if Receipt::is_declared_by(action) {
        Some(&mut summary_tx.receipts)
    } else if Reject::is_declared_by(action) {
        Some(&mut summary_tx.rejects)
    } else if Reclaim::is_declared_by(action) {
        Some(&mut summary_tx.reclaims)
    } else if ParkedLink::from_action(action)?.is_some_and(|link| link.tag_type_spend()) {
        Some(&mut summary_tx.spend_links)
    } else {
        None
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        agent, parked_link_record, proposal_holding, record_of, transactor_zome_info,
    };
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use rave_engine::helper_fn::AuthorsChain;
    use rave_engine::test_support::chain::{serve_chains, serve_own_chain, TestChain};
    use serde_json::Value;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use transactor_integrity::entries::migration::close::verify_close_on_chain;
    use transactor_integrity::prelude::migration::OpeningStateSummary;

    fn spend() -> ParkedSpendData {
        ParkedSpendData {
            ct_role_id: "spender".to_string(),
            amount: UnitMap::new(),
            fee: UnitMap::new(),
            payload: Value::Null,
            global_definition: ActionHash::from_raw_36(vec![4; 36]),
            lane_definitions: vec![],
            new_balance: UnitMap::new(),
            carry_forward_units: CarryForwardUnits::new(),
            fees_owed: UnitMap::new(),
            proposed_balance: UnitMap::new(),
        }
    }

    /// Serves `records` as the caller's own chain, in order, with `zome_info`.
    fn host_with(records: Vec<Record>, zome_info: ExternResult<ZomeInfo>) -> TestChain {
        let mut chain = TestChain::new(agent(1));
        for record in records {
            let (signed, entry) = record.into_inner();
            chain.push(
                Timestamp::from_micros(1),
                signed.action().data.clone(),
                entry,
            );
        }
        let mut mock = MockHdkT::new();
        serve_own_chain(&mut mock, chain.clone());
        mock.expect_zome_info()
            .returning(move |_| zome_info.clone());
        set_hdk(mock);
        chain
    }

    fn stretch_of(chain: &TestChain) -> ExternResult<CloseStretch> {
        read_close_stretch((0, chain.top().action().action_seq()))
    }

    #[test]
    fn a_close_lists_every_parked_spend_on_its_chain() {
        let balance = parked_link_record(&agent(1), &ParkedLinkType::ParkedSpendBalance(spend()));
        let data = parked_link_record(
            &agent(1),
            &ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: "oracle".to_string(),
                    amount: None,
                    payload: Value::Null,
                },
                true,
            )),
        );
        let credit = parked_link_record(&agent(2), &ParkedLinkType::ParkedSpendCredit(spend()));
        let init = record_of(
            &agent(1),
            ActionData::InitZomesComplete(InitZomesCompleteData {}),
        );
        let chain = host_with(
            vec![balance, data, credit, init],
            Ok(transactor_zome_info()),
        );
        let at = |seq: usize| chain.records()[seq].action_address().clone();

        assert_eq!(
            stretch_of(&chain)
                .expect("every spend is on the chain")
                .summary_tx
                .spend_links,
            vec![at(3), at(1)]
        );
    }

    #[test]
    fn a_host_that_cannot_resolve_a_link_type_fails_the_close() {
        let chain = host_with(
            vec![parked_link_record(
                &agent(1),
                &ParkedLinkType::ParkedSpendBalance(spend()),
            )],
            Err(wasm_error!(WasmErrorInner::Host(
                "cascade failed".to_string()
            ))),
        );

        let failed = stretch_of(&chain).expect_err("the link type could not be resolved");

        assert!(is_deferrable_host_error(&failed), "{failed:?}");
    }

    #[test]
    fn a_stretch_lists_only_what_its_span_holds() {
        let spends: Vec<Record> = (0..3)
            .map(|_| parked_link_record(&agent(1), &ParkedLinkType::ParkedSpendBalance(spend())))
            .collect();
        let chain = host_with(spends, Ok(transactor_zome_info()));
        let at = |seq: usize| chain.records()[seq].action_address().clone();

        assert_eq!(
            read_close_stretch((2, 3))
                .expect("a stretch")
                .summary_tx
                .spend_links,
            vec![at(3), at(2)]
        );
        assert_eq!(
            read_close_stretch((0, 1))
                .expect("a stretch")
                .summary_tx
                .spend_links,
            vec![at(1)]
        );
    }

    fn run_on(agreement: u8, credit_limit: Option<&str>) -> Entry {
        Entry::try_from(RAVE {
            code_template: ActionHash::from_raw_36(vec![3; 36]),
            smart_agreement: ActionHash::from_raw_36(vec![agreement; 36]),
            required_inputs: Box::new(RAVEInput::new(
                RAVEInputHandler::new(),
                RAVEInputHandler::new(),
            )),
            output: Box::new(RAVEOutput {
                credit_limit: credit_limit.map(|limit| UnitMap::from(vec![(0, limit)])),
                ..Default::default()
            }),
            global_definition: ActionHash::from_raw_36(vec![4; 36]),
            lane_definitions: vec![],
            executed_timestamp: Timestamp::from_micros(0),
        })
        .expect("encode a run")
    }

    /// Serves `chain` as the caller's own, and answers each call this zome
    /// makes to itself for a stretch of its close by reading that stretch.
    /// Answers how many stretches were read.
    fn host_reading_stretches(chain: TestChain) -> Arc<AtomicUsize> {
        let mut mock = MockHdkT::new();
        serve_own_chain(&mut mock, chain);
        mock.expect_zome_info()
            .returning(|_| Ok(transactor_zome_info()));
        let stretches = Arc::new(AtomicUsize::new(0));
        let counted = stretches.clone();
        mock.expect_call().returning(move |calls| {
            calls
                .into_iter()
                .map(|call| {
                    counted.fetch_add(1, Ordering::SeqCst);
                    assert_eq!(call.fn_name, FunctionName::from("read_close_stretch"));
                    let span: (u32, u32) = call.payload.decode().expect("a span of the chain");
                    let stretch = read_close_stretch(span)?;
                    Ok(ZomeCallResponse::Ok(
                        ExternIO::encode(stretch).expect("encode the stretch"),
                    ))
                })
                .collect()
        });
        set_hdk(mock);
        stretches
    }

    /// A close of 151 actions is read in three stretches, newest first, from
    /// 87 to 150, 23 to 86 and 0 to 22: the newest run of an agreement decides
    /// whether it is carried even when an older, stateful one sits in an older
    /// stretch, and what sits at either end of a stretch is read once.
    #[test]
    fn a_close_is_read_a_stretch_at_a_time() {
        let spend_link =
            parked_link_record(&agent(1), &ParkedLinkType::ParkedSpendBalance(spend()))
                .action()
                .data
                .clone();
        let mut chain = TestChain::new(agent(1));
        let mut spends = Vec::new();
        for seq in 1..=150u32 {
            let at = Timestamp::from_micros(seq as i64);
            match seq {
                5 | 22 | 86 | 87 | 150 => {
                    let link = chain.push(at, spend_link.clone(), RecordEntry::NA);
                    spends.push(link.action_address().clone());
                }
                10 => drop(chain.push_entry::<RAVE>(at, run_on(1, Some("10")))),
                20 => drop(chain.push_entry::<RAVE>(at, run_on(2, Some("20")))),
                23 => drop(chain.push_entry::<RAVE>(at, run_on(3, Some("30")))),
                100 => drop(chain.push_entry::<RAVE>(at, run_on(1, None))),
                _ => chain.fill(1, at),
            }
        }
        let run_at = |seq: usize| chain.records()[seq].action_address().clone();
        let carried_runs = vec![
            (ActionHash::from_raw_36(vec![2; 36]), run_at(20)),
            (ActionHash::from_raw_36(vec![3; 36]), run_at(23)),
        ];
        let stretches = host_reading_stretches(chain);

        let (summary_tx, carried) = read_close_in_stretches().expect("the close is read");

        assert_eq!(stretches.load(Ordering::SeqCst), 3);
        spends.reverse();
        assert_eq!(summary_tx.spend_links, spends);
        assert_eq!(
            carried
                .iter()
                .map(|carry| (
                    carry.smart_agreement_hash.clone(),
                    carry.last_execution_action_hash.clone()
                ))
                .collect::<Vec<_>>(),
            carried_runs
        );
    }

    /// An opening summary carrying a balance of 7 in from a predecessor chain.
    fn opened_with_seven() -> Entry {
        let seven = SummaryState {
            opening_balance: UnitMap::from(vec![(0, "7")]),
            opening_carry_forward_units: CarryForwardUnits::from(vec![(1, vec!["2"])]),
            closing_balance: UnitMap::from(vec![(0, "7")]),
            closing_carry_forward_units: CarryForwardUnits::from(vec![(1, vec!["2"])]),
            summary_tx: SummaryTx::default(),
            agreement_carry_forward: vec![],
        };
        Entry::try_from(OpeningStateSummary {
            payload: SummaryStatePayload {
                agent_pubkey: agent(1),
                source_dna_hash: DnaHash::from_raw_36(vec![5; 36]),
                target_dna_hash: DnaHash::from_raw_36(vec![6; 36]),
                closing_state: seven,
                chain_top: ActionHash::from_raw_36(vec![7; 36]),
            },
            close_action: ActionHash::from_raw_36(vec![8; 36]),
            notary_signatures: vec![],
            global_definition: ActionHash::from_raw_36(vec![4; 36]),
        })
        .expect("encode the opening summary")
    }

    /// A close of 151 actions, read in the stretches 87 to 150, 23 to 86 and 0
    /// to 22, is the close the validator recomputes from the whole chain in one
    /// read. Runs sit at the edges of each stretch, and an agreement's newest
    /// run sits in a newer stretch than its stateful one.
    #[test]
    fn a_close_read_in_stretches_is_the_close_its_validator_recomputes() {
        let spend_link =
            parked_link_record(&agent(1), &ParkedLinkType::ParkedSpendBalance(spend()))
                .action()
                .data
                .clone();
        let mut chain = TestChain::new(agent(1));
        for seq in 1..=150u32 {
            let at = Timestamp::from_micros(seq as i64);
            match seq {
                1 => drop(chain.push_entry::<OpeningStateSummary>(at, opened_with_seven())),
                10 => drop(chain.push_entry::<RAVE>(at, run_on(3, Some("30")))),
                22 => drop(chain.push_entry::<RAVE>(at, run_on(5, Some("50")))),
                23 => drop(chain.push_entry::<RAVE>(at, run_on(1, Some("10")))),
                30 => drop(chain.push_entry::<Proposal>(at, proposal_holding("11"))),
                50 => drop(chain.push_entry::<RAVE>(at, run_on(2, None))),
                86 => drop(chain.push_entry::<RAVE>(at, run_on(4, Some("40")))),
                87 => drop(chain.push_entry::<RAVE>(at, run_on(2, Some("20")))),
                100 => drop(chain.push_entry::<RAVE>(at, run_on(1, None))),
                120 => drop(chain.push_entry::<RAVE>(at, run_on(6, Some("60")))),
                140 => drop(chain.push_entry::<Proposal>(at, proposal_holding("42"))),
                150 => drop(chain.push_entry::<RAVE>(at, run_on(6, Some("61")))),
                21 | 40 | 88 | 139 => drop(chain.push(at, spend_link.clone(), RecordEntry::NA)),
                _ => chain.fill(1, at),
            }
        }
        let run_at = |seq: usize| chain.records()[seq].action_address().clone();
        let carried_runs: Vec<(ActionHash, ActionHash)> =
            [(2, 87), (3, 10), (4, 86), (5, 22), (6, 150)]
                .into_iter()
                .map(|(agreement, seq)| (ActionHash::from_raw_36(vec![agreement; 36]), run_at(seq)))
                .collect();
        let close = chain.next(
            Timestamp::from_micros(151),
            ActionData::Create(CreateData {
                entry_type: EntryType::App(AppEntryDef {
                    entry_index: ClosingStateSummary::ENTRY_DEF_INDEX,
                    zome_index: ZomeIndex(0),
                    visibility: EntryVisibility::Public,
                }),
                entry_hash: EntryHash::from_raw_36(vec![9; 36]),
            }),
        );
        let stretches = host_reading_stretches(chain.clone());

        let state = generate_migration_close_state().expect("the close is built");
        let mut mock = MockHdkT::new();
        serve_chains(&mut mock, vec![chain], vec![]);
        set_hdk(mock);

        assert_eq!(
            verify_close_on_chain(
                &state,
                &mut Runs::new(AuthorsChain::below(&close).in_one_read())
            )
            .expect("the validator reads the chain"),
            Ok(())
        );
        assert_eq!(stretches.load(Ordering::SeqCst), 3);
        assert_eq!(state.opening_balance, UnitMap::from(vec![(0, "7")]));
        assert_eq!(state.closing_balance, UnitMap::from(vec![(0, "42")]));
        assert_eq!(
            state
                .agreement_carry_forward
                .iter()
                .map(|carry| (
                    carry.smart_agreement_hash.clone(),
                    carry.last_execution_action_hash.clone()
                ))
                .collect::<Vec<_>>(),
            carried_runs
        );
    }
}
