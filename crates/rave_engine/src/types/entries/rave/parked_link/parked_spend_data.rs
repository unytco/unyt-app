use crate::types::{CarryForwardUnits, UnitMap};
use hdi::prelude::*;
use serde_json::Value;

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct ParkedSpendData {
    pub ct_role_id: String,
    pub amount: UnitMap,
    /// What this entry's own amount was charged. No `serde` default: an entry that
    /// defaulted to empty would be refused, not degraded.
    pub fee: UnitMap,
    pub payload: Value, // any additional data that is required by the EA

    //  bellow are vars unique to Spend tag
    pub global_definition: ActionHash, // this is to get the transaction fee drop off value
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>, // this is to get the credit limit for sales agents
    pub new_balance: UnitMap,
    pub carry_forward_units: CarryForwardUnits,
    pub fees_owed: UnitMap,
    pub proposed_balance: UnitMap,
}
