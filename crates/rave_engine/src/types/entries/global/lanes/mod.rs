pub mod lane_definition;
use hdi::prelude::*;
pub use lane_definition::*;

/// Lane with basic properties and definition that is used for the UI
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Lane {
    pub basic_properties: LaneBasicProperties,
    pub definition: Option<LaneDefinition>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LaneExt {
    pub basic_properties: LaneBasicPropertiesExt,
    pub definition: Option<LaneDefinitionExt>,
}

/// A lane's display fields, written by the progenitor or by an agent the
/// previous version lists in `lane_editors`.
///
/// No transaction rule reads this entry: nothing here prices, limits or moves
/// value. Editorship is self-governing on purpose, so an editor may write any
/// `lane_editors` they like, and a removal holds only until the removed agent
/// writes again: any version of this entry may be updated, readers follow the
/// newest, and an update of a version that still lists them is valid. Lane
/// editors are a small group who agree changes between themselves, and the
/// cost of that assumption is display only. The `url` is the field that
/// travels furthest: nothing here checks it, so a reader treats it as
/// untrusted and follows only an `http` or `https` one, which is U4 of the
/// 2026-09-17 audit.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct LaneBasicProperties {
    pub name: String,
    pub abbreviation: String,
    pub description: String,
    pub url: String,
    pub theme: String,
    pub lane_editors: Vec<AgentPubKeyB64>, // Agents that can edit this value and are expected to be authors of the SmartAgreement
}

/// This is the extended version of the Lane Definition that includes the basic properties and the extended properties
/// mostly going to be used for the UI
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct LaneBasicPropertiesExt {
    pub id: ActionHashB64,
    pub name: String,
    pub abbreviation: String,
    pub description: String,
    pub url: String,
    pub theme: String,
    pub lane_editors: Vec<AgentPubKeyB64>, // Agents that can edit this value and are expected to be authors of the SmartAgreement
}

impl From<LaneBasicPropertiesExt> for LaneBasicProperties {
    fn from(value: LaneBasicPropertiesExt) -> Self {
        Self {
            name: value.name,
            abbreviation: value.abbreviation,
            description: value.description,
            url: value.url,
            theme: value.theme,
            lane_editors: value.lane_editors,
        }
    }
}

impl LaneBasicPropertiesExt {
    pub fn from(id: ActionHash, properties: LaneBasicProperties) -> Self {
        Self {
            id: id.into(),
            name: properties.name,
            abbreviation: properties.abbreviation,
            description: properties.description,
            url: properties.url,
            theme: properties.theme,
            lane_editors: properties.lane_editors,
        }
    }
}
