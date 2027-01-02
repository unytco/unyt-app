use std::collections::BTreeMap;

use hdi::prelude::*;
use hdk::prelude::*;

use crate::types::UnitMap;

mod agent;
pub use agent::*;
mod agreements;
pub use agreements::*;
mod transaction;
pub use transaction::*;
mod progenitor_call;
pub use progenitor_call::*;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct UnytBridgingAgentInitiateInput {
    pub connect_bridge_agent: AgentPubKey,
    pub connect_bridge_dna: DnaHash,
    pub contract_address: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
pub struct NotificationLinks {
    pub proposal: Vec<Link>,
    pub commitment: Vec<Link>,
    pub accept: Vec<Link>,
    pub reject: Vec<Link>,
    pub requests_to_commit: Vec<Link>, // use with get_sorted_requests_to_commit
    pub requests_to_execute_agreements: Vec<Link>, // use with get_requests_to_execute_agreements
    pub incoming_collect_requests: Vec<Link>, // use with get_incoming_raves
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct State {
    pub status: WatchStatus,
    pub initial_amount: Option<UnitMap>,
    pub action_message: String,
    pub related_transaction: RelatedTransaction,
}
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub enum WatchStatus {
    OutstandingActionBy(Vec<AgentPubKeyB64>),
    ActiveAgreement,
    /// Transfer out to Unyt (Holochain agent) — display as "Transferring out"
    TransferringOut,
    /// Transfer out to blockchain — display as "Awaiting coupon"
    AwaitingCoupon,
    Completed,
    RAVEExecuted(Box<Transaction>),
    WarrantFound(Vec<Signed<Warrant>>),
}
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RelatedTransaction(Vec<Transaction>);

impl Default for RelatedTransaction {
    fn default() -> Self {
        Self::new()
    }
}

impl RelatedTransaction {
    pub fn new() -> Self {
        Self(vec![])
    }
    pub fn add(&mut self, transaction: Transaction) {
        self.0.push(transaction);
    }
    pub fn transactions(&self) -> &[Transaction] {
        &self.0
    }
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct Pagination {
    pub high_boundary: Option<u32>,
    pub per_page: u32,
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct History {
    pub items: Vec<Transaction>,
    pub low_boundary: u32,
    pub end_of_chain: bool,
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct Actionable {
    pub proposal_actionable: Vec<Transaction>,
    pub commitment_actionable: Vec<Transaction>,
    pub accept_actionable: Vec<Transaction>,
    pub reject_actionable: Vec<Transaction>,
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct Pending {
    // These are invoices that are created by you but not yet accepted by the counterparty
    // TransactionDirection: this will include only TransactionDirection::Outgoing
    pub invoice: Vec<Transaction>,
}

/// Network-wide snapshot returned by the `get_alliance_snapshot`
/// Captures every alliance metric the SPA dashboard computes
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct AllianceSnapshot {
    /// Per-agent slice. Key is `AgentPubKeyB64` (D1 table's primary key).
    pub agents: BTreeMap<AgentPubKeyB64, AgentSlice>,
    /// Per-unit total supply: sum of positive `Ledger.balance`
    /// entries across every agent. Keyed by `unit_index` (as a
    /// `String` because `UnitMap` stores its keys that way).
    pub unit_totals: UnitMap,
    /// Number of agents whose `is_warranted` is set.
    pub warrants_count: u32,
    /// Number of agents whose status resolved to `ChainStatus::Closed`.
    pub chains_closed_count: u32,
    /// Number of agents whose status resolved to
    /// `ChainStatus::Valid` or `Closed` (i.e. contribute to the "Total Actions"
    /// SUM).
    pub validated_agents_count: u32,
}

#[cfg(test)]
mod app_wire;
