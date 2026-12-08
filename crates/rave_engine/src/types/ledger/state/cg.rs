use super::ProposalHistory;
use crate::types::{
    entries::{CommitmentWrapper, ProposalWrapper},
    Proposal, Transaction,
};
use hdk::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq, Eq)]
pub struct CommitmentHistory {
    pub commitment: CommitmentWrapper,
    pub proposal: Option<ProposalWrapper>,
    pub previous_proposal: Option<ProposalWrapper>,
}
impl CommitmentHistory {
    pub fn into_transactions(self) -> ExternResult<Vec<Transaction>> {
        let mut transactions = vec![];
        let transaction = Transaction::try_from(self.commitment.clone())?;
        transactions.push(transaction);
        if let Some(proposal_hash) = &self.commitment.data.proposal {
            let full_chain = ProposalHistory::get_full_chain_from_proposal(proposal_hash)?;
            transactions.extend(ProposalHistory::full_chain_into_transactions(full_chain)?);
        }
        Ok(transactions)
    }
    pub fn get_history_from_commitment(commitment_hash: &ActionHash) -> ExternResult<Box<Self>> {
        let commitment = CommitmentWrapper::must_get(commitment_hash)?;
        let proposal = if let Some(p) = &commitment.data.proposal {
            Some(ProposalWrapper::must_get(p)?)
        } else {
            None
        };
        let previous_proposal = if let Some(ProposalWrapper {
            data:
                Proposal {
                    previous_proposal_hash: Some(pph),
                    ..
                },
            ..
        }) = &proposal.clone()
        {
            Some(ProposalWrapper::must_get(pph)?)
        } else {
            None
        };
        Ok(Box::new(Self {
            commitment,
            proposal,
            previous_proposal,
        }))
    }
}
