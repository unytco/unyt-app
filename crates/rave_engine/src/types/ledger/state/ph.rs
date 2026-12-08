use crate::types::{entries::ProposalWrapper, Transaction};
use crate::utils::is_deferrable_host_error;
use hdk::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq, Eq)]
pub struct ProposalHistory {
    // this is the proposal that is been countered
    pub current_proposal: ProposalWrapper,
    // this is the possible proposal that is been countered by the previous proposal
    pub previous_proposal: Option<ProposalWrapper>,
}

impl ProposalHistory {
    pub fn into_transactions(self) -> ExternResult<Vec<Transaction>> {
        let full_chain =
            Self::get_full_chain_from_proposal(&self.current_proposal.id.clone().into())?;
        Self::full_chain_into_transactions(full_chain)
    }
    pub fn get_history_from_proposal(previous_proposal_hash: &ActionHash) -> ExternResult<Self> {
        let current_proposal = ProposalWrapper::must_get(previous_proposal_hash)?;
        // A fetch that could not complete must not read as "there is no
        // previous proposal": the ledger would then be computed from a shorter
        // history than a synced node sees, and the two would disagree.
        let previous_proposal = match current_proposal.data.previous_proposal_hash.clone() {
            None => None,
            Some(hash) => match ProposalWrapper::must_get(&hash) {
                Ok(proposal) => Some(proposal),
                Err(e) if is_deferrable_host_error(&e) => return Err(e),
                Err(_) => None,
            },
        };
        Ok(Self {
            current_proposal,
            previous_proposal,
        })
    }

    /// Walk the entire `previous_proposal_hash` chain starting from `start_hash`
    /// and return every proposal in order (newest first).
    pub fn get_full_chain_from_proposal(
        start_hash: &ActionHash,
    ) -> ExternResult<Vec<ProposalWrapper>> {
        let mut chain = vec![];
        let mut current = ProposalWrapper::must_get(start_hash)?;
        chain.push(current.clone());
        while let Some(prev_hash) = current.data.previous_proposal_hash.clone() {
            match ProposalWrapper::must_get(&prev_hash) {
                Ok(prev) => {
                    chain.push(prev.clone());
                    current = prev;
                }
                // Same reason: a truncated chain is this node's alone.
                Err(e) if is_deferrable_host_error(&e) => return Err(e),
                Err(_) => break,
            }
        }
        Ok(chain)
    }

    /// Convert a full proposal chain (from `get_full_chain_from_proposal`) into
    /// a flat list of `Transaction`s, preserving insertion order.
    pub fn full_chain_into_transactions(
        chain: Vec<ProposalWrapper>,
    ) -> ExternResult<Vec<Transaction>> {
        chain
            .into_iter()
            .map(Transaction::try_from)
            .collect::<ExternResult<Vec<_>>>()
    }
}

#[cfg(test)]
mod tests {
    //! A proposal chain walk must not read a fetch it could not complete as
    //! "the chain ends here": a ledger recomputed from the shorter chain is
    //! this node's alone, and the nodes that hold the record would disagree.

    use super::*;
    use crate::test_errors::{guest_error, host_error};
    use crate::types::common::Payload;
    use crate::types::entries::Proposal;
    use crate::types::{Ledger, UnitMap};
    use ::hdi::prelude::{ActionHeader, CreateData, TypedAction};
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;

    fn hash(byte: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![byte; 36])
    }

    fn proposal_record(previous: Option<ActionHash>) -> Record {
        let proposal = Proposal {
            proposed_amount: UnitMap::new(),
            counterparty: AgentPubKey::from_raw_36(vec![7; 36]),
            payload: Payload::default(),
            timestamp: Timestamp::from_micros(1),
            previous_proposal_hash: previous,
            ledger: Ledger::empty(),
            fee: UnitMap::new(),
            global_definition: hash(9),
            lane_definitions: Vec::new(),
        };
        let action: Action = TypedAction {
            header: ActionHeader {
                author: AgentPubKey::from_raw_36(vec![8; 36]),
                timestamp: Timestamp::from_micros(1),
                action_seq: 1,
                prev_action: Some(hash(0)),
            },
            data: CreateData {
                entry_type: EntryType::App(AppEntryDef {
                    entry_index: 0.into(),
                    zome_index: 0.into(),
                    visibility: EntryVisibility::Public,
                }),
                entry_hash: EntryHash::from_raw_36(vec![6; 36]),
            },
        }
        .into();
        Record::new(
            SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
            RecordEntry::Present(Entry::try_from(proposal).expect("serialize the Proposal")),
        )
    }

    /// The head resolves and names a predecessor whose fetch fails with `error`.
    fn set_chain_with_unfetchable_predecessor(error: fn() -> WasmError) {
        let record = proposal_record(Some(hash(2)));
        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record().returning(move |input| {
            if input.0 == hash(1) {
                Ok(record.clone())
            } else {
                Err(error())
            }
        });
        set_hdk(mock);
    }

    #[test]
    fn a_predecessor_fetch_that_could_not_complete_propagates() {
        set_chain_with_unfetchable_predecessor(host_error);
        match ProposalHistory::get_history_from_proposal(&hash(1)) {
            Err(e) => assert!(matches!(e.error, WasmErrorInner::Host(_)), "got {e:?}"),
            other => panic!("expected Err(Host), got {other:?}"),
        }
    }

    #[test]
    fn a_predecessor_that_will_not_resolve_reads_as_no_predecessor() {
        set_chain_with_unfetchable_predecessor(|| guest_error("gone"));
        let history = ProposalHistory::get_history_from_proposal(&hash(1))
            .expect("a deterministic miss is tolerated, as it always has been");
        assert!(history.previous_proposal.is_none());
    }

    #[test]
    fn a_chain_walk_fetch_that_could_not_complete_propagates() {
        set_chain_with_unfetchable_predecessor(host_error);
        match ProposalHistory::get_full_chain_from_proposal(&hash(1)) {
            Err(e) => assert!(matches!(e.error, WasmErrorInner::Host(_)), "got {e:?}"),
            other => panic!("expected Err(Host), got {other:?}"),
        }
    }

    #[test]
    fn a_chain_walk_stops_at_a_predecessor_that_will_not_resolve() {
        set_chain_with_unfetchable_predecessor(|| guest_error("gone"));
        let chain =
            ProposalHistory::get_full_chain_from_proposal(&hash(1)).expect("the head resolves");
        assert_eq!(chain.len(), 1);
    }
}
