pub mod custom_input;
pub mod hdi_call;
pub mod rules;
use super::utils::default_version;
use super::CodeTemplate;
use crate::helper_fn::{ChainSource, CustomLoadedLinks};
use crate::json_schema_validator;
use crate::types::entries::{derived_as_recorded, DeclaredEntryType, Runs, RAVE};
use crate::types::tags::{TagFilter, ROOT_SMART_AGREEMENT};
use crate::types::PermissionSpace;
use crate::types::{tags::Tags, LinkTypes};
pub use custom_input::*;
use hdi::prelude::*;
pub use hdi_call::*;
pub use rules::*;
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Clone, PartialEq)]
#[hdk_entry_helper]
pub struct SmartAgreement {
    #[serde(default)]
    pub title: String,
    #[serde(default = "default_version")]
    pub version: semver::Version,
    pub code_template_id: ActionHash,
    pub input_rules: InputRules,
    pub roles: Vec<EARole>,
    pub executor_rules: ExecutorRules,
    #[serde(default)]
    pub tags: Vec<TagFilter>,
    #[serde(default)]
    pub permissions: PermissionSpace,
}
#[derive(Serialize, Deserialize, Debug)]
pub struct UpdateSmartAgreementInput {
    pub previous_smart_agreement_hash: ActionHash,
    pub updated_smart_agreement: SmartAgreement,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SmartAgreementWithVersion {
    pub smart_agreement: SmartAgreementExt,
    pub other_versions: Vec<SmartAgreementExt>,
}

impl Tags for SmartAgreement {
    fn link_type() -> LinkTypes {
        LinkTypes::PathToEA
    }
    fn root_prefix() -> &'static str {
        ROOT_SMART_AGREEMENT
    }
}

impl SmartAgreement {
    pub fn is_consumed_link(&self, provided_by: &ProvidedBy) -> ExternResult<bool> {
        let ct = CodeTemplate::must_get(&self.code_template_id)?;
        Ok(provided_by.consumed_link(&ct))
    }

    /// gets the code template of the SmartAgreement
    pub fn get_code_template(&self) -> ExternResult<(CodeTemplate, Record)> {
        let code_template_record = CodeTemplate::must_get_record(&self.code_template_id)?;
        Ok((
            code_template_record.clone().try_into()?,
            code_template_record,
        ))
    }
    pub fn get_input_required_for_role(&self, ct_role_id: &str) -> Vec<String> {
        let mut input_required = Vec::new();
        for rule in self.input_rules.0.iter() {
            if let Instruction::ProvidedBy(provided_by) = &rule.instruction {
                if provided_by.ct_role_id() == ct_role_id {
                    input_required.push(rule.name.clone());
                }
            }
        }
        input_required
    }
    pub fn validate_role_used(&self, ct_role_id: &str, author: &AgentPubKey) -> ExternResult<()> {
        let Some(role) = self.roles.iter().find(|role| role.ct_role_id == ct_role_id) else {
            return Err(wasm_error!(bounded_format!(
                "Role not found in SmartAgreement: {ct_role_id}"
            )));
        };
        match &role.qualification {
            RoleQualification::Any => Ok(()),
            RoleQualification::Authorized(authorized) => {
                let author_b64: AgentPubKeyB64 = author.clone().into();
                if authorized.contains(&author_b64) {
                    Ok(())
                } else {
                    Err(wasm_error!(bounded_format!(
                        "Agent {author_b64} is not authorized for role {ct_role_id}"
                    )))
                }
            }
            RoleQualification::KYC => Err(wasm_error!(bounded_format!(
                "Role requires KYC qualification, which is not implemented: {ct_role_id}"
            ))),
        }
    }
    pub fn validate_inputs_rules(&self, runtime_input_signature: &Value) -> ExternResult<()> {
        self.validate_runtime_input_signature(runtime_input_signature)?;
        let input_name_provided_by_roles = self.validate_input_roles()?;
        self.input_rules.check_query_bounds()?;
        let (code_template, _) = self.get_code_template()?;
        code_template
            .validate_aggregate_inputs(runtime_input_signature, &input_name_provided_by_roles)?;
        Ok(())
    }
    fn validate_runtime_input_signature(
        &self,
        runtime_input_signature: &Value,
    ) -> ExternResult<()> {
        let consumed_runtime_input_signature_keys =
            json_schema_validator::get_keys_for_consumed_inputs(runtime_input_signature)
                .map_err(|e| wasm_error!(e))?;
        let runtime_input_signature_keys =
            json_schema_validator::get_keys_for_inputs(runtime_input_signature)
                .map_err(|e| wasm_error!(e))?;
        let keys: BTreeSet<String> = self
            .input_rules
            .get_keys()
            .map_err(|e| wasm_error!(e))?
            .into_iter()
            .collect();
        for key in consumed_runtime_input_signature_keys
            .iter()
            .chain(runtime_input_signature_keys.iter())
        {
            if !keys.contains(key) {
                return Err(wasm_error!(bounded_format!(
                    "Input rule not found in rules for {key}"
                )));
            }
        }
        Ok(())
    }

    fn validate_input_roles(&self) -> ExternResult<Vec<String>> {
        let roles: BTreeSet<&str> = self
            .roles
            .iter()
            .map(|role| role.ct_role_id.as_str())
            .collect();
        let mut input_name_provided_by_roles = Vec::new();
        let mut seen_names: BTreeSet<&str> = BTreeSet::new();
        for rule in self.input_rules.0.iter() {
            // A RAVE keys its inputs by rule name, so two rules sharing a name
            // collapse to one input while both roles still claim to provide it.
            if !seen_names.insert(rule.name.as_str()) {
                return Err(wasm_error!(bounded_format!(
                    "Duplicate input rule name {}",
                    rule.name
                )));
            }
            if let Instruction::ProvidedBy(ProvidedBy(role)) = &rule.instruction {
                input_name_provided_by_roles.push(rule.name.clone());
                if !roles.contains(role.as_str()) {
                    return Err(wasm_error!(bounded_format!(
                        "Invalid rule: Role not found: {role}"
                    )));
                }
            }
        }

        Ok(input_name_provided_by_roles)
    }
    /// Check every input rule against the value the RAVE recorded for it.
    ///
    /// An input the RAVE omits entirely is skipped by the `Fixed`, `Query` and
    /// `ExecutorProvidedPerLink` arms: any input the agreement script actually
    /// reads is enforced by Rule 1 (the rhai re-execution in
    /// `validate_create_rave` rejects a RAVE whose re-run errors on the missing
    /// value), and the signature's `required` by Rule 2, both of which run
    /// before this. A missing input reaching here is
    /// therefore optional (declared not-required, and unused or
    /// `type_of`-guarded by the script). `Custom` is the exception:
    /// `collect_input` writes a value for every `Custom` rule unconditionally,
    /// unlike the `ExecutorProvided` arm beside it, so an absent one is a claim
    /// of its own and is checked like any other.
    ///
    /// The caller parses both maps strictly before any rule runs, which
    /// `validate_create_rave` does at the top of the function: what is read
    /// here is borrowed, never parsed again.
    pub fn validate_input_rules<S: ChainSource>(
        &self,
        rave: &RAVE,
        top_action: &Action,
        runs: &mut Runs<S>,
    ) -> ExternResult<ValidateCallbackResult> {
        let mut custom_context = CustomInputContext {
            action: top_action,
            smart_agreement_id: &rave.smart_agreement,
            global_definition: &rave.global_definition,
            lane_definitions: &rave.lane_definitions,
            runs,
        };
        // Whether it is a map at all is the one thing the rules below need of
        // it that a lookup cannot answer: anything else answers `None` for
        // every name and would skip every one of them.
        let Some(recorded_inputs) = rave.required_inputs.recorded_inputs() else {
            return Err(crate::utils::deterministic_error!(
                "RAVE inputs are not a map, so no input rule can be checked against them"
            ));
        };
        let queried = self
            .input_rules
            .query_inputs_in_integrity(top_action, |name| recorded_inputs.contains_key(name))?;
        for input_instruction in &self.input_rules.0 {
            // The JSON the executor recorded. Anything read through a parse or
            // through the deprecated accessors is not what the script was
            // handed, so it could approve a value differing from the one Rule 1
            // replayed.
            let recorded = recorded_inputs.get(&input_instruction.name);
            // A refusal below names the input and nothing else on purpose: a
            // recorded value is capped only by the script size, and every
            // validating node builds the message.
            let name = &input_instruction.name;
            match &input_instruction.instruction {
                Instruction::Fixed(fixed_value) => {
                    let Some(recorded) = recorded else {
                        continue;
                    };
                    if *recorded != derived_as_recorded(fixed_value) {
                        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                            "RAVE input does not match expected input: {name}"
                        )));
                    }
                }
                Instruction::Query(_) => {
                    let (Some(recorded), Some(expected)) = (recorded, queried.get(name)) else {
                        continue;
                    };
                    if *recorded != derived_as_recorded(expected) {
                        crate::warn!(
                            "VALIDATION: RAVE input does not match expected input | name={}",
                            name
                        );
                        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                            "RAVE input does not match expected input: {name}"
                        )));
                    }
                }
                Instruction::Custom(query) => {
                    let CustomInputCheck::Derived(expected) =
                        query.rederive_in_integrity(&mut custom_context)?
                    else {
                        continue;
                    };
                    if recorded != Some(&derived_as_recorded(&expected)) {
                        crate::warn!("VALIDATION: RAVE custom input does not match what validation derives | name={}",
                            name
                        );
                        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                            "RAVE custom input does not match what validation derives for it: {name}"
                        )));
                    }
                }
                Instruction::ProvidedBy(_) => {
                    // Bound by Rule 5b (`validate_input_bindings`), which ties
                    // the value to the parked link named beside it.
                }
                Instruction::ExecutorProvided => {
                    // The executor's own input, with nothing to derive it
                    // against: the code template's input signature constrains
                    // its shape and the agreement's script decides what it may
                    // mean. Deliberately unconstrained here.
                }
                Instruction::ExecutorProvidedPerLink => {
                    if rave.required_inputs.recorded_consumed_input(name).is_some() {
                        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                            "RAVE consumed input is provided per link, so it consumes nothing: {name}"
                        )));
                    }
                    if recorded.is_some_and(|recorded| !names_a_link_for_each(recorded)) {
                        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                            "RAVE input is not a list naming a link for each value: {name}"
                        )));
                    }
                }
            }
        }
        Ok(ValidateCallbackResult::Valid)
    }
}

/// Rule 5b judges which links are named.
fn names_a_link_for_each(recorded: &Value) -> bool {
    recorded.as_array().is_some_and(|entries| {
        entries.iter().all(|entry| {
            entry
                .get("link_hash")
                .and_then(Value::as_str)
                .is_some_and(|hash| crate::types::parse_hash::<hash_type::Action>(hash).is_ok())
        })
    })
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct SmartAgreementExt {
    pub id: ActionHashB64,
    pub author: AgentPubKeyB64,
    pub fulfilled: bool,
    pub title: String,
    pub version: semver::Version,
    pub code_template_id: ActionHashB64,
    pub input_rules: InputRules,
    pub roles: Vec<EARole>,
    pub executor_rules: ExecutorRules,
    pub published_at: Timestamp,
    pub tags: Vec<TagFilter>,
    pub permissions: PermissionSpace,
}

impl SmartAgreementExt {
    pub fn flag_as_fulfilled(&mut self) {
        self.fulfilled = true;
    }
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        let (smart_agreement, record) = SmartAgreement::must_get_with_record(hash)?;

        Ok(Self::from(
            smart_agreement,
            hash.clone(),
            record.action().timestamp(),
            record.action().author().clone().into(),
        ))
    }
    pub fn from(
        ea: SmartAgreement,
        id: ActionHash,
        published_at: Timestamp,
        author: AgentPubKeyB64,
    ) -> Self {
        Self {
            id: id.into(),
            author,
            fulfilled: false,
            title: ea.title,
            version: ea.version,
            code_template_id: ea.code_template_id.into(),
            input_rules: ea.input_rules,
            roles: ea.roles,
            executor_rules: ea.executor_rules,
            published_at,
            tags: ea.tags,
            permissions: ea.permissions,
        }
    }
    pub fn from_loaded_links(loaded_links: Vec<CustomLoadedLinks<SmartAgreement>>) -> Vec<Self> {
        //todo: filter out the same data in vec
        loaded_links
            .into_iter()
            .map(|loaded_link| {
                Self::from(
                    loaded_link.entry,
                    loaded_link.record.action_address().clone(),
                    loaded_link.record.signed_action().action().timestamp(),
                    loaded_link
                        .record
                        .signed_action()
                        .action()
                        .author()
                        .clone()
                        .into(),
                    // loaded_link.found_links,
                )
            })
            .collect()
    }
}

impl From<SmartAgreementExt> for SmartAgreement {
    fn from(sa: SmartAgreementExt) -> Self {
        Self {
            title: sa.title,
            version: sa.version,
            code_template_id: sa.code_template_id.into(),
            input_rules: sa.input_rules,
            roles: sa.roles,
            executor_rules: sa.executor_rules,
            tags: sa.tags,
            permissions: sa.permissions,
        }
    }
}
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct EARole {
    pub ct_role_id: String,
    pub display_name: String,
    pub description: String,
    pub qualification: RoleQualification,
}

impl EARole {
    /// Whether the role is qualified by a list of agents.
    pub fn is_listed(&self) -> bool {
        matches!(self.qualification, RoleQualification::Authorized(_))
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum RoleQualification {
    Any,
    Authorized(Vec<AgentPubKeyB64>),
    KYC, // todo: should be used when work for kyc entry is added
}

impl SmartAgreement {
    /// gets the SmartAgreement base on the known hash
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        Self::try_from(Self::must_get_record(hash)?)
    }
    pub fn must_get_with_record(hash: &ActionHash) -> ExternResult<(Self, Record)> {
        let record = Self::must_get_record(hash)?;
        Ok((Self::try_from(record.clone())?, record))
    }
}

#[cfg(test)]
mod is_consumed_link_tests {
    //! Phase 1 regression: `SmartAgreement::is_consumed_link` previously
    //! returned `bool` and silently treated a failed `CodeTemplate::must_get`
    //! as `false`. After the fix it returns `ExternResult<bool>` and
    //! propagates a failed fetch through `?`, which Holochain can retry.

    use super::*;
    use crate::test_errors::host_short_circuit;
    use crate::types::tags::TagFilter;
    use crate::types::PermissionSpace;
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;

    fn dummy_smart_agreement(code_template_id: ActionHash) -> SmartAgreement {
        SmartAgreement {
            title: "test".to_string(),
            version: semver::Version::parse("0.0.0").unwrap(),
            code_template_id,
            input_rules: InputRules(Vec::new()),
            roles: Vec::new(),
            executor_rules: ExecutorRules::Any,
            tags: Vec::<TagFilter>::new(),
            permissions: PermissionSpace::default(),
        }
    }

    #[test]
    fn propagates_host_short_circuit_from_code_template_lookup() {
        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record()
            .returning(|_| Err(host_short_circuit()));
        set_hdk(mock);

        let sa = dummy_smart_agreement(ActionHash::from_raw_36(vec![5; 36]));
        let provided_by = ProvidedBy("role-x".to_string());
        match sa.is_consumed_link(&provided_by) {
            Err(e) => assert!(
                matches!(e.error, WasmErrorInner::HostShortCircuit(_)),
                "expected the short circuit verbatim, got {:?}",
                e
            ),
            other => panic!("expected Err(HostShortCircuit), got {:?}", other),
        }
    }
}
