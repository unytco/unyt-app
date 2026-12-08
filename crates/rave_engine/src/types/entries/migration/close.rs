use crate::types::entries::migration::v0_2::SummaryStatePayload;
use hdi::prelude::*;

/// The last entry before closing a chain. It carries no signatures: notaries
/// attest only once the `CloseChain` that follows it is at the chain's head.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct ClosingStateSummary {
    /// The payload notaries attest after the close (agent, DNA hashes, close
    /// state, chain top).
    pub payload: SummaryStatePayload,
    /// The old DNA's GlobalDefinition whose `upgrade_targets` approve this
    /// close's target.
    pub global_definition: ActionHash,
}
