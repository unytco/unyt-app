use hdi::prelude::*;
use hdk::prelude::*;

use crate::types::UnitMap;

/// Input for `get_actionable_transactions_for_agent`: the caller supplies the target `agent`
/// instead of defaulting to `agent_info()`. `links` mirrors the `get_actionable_transactions`
/// payload — pass an empty vec to have the extern walk all four link types itself.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GetActionableForAgentInput {
    pub agent: AgentPubKey,
    #[serde(default)]
    pub links: Vec<Link>,
}

impl Default for GetActionableForAgentInput {
    fn default() -> Self {
        // ZomeFnInput<T> constrains T: Default, but AgentPubKey has no Default. This placeholder
        // pubkey is only hit when the gateway deserialises a null payload; real calls supply `agent`.
        let mut buf = vec![0x84u8, 0x20, 0x24];
        buf.extend(std::iter::repeat_n(0xFFu8, 36));
        Self {
            agent: AgentPubKey::try_from_raw_39(buf)
                .expect("placeholder AgentPubKey for ZomeFnInput default"),
            links: Vec::new(),
        }
    }
}

/// Per-agent slice returned inside `AllianceSnapshot`. `action_seq` is `Some` only for a
/// `ChainStatus::Valid` or `Closed` chain; `balance` is the `Ledger.balance` snapshot at call time.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AgentSlice {
    pub action_seq: Option<u32>,
    /// A warrant proves the agent forked its chain.
    pub is_warranted: bool,
    pub is_chain_closed: bool,
    pub balance: UnitMap,
}

/// Slim single-agent projection for `/agents/[id]` header reads (N3).
pub type AgentSummary = AgentSlice;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GetAgentSummaryInput {
    pub agent: AgentPubKey,
    #[serde(default)]
    pub get_strategy: Option<GetStrategy>,
}

impl Default for GetAgentSummaryInput {
    fn default() -> Self {
        let mut buf = vec![0x84u8, 0x20, 0x24];
        buf.extend(std::iter::repeat_n(0xFFu8, 36));
        Self {
            agent: AgentPubKey::try_from_raw_39(buf)
                .expect("placeholder AgentPubKey for ZomeFnInput default"),
            get_strategy: None,
        }
    }
}

/// What the first authority to answer serves for an agent's chain.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ChainStanding {
    pub status: ChainStatus,
    pub warrants: Vec<SignedWarrant>,
    pub rejected: Vec<(u32, ActionHash)>,
}
