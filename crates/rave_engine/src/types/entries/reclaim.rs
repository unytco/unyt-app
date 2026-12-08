use crate::types::{common::Payload, Ledger};
use hdk::prelude::*;

#[hdk_entry_helper]
#[derive(Clone, PartialEq, Eq)]
pub struct Reclaim {
    pub rejection: ActionHash, // The Reject entry that triggered this reclaim
    pub payload: Payload,      // Optional note
    pub timestamp: Timestamp,
    // Balance tracking for reclaiming committed balance using extended Ledger
    pub ledger: Ledger, // Complete ledger state after reclaim (includes proposed_balance)
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct ReclaimInput {
    pub rejection: ActionHashB64,
    pub note: Option<String>,
}
