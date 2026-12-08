use crate::helper_fn::{ChainSource, ChainWalk};
use crate::types::entries::migration::v0_2::{NotarySignature, SummaryStatePayload};
use crate::types::entries::DeclaredEntryType;
use hdi::prelude::*;

/// The opening state of a migrated chain: the predecessor's closed state and
/// the notaries' attestation that it closed.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct OpeningStateSummary {
    /// The closed payload (agent, source + target DNA, close state, chain top).
    /// `payload.agent_pubkey` is checked against the author, binding the close
    /// to the opening agent.
    pub payload: SummaryStatePayload,
    /// The predecessor chain's `CloseChain` action. The notaries signed it
    /// together with `payload`, so a set of signatures proves this close.
    pub close_action: ActionHash,
    /// Signatures over `CloseAttestation { payload, close_action }`. The
    /// validator looks up the `opening_predecessors` entry for the payload's
    /// `source_dna_hash` and requires at least that entry's threshold of them,
    /// each from a distinct listed notary.
    pub notary_signatures: Vec<NotarySignature>,
    /// Reference to the new DNA's GlobalDefinition whose `opening_predecessors`
    /// (keyed by `source_dna_hash`) the signatures are verified against.
    pub global_definition: ActionHash,
}

impl OpeningStateSummary {
    /// The opening summary on `walk`'s chain. A chain holds it among its first
    /// actions, so this walks to the start.
    pub fn on_chain<S: ChainSource>(walk: &mut ChainWalk<S>) -> ExternResult<Option<Self>> {
        let mut at = 0;
        while let Some(action) = walk.action(at)? {
            if Self::is_declared_by(action.action()) {
                return Self::try_from(&walk.record(at)?).map(Some);
            }
            at += 1;
        }
        Ok(None)
    }
}
