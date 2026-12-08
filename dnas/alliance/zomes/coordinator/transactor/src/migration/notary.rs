use crate::entries::{is_signed_close, proven_forks};
use crate::externs::progenitor_calls::global_definition::current_global_definition_opt;
use hdk::prelude::hdi::prelude::{EntryCreationData, TypedAction};
use hdk::prelude::*;
use rave_engine::{debug, warn};
use transactor_integrity::entries::migration::close::{
    validate_migration_close, verify_close_on_chain,
};
use transactor_integrity::prelude::{
    migration::close::ClosingStateSummary, migration::v0_2::*, DeclaredEntryType, *,
};

/// Why a node declines to act as a notary, before it reads any chain.
#[derive(Debug, PartialEq, Eq)]
pub enum NotaryRefusal {
    NotAClosingNotary,
    TargetNotApproved,
}

/// Whether `me` may serve a notary call for a close toward `target` under
/// `migration`. `target` is `None` once the chain has closed: the close
/// validator holds it to the summary's own definition, and checking it against
/// the current one would strand agents whose target has since been dropped.
pub fn notary_gate(
    migration: &MigrationConfig,
    me: &AgentPubKey,
    target: Option<&DnaHash>,
) -> Result<(), NotaryRefusal> {
    if !migration.closing_notaries.contains(me) {
        return Err(NotaryRefusal::NotAClosingNotary);
    }
    if target.is_some_and(|target| !migration.upgrade_targets.contains(target)) {
        return Err(NotaryRefusal::TargetNotApproved);
    }
    Ok(())
}

/// What an agent's chain, as the network reports it, allows a notary to attest.
#[derive(Debug, PartialEq, Eq)]
pub enum CloseReading {
    /// The chain is closed, with this summary directly before its `CloseChain`.
    Attestable {
        summary: ActionHash,
        close: ActionHash,
    },
    /// No attestable close, whenever asked: no summary, more than one, or a
    /// close that does not follow the summary.
    NoCloseFound,
    /// Not (visibly) closed yet, forked, or not observed at all: ask again.
    UnableToVerify,
}

/// Read `summaries`, the chain's `ClosingStateSummary` actions, against
/// `status`, which describes the whole chain.
pub fn read_close(summaries: &[(u32, ActionHash)], status: &ChainStatus) -> CloseReading {
    match (summaries, status) {
        ([(seq, summary)], ChainStatus::Closed(head)) if head.action_seq == seq + 1 => {
            CloseReading::Attestable {
                summary: summary.clone(),
                close: head.hash.clone(),
            }
        }
        ([_], ChainStatus::Closed(_)) | ([], ChainStatus::Valid(_)) | ([_, _, ..], _) => {
            CloseReading::NoCloseFound
        }
        _ => CloseReading::UnableToVerify,
    }
}

/// Whether `close`, fetched as `hash` from the head an authority reported, is
/// `agent`'s own `CloseChain` directly after `summary`, resting on `agent`'s
/// signature rather than the authority's word.
pub fn closes_after(
    close: &SignedActionHashed,
    hash: &ActionHash,
    agent: &AgentPubKey,
    summary: &ActionHash,
) -> bool {
    is_signed_close(agent, hash, close) && close.action().prev_action() == Some(summary)
}

/// What a notary answers for an agent that carries any warrant, since it acts
/// only for an agent with none. A proven fork ends the migration. Any other
/// warrant, which this node can neither prove nor dismiss, leaves it unable to
/// verify.
fn warrant_answer<R>(
    agent: &AgentPubKey,
    activity: &AgentActivityStatus,
    warranted: impl FnOnce(Vec<SignedWarrant>) -> R,
    unable_to_verify: R,
) -> Option<R> {
    if activity.warrants.is_empty() {
        return None;
    }
    let proven: Vec<SignedWarrant> = proven_forks(agent, &activity.warrants).cloned().collect();
    Some(if proven.is_empty() {
        unable_to_verify
    } else {
        warranted(proven)
    })
}

/// The current definition's migration config, or `None` when it cannot be read.
fn current_migration_config() -> Option<MigrationConfig> {
    current_global_definition_opt(None)
        .ok()
        .flatten()
        .map(|gd| gd.migration)
}

/// Check an agent's closing payload before it closes: the one remote-callable
/// migration extern (granted in `init`). The notary refuses anything that does
/// not match the requesting agent's actual chain: it checks provenance,
/// warrants, the pinned chain top, and recomputes the close state from the
/// chain (the exact check every peer runs at close, shared via
/// `verify_close_on_chain`). It signs nothing: a notary attests
/// only a closed chain, in `notary_attest_close`.
#[hdk_extern]
pub fn notary_check_closing_summary(
    payload: SummaryStatePayload,
) -> ExternResult<CloseCheckResponse> {
    check_closing_summary(payload, current_migration_config)
}

fn check_closing_summary(
    payload: SummaryStatePayload,
    migration: impl FnOnce() -> Option<MigrationConfig>,
) -> ExternResult<CloseCheckResponse> {
    // Provenance: only the closing agent itself may ask about its own payload.
    let caller = call_info()?.provenance;
    if caller != payload.agent_pubkey {
        return Err(wasm_error!(
            "check request provenance {:?} does not match the payload's agent {:?}",
            caller,
            payload.agent_pubkey
        ));
    }
    let Some(migration) = migration() else {
        return Ok(CloseCheckResponse::UnableToVerify);
    };
    match notary_gate(
        &migration,
        &agent_info()?.agent_initial_pubkey,
        Some(&payload.target_dna_hash),
    ) {
        Err(NotaryRefusal::NotAClosingNotary) => return Ok(CloseCheckResponse::NotAClosingNotary),
        Err(NotaryRefusal::TargetNotApproved) => return Ok(CloseCheckResponse::TargetNotApproved),
        Ok(()) => {}
    }
    if payload.source_dna_hash != dna_info()?.hash {
        return Ok(CloseCheckResponse::StateMismatch);
    }

    // Warrants + chain top from the network's view of the agent's activity.
    let activity = get_agent_activity(
        payload.agent_pubkey.clone(),
        ChainQueryFilter::new(),
        ActivityRequest::Full,
        GetOptions::network(),
    )?;
    if let Some(answer) = warrant_answer(
        &payload.agent_pubkey,
        &activity,
        CloseCheckResponse::Warranted,
        CloseCheckResponse::UnableToVerify,
    ) {
        return Ok(answer);
    }
    match activity.valid_activity.last() {
        // Nothing observed yet: not refusable, just not verifiable.
        None => return Ok(CloseCheckResponse::UnableToVerify),
        Some((_, top)) if *top == payload.chain_top => {}
        Some(_) => {
            // The pinned top is not the agent's latest action. If the pin is in
            // the observed history the chain has MOVED since prepare (stale);
            // if it isn't there yet, this notary's view is lagging (transient).
            let pin_seen = activity
                .valid_activity
                .iter()
                .any(|(_, hash)| *hash == payload.chain_top);
            return Ok(if pin_seen {
                CloseCheckResponse::StateMismatch
            } else {
                CloseCheckResponse::UnableToVerify
            });
        }
    }

    // The pinned top not resolving here yet is transient.
    let Ok(top) = must_get_action(payload.chain_top.clone()) else {
        return Ok(CloseCheckResponse::UnableToVerify);
    };
    let mut runs = Runs::new(AuthorsChain::through(&top).in_one_read());
    let verified = verify_close_on_chain(&payload.closing_state, &mut runs).map(|state| {
        state.map_or_else(ValidateCallbackResult::Invalid, |()| {
            ValidateCallbackResult::Valid
        })
    });
    Ok(close_answer(
        verified,
        &payload.agent_pubkey,
        CloseCheckResponse::StateMismatch,
        CloseCheckResponse::UnableToVerify,
    )
    .unwrap_or(CloseCheckResponse::Approved))
}

/// What a notary answers for `agent`'s close on `verdict`, or `None` when it
/// is valid. A read this node could not complete may succeed later; a refused
/// close never verifies.
fn close_answer<R>(
    verdict: ExternResult<ValidateCallbackResult>,
    agent: &AgentPubKey,
    mismatch: R,
    unable_to_verify: R,
) -> Option<R> {
    match verdict {
        Ok(ValidateCallbackResult::Valid) => None,
        Ok(ValidateCallbackResult::UnresolvedDependencies(_)) => Some(unable_to_verify),
        Err(error) if is_deferrable_host_error(&error) => {
            debug!("NOTARY: a close this node could not read | agent={agent:?} error={error:?}");
            Some(unable_to_verify)
        }
        refused => {
            warn!("NOTARY: a refused close | agent={agent:?} refusal={refused:?}");
            Some(mismatch)
        }
    }
}

/// Attest an agent's closed chain, for the migration-service to combine with
/// other notaries' attestations into the successor's `init_properties`. Signs
/// `CloseAttestation { payload, close_action }` only when the agent is
/// unwarranted, its chain is closed by a `CloseChain` it signed, and the
/// `ClosingStateSummary` directly before that close is its own, is fetched
/// valid, passes this node's rerun of the close validator, and names a
/// definition the progenitor wrote. Commits nothing, so a notary serves many
/// agents at once.
#[hdk_extern]
pub fn notary_attest_close(agent_pubkey: AgentPubKey) -> ExternResult<AttestCloseResponse> {
    attest_close(agent_pubkey, current_migration_config)
}

/// The close validator leaves the definition's author to the definition's own
/// validation, whose verdict an authority can misreport.
fn progenitor_wrote(definition: &ActionHash) -> ExternResult<ValidateCallbackResult> {
    let record = GlobalDefinition::must_get_record(definition)?;
    verdict_from(
        created_by_progenitor(record.action().author()),
        format!("The summary's definition {definition} is not the progenitor's"),
    )
}

fn attest_close(
    agent_pubkey: AgentPubKey,
    migration: impl FnOnce() -> Option<MigrationConfig>,
) -> ExternResult<AttestCloseResponse> {
    let Some(migration) = migration() else {
        return Ok(AttestCloseResponse::UnableToVerify);
    };
    let me = agent_info()?.agent_initial_pubkey;
    if notary_gate(&migration, &me, None).is_err() {
        return Ok(AttestCloseResponse::NotAClosingNotary);
    }

    // `status` describes the whole chain; the filter narrows only the listed
    // actions to the summaries.
    let activity = get_agent_activity(
        agent_pubkey.clone(),
        ChainQueryFilter::new()
            .include_entries(false)
            .entry_type(EntryTypesUnit::ClosingStateSummary.try_into()?),
        ActivityRequest::Full,
        GetOptions::network(),
    )?;
    if let Some(answer) = warrant_answer(
        &agent_pubkey,
        &activity,
        AttestCloseResponse::Warranted,
        AttestCloseResponse::UnableToVerify,
    ) {
        return Ok(answer);
    }
    let (summary_action, close_action) =
        match read_close(&activity.valid_activity, &activity.status) {
            CloseReading::Attestable { summary, close } => (summary, close),
            CloseReading::NoCloseFound => return Ok(AttestCloseResponse::NoCloseFound),
            CloseReading::UnableToVerify => return Ok(AttestCloseResponse::UnableToVerify),
        };
    let Ok(close) = must_get_action(close_action.clone()) else {
        return Ok(AttestCloseResponse::UnableToVerify);
    };
    if !closes_after(&close, &close_action, &agent_pubkey, &summary_action) {
        return Ok(AttestCloseResponse::NoCloseFound);
    }

    let Ok(record) = ClosingStateSummary::must_get_record(&summary_action) else {
        return Ok(AttestCloseResponse::UnableToVerify);
    };
    let summary = ClosingStateSummary::try_from(&record)?;
    if record.action().author() != &agent_pubkey {
        return Ok(AttestCloseResponse::NoCloseFound);
    }
    let verdict = TypedAction::<EntryCreationData>::try_from_action(record.action().clone())
        .and_then(|action| validate_migration_close(summary.clone(), action))
        .and_then(|verdict| match verdict {
            ValidateCallbackResult::Valid => progenitor_wrote(&summary.global_definition),
            refused => Ok(refused),
        });
    if let Some(answer) = close_answer(
        verdict,
        &agent_pubkey,
        AttestCloseResponse::NoCloseFound,
        AttestCloseResponse::UnableToVerify,
    ) {
        return Ok(answer);
    }
    let signature = sign(
        me.clone(),
        CloseAttestation {
            payload: summary.payload.clone(),
            close_action: close_action.clone(),
        },
    )?;
    Ok(AttestCloseResponse::Attested {
        payload: summary.payload,
        close_action,
        notary_signature: NotarySignature {
            notary: me,
            signature,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        accepting_test_signatures, agent, entry_record, fork_warrant, host_holding_actions,
        proposal_holding, proven_fork, signed, transactor_zome_info, warrant,
    };
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use rave_engine::test_support::chain::{serve_chains, TestChain};
    use rave_engine::types::entries::global::global_definition::fixture::global_definition_ext;

    fn dna(seed: u8) -> DnaHash {
        DnaHash::from_raw_36(vec![seed; 36])
    }

    fn config() -> MigrationConfig {
        MigrationConfig {
            closing_notaries: vec![agent(1), agent(2)],
            closing_threshold: 2,
            upgrade_targets: vec![dna(7)],
            ..Default::default()
        }
    }

    #[test]
    fn a_close_the_validator_could_not_read_is_unverified_and_one_it_refuses_mismatches() {
        let answer = |verdict| close_answer(verdict, &agent(1), "mismatch", "unverified");
        assert_eq!(answer(Ok(ValidateCallbackResult::Valid)), None);
        assert_eq!(
            answer(Ok(ValidateCallbackResult::Invalid("mismatch".to_string()))),
            Some("mismatch")
        );
        assert_eq!(
            answer(Ok(ValidateCallbackResult::UnresolvedDependencies(
                UnresolvedDependencies::Hashes(vec![])
            ))),
            Some("unverified")
        );
        for unread in [
            wasm_error!(WasmErrorInner::Host("not yet".to_string())),
            wasm_error!(WasmErrorInner::HostShortCircuit(Vec::new())),
        ] {
            assert_eq!(answer(Err(unread)), Some("unverified"));
        }
        assert_eq!(
            answer(Err(wasm_error!(WasmErrorInner::Guest(
                "The author's chain runs back in time".to_string()
            )))),
            Some("mismatch")
        );
    }

    #[test]
    fn an_unlisted_node_refuses() {
        assert_eq!(
            notary_gate(&config(), &agent(3), Some(&dna(7))),
            Err(NotaryRefusal::NotAClosingNotary)
        );
        assert_eq!(
            notary_gate(&config(), &agent(3), None),
            Err(NotaryRefusal::NotAClosingNotary)
        );
    }

    #[test]
    fn an_unapproved_target_refuses() {
        assert_eq!(
            notary_gate(&config(), &agent(1), Some(&dna(8))),
            Err(NotaryRefusal::TargetNotApproved)
        );
    }

    #[test]
    fn a_listed_node_with_an_approved_target_proceeds() {
        assert_eq!(notary_gate(&config(), &agent(2), Some(&dna(7))), Ok(()));
    }

    fn action(seed: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![seed; 36])
    }

    fn summary_at(seq: u32) -> Vec<(u32, ActionHash)> {
        vec![(seq, action(1))]
    }

    fn head(seq: u32) -> ChainHead {
        ChainHead {
            action_seq: seq,
            hash: action(2),
        }
    }

    #[test]
    fn a_close_directly_after_the_summary_is_attestable() {
        assert_eq!(
            read_close(&summary_at(6), &ChainStatus::Closed(head(7))),
            CloseReading::Attestable {
                summary: action(1),
                close: action(2),
            }
        );
    }

    /// One action past the summary without a close: the V1 attack's chain.
    #[test]
    fn a_chain_still_open_after_its_summary_is_not_attested_yet() {
        for status in [ChainStatus::Valid(head(7)), ChainStatus::Invalid(head(7))] {
            assert_eq!(
                read_close(&summary_at(6), &status),
                CloseReading::UnableToVerify
            );
        }
    }

    #[test]
    fn a_close_that_does_not_follow_the_summary_is_never_attested() {
        assert_eq!(
            read_close(&summary_at(6), &ChainStatus::Closed(head(9))),
            CloseReading::NoCloseFound
        );
    }

    #[test]
    fn a_forked_chain_is_not_attested() {
        let fork = ChainFork {
            fork_seq: 7,
            first_action: action(3),
            second_action: action(4),
        };
        assert_eq!(
            read_close(&summary_at(6), &ChainStatus::Forked(fork)),
            CloseReading::UnableToVerify
        );
    }

    #[test]
    fn two_summaries_are_never_attested() {
        let summaries = vec![(4, action(5)), (6, action(1))];
        assert_eq!(
            read_close(&summaries, &ChainStatus::Closed(head(7))),
            CloseReading::NoCloseFound
        );
    }

    #[test]
    fn a_live_chain_without_a_summary_has_no_close() {
        assert_eq!(
            read_close(&[], &ChainStatus::Valid(head(3))),
            CloseReading::NoCloseFound
        );
    }

    /// An authority can hold the close before the summary it follows.
    #[test]
    fn an_unobserved_or_partly_observed_chain_is_not_reported_closeless() {
        for status in [ChainStatus::Empty, ChainStatus::Closed(head(7))] {
            assert_eq!(read_close(&[], &status), CloseReading::UnableToVerify);
        }
    }

    fn action_by(author: AgentPubKey, prev: ActionHash, data: ActionData) -> Action {
        Action {
            header: ActionHeader {
                author,
                timestamp: Timestamp::from_micros(7),
                action_seq: 7,
                prev_action: Some(prev),
            },
            data,
        }
    }

    fn close_data() -> ActionData {
        ActionData::CloseChain(CloseChainData { new_target: None })
    }

    /// Whether a node reads `close`, fetched as `hash`, as `agent(1)`'s close
    /// of the summary `action(1)`.
    fn closes_the_summary(close: &SignedActionHashed, hash: &ActionHash) -> bool {
        let mut mock = MockHdkT::new();
        host_holding_actions(&mut mock, vec![]);
        set_hdk(mock);
        closes_after(close, hash, &agent(1), &action(1))
    }

    fn reads_as_close(close: &SignedActionHashed) -> bool {
        closes_the_summary(close, close.as_hash())
    }

    #[test]
    fn the_agents_close_right_after_its_summary_is_its_close() {
        let close = signed(&agent(1), action_by(agent(1), action(1), close_data()));
        assert!(reads_as_close(&close));
    }

    /// An authority can report any action as the chain's head.
    #[test]
    fn a_spend_reported_as_the_head_is_not_a_close() {
        let spend = action_by(
            agent(1),
            action(1),
            ActionData::Create(CreateData {
                entry_type: EntryType::AgentPubKey,
                entry_hash: EntryHash::from_raw_36(vec![3; 36]),
            }),
        );
        assert!(!reads_as_close(&signed(&agent(1), spend)));
    }

    /// The signature is this agent's, so only the author check refuses it.
    #[test]
    fn another_agents_close_is_not_this_agents_close() {
        let close = signed(&agent(1), close_naming(agent(2), agent(1)));
        assert!(!reads_as_close(&close));
    }

    #[test]
    fn a_close_after_another_action_does_not_close_the_summary() {
        let close = signed(&agent(1), action_by(agent(1), action(3), close_data()));
        assert!(!reads_as_close(&close));
    }

    fn close_naming(author: AgentPubKey, target: AgentPubKey) -> Action {
        action_by(
            author,
            action(1),
            ActionData::CloseChain(CloseChainData {
                new_target: Some(MigrationTarget::Agent(target)),
            }),
        )
    }

    #[test]
    fn a_close_holds_only_under_the_agents_own_signature() {
        for signer in [agent(2), agent(3)] {
            let close = signed(&signer, close_naming(agent(1), agent(2)));
            assert!(!reads_as_close(&close), "signed by {signer}");
        }
    }

    /// An authority can answer a fetch with an action other than the one named.
    #[test]
    fn a_close_fetched_as_another_hash_is_not_the_close_reported() {
        let close = signed(&agent(1), action_by(agent(1), action(1), close_data()));
        assert!(!closes_the_summary(&close, &action(9)));
    }

    #[test]
    fn a_close_whose_signature_cannot_be_checked_is_not_a_close() {
        let mut mock = MockHdkT::new();
        mock.expect_verify_signature()
            .returning(|_| Err(wasm_error!(WasmErrorInner::Host("unchecked".into()))));
        set_hdk(mock);
        let close = signed(&agent(1), action_by(agent(1), action(1), close_data()));
        let read = closes_after(&close, close.as_hash(), &agent(1), &action(1));
        assert!(!read);
    }

    #[test]
    fn a_listed_node_attests_a_close_whatever_the_current_targets() {
        let no_targets = MigrationConfig {
            upgrade_targets: vec![],
            ..config()
        };
        assert_eq!(notary_gate(&no_targets, &agent(1), None), Ok(()));
    }

    fn closer() -> AgentPubKey {
        agent(5)
    }

    fn payload() -> SummaryStatePayload {
        SummaryStatePayload {
            agent_pubkey: closer(),
            source_dna_hash: dna(9),
            target_dna_hash: dna(7),
            closing_state: SummaryState {
                opening_balance: UnitMap::new(),
                opening_carry_forward_units: CarryForwardUnits::new(),
                closing_balance: UnitMap::new(),
                closing_carry_forward_units: CarryForwardUnits::new(),
                summary_tx: SummaryTx {
                    proposals: vec![],
                    commitments: vec![],
                    accepts: vec![],
                    receipts: vec![],
                    rejects: vec![],
                    reclaims: vec![],
                    spend_links: vec![],
                },
                agreement_carry_forward: vec![],
            },
            chain_top: action(6),
        }
    }

    fn progenitor() -> AgentPubKey {
        agent(4)
    }

    /// Notary `agent(1)`, on DNA `dna(9)` with [`progenitor`], reads
    /// `closer()`'s activity as `activity`, on a host `host` sets up.
    fn notary_reading(activity: AgentActivityStatus, host: impl FnOnce(&mut MockHdkT)) -> MockHdkT {
        let mut mock = MockHdkT::new();
        mock.expect_call_info().returning(|_| {
            Ok(CallInfo {
                provenance: closer(),
                function_name: "notary_check_closing_summary".into(),
                as_at: (action(1), 0, Timestamp::from_micros(0)),
                cap_grant: CapAccess::ChainAuthor(closer()),
            })
        });
        mock.expect_agent_info().returning(|_| {
            Ok(AgentInfo::new(
                agent(1),
                (action(1), 0, Timestamp::from_micros(0)),
            ))
        });
        mock.expect_dna_info().returning(|_| {
            Ok(DnaInfo {
                name: "transactor".into(),
                hash: dna(9),
                modifiers: DnaModifiers {
                    network_seed: String::new(),
                    properties: AllianceDnaProps::for_test(Some(progenitor()))
                        .try_into()
                        .expect("encode the DNA properties"),
                },
                zome_names: vec![],
            })
        });
        mock.expect_zome_info()
            .returning(|_| Ok(transactor_zome_info()));
        mock.expect_get_agent_activity()
            .returning(move |_| Ok(activity.clone()));
        host(&mut mock);
        mock
    }

    /// Activity carrying `warrants`, on a chain that moved past the payload's top
    /// and is still open.
    fn warranted(warrants: Vec<SignedWarrant>) -> AgentActivityStatus {
        AgentActivityStatus {
            valid_activity: vec![(3, action(6)), (4, action(5))],
            rejected_activity: vec![],
            status: ChainStatus::Valid(head(4)),
            highest_observed: None,
            warrants,
        }
    }

    fn checked(
        warrants: Vec<SignedWarrant>,
        actions: Vec<SignedActionHashed>,
    ) -> CloseCheckResponse {
        set_hdk(notary_reading(warranted(warrants), |mock| {
            host_holding_actions(mock, actions)
        }));
        check_closing_summary(payload(), || Some(config())).expect("the notary answers")
    }

    fn attested(
        warrants: Vec<SignedWarrant>,
        actions: Vec<SignedActionHashed>,
    ) -> AttestCloseResponse {
        set_hdk(notary_reading(warranted(warrants), |mock| {
            host_holding_actions(mock, actions)
        }));
        attest_close(closer(), || Some(config())).expect("the notary answers")
    }

    #[test]
    fn a_notary_ends_a_migration_for_a_proven_fork_and_verifies_no_other_warranted_agent() {
        let (proven, pair) = proven_fork(&closer());
        let [first, _] = pair.clone();
        let invalid_op = warrant(
            &closer(),
            ChainIntegrityWarrant::InvalidChainOp {
                action_author: closer(),
                action: (first.as_hash().clone(), first.signature.clone()),
                chain_op_type: ChainOpType::CreateRecord,
                reason: "invalid".into(),
            },
        );
        let unproven = [
            (
                "an InvalidChainOp warrant",
                invalid_op.clone(),
                pair.to_vec(),
            ),
            (
                "a fork whose actions cannot be fetched",
                proven.clone(),
                vec![],
            ),
            (
                "a fork whose proof fails",
                fork_warrant(&closer(), &[first.clone(), first.clone()]),
                pair.to_vec(),
            ),
        ];
        for (warrant, held, actions) in unproven {
            let check = checked(vec![held.clone()], actions.clone());
            assert!(
                matches!(check, CloseCheckResponse::UnableToVerify),
                "{warrant}: {check:?}"
            );
            let attest = attested(vec![held], actions);
            assert!(
                matches!(attest, AttestCloseResponse::UnableToVerify),
                "{warrant}: {attest:?}"
            );
        }

        let both = vec![invalid_op, proven.clone()];
        let check = checked(both.clone(), pair.to_vec());
        assert!(
            matches!(&check, CloseCheckResponse::Warranted(warrants) if *warrants == vec![proven.clone()]),
            "{check:?}"
        );
        let attest = attested(both, pair.to_vec());
        assert!(
            matches!(&attest, AttestCloseResponse::Warranted(warrants) if *warrants == vec![proven]),
            "{attest:?}"
        );
    }

    /// `author`'s chain holding 1,000 at sequence 1 and 1 at sequence 2.
    fn ledger_of(author: &AgentPubKey) -> TestChain {
        let mut chain = TestChain::new(author.clone());
        chain.push_entry::<Proposal>(Timestamp::from_micros(1), proposal_holding("1000"));
        chain.push_entry::<Proposal>(Timestamp::from_micros(2), proposal_holding("1"));
        chain
    }

    /// A definition the [`progenitor`] wrote under `migration`, in effect after
    /// `start` until `end`.
    fn definition(migration: MigrationConfig, start: i64, end: i64) -> Record {
        definition_by(&progenitor(), migration, start, end)
    }

    /// [`definition`], written by `author`.
    fn definition_by(
        author: &AgentPubKey,
        migration: MigrationConfig,
        start: i64,
        end: i64,
    ) -> Record {
        let mut definition = global_definition_ext(vec![]);
        definition.lane_def.effective_start_date = Timestamp::from_micros(start);
        definition.lane_def.expiration_date = Timestamp::from_micros(end);
        definition.migration = migration;
        entry_record(author, GlobalDefinition::from(definition))
    }

    /// The definition a summary closes under unless a test says otherwise: in
    /// effect at the summary, approving its target, with closing enabled.
    fn approving() -> Record {
        definition(config(), 0, i64::MAX)
    }

    fn keyed(record: Record) -> (ActionHash, Record) {
        (record.action_address().clone(), record)
    }

    /// `closer()`'s [`ledger_of`], then its summary closing on `closing` with
    /// the top it pins at `pinned`, and the close of it that `signer` signs,
    /// not yet on the chain.
    fn summarised(
        closing: &str,
        pinned: usize,
        signer: &AgentPubKey,
    ) -> (TestChain, SignedActionHashed) {
        summarised_on(
            ledger_of(&closer()),
            payload(),
            &approving(),
            closing,
            pinned,
            signer,
        )
    }

    /// [`summarised`], on `chain`, under `definition` and otherwise as `base`.
    /// The close is still `closer()`'s.
    fn summarised_on(
        mut chain: TestChain,
        base: SummaryStatePayload,
        definition: &Record,
        closing: &str,
        pinned: usize,
        signer: &AgentPubKey,
    ) -> (TestChain, SignedActionHashed) {
        let summary = ClosingStateSummary {
            payload: SummaryStatePayload {
                closing_state: SummaryState {
                    closing_balance: UnitMap::from(vec![(0, closing)]),
                    ..base.closing_state
                },
                chain_top: chain.records()[pinned].action_address().clone(),
                ..base
            },
            global_definition: definition.action_address().clone(),
        };
        chain.push_entry::<ClosingStateSummary>(
            Timestamp::from_micros(3),
            Entry::try_from(summary).expect("encode a summary"),
        );
        let close = Action {
            header: ActionHeader {
                author: closer(),
                ..chain.next_header(Timestamp::from_micros(4))
            },
            data: close_data(),
        };
        (chain, signed(signer, close))
    }

    fn holding(mut chain: TestChain, close: &SignedActionHashed) -> TestChain {
        chain.extend([Record::new(close.clone(), RecordEntry::NA)]);
        chain
    }

    /// What notary `agent(1)` attests for `closer()`, whose chain the network
    /// reports closed by `close` directly after its summary, on a host that
    /// serves `chains` and holds `records` and the [`approving`] definition.
    fn attest_closed(
        close: &SignedActionHashed,
        chains: Vec<TestChain>,
        records: Vec<(ActionHash, Record)>,
    ) -> AttestCloseResponse {
        attest_closed_while(config(), close, chains, records)
    }

    /// [`attest_closed`], while the current definition's config is `current`.
    fn attest_closed_while(
        current: MigrationConfig,
        close: &SignedActionHashed,
        chains: Vec<TestChain>,
        mut records: Vec<(ActionHash, Record)>,
    ) -> AttestCloseResponse {
        records.push(keyed(approving()));
        let seq = close.action().action_seq();
        let summary = close.action().prev_action().expect("a summary").clone();
        let closed = AgentActivityStatus {
            valid_activity: vec![(seq - 1, summary)],
            rejected_activity: vec![],
            status: ChainStatus::Closed(ChainHead {
                action_seq: seq,
                hash: close.as_hash().clone(),
            }),
            highest_observed: None,
            warrants: vec![],
        };
        let mut mock = notary_reading(closed, |mock| {
            serve_chains(mock, chains, records);
            accepting_test_signatures(mock);
        });
        mock.expect_sign().returning(|_| Ok(Signature([1; 64])));
        set_hdk(mock);
        attest_close(closer(), || Some(current)).expect("the notary answers")
    }

    /// What notary `agent(1)` attests, while the current definition's config is
    /// `current`, for `closer()`'s honest close under `definition`.
    fn attest_under(current: MigrationConfig, definition: Record) -> AttestCloseResponse {
        let (chain, close) = summarised_on(
            ledger_of(&closer()),
            payload(),
            &definition,
            "1",
            2,
            &closer(),
        );
        attest_closed_while(
            current,
            &close,
            vec![holding(chain, &close)],
            vec![keyed(definition)],
        )
    }

    fn records_of(chain: &TestChain) -> Vec<(ActionHash, Record)> {
        chain
            .records()
            .iter()
            .map(|record| (record.action_address().clone(), record.clone()))
            .collect()
    }

    #[test]
    fn a_notary_attests_only_a_close_the_agent_signed() {
        let (chain, own) = summarised("1", 2, &closer());
        let attest = attest_closed(&own, vec![holding(chain.clone(), &own)], vec![]);
        assert!(
            matches!(&attest, AttestCloseResponse::Attested { close_action, .. } if close_action == own.as_hash()),
            "{attest:?}"
        );
        let attest = attest_closed(&own, vec![chain], vec![]);
        assert!(
            matches!(attest, AttestCloseResponse::UnableToVerify),
            "{attest:?}"
        );
        let (chain, unsigned) = summarised("1", 2, &agent(2));
        let attest = attest_closed(&unsigned, vec![holding(chain, &unsigned)], vec![]);
        assert!(
            matches!(attest, AttestCloseResponse::NoCloseFound),
            "{attest:?}"
        );
    }

    /// An authority can report as valid a summary its validators refuse.
    #[test]
    fn a_notary_attests_only_the_state_the_chain_closed_on() {
        let attest = |closing| {
            let (chain, close) = summarised(closing, 2, &closer());
            attest_closed(&close, vec![holding(chain, &close)], vec![])
        };
        let honest = attest("1");
        assert!(
            matches!(honest, AttestCloseResponse::Attested { .. }),
            "{honest:?}"
        );
        let inflated = attest("1000");
        assert!(
            matches!(inflated, AttestCloseResponse::NoCloseFound),
            "{inflated:?}"
        );
    }

    /// An authority can report as valid a summary its validators refuse as
    /// stale. The data blob after the pin leaves the state as it was, so only
    /// the pin refuses it. It refuses before the walk, so a chain this node
    /// cannot read is still refused for good.
    #[test]
    fn a_notary_attests_only_a_summary_on_the_top_it_pins() {
        let closed = |pinned| {
            let mut chain = ledger_of(&closer());
            chain.fill(1, Timestamp::from_micros(2));
            let (chain, close) =
                summarised_on(chain, payload(), &approving(), "1", pinned, &closer());
            (holding(chain, &close), close)
        };
        let (chain, close) = closed(3);
        let on_its_top = attest_closed(&close, vec![chain], vec![]);
        assert!(
            matches!(on_its_top, AttestCloseResponse::Attested { .. }),
            "{on_its_top:?}"
        );
        let (chain, close) = closed(2);
        let stale = attest_closed(&close, vec![chain.clone()], vec![]);
        assert!(
            matches!(stale, AttestCloseResponse::NoCloseFound),
            "{stale:?}"
        );
        let unwalked = attest_closed(&close, vec![], records_of(&chain));
        assert!(
            matches!(unwalked, AttestCloseResponse::NoCloseFound),
            "{unwalked:?}"
        );
    }

    /// An authority can report as valid a close after another agent's summary,
    /// or a summary naming another agent. The other agent's summary names its
    /// own author, so only the author check refuses it.
    #[test]
    fn a_notary_attests_only_the_closing_agents_own_summary() {
        let naming = SummaryStatePayload {
            agent_pubkey: agent(2),
            ..payload()
        };
        let (chain, close) = summarised_on(
            ledger_of(&agent(2)),
            naming.clone(),
            &approving(),
            "1",
            2,
            &closer(),
        );
        let held = vec![(
            close.as_hash().clone(),
            Record::new(close.clone(), RecordEntry::NA),
        )];
        let anothers = attest_closed(&close, vec![chain], held);
        assert!(
            matches!(anothers, AttestCloseResponse::NoCloseFound),
            "{anothers:?}"
        );
        let (chain, close) = summarised_on(
            ledger_of(&closer()),
            naming,
            &approving(),
            "1",
            2,
            &closer(),
        );
        let naming_another = attest_closed(&close, vec![holding(chain, &close)], vec![]);
        assert!(
            matches!(naming_another, AttestCloseResponse::NoCloseFound),
            "{naming_another:?}"
        );
    }

    /// An authority can report as valid a summary naming another DNA as its
    /// source, which this DNA's validators refuse.
    #[test]
    fn a_notary_attests_only_a_summary_closing_on_this_dna() {
        let attest = |source| {
            let naming = SummaryStatePayload {
                source_dna_hash: source,
                ..payload()
            };
            let (chain, close) = summarised_on(
                ledger_of(&closer()),
                naming,
                &approving(),
                "1",
                2,
                &closer(),
            );
            attest_closed(&close, vec![holding(chain, &close)], vec![])
        };
        let this_dna = attest(dna(9));
        assert!(
            matches!(this_dna, AttestCloseResponse::Attested { .. }),
            "{this_dna:?}"
        );
        let another_dna = attest(dna(8));
        assert!(
            matches!(another_dna, AttestCloseResponse::NoCloseFound),
            "{another_dna:?}"
        );
    }

    /// An authority can report as valid a summary committed while its
    /// definition was not in effect. The summary is at 3µs and its close at 4µs.
    #[test]
    fn a_notary_attests_only_a_summary_its_definition_was_in_effect_for() {
        for (start, end) in [(0, 2), (3, i64::MAX)] {
            let attest = attest_under(config(), definition(config(), start, end));
            assert!(
                matches!(attest, AttestCloseResponse::NoCloseFound),
                "in effect after {start} until {end}: {attest:?}"
            );
        }
        let lapsed_since = attest_under(config(), definition(config(), 2, 3));
        assert!(
            matches!(lapsed_since, AttestCloseResponse::Attested { .. }),
            "{lapsed_since:?}"
        );
    }

    /// An authority can report as valid a summary toward a target its own
    /// definition never approved, whatever the current definition approves.
    #[test]
    fn a_notary_attests_only_a_target_the_summarys_own_definition_approved() {
        let elsewhere = MigrationConfig {
            upgrade_targets: vec![dna(8)],
            ..config()
        };
        let attest = attest_under(config(), definition(elsewhere, 0, i64::MAX));
        assert!(
            matches!(attest, AttestCloseResponse::NoCloseFound),
            "{attest:?}"
        );
    }

    #[test]
    fn a_notary_attests_a_close_whose_target_a_later_definition_dropped() {
        for upgrade_targets in [vec![], vec![dna(8)]] {
            let moved_on = MigrationConfig {
                upgrade_targets,
                ..config()
            };
            let attest = attest_under(moved_on.clone(), approving());
            assert!(
                matches!(attest, AttestCloseResponse::Attested { .. }),
                "now approving {:?}: {attest:?}",
                moved_on.upgrade_targets
            );
        }
    }

    /// An authority can report as valid a summary under a definition that
    /// disabled closing, whoever the current definition lists.
    #[test]
    fn a_notary_attests_only_a_summary_whose_definition_enabled_closing() {
        let disabled = MigrationConfig {
            closing_notaries: vec![],
            closing_threshold: 0,
            ..config()
        };
        let attest = attest_under(config(), definition(disabled, 0, i64::MAX));
        assert!(
            matches!(attest, AttestCloseResponse::NoCloseFound),
            "{attest:?}"
        );
    }

    /// An authority can report as valid a definition the closing agent wrote,
    /// which passes every check the close validator makes of it.
    #[test]
    fn a_notary_attests_only_a_summary_whose_definition_the_progenitor_wrote() {
        let by_progenitor = attest_under(
            config(),
            definition_by(&progenitor(), config(), 0, i64::MAX),
        );
        assert!(
            matches!(by_progenitor, AttestCloseResponse::Attested { .. }),
            "{by_progenitor:?}"
        );
        let by_closer = attest_under(config(), definition_by(&closer(), config(), 0, i64::MAX));
        assert!(
            matches!(by_closer, AttestCloseResponse::NoCloseFound),
            "{by_closer:?}"
        );
    }

    #[test]
    fn a_notary_that_cannot_walk_the_closed_chain_does_not_attest_it() {
        let (chain, close) = summarised("1", 2, &closer());
        let attest = attest_closed(&close, vec![], records_of(&holding(chain, &close)));
        assert!(
            matches!(attest, AttestCloseResponse::UnableToVerify),
            "{attest:?}"
        );
    }

    #[test]
    fn a_notary_that_cannot_fetch_the_summary_does_not_attest_it() {
        let (chain, close) = summarised("1", 2, &closer());
        let attest = |records| attest_closed(&close, vec![ledger_of(&closer())], records);
        let held_close = keyed(Record::new(close.clone(), RecordEntry::NA));
        let fetched = attest(vec![held_close.clone(), keyed(chain.top().clone())]);
        assert!(
            matches!(fetched, AttestCloseResponse::Attested { .. }),
            "{fetched:?}"
        );
        let unfetched = attest(vec![held_close]);
        assert!(
            matches!(unfetched, AttestCloseResponse::UnableToVerify),
            "{unfetched:?}"
        );
    }

    #[test]
    fn a_notary_that_cannot_fetch_the_summarys_definition_does_not_attest_it() {
        let unheld = definition(config(), 1, i64::MAX);
        let (chain, close) =
            summarised_on(ledger_of(&closer()), payload(), &unheld, "1", 2, &closer());
        let attest = attest_closed(&close, vec![holding(chain, &close)], vec![]);
        assert!(
            matches!(attest, AttestCloseResponse::UnableToVerify),
            "{attest:?}"
        );
    }

    /// What notary `agent(1)` answers `closer()` asking about `summary` before
    /// committing it, on a host that serves `chains` and holds `records`.
    fn checked_before_committing(
        summary: &Record,
        chains: Vec<TestChain>,
        records: Vec<(ActionHash, Record)>,
    ) -> CloseCheckResponse {
        let payload = ClosingStateSummary::try_from(summary)
            .expect("a summary")
            .payload;
        let top = ChainHead {
            action_seq: summary.action().action_seq() - 1,
            hash: payload.chain_top.clone(),
        };
        let open = AgentActivityStatus {
            valid_activity: vec![(top.action_seq, top.hash.clone())],
            rejected_activity: vec![],
            status: ChainStatus::Valid(top),
            highest_observed: None,
            warrants: vec![],
        };
        set_hdk(notary_reading(open, |mock| {
            serve_chains(mock, chains, records);
        }));
        check_closing_summary(payload, || Some(config())).expect("the notary answers")
    }

    #[test]
    fn a_notary_approves_only_the_state_the_chain_stands_at() {
        let check = |closing| {
            let (chain, _) = summarised(closing, 2, &closer());
            checked_before_committing(&chain.top().clone(), vec![chain], vec![])
        };
        let honest = check("1");
        assert!(matches!(honest, CloseCheckResponse::Approved), "{honest:?}");
        let inflated = check("1000");
        assert!(
            matches!(inflated, CloseCheckResponse::StateMismatch),
            "{inflated:?}"
        );
        let (chain, _) = summarised("1", 2, &closer());
        let unread = checked_before_committing(chain.top(), vec![], records_of(&chain));
        assert!(
            matches!(unread, CloseCheckResponse::UnableToVerify),
            "{unread:?}"
        );
    }

    /// The baseline the warrant cases above differ from.
    #[test]
    fn an_unwarranted_agent_is_read_past_the_warrant_check() {
        let check = checked(vec![], vec![]);
        assert!(
            matches!(check, CloseCheckResponse::StateMismatch),
            "{check:?}"
        );
        let attest = attested(vec![], vec![]);
        assert!(
            matches!(attest, AttestCloseResponse::NoCloseFound),
            "{attest:?}"
        );
    }
}
