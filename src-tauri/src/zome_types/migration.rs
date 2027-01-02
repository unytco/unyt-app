//! The `v0_2` migration package a migrating install carries as `init_properties`.

use holochain::prelude::*;

use super::units::{CarryForwardUnits, UnitMap};

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct MigrationInitRequest {
    pub payload: SummaryStatePayload,
    pub notary_signatures: Vec<NotarySignature>,
    pub close_action: ActionHash,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct SummaryStatePayload {
    pub agent_pubkey: AgentPubKey,
    pub source_dna_hash: DnaHash,
    pub target_dna_hash: DnaHash,
    pub closing_state: SummaryState,
    pub chain_top: ActionHash,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct SummaryState {
    pub opening_balance: UnitMap,
    pub opening_carry_forward_units: CarryForwardUnits,
    pub closing_balance: UnitMap,
    pub closing_carry_forward_units: CarryForwardUnits,
    pub summary_tx: SummaryTx,
    pub agreement_carry_forward: Vec<AgreementCarryForward>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct SummaryTx {
    pub proposals: Vec<ActionHash>,
    pub commitments: Vec<ActionHash>,
    pub accepts: Vec<ActionHash>,
    pub receipts: Vec<ActionHash>,
    pub rejects: Vec<ActionHash>,
    pub reclaims: Vec<ActionHash>,
    pub spend_links: Vec<ActionHash>,
}

/// The DNA decodes `carryover` under a cap on object size and key bytes, against hash
/// collisions in its wasm. Its `init` decodes the package with that cap, so the app
/// decodes it as a plain value.
#[derive(Serialize, Deserialize, Debug)]
pub struct AgreementCarryForward {
    pub smart_agreement_hash: ActionHash,
    pub last_execution_action_hash: ActionHash,
    pub carryover: serde_json::Value,
    pub locked: Option<UnitMap>,
    pub credit_limit: Option<UnitMap>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct NotarySignature {
    pub notary: AgentPubKey,
    pub signature: Signature,
}
