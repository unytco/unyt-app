use crate::state::{self, agent_state::AgentState};
use hdk::prelude::*;
use rave_engine::trace;
use transactor_integrity::prelude::*;

/// Get the validation receipts for an action hash
#[hdk_extern]
pub fn check_validation_receipts(
    action_hash: ActionHash,
) -> ExternResult<Vec<ValidationReceiptSet>> {
    let receipts = get_validation_receipts(GetValidationReceiptsInput::new(action_hash))?;
    // Derive the name from `ChainOpType`'s own Display rather than spelling it out: an
    // upstream rename must break the build, not silently match nothing.
    let agent_activity = ChainOpType::AgentActivity.to_string();
    let receipts_set: Vec<ValidationReceiptSet> = receipts
        .into_iter()
        .filter(|receipt_set| receipt_set.op_type == agent_activity)
        .collect();
    Ok(receipts_set)
}

#[hdk_extern]
pub fn get_status(hash: ActionHash) -> ExternResult<State> {
    let record = hdi::prelude::must_get_valid_record(hash.to_owned()).map_err(|e| {
        wasm_error!(WasmErrorInner::Guest(format!(
            "Unable to get a record for the hash: {e}"
        )))
    })?;

    trace!("Checking status of record {:?}", record);
    if let Ok(entry_types) = EntryTypes::try_from(record.clone()) {
        match entry_types {
            EntryTypes::RAVE(rave) => {
                trace!("Checking status of rave {:?}", rave);
                return state::status::get_status_of_rave(record.action_hash(), rave);
            }
            EntryTypes::SmartAgreement(smart_agreement) => {
                trace!("Checking status of smart agreement {:?}", smart_agreement);
                return state::status::get_status_of_smart_agreement(
                    record.action_hash(),
                    smart_agreement,
                    None,
                    None,
                );
            }
            EntryTypes::Proposal(proposal) => {
                let author = record.action().author().clone();
                trace!("Checking status of proposal {:?}", proposal);
                return state::status::get_status_of_proposal(
                    ProposalWrapper::try_from(&record.clone())?,
                    Box::new(move || AgentState::get(author)),
                    AgentState::get(proposal.counterparty)?,
                    RelatedTransaction::new(),
                );
            }
            EntryTypes::Commitment(commitment) => {
                trace!("Checking status of commitment {:?}", commitment);
                let author = record.action().author().clone();
                return state::status::get_status_of_commitment(
                    CommitmentWrapper::try_from(&record.clone())?,
                    Box::new(move || AgentState::get(author)),
                    AgentState::get(commitment.counterparty)?,
                    RelatedTransaction::new(),
                );
            }
            EntryTypes::Accept(accept) => {
                trace!("Checking status of accept");
                return state::status::get_status_of_accept(
                    AcceptWrapper::try_from(&record.clone())?,
                    Box::new(move || AgentState::get(accept.counterparty)),
                    RelatedTransaction::new(),
                );
            }
            EntryTypes::Receipt(r) => {
                trace!("Checking status of receipt");
                return Ok(State {
                    status: WatchStatus::Completed,
                    initial_amount: Some(r.amount()),
                    action_message: "no more actions required".to_string(),
                    related_transaction: RelatedTransaction::new(),
                });
            }
            // todo: add all the new entry types
            _ => {}
        }
    }

    // Check if its a parked link
    if let Some(parked_link) = ParkedLink::from_action(record.action())? {
        trace!("Checking status of parked link {:?}", parked_link);
        let mut state = state::status::get_status_of_smart_agreement(
            &parked_link.ea_id,
            SmartAgreement::must_get(&parked_link.ea_id.clone())?,
            Some(parked_link.id.clone()),
            parked_link.amount(),
        )?;
        // Transfer-out custom status: when agreement is active and payload has withdraw_to_address
        if state.status == WatchStatus::ActiveAgreement {
            let is_parked_spend = matches!(
                parked_link.parked_link_type,
                ParkedLinkType::ParkedSpendBalance(_) | ParkedLinkType::ParkedSpendCredit(_)
            );
            if is_parked_spend {
                let payload = parked_link.parked_link_type.payload();
                if let Some(addr) = payload.get("withdraw_to_address").and_then(|v| v.as_str()) {
                    // EVM-style: 0x + 40 hex chars → blockchain (awaiting coupon); else Unyt (transferring out)
                    let is_blockchain = addr.starts_with("0x")
                        && addr.len() == 42
                        && addr[2..].chars().all(|c| c.is_ascii_hexdigit());
                    state.status = if is_blockchain {
                        WatchStatus::AwaitingCoupon
                    } else {
                        WatchStatus::TransferringOut
                    };
                }
            }
        }
        return Ok(state);
    }

    Err(wasm_error!(WasmErrorInner::Guest(
        "Status for entry type is not supported".to_string()
    )))
}

#[hdk_extern]
pub fn get_transaction(hash: ActionHash) -> ExternResult<Transaction> {
    let record = hdi::prelude::must_get_valid_record(hash.to_owned()).map_err(|e| {
        wasm_error!(WasmErrorInner::Guest(format!(
            "Unable to get a record for the hash: {e}"
        )))
    })?;

    trace!("Fetching transaction for record {:?}", record);
    // Check if its an  recognized entry type
    Transaction::try_from(&record)
}
// #[deprecated(note = "Use get_transaction instead")]
// /// Get a transaction record from the hash
// #[hdk_extern]
// pub fn get_actionable_transaction(hash: ActionHash) -> ExternResult<Transaction> {
//     let record = hdi::prelude::must_get_valid_record(hash.to_owned()).map_err(|e| {
//         wasm_error!(WasmErrorInner::Guest(format!(
//             "Unable to get a record for the hash: {e}"
//         )))
//     })?;

//     trace!("Fetching transaction for record {:?}", record);
//     // Check if its an  recognized entry type
//     Transaction::try_from(
//         &record,
//         // TransactionStatus::Actionable,
//     )
//     .map_err(|_e| {
//         wasm_error!(WasmErrorInner::Guest(
//             "Transaction for entry type is not supported".to_string()
//         ))
//     })
// }

// #[deprecated(note = "Use get_transaction instead")]
// /// Get a transaction record from the hash
// #[hdk_extern]
// pub fn get_completed_transaction(hash: ActionHash) -> ExternResult<Transaction> {
//     let record = hdi::prelude::must_get_valid_record(hash.to_owned()).map_err(|e| {
//         wasm_error!(WasmErrorInner::Guest(format!(
//             "Unable to get a record for the hash: {e}"
//         )))
//     })?;

//     trace!("Fetching transaction for record {:?}", record);
//     // Check if its an  recognized entry type
//     Transaction::try_from(
//         &record,
//         // TransactionStatus::Completed,
//     )
//     .map_err(|_e| {
//         wasm_error!(WasmErrorInner::Guest(
//             "Transaction for entry type is not supported".to_string()
//         ))
//     })
// }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        agent, entry_record, fork_warrant, host_holding_actions, proven_fork, signed_action,
        transactor_zome_info,
    };
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use std::sync::{Arc, Mutex};

    fn stranger() -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![1; 36])
    }

    fn me() -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![2; 36])
    }

    fn global_definition() -> ActionHash {
        ActionHash::from_raw_36(vec![3; 36])
    }

    fn proposal(author: AgentPubKey, counterparty: AgentPubKey) -> Record {
        entry_record(
            &author,
            Proposal {
                proposed_amount: UnitMap::from(vec![(0, "5")]),
                counterparty,
                payload: Payload::None,
                timestamp: Timestamp::from_micros(0),
                previous_proposal_hash: None,
                ledger: Ledger::empty(),
                fee: UnitMap::new(),
                global_definition: global_definition(),
                lane_definitions: vec![],
            },
        )
    }

    fn commitment(
        author: AgentPubKey,
        counterparty: AgentPubKey,
        proposal: Option<&Record>,
    ) -> Record {
        entry_record(
            &author,
            Commitment {
                proposal: proposal.map(|proposal| proposal.action_address().clone()),
                committed_amount: UnitMap::from(vec![(0, "-5")]),
                fee: UnitMap::new(),
                counterparty,
                payload: Payload::None,
                ledger: Ledger::empty(),
                timestamp: Timestamp::from_micros(0),
                global_definition: global_definition(),
                lane_definitions: vec![],
            },
        )
    }

    fn accept(author: AgentPubKey, counterparty: AgentPubKey, commitment: &Record) -> Record {
        entry_record(
            &author,
            Accept {
                commitment: commitment.action_address().clone(),
                accepted_amount: UnitMap::from(vec![(0, "5")]),
                fee: UnitMap::new(),
                counterparty,
                payload: Payload::None,
                ledger: Ledger::empty(),
                timestamp: Timestamp::from_micros(0),
                global_definition: global_definition(),
                lane_definitions: vec![],
            },
        )
    }

    /// `record`'s status as `me` sees it with each agent's chain holding the
    /// records `chains` gives it, and whose chains were read to reach it.
    fn status_with_chains_read(
        record: Record,
        chains: Vec<(AgentPubKey, Vec<Record>)>,
    ) -> (WatchStatus, Vec<AgentPubKey>) {
        status_with_warrants(record, chains, vec![], vec![])
    }

    /// As [`status_with_chains_read`], with every chain served with `warrants`
    /// and the node holding `actions`.
    fn status_with_warrants(
        record: Record,
        chains: Vec<(AgentPubKey, Vec<Record>)>,
        warrants: Vec<SignedWarrant>,
        actions: Vec<SignedActionHashed>,
    ) -> (WatchStatus, Vec<AgentPubKey>) {
        let mut mock = MockHdkT::new();
        host_holding_actions(&mut mock, actions);
        let records: Vec<Record> = chains
            .iter()
            .flat_map(|(_, held)| held.clone())
            .chain([record.clone()])
            .collect();
        let find = move |hash: &AnyDhtHash| {
            records
                .iter()
                .find(|record| AnyDhtHash::from(record.action_address().clone()) == *hash)
                .cloned()
        };
        let found = find.clone();
        mock.expect_must_get_valid_record()
            .returning(move |input| Ok(found(&input.0.into()).expect("a record the test holds")));
        mock.expect_zome_info()
            .returning(|_| Ok(transactor_zome_info()));
        mock.expect_agent_info().returning(|_| {
            Ok(AgentInfo::new(
                me(),
                (global_definition(), 3, Timestamp::from_micros(0)),
            ))
        });
        let chains_read = Arc::new(Mutex::new(Vec::new()));
        let reads = chains_read.clone();
        mock.expect_get_agent_activity().returning(move |input| {
            reads.lock().unwrap().push(input.agent_pubkey.clone());
            let entries =
                input.chain_query_filter.action_type != Some(vec![ActionType::CreateLink]);
            Ok(AgentActivityStatus {
                valid_activity: chains
                    .iter()
                    .filter(|(agent, _)| entries && *agent == input.agent_pubkey)
                    .flat_map(|(_, held)| held)
                    .map(|record| {
                        (
                            record.action().action_seq(),
                            record.action_address().clone(),
                        )
                    })
                    .collect(),
                rejected_activity: vec![],
                status: ChainStatus::Empty,
                highest_observed: None,
                warrants: warrants.clone(),
            })
        });
        mock.expect_get().returning(move |inputs| {
            Ok(inputs
                .iter()
                .map(|input| find(&input.any_dht_hash))
                .collect())
        });
        set_hdk(mock);

        let state = get_status(record.action_address().clone()).expect("the record has a status");
        let chains_read = chains_read.lock().unwrap().clone();
        (state.status, chains_read)
    }

    #[test]
    fn an_unanswered_incoming_proposal_never_reads_its_authors_chain() {
        let (status, chains_read) = status_with_chains_read(proposal(stranger(), me()), vec![]);

        assert_eq!(status, WatchStatus::OutstandingActionBy(vec![me().into()]));
        assert!(chains_read.contains(&me()), "{chains_read:?}");
        assert!(!chains_read.contains(&stranger()), "{chains_read:?}");
    }

    #[test]
    fn an_unanswered_incoming_commitment_never_reads_its_authors_chain() {
        let (status, chains_read) =
            status_with_chains_read(commitment(stranger(), me(), None), vec![]);

        assert_eq!(status, WatchStatus::OutstandingActionBy(vec![me().into()]));
        assert!(chains_read.contains(&me()), "{chains_read:?}");
        assert!(!chains_read.contains(&stranger()), "{chains_read:?}");
    }

    #[test]
    fn an_accept_crediting_its_author_reads_no_chain() {
        let committed = commitment(stranger(), me(), None);
        let (status, chains_read) =
            status_with_chains_read(accept(me(), stranger(), &committed), vec![]);

        assert_eq!(status, WatchStatus::Completed);
        assert_eq!(chains_read, Vec::<AgentPubKey>::new());
    }

    #[test]
    fn a_proposal_answered_through_to_an_accept_reads_its_authors_chain_and_completes() {
        let proposed = proposal(stranger(), me());
        let committed = commitment(me(), stranger(), Some(&proposed));
        let accepted = accept(stranger(), me(), &committed);

        let (status, chains_read) = status_with_chains_read(
            proposed,
            vec![(me(), vec![committed]), (stranger(), vec![accepted])],
        );

        assert_eq!(status, WatchStatus::Completed);
        assert!(chains_read.contains(&stranger()), "{chains_read:?}");
    }

    #[test]
    fn a_forged_warrant_leaves_a_proposal_outstanding_and_a_proven_fork_is_found() {
        let mallory = agent(4);
        let mallorys = [
            signed_action(&stranger(), &mallory, Some(3), 5),
            signed_action(&stranger(), &mallory, Some(3), 6),
        ];
        let forged = fork_warrant(&stranger(), &mallorys);
        let (proof, pair) = proven_fork(&stranger());
        let held = [mallorys, pair].concat();
        let status_holding = |warrants: Vec<SignedWarrant>| {
            status_with_warrants(proposal(me(), stranger()), vec![], warrants, held.clone()).0
        };

        assert_eq!(
            status_holding(vec![forged.clone()]),
            WatchStatus::OutstandingActionBy(vec![stranger().into()])
        );
        assert_eq!(
            status_holding(vec![forged, proof.clone()]),
            WatchStatus::WarrantFound(vec![proof])
        );
    }
}
