use crate::types::{common::Payload, Ledger, LinkTypes, TxTrait, UnitMap};
use hdk::prelude::*;

#[hdk_entry_helper]
#[derive(Clone, PartialEq, Eq)]
pub struct Receipt {
    pub source: PaymentSource,
    pub receipt_amount: UnitMap, // The amount being receipted (both deductible and incoming)
    pub counterparty: Vec<AgentPubKey>,
    pub payload: Payload, // Optional note
    // Balance tracking using extended Ledger
    pub ledger: Ledger, // Complete ledger state at receipt
    pub timestamp: Timestamp,
}
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub enum PaymentSource {
    Accept(ActionHashB64),
    ExecutionInstance(ActionHashB64),
}

impl PaymentSource {
    pub fn hash(&self) -> ActionHash {
        match self {
            Self::Accept(h) => h.clone().into(),
            Self::ExecutionInstance(h) => h.clone().into(),
        }
    }
}
impl TxTrait for Receipt {
    /// Create the tag
    fn link_tag() -> LinkTag {
        /// A easy way to create the accept info tag
        const TAG: &[u8; 3] = b"n/r";
        LinkTag::new(*TAG)
    }
    #[allow(unused_variables)]
    fn link_type() -> LinkTypes {
        unimplemented!()
    }
    #[allow(unused_variables)]
    fn counterparty(&self) -> ExternResult<AgentPubKey> {
        unimplemented!()
    }
    fn amount(&self) -> ExternResult<UnitMap> {
        Ok(self.receipt_amount.clone())
    }
}

crate::tx_wrapper!(ReceiptWrapper, Receipt, receipt_amount);

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct ReceiptInput {
    pub hash: ActionHashB64,
    pub note: Option<String>,
}

impl Receipt {
    pub fn amount(&self) -> UnitMap {
        self.receipt_amount.clone()
    }
}
