use crate::types::{FeePayer, GlobalDefinitionExt, Ledger, Transaction, UnitDefinition, UnitMap};
mod nh;
pub use nh::*;
mod ph;
pub use ph::*;
mod cg;
pub use cg::*;
mod ah;
pub use ah::*;
mod eh;
pub use eh::*;
use hdk::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The fee is the same computation the ledger was built from, so a writer stamps
/// what was applied rather than pricing the transaction a second time.
#[derive(Debug, Clone)]
pub struct LedgerUpdateInput {
    pub amount: UnitMap,
    pub ledger: Ledger,
    pub unit_definitions: BTreeMap<String, UnitDefinition>,
    pub fee: UnitMap,
}

// todo: clean up the naming
#[allow(clippy::large_enum_variant)]
#[derive(Serialize, Deserialize, SerializedBytes, Debug, PartialEq, Clone)]
pub enum TxStateManager {
    InitialProposal(UnitMap),
    CounterProposal(UnitMap, ProposalHistory),
    Commitment(CH),
    Reject(NegHistory),
    Reclaim((ActionHash, NegHistory)),
    Accept(Box<CommitmentHistory>),
    AcceptReceipt(AcceptHistory),
    RAVEReceipt(ExecutionInstanceHistory),
    ParkedLink {
        amount: UnitMap,
        agreement: ActionHash,
    },
}

#[allow(clippy::large_enum_variant)]
#[derive(Serialize, Deserialize, SerializedBytes, Debug, PartialEq, Clone)]
pub enum CH {
    DirectCommitment(UnitMap),
    CommitmentToProposal(ProposalHistory),
}

impl CH {
    pub fn into_transactions(self) -> ExternResult<Vec<Transaction>> {
        match self {
            CH::DirectCommitment(_) => Ok(vec![]),
            CH::CommitmentToProposal(history) => history.into_transactions(),
        }
    }
}
impl TxStateManager {
    pub fn into_transactions(self) -> ExternResult<Vec<Transaction>> {
        match self {
            TxStateManager::InitialProposal(_) => Ok(vec![]),
            TxStateManager::CounterProposal(_, history) => history.into_transactions(),
            TxStateManager::Commitment(history) => history.into_transactions(),
            TxStateManager::Reject(history) => history.into_transactions(),
            TxStateManager::Reclaim(rp) => rp.1.into_transactions(),
            TxStateManager::Accept(history) => history.into_transactions(),
            TxStateManager::AcceptReceipt(history) => history.into_transactions(),
            TxStateManager::RAVEReceipt(history) => history.into_transactions(),
            TxStateManager::ParkedLink { .. } => Ok(vec![]),
        }
    }
    /// The coordinator's drop-off and the integrity trigger check share this: an
    /// action the coordinator never drops off for must never be rejected by the
    /// trigger, or an agent that owes fees is wedged on it.
    pub fn requires_fee_drop_off(&self) -> bool {
        // Exhaustive on purpose: a new variant must force an explicit spend or
        // non-spend decision rather than silently defaulting.
        match self {
            TxStateManager::InitialProposal(_)
            | TxStateManager::CounterProposal(_, _)
            | TxStateManager::Commitment(_)
            | TxStateManager::Accept(_)
            | TxStateManager::ParkedLink { .. } => true,
            TxStateManager::Reject(_)
            | TxStateManager::Reclaim(_)
            | TxStateManager::AcceptReceipt(_)
            | TxStateManager::RAVEReceipt(_) => false,
        }
    }
    pub fn is_negotiated_flow(&self) -> bool {
        matches!(
            self,
            TxStateManager::InitialProposal(_)
                | TxStateManager::CounterProposal(_, _)
                | TxStateManager::Commitment(_)
                | TxStateManager::Accept(_)
        )
    }
    pub fn get_amount_expected_to_transact(
        &self,
        agent_key: AgentPubKey,
        global_definition: &GlobalDefinitionExt,
        lane_definitions: &[ActionHash],
    ) -> ExternResult<UnitMap> {
        let mut amount = match self {
            TxStateManager::InitialProposal(amount) => amount.clone(),
            TxStateManager::CounterProposal(amount, _) => amount.clone(),
            TxStateManager::Commitment(history) => match history {
                CH::DirectCommitment(amount) => amount.clone(),
                CH::CommitmentToProposal(history) => {
                    let amount = history.current_proposal.amount().clone();

                    amount.invert_signs(global_definition, lane_definitions)?
                }
            },
            TxStateManager::Reject(history) => {
                if let Some(proposal) = history.reverting_proposal_for_reject() {
                    proposal.amount().clone()
                } else {
                    return Ok(UnitMap::new());
                }
            }
            TxStateManager::Reclaim((_, history)) => {
                let (_, amount, _, _, _, _) = history.possible_reclaim();
                amount.clone()
            }
            TxStateManager::Accept(history) => {
                let amount = history.commitment.amount().clone();

                amount.invert_signs(global_definition, lane_definitions)?
            }
            TxStateManager::AcceptReceipt(history) => history
                .accept
                .amount()
                .invert_signs(global_definition, lane_definitions)?,
            TxStateManager::RAVEReceipt(history) => {
                let (amount, _) = history.rave.data.get_amount(&agent_key.clone().into())?;

                // amount.invert_signs(global_definition, lane_definitions)?
                amount.clone()
            }
            TxStateManager::ParkedLink { amount, .. } => amount.clone(),
        };
        amount.normalize_precision(global_definition, lane_definitions)?;
        Ok(amount)
    }
    /// Every state but a parked spend against the fee collection agreement charges
    /// its author.
    fn fee_payer(
        &self,
        agent: AgentPubKeyB64,
        global_definition: &GlobalDefinitionExt,
    ) -> FeePayer {
        match self {
            TxStateManager::ParkedLink { agreement, .. } => {
                FeePayer::for_parked_spend(agent, agreement, global_definition)
            }
            _ => FeePayer::Spender(agent),
        }
    }
    pub fn update_ledger(
        &self,
        agent_key: AgentPubKey,
        old_ledger: &Ledger,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
    ) -> ExternResult<LedgerUpdateInput> {
        let amount = self.get_amount_expected_to_transact(
            agent_key.clone(),
            global_definition,
            lane_definitions,
        )?;
        let payer = self.fee_payer(agent_key.into(), global_definition);
        let result = match self {
            TxStateManager::InitialProposal(_) => old_ledger.update_ledger_for_proposal(
                &amount,
                lane_definitions,
                global_definition,
                &payer,
                None,
            ),
            TxStateManager::CounterProposal(_, history) => old_ledger.update_ledger_for_proposal(
                &amount,
                lane_definitions,
                global_definition,
                &payer,
                Some(history),
            ),
            TxStateManager::Commitment(history) => old_ledger.update_ledger_for_commitment(
                &amount,
                lane_definitions,
                global_definition,
                &payer,
                history.clone(),
            ),
            TxStateManager::ParkedLink { amount, .. } => old_ledger.update_ledger_for_commitment(
                // inverting since in the parked spend we use + amounts but will be defucting
                // and inverting will let us use the same logic for the commitment
                &amount.invert_signs(global_definition, lane_definitions)?,
                lane_definitions,
                global_definition,
                &payer,
                CH::DirectCommitment(amount.clone()),
            ),
            TxStateManager::Accept(history) => old_ledger.update_ledger_for_accept(
                &amount,
                lane_definitions,
                global_definition,
                &payer,
                history.clone(),
            ),
            TxStateManager::Reclaim(rp) => old_ledger.update_ledger_for_reclaim(
                &amount,
                lane_definitions,
                global_definition,
                &payer,
                rp,
            ),
            TxStateManager::AcceptReceipt(_) => old_ledger.update_ledger_for_receipt(
                &amount,
                lane_definitions,
                global_definition,
                self.clone(),
            ),
            TxStateManager::RAVEReceipt(_) => old_ledger.update_ledger_for_receipt(
                &amount,
                lane_definitions,
                global_definition,
                self.clone(),
            ),
            TxStateManager::Reject(pp) => old_ledger.update_ledger_for_reject(
                &amount,
                lane_definitions,
                global_definition,
                &payer,
                pp,
            ),
        };
        let (mut new_ledger, unit_definitions, fee) = result?;
        new_ledger.remove_zero_amounts();
        Ok(LedgerUpdateInput {
            amount,
            ledger: new_ledger,
            unit_definitions,
            fee,
        })
    }
}

#[cfg(test)]
mod requires_fee_drop_off_tests {
    use super::*;
    use crate::types::common::Payload;
    use crate::types::entries::{Proposal, ProposalWrapper};
    use crate::types::{Ledger, UnitMap};

    // `requires_fee_drop_off` inspects only the variant tag, so a minimal
    // proposal is enough to build the history-bearing non-spend variants.
    fn dummy_neg_history() -> NegHistory {
        let proposal = Proposal {
            proposed_amount: UnitMap::new(),
            counterparty: AgentPubKey::from_raw_36(vec![0; 36]),
            payload: Payload::default(),
            timestamp: Timestamp::from_micros(0),
            previous_proposal_hash: None,
            ledger: Ledger::empty(),
            fee: UnitMap::new(),
            global_definition: ActionHash::from_raw_36(vec![0; 36]),
            lane_definitions: vec![],
        };
        let wrapper = ProposalWrapper {
            id: ActionHash::from_raw_36(vec![0; 36]).into(),
            author: AgentPubKey::from_raw_36(vec![0; 36]).into(),
            timestamp: Timestamp::from_micros(0),
            data: proposal,
        };
        NegHistory::Proposal(Box::new(ProposalHistory {
            current_proposal: wrapper,
            previous_proposal: None,
        }))
    }

    #[test]
    fn spends_require_fee_drop_off() {
        assert!(TxStateManager::InitialProposal(UnitMap::new()).requires_fee_drop_off());
        assert!(
            TxStateManager::Commitment(CH::DirectCommitment(UnitMap::new()))
                .requires_fee_drop_off()
        );
        assert!(TxStateManager::ParkedLink {
            amount: UnitMap::new(),
            agreement: ActionHash::from_raw_36(vec![0; 36])
        }
        .requires_fee_drop_off());
    }

    #[test]
    fn only_a_parked_spend_against_the_fee_collection_agreement_pays_nobody() {
        use crate::types::entries::global::global_definition::fixture::{
            fee_collection_agreement, global_definition_ext,
        };

        let gd = global_definition_ext(vec![]);
        let spender: AgentPubKeyB64 = AgentPubKey::from_raw_32(vec![3; 32]).into();

        assert_eq!(
            TxStateManager::ParkedLink {
                amount: UnitMap::new(),
                agreement: fee_collection_agreement()
            }
            .fee_payer(spender.clone(), &gd),
            FeePayer::NoOne
        );
        assert_eq!(
            TxStateManager::ParkedLink {
                amount: UnitMap::new(),
                agreement: ActionHash::from_raw_36(vec![9; 36])
            }
            .fee_payer(spender.clone(), &gd),
            FeePayer::Spender(spender.clone())
        );
        assert_eq!(
            TxStateManager::Commitment(CH::DirectCommitment(UnitMap::new()))
                .fee_payer(spender.clone(), &gd),
            FeePayer::Spender(spender)
        );
    }

    #[test]
    fn non_spends_are_not_gated_by_the_fee_trigger() {
        assert!(!TxStateManager::Reject(dummy_neg_history()).requires_fee_drop_off());
        assert!(!TxStateManager::Reclaim((
            ActionHash::from_raw_36(vec![0; 36]),
            dummy_neg_history()
        ))
        .requires_fee_drop_off());
    }
}
