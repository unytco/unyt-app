use crate::types::{entries::RAVEWrapper, AgreementRequiredAction, Transaction, RAVE};
use hdk::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, SerializedBytes, Debug, PartialEq, Clone)]
pub struct ExecutionInstanceHistory {
    pub rave: RAVEWrapper,
}

impl ExecutionInstanceHistory {
    pub fn into_transactions(self) -> ExternResult<Vec<Transaction>> {
        let mut transactions = vec![];
        let transaction =
            Transaction::try_from((self.rave.clone(), AgreementRequiredAction::None))?;
        transactions.push(transaction);
        Ok(transactions)
    }
    pub fn get_history(action_hash: &ActionHash) -> ExternResult<Self> {
        let (rave, record) = RAVE::must_get(action_hash)?;
        let rave = RAVEWrapper {
            id: record.action_address().clone(),
            author: record.action().author().clone(),
            timestamp: record.action().timestamp(),
            data: rave,
        };
        Ok(Self { rave })
    }
}
