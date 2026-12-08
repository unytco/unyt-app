use super::{CommitmentHistory, ProposalHistory};
use crate::types::{entries::ProposalWrapper, Transaction, UnitMap};
use crate::utils::is_deferrable_host_error;
use hdk::prelude::*;
use serde::{Deserialize, Serialize};

/// Negotiation History
#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq, Eq)]
pub enum NegHistory {
    Proposal(Box<ProposalHistory>),
    Commitment(Box<CommitmentHistory>),
}
impl NegHistory {
    pub fn into_transactions(self) -> ExternResult<Vec<Transaction>> {
        match self {
            NegHistory::Proposal(ph) => ph.into_transactions(),
            NegHistory::Commitment(ch) => ch.into_transactions(),
        }
    }
    pub fn amount(&self) -> UnitMap {
        match self {
            NegHistory::Proposal(ph) => ph.current_proposal.amount().clone(),
            NegHistory::Commitment(ch) => ch.commitment.amount().clone(),
        }
    }
    pub fn counterparty(&self) -> AgentPubKey {
        match self {
            NegHistory::Proposal(ph) => ph.current_proposal.author.clone().into(),
            NegHistory::Commitment(ch) => ch.commitment.author.clone().into(),
        }
    }
    pub fn global_definition(&self) -> ActionHash {
        match self {
            NegHistory::Proposal(ph) => ph.current_proposal.data.global_definition.clone(),
            NegHistory::Commitment(ch) => ch.commitment.data.global_definition.clone(),
        }
    }
    pub fn lane_definitions(&self) -> Vec<ActionHash> {
        match self {
            NegHistory::Proposal(ph) => ph.current_proposal.data.lane_definitions.clone(),
            NegHistory::Commitment(ch) => ch.commitment.data.lane_definitions.clone(),
        }
    }

    pub fn my_previous_proposal(&self, author: &AgentPubKey) -> Option<ProposalWrapper> {
        match self {
            NegHistory::Proposal(ph) => {
                if ph.current_proposal.author == author.clone().into() {
                    Some(ph.current_proposal.clone())
                } else {
                    ph.previous_proposal.clone()
                }
            }
            NegHistory::Commitment(ch) => {
                if let Some(proposal) = &ch.proposal {
                    if proposal.author == author.clone().into() {
                        Some(proposal.clone())
                    } else {
                        ch.previous_proposal.clone()
                    }
                } else {
                    None
                }
            }
        }
    }
    pub fn reverting_proposal_for_reject(&self) -> Option<ProposalWrapper> {
        match self {
            NegHistory::Proposal(ph) => {
                // if your rejecting the current proposal you can
                // you will be reverting the previous proposal
                ph.previous_proposal.clone()
            }
            NegHistory::Commitment(ch) => {
                // when you rejecting the commit
                // you can revert your proposal
                ch.proposal.clone()
            }
        }
    }
    pub fn possible_reclaim(
        &self,
    ) -> (
        Option<ActionHash>,
        UnitMap,
        AgentPubKey,
        AgentPubKey,
        ActionHash,
        Vec<ActionHash>,
    ) {
        match self {
            NegHistory::Proposal(ph) => (
                Some(ph.current_proposal.id.clone().into()),
                ph.current_proposal.amount().clone(),
                ph.current_proposal.author.clone().into(),
                ph.current_proposal.data.counterparty.clone(),
                ph.current_proposal.data.global_definition.clone(),
                ph.current_proposal.data.lane_definitions.clone(),
            ),
            // when reclaming you can either reclaim the commitment amount or the proposal before it
            NegHistory::Commitment(ch) => (
                None,
                ch.commitment.amount().clone(),
                ch.commitment.author.clone().into(),
                ch.commitment.data.counterparty.clone(),
                ch.commitment.data.global_definition.clone(),
                ch.commitment.data.lane_definitions.clone(),
            ),
        }
    }
    pub fn get_history(hash: &ActionHash) -> ExternResult<Self> {
        // A fetch that could not complete propagates verbatim, never
        // collapsed into "not a proposal or commitment".
        match ProposalHistory::get_history_from_proposal(hash) {
            Ok(history) => return Ok(NegHistory::Proposal(Box::new(history))),
            Err(e) if is_deferrable_host_error(&e) => return Err(e),
            Err(_) => {}
        }
        match Self::get_history_from_commitment(hash) {
            Ok(history) => return Ok(history),
            Err(e) if is_deferrable_host_error(&e) => return Err(e),
            Err(_) => {}
        }
        Err(wasm_error!(
            "History can only be retrieved from a proposal or commitment: {}",
            hash
        ))
    }
    pub fn get_history_from_proposal(previous_proposal_hash: &ActionHash) -> ExternResult<Self> {
        Ok(Self::Proposal(Box::new(
            ProposalHistory::get_history_from_proposal(previous_proposal_hash)?,
        )))
    }
    pub fn get_history_from_commitment(commitment_hash: &ActionHash) -> ExternResult<Self> {
        let history = CommitmentHistory::get_history_from_commitment(commitment_hash)?;
        Ok(Self::Commitment(history))
    }
}

#[cfg(test)]
mod get_history_tests {
    //! Phase 1 regression: when the first path's `must_get_*` short-circuits
    //! (unresolved dependencies), `NegHistory::get_history` MUST propagate
    //! the `HostShortCircuit` verbatim instead of falling through to the
    //! second path or collapsing it into a "not a proposal/commitment"
    //! Guest error. The previous (`if let Ok(...)` over both paths) shape
    //! silently swallowed unresolved-dependency errors.

    use super::*;
    use crate::test_errors::{guest_error, host_error, host_short_circuit};
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;

    #[test]
    fn host_short_circuit_on_first_path_propagates() {
        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record()
            .returning(|_| Err(host_short_circuit()));
        set_hdk(mock);

        let hash = ActionHash::from_raw_36(vec![3; 36]);
        match NegHistory::get_history(&hash) {
            Err(e) => assert!(
                matches!(e.error, WasmErrorInner::HostShortCircuit(_)),
                "expected the short circuit verbatim, got {:?}",
                e
            ),
            other => panic!("expected Err(HostShortCircuit), got {:?}", other),
        }
    }

    #[test]
    fn host_error_on_first_path_propagates() {
        // Falling through would rewrite it as "not a proposal or commitment".
        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record()
            .returning(|_| Err(host_error()));
        set_hdk(mock);

        let hash = ActionHash::from_raw_36(vec![5; 36]);
        match NegHistory::get_history(&hash) {
            Err(e) => assert!(
                matches!(e.error, WasmErrorInner::Host(_)),
                "expected the host error verbatim, got {:?}",
                e
            ),
            other => panic!("expected Err(Host), got {:?}", other),
        }
    }

    #[test]
    fn guest_error_on_both_paths_returns_terminal_guest_error() {
        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record()
            .returning(|_| Err(guest_error("boom")));
        set_hdk(mock);

        let hash = ActionHash::from_raw_36(vec![4; 36]);
        match NegHistory::get_history(&hash) {
            Err(e) => {
                assert!(
                    !is_deferrable_host_error(&e),
                    "expected non-host error, got {:?}",
                    e
                );
                assert!(
                    e.to_string().contains("History can only be retrieved"),
                    "expected terminal guest error, got {:?}",
                    e
                );
            }
            other => panic!("expected Err, got {:?}", other),
        }
    }
}
