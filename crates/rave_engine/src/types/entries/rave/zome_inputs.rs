use crate::types::UnitMap;
use hdi::prelude::*;
use hdk::prelude::GetStrategy;
use serde_json::Value;

/// Input for creating a parked spend
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub struct CreateParkedSpendInput {
    pub ea_id: ActionHash,
    pub executor: Option<AgentPubKey>, // need to provide if executor rule is set to Any
    pub ct_role_id: Option<String>,
    pub amount: UnitMap,
    pub spender_payload: Value,
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>,
}

/// Input for executing a RAVE
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub struct RAVEExecuteInputs {
    pub executor_inputs: Value,
    pub ea_id: ActionHash,
    // if empty, we assume that the executor will provide the links
    #[serde(default)]
    pub links: Vec<crate::types::Transaction>,
    pub global_definition: ActionHash,
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>,
    #[serde(default)]
    pub strategy: GetStrategy,
}
