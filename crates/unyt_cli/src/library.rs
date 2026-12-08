//! Reads agreement templates from the canonical `smart_agreement_library` and
//! turns them into on-chain agreements, applying the progenitor's per-slot
//! injections. The library is embedded at build time so a hosted binary is
//! self-contained, with a `--library-path` override for pointing at a working
//! checkout. Load + injection idioms mirror the sweettest reference
//! `sweettest/src/smart_agreement_library.rs`.

use crate::{ALLIANCE, TRANSACTOR};
use anyhow::{anyhow, bail, ensure, Context, Result};
use ham::Ham;
use holochain_types::dna::{ActionHashB64, AgentPubKeyB64};
use include_dir::{include_dir, Dir};
use itertools::Itertools;
use rave_engine::types::entries::*;
use rave_engine::types::tags::TagFilter;
use rave_engine::types::*;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::PathBuf;

const PLACEHOLDER_PREFIX: &str = "SHOULD_BE_REPLACED_WITH_";

static EMBEDDED: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../smart_agreement_library/library");

pub enum Library {
    Embedded,
    Path(PathBuf),
}

impl Library {
    pub fn from_opt(path: Option<String>) -> Self {
        match path {
            Some(p) => Library::Path(PathBuf::from(p)),
            None => Library::Embedded,
        }
    }

    fn read(&self, template: &str, file: &str) -> Result<String> {
        match self {
            Library::Embedded => {
                let rel = format!("{template}/{file}");
                let f = EMBEDDED
                    .get_file(&rel)
                    .ok_or_else(|| anyhow!("embedded template file `{rel}` not found"))?;
                Ok(f.contents_utf8()
                    .ok_or_else(|| anyhow!("embedded template file `{rel}` is not UTF-8"))?
                    .to_string())
            }
            Library::Path(base) => {
                let p = base.join(template).join(file);
                std::fs::read_to_string(&p).with_context(|| format!("reading {}", p.display()))
            }
        }
    }

    /// Read the first `agreements/agreement_rules_*.json` (sorted). Templates
    /// don't all name it `_1` (e.g. `_lane_proof_of_service_rideshare` starts at
    /// `_3`); only the first agreement is created, matching the sweettest.
    fn read_agreement_rules(&self, template: &str) -> Result<String> {
        let mut names: Vec<String> = match self {
            Library::Embedded => EMBEDDED
                .get_dir(format!("{template}/agreements"))
                .ok_or_else(|| anyhow!("embedded template `{template}` has no agreements/ dir"))?
                .files()
                .filter_map(|f| f.path().file_name()?.to_str().map(str::to_string))
                .collect(),
            Library::Path(base) => {
                let dir = base.join(template).join("agreements");
                std::fs::read_dir(&dir)
                    .with_context(|| format!("reading {}", dir.display()))?
                    .filter_map(|e| e.ok()?.file_name().into_string().ok())
                    .collect()
            }
        };
        names.retain(|n| n.starts_with("agreement_rules_") && n.ends_with(".json"));
        names.sort();
        let first = names.first().ok_or_else(|| {
            anyhow!("template `{template}` has no agreements/agreement_rules_*.json")
        })?;
        self.read(template, &format!("agreements/{first}"))
    }
}

/// The `SmartAgreement` shape parsed from `agreements/agreement_rules_1.json`,
/// before the progenitor's per-slot injection.
#[derive(Serialize)]
pub struct AgreementParts {
    pub title: String,
    pub input_rules: InputRules,
    pub roles: Vec<EARole>,
    pub executor_rules: ExecutorRules,
    pub tags: Vec<TagFilter>,
    pub permissions: PermissionSpace,
}

/// A template loaded from the library: the `CodeTemplate` to create, plus the
/// `SmartAgreement` parts to inject into and create against it.
#[derive(Serialize)]
pub struct LoadedTemplate {
    pub code_template: CodeTemplate,
    pub agreement: AgreementParts,
}

/// Load a `smart_agreement_library/library/<name>` template. Mirrors
/// `RaveTemplate::load`: msgpack the rhai source, read the signature + option
/// JSONs, and parse the single `agreements/agreement_rules_1.json`. Reading
/// `other_options.json` here is deliberate — the parked `templates.rs` loader
/// skipped it and hardcoded `one_time_run: false`.
pub fn load_template(lib: &Library, name: &str) -> Result<LoadedTemplate> {
    let execution_code = rmp_serde::to_vec(&lib.read(name, "execution_code.rhai")?)?;
    let runtime_input_signature: Value =
        serde_json::from_str(&lib.read(name, "runtime_input_signature.json")?)?;
    let output_signature: Value = serde_json::from_str(&lib.read(name, "output_signature.json")?)?;
    let agreement_definition_input: AgreementDefInput =
        serde_json::from_str(&lib.read(name, "agreement_definition_input.json")?)?;
    let other: OtherOptions = serde_json::from_str(&lib.read(name, "other_options.json")?)?;

    let code_template = CodeTemplate {
        title: name.to_string(),
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code,
        runtime_input_signature,
        output_signature,
        agreement_definition_input,
        one_time_run: other.one_time_run,
        aggregate_execution: other.aggregate_execution,
        permissions: other.permissions,
        tags: other.tags,
    };

    let rules: Value = serde_json::from_str(&lib.read_agreement_rules(name)?)?;
    let agreement = AgreementParts {
        title: rules["title"].as_str().unwrap_or_default().to_string(),
        input_rules: serde_json::from_value(rules["input_rules"].clone())
            .context("parsing input_rules")?,
        roles: serde_json::from_value(rules["roles"].clone()).context("parsing roles")?,
        executor_rules: serde_json::from_value(rules["executor_rules"].clone())
            .context("parsing executor_rules")?,
        tags: serde_json::from_value(rules.get("tags").cloned().unwrap_or_else(|| json!([])))
            .context("parsing tags")?,
        permissions: serde_json::from_value(
            rules
                .get("permissions")
                .cloned()
                .unwrap_or_else(|| json!({ "Default": null })),
        )
        .context("parsing permissions")?,
    };

    Ok(LoadedTemplate {
        code_template,
        agreement,
    })
}

/// Fixed-inject a runtime input: replace the rule named `name` with a `Fixed`
/// `value`. Errors if there is no such rule — the setup injections all replace an
/// existing placeholder, so a missing rule means the template drifted (mirrors
/// `authorize_role`'s fail-loud contract).
pub fn fixed_input(rules: &mut InputRules, name: &str, value: Value) -> Result<()> {
    let before = rules.0.len();
    rules.0.retain(|rule| rule.name != name);
    if rules.0.len() == before {
        bail!("no `{name}` input rule in the template agreement — refusing to inject a value it won't read");
    }
    rules.0.push(DataFetchInstruction {
        name: name.to_string(),
        instruction: Instruction::Fixed(value),
    });
    Ok(())
}

/// Authorize a role: set every `role_id` role's qualification to `Authorized([pk])`.
/// Errors if no role matches — silently leaving it `Any` would publish an open
/// role (any agent could fill it), so a wrong `role_id` must fail loudly.
pub fn authorize_role(roles: &mut [EARole], role_id: &str, pk: &AgentPubKeyB64) -> Result<()> {
    let mut authorized = 0;
    for role in roles.iter_mut() {
        if role.ct_role_id == role_id {
            role.qualification = RoleQualification::Authorized(vec![pk.clone()]);
            authorized += 1;
        }
    }
    if authorized == 0 {
        bail!(
            "no `{role_id}` role in the template agreement — refusing to publish it unauthorized"
        );
    }
    Ok(())
}

pub fn set_executor(executor_rules: &mut ExecutorRules, pk: AgentPubKeyB64) {
    *executor_rules = ExecutorRules::AuthorizedExecutor(pk);
}

pub fn fill_placeholders(value: &mut Value, fills: &[(&str, &str)]) -> Result<()> {
    let mut unfound: BTreeSet<&str> = fills.iter().map(|(placeholder, _)| *placeholder).collect();
    let mut nodes = vec![value];
    while let Some(node) = nodes.pop() {
        match node {
            Value::String(text) => {
                if let Some((placeholder, fill)) = fills.iter().find(|(p, _)| *p == text.as_str()) {
                    unfound.remove(placeholder);
                    *text = fill.to_string();
                }
            }
            Value::Array(items) => nodes.extend(items.iter_mut()),
            Value::Object(fields) => nodes.extend(fields.values_mut()),
            _ => {}
        }
    }
    ensure!(
        unfound.is_empty(),
        "the template holds no {}, so it has drifted from what this setup fills; refusing to \
         publish it without the value",
        unfound.iter().join(", ")
    );
    Ok(())
}

pub fn published_text(template: &LoadedTemplate) -> Result<String> {
    let code: String = rmp_serde::from_slice(&template.code_template.execution_code)
        .context("decoding the template's code")?;
    Ok(format!("{code}\n{}", serde_json::to_string(template)?))
}

pub fn unfilled_placeholders(template: &LoadedTemplate) -> Result<BTreeSet<String>> {
    let text = published_text(template)?;
    Ok(text
        .match_indices(PLACEHOLDER_PREFIX)
        .map(|(at, _)| {
            text[at..]
                .chars()
                .take_while(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || *c == '_')
                .collect()
        })
        .collect())
}

/// Create the code template, then the smart agreement against it; returns the
/// agreement's hash. Both externs are progenitor-gated — `agent` must be the
/// progenitor. Mirrors the sweettest `create_*_rave` creators.
///
/// The two zome calls are not atomic: if `create_smart_agreement` fails after the
/// `CodeTemplate` commits, that template is left orphaned on the source chain
/// (harmless, unreferenced) — Holochain has no client-side cross-call rollback.
pub async fn create_agreement(agent: &Ham, template: LoadedTemplate) -> Result<ActionHashB64> {
    let code_template_id: ActionHashB64 = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "create_code_template",
            template.code_template,
        )
        .await?;

    let a = template.agreement;
    let smart_agreement = SmartAgreement {
        title: a.title,
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template_id.into(),
        input_rules: a.input_rules,
        roles: a.roles,
        executor_rules: a.executor_rules,
        tags: a.tags,
        permissions: a.permissions,
    };

    let agreement_id: ActionHashB64 = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "create_smart_agreement",
            smart_agreement,
        )
        .await?;
    Ok(agreement_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    const PK: &str = "uhCAkIvv3yjHL18FjfMg1XWX-bDP8gUoQ0ySGpy74_t_ZKhuVFB-N";

    #[test]
    fn loads_template_from_embedded_library() {
        let t = load_template(
            &Library::Embedded,
            "__system_credit_limit_computation_holofuel",
        )
        .unwrap();
        assert_eq!(
            t.code_template.title,
            "__system_credit_limit_computation_holofuel"
        );
        assert!(!t.code_template.execution_code.is_empty());
        assert_eq!(t.agreement.title, "Global: credit check (HoloFuel)");
    }

    #[test]
    fn fixed_input_replaces_named_rule_once() {
        let mut t = load_template(
            &Library::Embedded,
            "__system_credit_limit_computation_holofuel",
        )
        .unwrap();
        fixed_input(
            &mut t.agreement.input_rules,
            "special_agents",
            Value::String(PK.to_string()),
        )
        .unwrap();
        let hits: Vec<_> = t
            .agreement
            .input_rules
            .0
            .iter()
            .filter(|r| r.name == "special_agents")
            .collect();
        assert_eq!(
            hits.len(),
            1,
            "exactly one special_agents rule after inject"
        );
        assert_eq!(
            hits[0].instruction,
            Instruction::Fixed(Value::String(PK.to_string()))
        );
    }

    #[test]
    fn fixed_input_errors_on_unknown_rule() {
        let mut t = load_template(
            &Library::Embedded,
            "__system_credit_limit_computation_holofuel",
        )
        .unwrap();
        // A wrong rule name must fail loudly, not silently append an ignored rule.
        assert!(fixed_input(
            &mut t.agreement.input_rules,
            "not_a_rule",
            Value::String(PK.to_string())
        )
        .is_err());
    }

    #[test]
    fn authorize_role_sets_oracle_qualification() {
        let mut t =
            load_template(&Library::Embedded, "_lane_credit_limit_adjustment_unyt").unwrap();
        let pk = AgentPubKeyB64::from_str(PK).unwrap();
        authorize_role(&mut t.agreement.roles, "oracle", &pk).unwrap();
        let oracle = t
            .agreement
            .roles
            .iter()
            .find(|r| r.ct_role_id == "oracle")
            .expect("template has an `oracle` role");
        assert_eq!(
            oracle.qualification,
            RoleQualification::Authorized(vec![pk])
        );
    }

    #[test]
    fn shipped_deposit_roles_admit_nobody() {
        let mut shipped = vec![];
        for template in EMBEDDED.dirs() {
            let name = template.path().to_str().unwrap();
            let Ok(t) = load_template(&Library::Embedded, name) else {
                continue;
            };
            for role in t.agreement.roles {
                if ["oracle", "bridging_agent"].contains(&role.ct_role_id.as_str()) {
                    assert_eq!(
                        role.qualification,
                        RoleQualification::Authorized(vec![]),
                        "{name} `{}`",
                        role.ct_role_id
                    );
                    shipped.push(format!("{name} {}", role.ct_role_id));
                }
            }
        }
        shipped.sort();
        assert_eq!(
            shipped,
            [
                "__system_credit_limit_adjustment oracle",
                "_automation_bridging_hf_2_infra bridging_agent",
                "_automation_bridging_hot_blockchain bridging_agent",
                "_lane_bridging_hf_2_infra bridging_agent",
                "_lane_bridging_hf_2_yf bridging_agent",
                "_lane_bridging_infra bridging_agent",
                "_lane_bridging_unyt bridging_agent",
                "_lane_bridging_yf bridging_agent",
                "_lane_credit_limit_adjustment_unyt oracle",
            ]
        );
    }

    #[test]
    fn set_executor_sets_authorized_executor() {
        let mut t =
            load_template(&Library::Embedded, "_automation_bridging_hot_blockchain").unwrap();
        let pk = AgentPubKeyB64::from_str(PK).unwrap();
        set_executor(&mut t.agreement.executor_rules, pk.clone());
        assert_eq!(
            t.agreement.executor_rules,
            ExecutorRules::AuthorizedExecutor(pk)
        );
    }

    #[test]
    fn fill_placeholders_fills_every_exact_occurrence() {
        let mut value = json!({
            "a": "SHOULD_BE_REPLACED_WITH_X",
            "b": ["SHOULD_BE_REPLACED_WITH_X", { "c": "SHOULD_BE_REPLACED_WITH_Y" }],
            "d": "within SHOULD_BE_REPLACED_WITH_X",
        });
        fill_placeholders(
            &mut value,
            &[
                ("SHOULD_BE_REPLACED_WITH_X", "x"),
                ("SHOULD_BE_REPLACED_WITH_Y", "y"),
            ],
        )
        .unwrap();
        assert_eq!(
            value,
            json!({
                "a": "x",
                "b": ["x", { "c": "y" }],
                "d": "within SHOULD_BE_REPLACED_WITH_X",
            })
        );
    }

    #[test]
    fn fill_placeholders_errors_on_a_placeholder_it_cannot_find() {
        let mut value = json!({ "a": "SHOULD_BE_REPLACED_WITH_X" });
        let err = fill_placeholders(
            &mut value,
            &[
                ("SHOULD_BE_REPLACED_WITH_X", "x"),
                ("SHOULD_BE_REPLACED_WITH_Y", "y"),
            ],
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("SHOULD_BE_REPLACED_WITH_Y"), "{err}");
        assert!(!err.contains("SHOULD_BE_REPLACED_WITH_X"), "{err}");
    }

    #[test]
    fn unfilled_placeholders_lists_what_the_library_ships_unfilled() {
        let unfilled = |name: &str| {
            unfilled_placeholders(&load_template(&Library::Embedded, name).unwrap()).unwrap()
        };
        assert_eq!(
            unfilled("__system_credit_limit_computation_holofuel"),
            BTreeSet::from(["SHOULD_BE_REPLACED_WITH_SPECIAL_AGENT_PUBKEY".to_string()])
        );
        assert_eq!(
            unfilled("_automation_bridging_hot_blockchain"),
            [
                "SHOULD_BE_REPLACED_WITH_BRIDGING_UNIT_NAME",
                "SHOULD_BE_REPLACED_WITH_ETH_NETWORK_NAME",
                "SHOULD_BE_REPLACED_WITH_LOCK_PAGE_URL",
                "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS",
                "SHOULD_BE_REPLACED_WITH_TRANSFER_IN_DESCRIPTION",
                "SHOULD_BE_REPLACED_WITH_TRANSFER_OUT_DESCRIPTION",
            ]
            .map(String::from)
            .into()
        );
        assert!(unfilled("__system_transaction_fee_collection").is_empty());
    }

    #[test]
    fn unfilled_placeholders_reads_every_part_of_a_template() {
        const PLANTED: &str = "SHOULD_BE_REPLACED_WITH_PLANTED";
        let plantings: [fn(&mut LoadedTemplate); 9] = [
            |t| {
                t.code_template.execution_code =
                    rmp_serde::to_vec(&format!("let x = \"{PLANTED}\";")).unwrap()
            },
            |t| t.code_template.runtime_input_signature["description"] = json!(PLANTED),
            |t| t.code_template.output_signature["description"] = json!(PLANTED),
            |t| t.code_template.agreement_definition_input.0["description"] = json!(PLANTED),
            |t| t.code_template.title = PLANTED.into(),
            |t| t.agreement.title = PLANTED.into(),
            |t| fixed_input(&mut t.agreement.input_rules, "receiver", json!(PLANTED)).unwrap(),
            |t| t.agreement.roles[0].description = PLANTED.into(),
            |t| t.agreement.tags.push(TagFilter::System(PLANTED.into())),
        ];
        for (at, plant) in plantings.iter().enumerate() {
            let mut t =
                load_template(&Library::Embedded, "__system_transaction_fee_collection").unwrap();
            plant(&mut t);
            assert_eq!(
                unfilled_placeholders(&t).unwrap(),
                BTreeSet::from([PLANTED.to_string()]),
                "planting {at}"
            );
        }
    }

    #[test]
    fn authorize_role_errors_on_unknown_role() {
        let mut t =
            load_template(&Library::Embedded, "_lane_credit_limit_adjustment_unyt").unwrap();
        let pk = AgentPubKeyB64::from_str(PK).unwrap();
        // A wrong role_id must fail loudly, not silently publish the role open.
        assert!(authorize_role(&mut t.agreement.roles, "not_a_role", &pk).is_err());
    }

    #[test]
    fn loads_template_whose_rules_arent_numbered_one() {
        // `_lane_proof_of_service_rideshare` ships agreement_rules_3/_4/_5, no _1;
        // the loader must still find one.
        let t = load_template(&Library::Embedded, "_lane_proof_of_service_rideshare").unwrap();
        assert_eq!(t.code_template.title, "_lane_proof_of_service_rideshare");
        assert!(!t.agreement.title.is_empty());
    }

    #[test]
    fn from_opt_selects_embed_or_path() {
        assert!(matches!(Library::from_opt(None), Library::Embedded));
        assert!(matches!(
            Library::from_opt(Some("/tmp/x".to_string())),
            Library::Path(_)
        ));
    }

    #[test]
    fn loads_template_from_filesystem_path() {
        let base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../smart_agreement_library/library");
        let t = load_template(
            &Library::Path(base),
            "__system_credit_limit_computation_holofuel",
        )
        .unwrap();
        assert_eq!(
            t.code_template.title,
            "__system_credit_limit_computation_holofuel"
        );
        assert!(!t.agreement.title.is_empty());
    }
}
