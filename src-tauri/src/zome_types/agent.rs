use holochain::prelude::{ActionHash, AgentPubKey, ChainStatus, GetStrategy, SignedWarrant};
use serde::{Deserialize, Serialize};

use super::UnitMap;

#[derive(Serialize, Deserialize, Debug)]
pub struct AgentSlice {
    pub action_seq: Option<u32>,
    pub is_warranted: bool,
    pub is_chain_closed: bool,
    pub balance: UnitMap,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct GetAgentSummaryInput {
    pub agent: AgentPubKey,
    #[serde(default)]
    pub get_strategy: Option<GetStrategy>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct ChainStanding {
    pub status: ChainStatus,
    pub warrants: Vec<SignedWarrant>,
    pub rejected: Vec<(u32, ActionHash)>,
}
