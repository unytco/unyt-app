use super::utils::default_version;
use crate::helper_fn::CustomLoadedLinks;
use crate::types::entries::DeclaredEntryType;
use crate::types::{bounded_value, EARole, PermissionSpace, SmartAgreement};
use crate::{
    json_schema_validator,
    types::{
        tags::{TagFilter, Tags, ROOT_CODE_TEMPLATE},
        LinkTypes,
    },
};
use hdi::prelude::*;
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Clone, PartialEq)]
#[hdk_entry_helper]
pub struct CodeTemplate {
    #[serde(default = "default_version")]
    pub version: semver::Version,
    pub title: String,
    #[serde(default)]
    pub execution_engine: ExecutionEngine, // default set to Rhai
    pub execution_code: Vec<u8>,
    // these two variables for handling instructions for inputs rules
    pub agreement_definition_input: AgreementDefInput,
    // previously called input_signature
    #[serde(deserialize_with = "bounded_value::deserialize")]
    pub runtime_input_signature: Value,
    #[serde(deserialize_with = "bounded_value::deserialize")]
    pub output_signature: Value,
    pub one_time_run: bool,
    // when getting input rules it will return the values from all links else it will only return the values from the latest link data
    pub aggregate_execution: bool,
    #[serde(default)]
    pub tags: Vec<TagFilter>,
    #[serde(default)]
    pub permissions: PermissionSpace,
}

/// The `CodeTemplate` fields carried in a library template's `other_options.json`
/// (the ones the signature JSONs don't hold). Defined once here so the two loaders
/// that read it — the progenitor CLI (`unyt_cli::library`) and the sweettest library
/// (`smart_agreement_library`) — cannot drift on the schema. `tags`/`permissions`
/// default so a template that omits them (both default on-chain) still loads.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OtherOptions {
    pub one_time_run: bool,
    pub aggregate_execution: bool,
    #[serde(default)]
    pub tags: Vec<TagFilter>,
    #[serde(default)]
    pub permissions: PermissionSpace,
}

impl From<CodeTemplateExt> for CodeTemplate {
    fn from(code_template: CodeTemplateExt) -> Self {
        Self {
            version: code_template.version,
            title: code_template.title,
            execution_engine: code_template.execution_engine,
            execution_code: code_template.execution_code,
            agreement_definition_input: code_template.agreement_definition_input,
            runtime_input_signature: code_template.runtime_input_signature,
            output_signature: code_template.output_signature,
            one_time_run: code_template.one_time_run,
            aggregate_execution: code_template.aggregate_execution,
            tags: code_template.tags,
            permissions: code_template.permissions,
        }
    }
}
#[derive(Serialize, Deserialize, Debug)]
pub struct UpdateCodeTemplateInput {
    pub previous_code_template_hash: ActionHash, // This is the hash of the last version that you are expecting  to update
    pub updated_code_template: CodeTemplate,
}

/// The UI can be designed to allow users to add more properties to this schema,
/// so the the UI of creating an agreement can use it to help out users autofilling the inputs or certain fields.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct AgreementDefInput(#[serde(deserialize_with = "bounded_value::deserialize")] pub Value);

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct ExpectedRole {
    pub id: String, // This is the ID that will be referenced in the SmartAgreement `ct_role_id``
    pub parked_link_type: PossibleParkedLinks,
}
impl ExpectedRole {
    pub fn is_consumed_link(&self) -> bool {
        self.parked_link_type.is_consumed()
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum PossibleParkedLinks {
    // the bool is used to indicate if the link is consumed
    ParkedData(bool),
    ParkedSpendBalance,
    ParkedSpendCredit,
}

impl PossibleParkedLinks {
    pub fn is_consumed(&self) -> bool {
        match self {
            PossibleParkedLinks::ParkedData(consumed) => *consumed,
            PossibleParkedLinks::ParkedSpendBalance | PossibleParkedLinks::ParkedSpendCredit => {
                true
            }
        }
    }
}

impl AgreementDefInput {
    pub fn new(value: Value) -> Self {
        Self(value)
    }
    // This is an expected pattern if you are using roles in your agreements
    pub fn get_expected_roles(&self) -> Option<Vec<ExpectedRole>> {
        let roles_items = self
            .0
            .get("properties")?
            .get("expected_roles")?
            .get("items")?
            .as_array()?;

        let mut roles = Vec::new();
        for item in roles_items {
            if let Some(const_val) = item.get("const") {
                let role: ExpectedRole = serde_json::from_value(const_val.clone()).ok()?;
                roles.push(role);
            }
        }

        Some(roles)
    }

    /// The first of `roles` not on the role list. An empty list takes no role,
    /// and a missing list, or one holding a role that does not parse, takes any.
    pub fn undeclared_role<'r>(&self, roles: &'r [EARole]) -> Option<&'r EARole> {
        let declared: BTreeSet<String> = self
            .get_expected_roles()?
            .into_iter()
            .map(|expected| expected.id)
            .collect();
        roles
            .iter()
            .find(|role| !declared.contains(&role.ct_role_id))
    }
}

impl Tags for CodeTemplate {
    fn link_type() -> LinkTypes {
        LinkTypes::PathToCT
    }
    fn root_prefix() -> &'static str {
        ROOT_CODE_TEMPLATE
    }
}

impl CodeTemplate {
    /// gets the CodeTemplate base on the known hash
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        Self::try_from(Self::must_get_record(hash)?)
    }
    /// The schema a RAVE's `computed_values` are checked against: the node an
    /// output signature declares for them under its `properties`.
    pub fn computed_values_schema(output_signature: &Value) -> Option<&Value> {
        output_signature.get("properties")?.get("computed_values")
    }
    pub fn get_from_smart_agreement(sa_id: &ActionHash) -> ExternResult<(Self, SmartAgreement)> {
        let sa = SmartAgreement::must_get(sa_id)?;
        let ct = sa.get_code_template()?;
        Ok((ct.0, sa))
    }
    pub fn expected_consumed_link(&self, ct_role_id: &str) -> bool {
        if let Some(roles) = self.agreement_definition_input.get_expected_roles() {
            if let Some(role) = roles.iter().find(|role| role.id == ct_role_id) {
                return role.is_consumed_link();
            }
        }
        false
    }
    // returns a tuple of booleans indicating if the agreement has ParkedData, ParkedSpendBalance, and ParkedSpendCredit
    pub fn check_expected_link_types(&self) -> (bool, bool, bool) {
        let mut parked_data = false;
        let mut parked_spend_balance = false;
        let mut parked_spend_credit = false;
        if let Some(roles) = self.agreement_definition_input.get_expected_roles() {
            for role in roles {
                match role.parked_link_type {
                    PossibleParkedLinks::ParkedData(_) => parked_data = true,
                    PossibleParkedLinks::ParkedSpendBalance => parked_spend_balance = true,
                    PossibleParkedLinks::ParkedSpendCredit => parked_spend_credit = true,
                }
            }
        } else {
            return (true, true, true);
        }
        (parked_data, parked_spend_balance, parked_spend_credit)
    }
    pub fn role_link_type(&self, ct_role_id: &str) -> Option<PossibleParkedLinks> {
        if let Some(roles) = self.agreement_definition_input.get_expected_roles() {
            if let Some(role) = roles.iter().find(|role| role.id == ct_role_id) {
                crate::debug!("Role {} link type: {:?}", ct_role_id, role.parked_link_type);
                return Some(role.parked_link_type.clone());
            }
        }
        crate::debug!("No role link type found for role: {:?}", ct_role_id);
        None
    }
    pub(crate) fn validate_aggregate_inputs(
        &self,
        runtime_input_signature: &Value,
        input_names: &Vec<String>,
    ) -> ExternResult<()> {
        // check that the input names have an input signature that is an array if the self.aggregate_execution is true
        if self.aggregate_execution {
            for name in input_names {
                if json_schema_validator::check_if_type_array_for_sub_key(
                    runtime_input_signature,
                    vec!["consumed_inputs", name],
                )
                .is_err()
                    && json_schema_validator::check_if_type_array_for_sub_key(
                        runtime_input_signature,
                        vec!["inputs", name],
                    )
                    .is_err()
                {
                    return Err(wasm_error!(bounded_format!(
                        "Input name has an input signature that is not an array: {name}. Note: This EA will aggregate the inputs from all links of the roles when run"
                    )));
                }
            }
            Ok(())
        } else {
            // if its not aggregate execution we dont have anything to check
            Ok(())
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct CodeTemplateExt {
    pub id: ActionHashB64,
    pub author: AgentPubKeyB64,
    pub version: semver::Version,
    pub title: String,
    pub execution_engine: ExecutionEngine,
    pub execution_code: Vec<u8>,
    pub agreement_definition_input: AgreementDefInput,
    pub runtime_input_signature: Value,
    pub output_signature: Value,
    pub one_time_run: bool,
    pub aggregate_execution: bool, // when getting input rules it will return the values from all links else it will only return the values from the latest link data
    pub tags: Vec<TagFilter>,
    pub published_at: Timestamp,
    #[serde(default)]
    pub permissions: PermissionSpace,
}

impl CodeTemplateExt {
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        let record = CodeTemplate::must_get_record(hash)?;
        let code_template: CodeTemplate = CodeTemplate::try_from(record.clone())?;
        Ok(Self::from(code_template, hash.clone(), record))
    }
    pub fn from(code_template: CodeTemplate, id: ActionHash, record: Record) -> Self {
        Self {
            id: id.into(),
            author: record.action().author().clone().into(),
            version: code_template.version,
            title: code_template.title,
            execution_engine: code_template.execution_engine,
            execution_code: code_template.execution_code,
            agreement_definition_input: code_template.agreement_definition_input,
            runtime_input_signature: code_template.runtime_input_signature,
            output_signature: code_template.output_signature,
            one_time_run: code_template.one_time_run,
            aggregate_execution: code_template.aggregate_execution,
            tags: code_template.tags,
            published_at: record.action().timestamp(),
            permissions: code_template.permissions,
        }
    }
    pub fn from_loaded_links(loaded_links: Vec<CustomLoadedLinks<CodeTemplate>>) -> Vec<Self> {
        loaded_links
            .into_iter()
            .map(|loaded_link| {
                Self::from(
                    loaded_link.entry,
                    loaded_link.record.action_address().clone(),
                    loaded_link.record,
                )
            })
            .collect()
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes, Default)]
pub enum ExecutionEngine {
    #[default]
    Rhai,
    // ? future:: Add other engines when holochain is ready for them ?
    // Rbpf,
    // Deno,
}
