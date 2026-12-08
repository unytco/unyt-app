use crate::types::entries::global::lanes::{LaneBasicProperties, LaneDefinition};
use crate::types::entries::{FeeTerms, GlobalDefinition, MigrationConfig, UnitDefinition};
use hdi::prelude::*;

#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone)]
pub struct LaneInit {
    pub basic_properties: LaneBasicProperties,
    pub definition: LaneDefinition,
    pub unit_definitions: Vec<UnitDefinition>,
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone)]
pub struct AddLaneUnit {
    pub lane_origin_id: ActionHashB64,
    pub unit_definitions: Vec<UnitDefinition>,
}

/// The fee states only its terms: the unit has no address to name until this write
/// creates it. A fee on a unit that already exists rides in the global definition's
/// own `unit_fees` instead.
#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone)]
pub struct NewUnit {
    pub definition: UnitDefinition,
    #[serde(default)]
    pub fee: Option<FeeTerms>,
}

impl From<UnitDefinition> for NewUnit {
    fn from(definition: UnitDefinition) -> Self {
        Self {
            definition,
            fee: None,
        }
    }
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct InitializeGlobalDefinition {
    /// Its fees name units the network already holds. The write appends one for each
    /// `new_unit_definitions` entry carrying terms, and stores the merged list.
    pub global_definition: GlobalDefinition,
    #[serde(default)]
    pub new_unit_definitions: Vec<NewUnit>,
    /// The only channel that writes migration trust: `Some` comes from the
    /// progenitor migration wizard alone, and every other GD-write omits it so the
    /// extern preserves the existing config. `global_definition.migration` is
    /// ignored in this field's favour, and rejected outright unless it is the empty
    /// default, the unchanged current config, or this same override.
    #[serde(default)]
    pub migration: Option<MigrationConfig>,
}

/// A commitment in the recovered set of `agreement`'s latest run by `agent`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct RecoveredCommitment {
    pub commitment: ActionHashB64,
    pub method: String,
    pub agent: AgentPubKeyB64,
    pub agreement: ActionHashB64,
    pub run: ActionHashB64,
}
