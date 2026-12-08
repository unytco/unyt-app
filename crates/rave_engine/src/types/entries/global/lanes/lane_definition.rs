use crate::types::entries::DeclaredEntryType;
use crate::types::UnitIndexMap;
use hdi::prelude::*;
use serde_json::Value;
use std::collections::BTreeMap;

#[hdk_entry_helper]
#[derive(Clone)]
pub struct LaneDefinition {
    pub effective_start_date: Timestamp,
    pub expiration_date: Timestamp,
    pub special_agents: CommonSpecialAgents,
    pub rave_agreements: CommonRAVEAgreements,
    #[serde(default)]
    pub additional_special_agents: Vec<AddressBook>, // possible lane editors
    #[serde(default)]
    pub additional_rave_agreements: Vec<ActionHashB64>,
    #[serde(default)]
    pub service_units: UnitIndexMap,
}

impl LaneDefinition {
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        Self::try_from(Self::must_get_record(hash)?)
    }
    pub fn into_ext(
        self,
        origin_id: ActionHashB64,
        service_units: UnitIndexMap,
    ) -> LaneDefinitionCreate {
        LaneDefinitionCreate {
            origin_id,
            effective_start_date: self.effective_start_date,
            expiration_date: self.expiration_date,
            service_units,
            special_agents: self.special_agents,
            rave_agreements: self.rave_agreements,
            additional_special_agents: self.additional_special_agents,
            additional_rave_agreements: self.additional_rave_agreements,
        }
    }
    pub fn is_valid_timestamp(&self, action: &Action) -> ExternResult<()> {
        // validate the global definition
        let action_timestamp = action.timestamp();
        if action_timestamp <= self.effective_start_date {
            return Err(wasm_error!("Lane definition is not effective yet"));
        }
        if action_timestamp > self.expiration_date {
            return Err(wasm_error!("Lane definition has expired"));
        }
        Ok(())
    }
    pub fn check_special_agent(&self, agent: &AgentPubKeyB64) -> bool {
        self.special_agents.bridging_agent.pub_key == *agent
            || self
                .special_agents
                .ops_accounts
                .iter()
                .any(|a| a.pub_key == *agent)
            || self
                .special_agents
                .service_infrastructure_account
                .as_ref()
                .map(|a| a.pub_key == *agent)
                .unwrap_or(false)
            || self
                .additional_special_agents
                .iter()
                .any(|a| a.pub_key == *agent)
    }
    pub fn runs_credit_limit_adjustment(&self, agent: &AgentPubKeyB64) -> bool {
        let special = &self.special_agents;
        special.bridging_agent.pub_key == *agent
            || special
                .reserver
                .as_ref()
                .is_some_and(|reserver| reserver.pub_key == *agent)
    }
    pub fn is_credit_limit_adjustment(&self, agreement: &ActionHashB64) -> bool {
        self.rave_agreements.credit_limit_adjustment.as_ref() == Some(agreement)
    }
    pub fn is_enforced_agreement(&self, agreement: &ActionHashB64) -> bool {
        self.is_credit_limit_adjustment(agreement)
            || self.rave_agreements.bridging_agreement.as_ref() == Some(agreement)
            || self.rave_agreements.proof_of_service == agreement.clone()
            || self
                .additional_rave_agreements
                .iter()
                .any(|a| a == &agreement.clone())
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct LaneDefinitionCreate {
    pub origin_id: ActionHashB64,
    pub effective_start_date: Timestamp,
    pub expiration_date: Timestamp,
    pub rave_agreements: CommonRAVEAgreements,
    pub special_agents: CommonSpecialAgents,
    #[serde(default)]
    pub additional_rave_agreements: Vec<ActionHashB64>,
    #[serde(default)]
    pub additional_special_agents: Vec<AddressBook>,
    #[serde(default)]
    pub service_units: UnitIndexMap,
}

impl LaneDefinitionCreate {
    pub fn from(origin_id: ActionHash, definition: LaneDefinition) -> Self {
        Self {
            origin_id: origin_id.into(),
            effective_start_date: definition.effective_start_date,
            expiration_date: definition.expiration_date,
            service_units: definition.service_units,
            rave_agreements: definition.rave_agreements,
            special_agents: definition.special_agents,
            additional_rave_agreements: definition.additional_rave_agreements,
            additional_special_agents: definition.additional_special_agents,
        }
    }
}
impl From<LaneDefinitionCreate> for LaneDefinition {
    fn from(create: LaneDefinitionCreate) -> Self {
        Self {
            effective_start_date: create.effective_start_date,
            expiration_date: create.expiration_date,
            service_units: create.service_units,
            rave_agreements: create.rave_agreements,
            special_agents: create.special_agents,
            additional_rave_agreements: create.additional_rave_agreements,
            additional_special_agents: create.additional_special_agents,
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct LaneDefinitionExt {
    pub origin_id: ActionHashB64,
    pub definition_hash: ActionHashB64,
    pub effective_start_date: Timestamp,
    pub expiration_date: Timestamp,
    pub rave_agreements: CommonRAVEAgreements,
    pub special_agents: CommonSpecialAgents,
    #[serde(default)]
    pub additional_rave_agreements: Vec<ActionHashB64>,
    #[serde(default)]
    pub additional_special_agents: Vec<AddressBook>,
    #[serde(default)]
    pub service_units: UnitIndexMap,
}

impl LaneDefinitionExt {
    pub fn from(
        origin_id: ActionHash,
        definition_hash: ActionHash,
        definition: LaneDefinition,
    ) -> Self {
        Self {
            origin_id: origin_id.into(),
            definition_hash: definition_hash.into(),
            effective_start_date: definition.effective_start_date,
            expiration_date: definition.expiration_date,
            service_units: definition.service_units,
            special_agents: definition.special_agents,
            rave_agreements: definition.rave_agreements,
            additional_special_agents: definition.additional_special_agents,
            additional_rave_agreements: definition.additional_rave_agreements,
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct CommonRAVEAgreements {
    pub credit_limit_adjustment: Option<ActionHashB64>,
    pub bridging_agreement: Option<ActionHashB64>,
    pub proof_of_service: ActionHashB64,
}

/// Address Book for agent details that would be added to users personal address book
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct AddressBook {
    pub pub_key: AgentPubKeyB64,
    // will update from Value to a proper struct when we define the address book DNA
    #[serde(deserialize_with = "crate::types::bounded_value::deserialize")]
    pub address_book_data: Value,
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct CommonSpecialAgents {
    pub bridging_agent: AddressBook,
    /// Runs the lane's credit limit adjustment as its bridging agent does, and
    /// is no special agent otherwise.
    #[serde(default)]
    pub reserver: Option<AddressBook>,
    #[serde(default)]
    pub ops_accounts: Vec<AddressBook>, // Agent key for the account transactions happen with (like service fees, initial redemption global funds, etc.)
    #[serde(default)]
    pub service_infrastructure_account: Option<AddressBook>, // (with fixed credit limit)
    /// A lane's list applies only to units the global definition neither defines
    /// nor lists, and only where a RAVE or a parked spend names the lane, so a
    /// unit two lanes share lists its issuers in the global definition.
    #[serde(default)]
    pub unit_issuers: UnitIssuerMap,
}

// The string is the unit index
// The vec is the agents that can issue the unit
pub type UnitIssuerMap = BTreeMap<String, Vec<AgentPubKeyB64>>;

#[cfg(test)]
mod is_valid_timestamp_tests {
    use super::*;

    fn timestamp_micros(us: i64) -> Timestamp {
        Timestamp::from_micros(us)
    }

    pub(super) fn dummy_lane(start_us: i64, expiry_us: i64) -> LaneDefinition {
        LaneDefinition {
            effective_start_date: timestamp_micros(start_us),
            expiration_date: timestamp_micros(expiry_us),
            special_agents: CommonSpecialAgents {
                bridging_agent: AddressBook {
                    pub_key: AgentPubKey::from_raw_36(vec![0; 36]).into(),
                    address_book_data: Value::Null,
                },
                reserver: None,
                ops_accounts: Vec::new(),
                service_infrastructure_account: None,
                unit_issuers: UnitIssuerMap::new(),
            },
            rave_agreements: CommonRAVEAgreements {
                credit_limit_adjustment: Some(ActionHash::from_raw_36(vec![0; 36]).into()),
                bridging_agreement: None,
                proof_of_service: ActionHash::from_raw_36(vec![1; 36]).into(),
            },
            additional_special_agents: Vec::new(),
            additional_rave_agreements: Vec::new(),
            service_units: UnitIndexMap::new(),
        }
    }

    fn dummy_create_at(timestamp: Timestamp) -> Action {
        Action {
            header: ActionHeader {
                author: AgentPubKey::from_raw_36(vec![7; 36]),
                timestamp,
                action_seq: 1,
                prev_action: Some(ActionHash::from_raw_36(vec![0; 36])),
            },
            data: ActionData::Create(CreateData {
                entry_type: EntryType::AgentPubKey,
                entry_hash: EntryHash::from_raw_36(vec![0; 36]),
            }),
        }
    }

    #[test]
    fn before_effective_start_is_invalid() {
        let lane = dummy_lane(100, 1_000);
        let action = dummy_create_at(timestamp_micros(50));
        let res = lane.is_valid_timestamp(&action);
        assert!(res.is_err(), "expected Err, got {:?}", res);
    }

    #[test]
    fn at_or_within_window_is_valid() {
        let lane = dummy_lane(100, 1_000);
        let action = dummy_create_at(timestamp_micros(500));
        assert!(lane.is_valid_timestamp(&action).is_ok());
    }

    #[test]
    fn after_expiration_is_invalid() {
        let lane = dummy_lane(100, 1_000);
        let action = dummy_create_at(timestamp_micros(2_000));
        let res = lane.is_valid_timestamp(&action);
        assert!(res.is_err(), "expected Err, got {:?}", res);
    }
}

#[cfg(test)]
mod credit_limit_adjustment_tests {
    use super::is_valid_timestamp_tests::dummy_lane;
    use super::*;

    #[test]
    fn a_lane_with_no_adjustment_names_no_agreement_as_one() {
        let adjustment: ActionHashB64 = ActionHash::from_raw_36(vec![2; 36]).into();
        let other: ActionHashB64 = ActionHash::from_raw_36(vec![3; 36]).into();
        let mut lane = dummy_lane(0, 1);
        lane.rave_agreements.credit_limit_adjustment = Some(adjustment.clone());
        assert!(lane.is_credit_limit_adjustment(&adjustment));
        assert!(lane.is_enforced_agreement(&adjustment));
        assert!(!lane.is_credit_limit_adjustment(&other));

        lane.rave_agreements.credit_limit_adjustment = None;
        assert!(!lane.is_credit_limit_adjustment(&adjustment));
        assert!(!lane.is_enforced_agreement(&adjustment));
        assert!(!lane.is_enforced_agreement(&other));
    }
}

#[cfg(test)]
mod reserver_tests {
    use super::is_valid_timestamp_tests::dummy_lane;
    use super::*;

    fn address(seed: u8) -> AddressBook {
        AddressBook {
            pub_key: AgentPubKey::from_raw_32(vec![seed; 32]).into(),
            address_book_data: Value::Null,
        }
    }

    #[test]
    fn the_bridging_agent_and_the_reserver_run_the_adjustment_and_only_the_bridging_agent_is_special(
    ) {
        let mut lane = dummy_lane(0, 1);
        lane.special_agents.bridging_agent = address(1);
        lane.special_agents.reserver = Some(address(2));

        for (agent, runs, special) in [(1, true, true), (2, true, false), (3, false, false)] {
            let key = address(agent).pub_key;
            assert_eq!(lane.runs_credit_limit_adjustment(&key), runs, "{agent}");
            assert_eq!(lane.check_special_agent(&key), special, "{agent}");
        }

        lane.special_agents.reserver = None;
        assert!(!lane.runs_credit_limit_adjustment(&address(2).pub_key));
    }

    #[test]
    fn a_definition_written_without_a_reserver_reads_as_naming_none() {
        #[derive(Serialize, Debug)]
        struct Before {
            bridging_agent: AddressBook,
            ops_accounts: Vec<AddressBook>,
            service_infrastructure_account: Option<AddressBook>,
            unit_issuers: UnitIssuerMap,
        }
        let bytes = holochain_serialized_bytes::encode(&Before {
            bridging_agent: address(1),
            ops_accounts: vec![address(3)],
            service_infrastructure_account: None,
            unit_issuers: UnitIssuerMap::new(),
        })
        .unwrap();

        let read: CommonSpecialAgents = holochain_serialized_bytes::decode(&bytes).unwrap();

        assert_eq!(read.reserver, None);
        assert_eq!(read.ops_accounts, vec![address(3)]);
    }
}
