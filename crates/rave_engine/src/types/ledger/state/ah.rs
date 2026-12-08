use crate::types::{
    entries::{AcceptWrapper, CommitmentWrapper, ProposalWrapper},
    Transaction,
};
use hdk::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq, Eq)]
pub struct AcceptHistory {
    pub accept: AcceptWrapper,
    pub commitment: CommitmentWrapper, // Always required since Accept always requires a commitment
    pub proposal: Option<ProposalWrapper>,
}

/// Get AcceptHistory from a accept hash
/// This is separate from NegHistory since Accept cannot be rejected or reclaimed
impl AcceptHistory {
    pub fn into_transactions(self) -> ExternResult<Vec<Transaction>> {
        let mut transactions = vec![];
        let transaction = Transaction::try_from(self.accept.clone())?;
        transactions.push(transaction);
        let transaction = Transaction::try_from(self.commitment.clone())?;
        transactions.push(transaction);
        if let Some(proposal) = self.proposal {
            let transaction = Transaction::try_from(proposal)?;
            transactions.push(transaction);
        }
        Ok(transactions)
    }
    pub fn get_history(action_hash: &ActionHash) -> ExternResult<Self> {
        // Get the accept
        let accept = AcceptWrapper::must_get(action_hash)?;
        // Build the history
        // Accept always has a commitment (required field)
        let commitment = CommitmentWrapper::must_get(&accept.data.commitment)?;

        let proposal = if let Some(proposal_hash) = &commitment.data.proposal {
            Some(ProposalWrapper::must_get(proposal_hash)?)
        } else {
            None
        };

        Ok(Self {
            accept: accept.clone(),
            commitment,
            proposal,
        })
    }
}
