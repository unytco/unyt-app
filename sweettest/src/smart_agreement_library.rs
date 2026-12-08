use crate::test_env::TestEnv;
use crate::unyt_agent::UnytAgent;
use crate::zome_call_trait::TransactorZomeCalls;
use anyhow::{bail, Context, Result};
use holochain::prelude::*;
use rave_engine::types::entries::global::lanes::*;
use rave_engine::types::entries::*;
use rave_engine::types::tags::TagFilter;
use rave_engine::types::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::str::FromStr;
use std::time::Duration;
use unyt_cli::actions::holofuel::hot_bridge::HotBridgeNetwork;
pub use unyt_cli::actions::zome_call::global::UNIT_RECOVERY_TEMPLATE;
use zfuel::{fraction::Fraction, fuel::ZFuel};

/// `naming` or `on` turns this into the [`UnitFee`] a definition carries.
#[derive(Debug, Clone)]
pub struct FeeSetting {
    pub unit_index: UnitIndex,
    pub terms: FeeTerms,
}

pub fn fee_percent(unit_index: UnitIndex, percent: i64, trigger: &str) -> FeeSetting {
    FeeSetting {
        unit_index,
        terms: FeeTerms {
            spender_pay_percent: Fraction::new(percent, 100).expect("valid percent"),
            fee_cap: None,
            fee_trigger: ZFuel::from_str(trigger).expect("valid trigger"),
            exempt_agents: vec![],
        },
    }
}

impl FeeSetting {
    pub fn capped_at(mut self, cap: &str) -> Self {
        self.terms.fee_cap = Some(ZFuel::from_str(cap).expect("valid cap"));
        self
    }

    pub fn exempting(mut self, agents: &[&UnytAgent]) -> Self {
        self.terms.exempt_agents = agents.iter().map(|a| a.pubkey.clone().into()).collect();
        self
    }

    pub fn naming(self, unit_definition: ActionHashB64) -> UnitFee {
        self.terms.on_unit(self.unit_index, unit_definition)
    }

    /// `service_units` may be a lane's map as readily as the global definition's.
    pub fn on(self, service_units: &UnitIndexMap) -> Result<UnitFee> {
        let unit_definition = service_units
            .0
            .get(&self.unit_index.to_string())
            .with_context(|| {
                format!(
                    "no service unit at index {} to charge a fee on",
                    self.unit_index
                )
            })?
            .clone();
        Ok(self.naming(unit_definition))
    }
}

fn unit_fees_on(fee_settings: &[FeeSetting], service_units: &UnitIndexMap) -> Result<Vec<UnitFee>> {
    fee_settings
        .iter()
        .map(|setting| setting.clone().on(service_units))
        .collect()
}

/// Sets the network's transaction fees and waits until they are the fees in
/// force. A definition takes effect only when the one it replaces expires, so
/// writing them is not charging them, and every caller here goes on to measure
/// what is charged. Only for a network on a short window: see
/// `definition_window`.
pub async fn set_transaction_fees(
    progenitor: &UnytAgent,
    fee_settings: &[FeeSetting],
) -> Result<ActionHash> {
    let current = progenitor.get_current_global_definition().await?.result;
    let unit_fees = unit_fees_on(fee_settings, &current.lane_def.service_units)?;
    let mut global_definition = GlobalDefinition::from(current);
    global_definition
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees = unit_fees;

    let written = progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition,
            new_unit_definitions: vec![],
            migration: None,
        })
        .await?
        .expect();
    crate::definition_window::await_terms(progenitor).await?;
    Ok(written)
}

/// `unyt_cli`'s `LoadedTemplate` in all but where it reads from: this one loads
/// only from `CARGO_MANIFEST_DIR`. Importing that one would pull `unyt_cli` into
/// the test crate, and its `ham` git dependency with it.
#[derive(Debug, Clone)]
pub struct RaveTemplate {
    pub title: String,
    pub execution_code: Vec<u8>,
    pub runtime_input_signature: Value,
    pub output_signature: Value,
    pub agreement_definition_input: AgreementDefInput,
    pub one_time_run: bool,
    pub aggregate_execution: bool,
    pub permissions: PermissionSpace,
    pub agreements: Vec<AgreementTemplate>,
    pub tags: Vec<TagFilter>,
}

impl From<RaveTemplate> for CodeTemplate {
    fn from(rave: RaveTemplate) -> Self {
        Self {
            title: rave.title,
            version: semver::Version::new(0, 0, 0),
            execution_engine: ExecutionEngine::Rhai,
            execution_code: rave.execution_code,
            runtime_input_signature: rave.runtime_input_signature,
            output_signature: rave.output_signature,
            agreement_definition_input: rave.agreement_definition_input,
            one_time_run: rave.one_time_run,
            aggregate_execution: rave.aggregate_execution,
            permissions: rave.permissions,
            tags: rave.tags,
        }
    }
}

impl RaveTemplate {
    pub fn load(title: &str) -> Result<RaveTemplate> {
        let library_path = get_rave_library_path();
        let template_path = library_path.join(title);

        if !template_path.exists() {
            return Err(anyhow::anyhow!(
                "RAVE template '{title}' not found at path: {template_path:?}"
            ));
        }

        let execution_code_path = template_path.join("execution_code.rhai");
        let execution_code_str = fs::read_to_string(&execution_code_path)
            .context("Failed to read execution_code.rhai")?;

        let execution_code = rmp_serde::to_vec(&execution_code_str)?;

        let runtime_input_signature: Value = serde_json::from_str(&fs::read_to_string(
            template_path.join("runtime_input_signature.json"),
        )?)?;
        let output_signature: Value = serde_json::from_str(&fs::read_to_string(
            template_path.join("output_signature.json"),
        )?)?;
        let agreement_definition_input: AgreementDefInput = serde_json::from_str(
            &fs::read_to_string(template_path.join("agreement_definition_input.json"))?,
        )?;
        let other_options: OtherOptions = serde_json::from_str(&fs::read_to_string(
            template_path.join("other_options.json"),
        )?)?;

        let one_time_run = other_options.one_time_run;
        let aggregate_execution = other_options.aggregate_execution;
        let permissions = other_options.permissions;
        let tags = other_options.tags;

        let mut agreements = Vec::new();
        let agreements_path = template_path.join("agreements");
        if agreements_path.exists() {
            for entry in fs::read_dir(&agreements_path)? {
                let entry = entry?;
                let path = entry.path();
                if path.is_file()
                    && path
                        .file_name()
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .starts_with("agreement_rules_")
                    && path.extension().unwrap_or_default() == "json"
                {
                    let agreement_json: Value = serde_json::from_str(&fs::read_to_string(&path)?)?;

                    let agreement_template = AgreementTemplate {
                        title: agreement_json["title"].as_str().unwrap_or("").to_string(),
                        input_rules: serde_json::from_value(agreement_json["input_rules"].clone())
                            .context("Failed to parse input_rules")?,
                        roles: serde_json::from_value(agreement_json["roles"].clone())
                            .context("Failed to parse roles")?,
                        executor_rules: serde_json::from_value(
                            agreement_json["executor_rules"].clone(),
                        )
                        .context("Failed to parse executor_rules")?,
                        tags: serde_json::from_value(
                            agreement_json.get("tags").cloned().unwrap_or(json!([])),
                        )
                        .context("Failed to parse tags")?,
                        permissions: serde_json::from_value(
                            agreement_json
                                .get("permissions")
                                .cloned()
                                .unwrap_or(json!({"Default": null})),
                        )
                        .context("Failed to parse permissions")?,
                    };

                    agreements.push(agreement_template);
                }
            }
        }

        Ok(RaveTemplate {
            title: title.to_string(),
            execution_code,
            runtime_input_signature,
            output_signature,
            agreement_definition_input,
            one_time_run,
            aggregate_execution,
            permissions,
            agreements,
            tags,
        })
    }
    pub fn get_test_agreement() -> Result<RaveTemplate> {
        Self::load("aggregate_payment")
    }
}
/// `unyt_cli`'s `AgreementParts`, redeclared for the same reason as
/// [`RaveTemplate`].
#[derive(Debug, Clone)]
pub struct AgreementTemplate {
    pub title: String,
    pub input_rules: InputRules,
    pub roles: Vec<EARole>,
    pub executor_rules: ExecutorRules,
    pub tags: Vec<TagFilter>,
    pub permissions: PermissionSpace,
}

fn get_rave_library_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("smart_agreement_library/library")
}

pub async fn create_credit_limit_rave(
    progenitor: &UnytAgent,
    dynamic: bool,
    credit_limit: Option<HashMap<String, String>>,
) -> Result<ActionHash> {
    let rave_title = if dynamic {
        "__system_credit_limit_computation_dynamic"
    } else {
        "__system_credit_limit_computation"
    };

    let rave = RaveTemplate::load(rave_title)?;

    let code_template = CodeTemplate {
        title: rave.title,
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rave.execution_code,
        runtime_input_signature: rave.runtime_input_signature,
        output_signature: rave.output_signature,
        agreement_definition_input: rave.agreement_definition_input,
        one_time_run: rave.one_time_run,
        aggregate_execution: rave.aggregate_execution,
        permissions: rave.permissions,
        tags: rave.tags,
    };

    let code_template_hash = progenitor
        .create_code_template(code_template)
        .await?
        .expect();

    let agreement = &rave.agreements[0];

    let mut input_rules = agreement.input_rules.clone();

    if !dynamic {
        if let Some(limit) = credit_limit {
            input_rules.0.retain(|rule| rule.name != "credit_limit");
            input_rules.0.push(DataFetchInstruction {
                name: "credit_limit".to_string(),
                instruction: Instruction::Fixed(serde_json::to_value(limit).unwrap()),
            });
        }
    }

    let roles = agreement.roles.clone();
    let executor_rules = agreement.executor_rules.clone();
    let permissions = agreement.permissions.clone();

    let smart_agreement = SmartAgreement {
        title: agreement.title.clone(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template_hash,
        input_rules,
        roles,
        executor_rules,
        tags: vec![],
        permissions,
    };

    let smart_agreement_hash = progenitor
        .create_smart_agreement(smart_agreement)
        .await?
        .expect();

    Ok(smart_agreement_hash)
}

/// Create the Holofuel credit-limit RAVE
/// (`__system_credit_limit_computation_holofuel`): like the generic credit
/// agreement, but lifts the HoloFuel credit, index 0, of each of `special_agents`
/// by its own amount. `credit_limit` overrides the base.
pub async fn create_holofuel_credit_limit_rave(
    progenitor: &UnytAgent,
    special_agents: &[(AgentPubKey, &str)],
    credit_limit: Option<HashMap<String, String>>,
) -> Result<ActionHash> {
    let rave = RaveTemplate::load("__system_credit_limit_computation_holofuel")?;

    let code_template = CodeTemplate {
        title: rave.title,
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rave.execution_code,
        runtime_input_signature: rave.runtime_input_signature,
        output_signature: rave.output_signature,
        agreement_definition_input: rave.agreement_definition_input,
        one_time_run: rave.one_time_run,
        aggregate_execution: rave.aggregate_execution,
        permissions: rave.permissions,
        tags: rave.tags,
    };

    let code_template_hash = progenitor
        .create_code_template(code_template)
        .await?
        .expect();

    let agreement = &rave.agreements[0];
    let mut input_rules = agreement.input_rules.clone();

    // The script looks up `executor_pub_key`, which the engine sets from the
    // executing agent's `AgentPubKey::to_string()`, so key the map in that form.
    input_rules.0.retain(|rule| rule.name != "special_agents");
    input_rules.0.push(DataFetchInstruction {
        name: "special_agents".to_string(),
        instruction: Instruction::Fixed(
            special_agents
                .iter()
                .map(|(agent, amount)| (agent.to_string(), serde_json::json!({ "0": amount })))
                .collect::<serde_json::Map<_, _>>()
                .into(),
        ),
    });

    // Optionally override the base credit_limit (mirrors create_credit_limit_rave).
    if let Some(limit) = credit_limit {
        input_rules.0.retain(|rule| rule.name != "credit_limit");
        input_rules.0.push(DataFetchInstruction {
            name: "credit_limit".to_string(),
            instruction: Instruction::Fixed(serde_json::to_value(limit).unwrap()),
        });
    }

    let smart_agreement = SmartAgreement {
        title: agreement.title.clone(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template_hash,
        input_rules,
        roles: agreement.roles.clone(),
        executor_rules: agreement.executor_rules.clone(),
        tags: vec![],
        permissions: agreement.permissions.clone(),
    };

    let hash = progenitor
        .create_smart_agreement(smart_agreement)
        .await?
        .expect();
    Ok(hash)
}

pub async fn create_fee_collector_rave(
    progenitor: &UnytAgent,
    fee_collector: &UnytAgent,
) -> Result<ActionHash> {
    create_agreement_executed_by(
        progenitor,
        "__system_transaction_fee_collection",
        &fee_collector.pubkey,
    )
    .await
}

pub async fn create_agreement_executed_by(
    progenitor: &UnytAgent,
    title: &str,
    executor: &AgentPubKey,
) -> Result<ActionHash> {
    create_agreement(
        progenitor,
        title,
        Some(ExecutorRules::AuthorizedExecutor(executor.clone().into())),
    )
    .await
}

/// `title`'s first agreement, as the library ships it unless `executor_rules`
/// replaces its own.
pub async fn create_agreement(
    progenitor: &UnytAgent,
    title: &str,
    executor_rules: Option<ExecutorRules>,
) -> Result<ActionHash> {
    let rave = RaveTemplate::load(title)?;
    let agreement = rave.agreements[0].clone();
    let code_template_id = progenitor
        .create_code_template(CodeTemplate::from(rave))
        .await?
        .expect();
    Ok(progenitor
        .create_smart_agreement(SmartAgreement {
            title: agreement.title,
            version: semver::Version::new(0, 0, 0),
            code_template_id,
            input_rules: agreement.input_rules,
            roles: agreement.roles,
            executor_rules: executor_rules.unwrap_or(agreement.executor_rules),
            tags: agreement.tags,
            permissions: agreement.permissions,
        })
        .await?
        .expect())
}

/// Writes `migration` in the naming definition and waits until it is in force,
/// so only for a network on a short window.
pub async fn name_unit_recovery(
    progenitor: &UnytAgent,
    recovery_agent: &UnytAgent,
    migration: MigrationConfig,
) -> Result<UnitRecovery> {
    let recovery = UnitRecovery {
        agent: recovery_agent.pubkey.clone().into(),
        agreement: create_agreement_executed_by(
            progenitor,
            UNIT_RECOVERY_TEMPLATE,
            &recovery_agent.pubkey,
        )
        .await?
        .into(),
    };
    let mut global_definition =
        GlobalDefinition::from(progenitor.get_latest_global_definition().await?.result);
    global_definition.unit_recovery = Some(recovery.clone());
    progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition,
            new_unit_definitions: vec![],
            migration: Some(migration),
        })
        .await?
        .expect();
    crate::definition_window::await_terms(progenitor).await?;
    Ok(recovery)
}

/// The window a network gets when it never changes its terms mid-run: long
/// enough that nothing has to rotate to stay alive.
pub const SETTLED_WINDOW: Duration = Duration::from_secs(30 * 24 * 60 * 60);

pub async fn setup_global_definition(
    progenitor: &UnytAgent,
    fee_collector: &UnytAgent,
    credit_limit: Option<HashMap<String, String>>,
    fee_settings: Option<Vec<FeeSetting>>,
) -> Result<ActionHash> {
    setup_global_definition_with_window(
        progenitor,
        fee_collector,
        credit_limit,
        fee_settings,
        SETTLED_WINDOW,
    )
    .await
}

/// A network whose terms change while a test is running needs a short window:
/// a replacement takes effect only when the one it replaces expires. See
/// `definition_window`.
pub async fn setup_global_definition_with_window(
    progenitor: &UnytAgent,
    fee_collector: &UnytAgent,
    credit_limit: Option<HashMap<String, String>>,
    fee_settings: Option<Vec<FeeSetting>>,
    window: Duration,
) -> Result<ActionHash> {
    setup_global_definition_with_migration_window(
        progenitor,
        fee_collector,
        credit_limit,
        fee_settings,
        MigrationConfig::default(),
        window,
    )
    .await
}

/// `None` on a network with no definition yet, told apart from a failed read by the
/// extern's wire message.
async fn current_global_definition(progenitor: &UnytAgent) -> Result<Option<GlobalDefinitionExt>> {
    match progenitor.get_current_global_definition().await {
        Ok(current) => Ok(Some(current.result)),
        Err(e) if format!("{e:?}").contains("No Global Definition found") => Ok(None),
        Err(e) => Err(e),
    }
}

fn base_unit_charging(fee_settings: &[FeeSetting]) -> Result<Vec<NewUnit>> {
    match fee_settings {
        [] => Ok(vec![]),
        [fee] if fee.unit_index == 0 => Ok(vec![NewUnit {
            definition: UnitDefinition::base_unit(),
            fee: Some(fee.terms.clone()),
        }]),
        _ => bail!(
            "setup charges on the base unit it creates and nothing else exists yet, so it \
             cannot apply {:?}. Create the units first, then call `set_transaction_fees`.",
            fee_settings
                .iter()
                .map(|fee| fee.unit_index)
                .collect::<Vec<_>>()
        ),
    }
}

pub async fn setup_global_definition_with_migration_window(
    progenitor: &UnytAgent,
    fee_collector: &UnytAgent,
    credit_limit: Option<HashMap<String, String>>,
    fee_settings: Option<Vec<FeeSetting>>,
    migration: MigrationConfig,
    window: Duration,
) -> Result<ActionHash> {
    let credit_limit_rave = create_credit_limit_rave(progenitor, false, credit_limit).await?;
    let pay_transaction_fee_rave = create_fee_collector_rave(progenitor, fee_collector).await?;

    let fee_settings = fee_settings.unwrap_or_else(|| vec![fee_percent(0, 1, "1000")]);
    // A first write creates the base unit and its fee rides with it; re-publishing
    // creates none, so its fees name what the definition already holds.
    let (new_unit_definitions, unit_fees) = match current_global_definition(progenitor).await? {
        Some(current) => (
            vec![],
            unit_fees_on(&fee_settings, &current.lane_def.service_units)?,
        ),
        None => (base_unit_charging(&fee_settings)?, vec![]),
    };
    let global_definition = GlobalDefinition {
        lane_def: LaneDefinition {
            effective_start_date: Timestamp::now(),
            // On an update the DNA places this window at the expiry of the one it
            // replaces and keeps its length, so what this asks for is the length.
            expiration_date: (Timestamp::now() + window).unwrap(),
            service_units: UnitIndexMap::new(), // the write fills this in
            special_agents: CommonSpecialAgents {
                bridging_agent: AddressBook {
                    pub_key: progenitor.pubkey.clone().into(),
                    address_book_data: Value::Null,
                },
                reserver: None,
                ops_accounts: Vec::new(),
                service_infrastructure_account: None,
                unit_issuers: UnitIssuerMap::new(),
            },
            rave_agreements: CommonRAVEAgreements {
                credit_limit_adjustment: Some(credit_limit_rave.clone().into()),
                bridging_agreement: None,
                proof_of_service: credit_limit_rave.clone().into(),
            },
            additional_special_agents: Vec::new(),
            additional_rave_agreements: Vec::new(),
        },
        oracles: Oracles {
            pricing_oracle: None,
        },
        system_rave_agreements: SystemRAVEAgreements {
            compute_credit_limit: credit_limit_rave.clone().into(),
            compute_transaction_fee: TransactionFeeCompute {
                agreement: pay_transaction_fee_rave.into(),
                unit_fees,
            },
        },
        // The extern reads the top-level override below and ignores this field, so
        // the migration config has to ride there to be committed.
        migration: MigrationConfig::default(),
        unit_recovery: None,
    };

    let payload = InitializeGlobalDefinition {
        global_definition,
        new_unit_definitions,
        migration: Some(migration),
    };

    Ok(progenitor
        .initialize_global_definition(payload)
        .await?
        .expect())
}

/// Re-publish the running GlobalDefinition into the Holofuel *production*
/// configuration: swap `compute_credit_limit` for the Holofuel credit
/// agreement, which lifts each of `special_agents` by its own HoloFuel amount,
/// and name `reserver` the global lane's reserver on its own credit limit
/// adjustment, exempt from the base unit's fee. Unlike production, it also names
/// an ops account, so a definition carrying one is exercised.
/// Returns the new GD hash and sets it on `test_env`.
pub async fn setup_holofuel_production_global_definition(
    test_env: &mut TestEnv,
    special_agents: &[(AgentPubKey, &str)],
    reserver: &AgentPubKey,
    credit_limit: Option<HashMap<String, String>>,
) -> Result<ActionHash> {
    let holofuel_credit =
        create_holofuel_credit_limit_rave(test_env.progenitor(), special_agents, credit_limit)
            .await?;
    let reserving = create_agreement(
        test_env.progenitor(),
        "__system_credit_limit_adjustment",
        None,
    )
    .await?;

    let ops_agent: AgentPubKey = test_env.agents[1].pubkey.clone();
    let infra_agent: AgentPubKey = test_env.agents[2].pubkey.clone();

    republish_global_definition(test_env, |updated| {
        updated.system_rave_agreements.compute_credit_limit = holofuel_credit.into();
        updated.lane_def.special_agents.reserver = Some(AddressBook {
            pub_key: reserver.clone().into(),
            address_book_data: Value::Null,
        });
        updated.lane_def.rave_agreements.credit_limit_adjustment = Some(reserving.into());
        for fee in &mut updated
            .system_rave_agreements
            .compute_transaction_fee
            .unit_fees
        {
            if fee.unit_index == 0 {
                fee.exempt_agents.push(reserver.clone().into());
            }
        }
        updated.lane_def.special_agents.ops_accounts = vec![AddressBook {
            pub_key: ops_agent.into(),
            address_book_data: Value::Null,
        }];
        updated
            .lane_def
            .special_agents
            .service_infrastructure_account = Some(AddressBook {
            pub_key: infra_agent.into(),
            address_book_data: Value::Null,
        });
    })
    .await
}

/// Re-publish the running GlobalDefinition with `edit` applied. Returns the new
/// GD hash and sets it on `test_env`, so later phases name the current one.
pub async fn republish_global_definition(
    test_env: &mut TestEnv,
    edit: impl FnOnce(&mut GlobalDefinition),
) -> Result<ActionHash> {
    let progenitor = test_env.progenitor();
    let mut updated =
        GlobalDefinition::from(progenitor.get_current_global_definition().await?.result);
    edit(&mut updated);
    let gd = progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: updated,
            new_unit_definitions: vec![],
            migration: None,
        })
        .await?
        .expect();
    // A republished definition is not the one in force until the one it replaces
    // expires, and every caller here republishes so the new config applies.
    crate::definition_window::await_terms(progenitor).await?;
    test_env.global_definition = Some(gd.clone());
    Ok(gd)
}

/// The `aggregate_payment` agreement exactly as the library declares it, whose
/// `spender` role is `Any`. Narrowing a role to `Authorized` is a real gate on
/// who may park, so a test that wants one declares it at its own call site.
pub async fn setup_test_smart_agreement(
    agent: &crate::unyt_agent::UnytAgent,
) -> Result<ActionHash> {
    let rave = RaveTemplate::load("aggregate_payment")?;

    let code_template = CodeTemplate {
        title: rave.title,
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rave.execution_code,
        runtime_input_signature: rave.runtime_input_signature,
        output_signature: rave.output_signature,
        agreement_definition_input: rave.agreement_definition_input,
        one_time_run: rave.one_time_run,
        aggregate_execution: rave.aggregate_execution,
        permissions: rave.permissions,
        tags: rave.tags,
    };

    let code_template_hash = agent.create_code_template(code_template).await?.expect();

    let agreement = &rave.agreements[0];

    let roles = agreement.roles.clone();
    let input_rules = agreement.input_rules.clone();
    let executor_rules = agreement.executor_rules.clone();
    let tags = agreement.tags.clone();
    let permissions = agreement.permissions.clone();

    let smart_agreement = SmartAgreement {
        title: agreement.title.clone(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template_hash,
        input_rules,
        roles,
        executor_rules,
        tags,
        permissions,
    };

    let smart_agreement_hash = agent
        .create_smart_agreement(smart_agreement)
        .await?
        .expect();

    Ok(smart_agreement_hash)
}

pub async fn test_lane_definition(
    lane_admin: &crate::unyt_agent::UnytAgent,
    credit_limit_adjustment: ActionHash,
    bridging_agreement: Option<ActionHashB64>,
) -> Result<LaneInit> {
    let basic_properties = LaneBasicProperties {
        name: "_humm".to_string(),
        abbreviation: "HUMM".to_string(),
        description: "HUMM is a Lane for testing".to_string(),
        url: "https://example.com".to_string(),
        theme: "#084FA2".to_string(),
        lane_editors: vec![lane_admin.pubkey.clone().into()],
    };

    let definition = LaneDefinition {
        effective_start_date: Timestamp::now(),
        expiration_date: (Timestamp::now() + Duration::from_secs(30 * 24 * 60 * 60)).unwrap(),
        special_agents: CommonSpecialAgents {
            bridging_agent: AddressBook {
                pub_key: lane_admin.pubkey.clone().into(),
                address_book_data: Value::Null,
            },
            reserver: None,
            ops_accounts: Vec::new(),
            service_infrastructure_account: None,
            unit_issuers: UnitIssuerMap::new(),
        },
        rave_agreements: CommonRAVEAgreements {
            credit_limit_adjustment: Some(credit_limit_adjustment.clone().into()),
            bridging_agreement,
            proof_of_service: credit_limit_adjustment.into(),
        },
        additional_special_agents: Vec::new(),
        additional_rave_agreements: Vec::new(),
        service_units: UnitIndexMap::new(),
    };

    let unit_definitions = vec![
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: zfuel::fuel::Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "service unit 1".to_string(),
            unit_name: "service unit 1".to_string(),
            unit_description: "service unit 1".to_string(),
            unit_color: "#02b4b3".to_string(),
        },
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: zfuel::fuel::Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "service unit 2".to_string(),
            unit_name: "service unit 2".to_string(),
            unit_description: "service unit 2".to_string(),
            unit_color: "#02b4b3".to_string(),
        },
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: zfuel::fuel::Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "service unit 3".to_string(),
            unit_name: "service unit 3".to_string(),
            unit_description: "service unit 3".to_string(),
            unit_color: "#02b4b3".to_string(),
        },
        // Units 4–6 back the holo_hosting_pos agreement's gets + WindTunnel
        // placeholder dimensions (lane unit_definitions[0] = index 1, so these
        // land at indices 4, 5, 6).
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: zfuel::fuel::Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "service unit 4".to_string(),
            unit_name: "service unit 4".to_string(),
            unit_description: "service unit 4".to_string(),
            unit_color: "#02b4b3".to_string(),
        },
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: zfuel::fuel::Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "service unit 5".to_string(),
            unit_name: "service unit 5".to_string(),
            unit_description: "service unit 5".to_string(),
            unit_color: "#02b4b3".to_string(),
        },
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: zfuel::fuel::Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "service unit 6".to_string(),
            unit_name: "service unit 6".to_string(),
            unit_description: "service unit 6".to_string(),
            unit_color: "#02b4b3".to_string(),
        },
    ];

    Ok(LaneInit {
        basic_properties: basic_properties.clone(),
        definition: definition.clone(),
        unit_definitions: unit_definitions.clone(),
    })
}

pub async fn setup_test_lane(test_env: &TestEnv) -> Result<ActionHash> {
    // Index 1 preserves the historical default (the lane template
    // hard-coded `unyt_index = "1"`).
    let credit_limit_adjustment = setup_credit_limit_adjustment(
        test_env.progenitor(),
        &test_env.agents[0].pubkey,
        &test_env.agents[1].pubkey,
        1,
        None,
        None,
    )
    .await?;
    let bridging_agreement = setup_bridging_agreement(
        test_env.progenitor(),
        &test_env.agents[0].pubkey,
        None,
        None,
    )
    .await?;

    let lane_def = test_lane_definition(
        test_env.progenitor(),
        credit_limit_adjustment,
        Some(bridging_agreement.clone().into()),
    )
    .await?;
    let lane_definition_id = test_env
        .progenitor()
        .initialize_lane(lane_def)
        .await?
        .expect();
    Ok(lane_definition_id.into())
}
// ========== Complex RAVE Setup Utilities for blockchain_transfer and holo_hosting_pos ==========

/// A test's carry-forward wiring is only meaningful if the template actually reads
/// `previous_execution`, so a template that does not is the fixture being wrong.
fn require_carry_forward_from(input_rules: &mut InputRules, predecessor: &ActionHash) {
    assert!(
        input_rules.pull_previous_execution_from(predecessor),
        "this template has no previous_execution rule to point at a predecessor"
    );
}

/// `unyt_index` is injected both as an `Instruction::Fixed` input (consumed by
/// the Rhai script at `inputs.unyt_index.data`) and into the agreement
/// definition's `scheduler_properties.bridging_to.index` (read by
/// `__unyt_bridging_n2_oracle_deposit` to pick the UnitMap slot). The two
/// on-disk templates carry the same script body and parameterize `unyt_index`
/// identically; they differ only in their `permissions` scope and thus in
/// which validator path the RAVE takes:
///
/// - `_lane_credit_limit_adjustment_unyt` (Lane perms, the default) — must be
///   referenced from a `LaneDefinition.rave_agreements.credit_limit_adjustment`
///   that the rave's `lane_definitions` list carries. Used by per-lane setup
///   (`setup_test_lane`, `blockchain_transfer`, `configuration_and_datablob`,
///   and the production UI lane-creation flow).
/// - `__system_credit_limit_adjustment` (Global perms) — must be registered in
///   `GlobalDefinition.lane_def.rave_agreements.credit_limit_adjustment`. Used
///   by bridging setup, which already calls `initialize_global_definition`.
pub async fn setup_credit_limit_adjustment(
    progenitor: &crate::unyt_agent::UnytAgent,
    bridging_agent: &AgentPubKey,
    oracle: &AgentPubKey,
    unyt_index: u32,
    template_name: Option<&str>,
    carry_forward_from: Option<&ActionHash>,
) -> Result<ActionHash> {
    let template_name = template_name.unwrap_or("_lane_credit_limit_adjustment_unyt");
    let mut rave_template = RaveTemplate::load(template_name)?;

    // Override the bridging_to.index in the agreement definition so
    // `__unyt_bridging_n2_oracle_deposit` writes deposits to the correct UnitMap slot.
    if let Some(bridging_to) = rave_template
        .agreement_definition_input
        .0
        .get_mut("properties")
        .and_then(|v| v.get_mut("scheduler_properties"))
        .and_then(|v| v.get_mut("bridging_to"))
        .and_then(|v| v.as_object_mut())
    {
        bridging_to.insert("index".to_string(), serde_json::Value::from(unyt_index));
    }

    let code_template = CodeTemplate {
        title: rave_template.title,
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rave_template.execution_code,
        runtime_input_signature: rave_template.runtime_input_signature,
        output_signature: rave_template.output_signature,
        agreement_definition_input: rave_template.agreement_definition_input,
        one_time_run: rave_template.one_time_run,
        aggregate_execution: rave_template.aggregate_execution,
        permissions: rave_template.permissions,
        tags: rave_template.tags,
    };

    let code_template = progenitor
        .create_code_template(code_template)
        .await?
        .expect();

    let agreement = &rave_template.agreements[0];

    let mut roles = agreement.roles.clone();

    for role in &mut roles {
        if role.ct_role_id == "oracle" {
            role.qualification = RoleQualification::Authorized(vec![oracle.clone().into()]);
        } else if role.ct_role_id == "bridging_agent" {
            role.qualification = RoleQualification::Authorized(vec![bridging_agent.clone().into()]);
        }
    }

    let mut input_rules = agreement.input_rules.clone();
    // Override the Fixed `unyt_index` input rule with the caller-supplied value
    // (mirrors the `credit_limit` Fixed-override pattern earlier in this file).
    input_rules.0.retain(|rule| rule.name != "unyt_index");
    input_rules.0.push(DataFetchInstruction {
        name: "unyt_index".to_string(),
        instruction: Instruction::Fixed(serde_json::Value::String(unyt_index.to_string())),
    });
    if let Some(predecessor) = carry_forward_from {
        require_carry_forward_from(&mut input_rules, predecessor);
    }

    let executor_rules = agreement.executor_rules.clone();
    let tags = agreement.tags.clone();
    let permissions = agreement.permissions.clone();

    let smart_agreement = SmartAgreement {
        title: agreement.title.clone(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template,
        input_rules,
        roles,
        executor_rules,
        tags,
        permissions,
    };

    let smart_agreement_hash = progenitor
        .create_smart_agreement(smart_agreement)
        .await?
        .expect();

    Ok(smart_agreement_hash)
}

/// The vault the bridges `setup_bridging_agreement` publishes take deposits to.
pub fn bridge_lock_vault() -> Result<String> {
    Ok(HotBridgeNetwork::testnet()?.lock_vault().to_string())
}

pub async fn setup_bridging_agreement(
    progenitor: &crate::unyt_agent::UnytAgent,
    bridging_agent: &AgentPubKey,
    bridging_agreement_title: Option<&str>,
    carry_forward_from: Option<&ActionHash>,
) -> Result<ActionHash> {
    let mut rave_template = if let Some(bridging_agreement_title) = bridging_agreement_title {
        RaveTemplate::load(bridging_agreement_title)?
    } else {
        RaveTemplate::load("_lane_bridging_unyt")?
    };
    let mut input_rules = rave_template.agreements[0].input_rules.clone();
    if input_rules
        .0
        .iter()
        .any(|rule| rule.name == "lock_vault_address")
    {
        HotBridgeNetwork::testnet()?.fill(
            &mut input_rules,
            &mut rave_template.agreement_definition_input,
        )?;
    }

    let code_template = CodeTemplate {
        title: rave_template.title,
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rave_template.execution_code,
        runtime_input_signature: rave_template.runtime_input_signature,
        output_signature: rave_template.output_signature,
        agreement_definition_input: rave_template.agreement_definition_input,
        one_time_run: rave_template.one_time_run,
        aggregate_execution: rave_template.aggregate_execution,
        permissions: rave_template.permissions,
        tags: rave_template.tags,
    };

    let code_template = progenitor
        .create_code_template(code_template)
        .await?
        .expect();

    let agreement = &rave_template.agreements[0];

    let mut roles = agreement.roles.clone();

    for role in &mut roles {
        if role.ct_role_id == "bridging_agent" {
            role.qualification = RoleQualification::Authorized(vec![bridging_agent.clone().into()]);
        }
    }

    if let Some(predecessor) = carry_forward_from {
        require_carry_forward_from(&mut input_rules, predecessor);
    }
    let executor_rules = agreement.executor_rules.clone();
    let tags = agreement.tags.clone();
    let permissions = agreement.permissions.clone();

    let smart_agreement = SmartAgreement {
        title: agreement.title.clone(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template,
        input_rules,
        roles,
        executor_rules,
        tags,
        permissions,
    };

    let smart_agreement_hash = progenitor
        .create_smart_agreement(smart_agreement)
        .await?
        .expect();

    Ok(smart_agreement_hash)
}

pub async fn create_holo_hosting_pos(
    edge_node_customer: &crate::unyt_agent::UnytAgent,
    log_harvester: &crate::unyt_agent::UnytAgent,
    price_sheet_data_blob_hash: ActionHash,
) -> Result<ActionHash> {
    let rave_template = RaveTemplate::load("holo_hosting_proof_of_service")?;

    let code_template = CodeTemplate {
        title: rave_template.title,
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rave_template.execution_code,
        runtime_input_signature: rave_template.runtime_input_signature,
        output_signature: rave_template.output_signature,
        agreement_definition_input: rave_template.agreement_definition_input,
        one_time_run: rave_template.one_time_run,
        aggregate_execution: rave_template.aggregate_execution,
        permissions: rave_template.permissions,
        tags: rave_template.tags,
    };

    let code_template = edge_node_customer
        .create_code_template(code_template)
        .await?
        .expect();

    let agreement = &rave_template.agreements[0];

    let mut roles = agreement.roles.clone();

    for role in &mut roles {
        if role.ct_role_id == "log_harvester_spender" {
            role.qualification =
                RoleQualification::Authorized(vec![log_harvester.pubkey.clone().into()]);
        }
    }

    let mut input_rules = agreement.input_rules.clone();
    input_rules
        .0
        .retain(|rule| rule.name != "price_sheet_data_blob_hash");
    input_rules.0.push(DataFetchInstruction {
        name: "price_sheet_data_blob_hash".to_string(),
        instruction: Instruction::Fixed(price_sheet_data_blob_hash.clone().to_string().into()),
    });
    let executor_rules =
        ExecutorRules::AuthorizedExecutor(edge_node_customer.pubkey.clone().into());
    let tags = agreement.tags.clone();
    let permissions = agreement.permissions.clone();

    let smart_agreement = SmartAgreement {
        title: agreement.title.clone(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template,
        input_rules,
        roles,
        executor_rules,
        tags,
        permissions,
    };

    let smart_agreement_hash = edge_node_customer
        .create_smart_agreement(smart_agreement)
        .await?
        .expect();

    Ok(smart_agreement_hash)
}

/// Create a `lockbox` agreement with `locker` as the sole authorized executor
/// (locking requires a single successor). Returns the agreement id.
pub async fn create_lockbox(locker: &crate::unyt_agent::UnytAgent) -> Result<ActionHash> {
    let rave_template = RaveTemplate::load("lockbox")?;

    let code_template = CodeTemplate {
        title: rave_template.title,
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rave_template.execution_code,
        runtime_input_signature: rave_template.runtime_input_signature,
        output_signature: rave_template.output_signature,
        agreement_definition_input: rave_template.agreement_definition_input,
        one_time_run: rave_template.one_time_run,
        aggregate_execution: rave_template.aggregate_execution,
        permissions: rave_template.permissions,
        tags: rave_template.tags,
    };
    let code_template = locker.create_code_template(code_template).await?.expect();

    let agreement = &rave_template.agreements[0];
    let smart_agreement = SmartAgreement {
        title: agreement.title.clone(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template,
        input_rules: agreement.input_rules.clone(),
        roles: agreement.roles.clone(),
        executor_rules: ExecutorRules::AuthorizedExecutor(locker.pubkey.clone().into()),
        tags: agreement.tags.clone(),
        permissions: agreement.permissions.clone(),
    };
    Ok(locker
        .create_smart_agreement(smart_agreement)
        .await?
        .expect())
}

/// Test lane definition for blockchain transfer (with credit limit and bridging)
pub async fn test_lane_definition_with_rave_agreements(
    lane_admin: &crate::unyt_agent::UnytAgent,
    credit_limit_adjustment: ActionHash,
    bridging_agreement: Option<ActionHashB64>,
) -> Result<LaneInit> {
    let basic_properties = LaneBasicProperties {
        name: "_humm".to_string(),
        abbreviation: "HUMM".to_string(),
        description: "HUMM is a Lane for testing".to_string(),
        url: "https://example.com".to_string(),
        theme: "#084FA2".to_string(),
        lane_editors: vec![lane_admin.pubkey.clone().into()],
    };

    let definition = LaneDefinition {
        effective_start_date: Timestamp::now(),
        expiration_date: (Timestamp::now() + Duration::from_secs(30 * 24 * 60 * 60)).unwrap(), // + 30 days
        service_units: UnitIndexMap::new(),
        special_agents: CommonSpecialAgents {
            bridging_agent: AddressBook {
                pub_key: lane_admin.pubkey.clone().into(),
                address_book_data: Value::Null,
            },
            reserver: None,
            ops_accounts: Vec::new(),
            service_infrastructure_account: None,
            unit_issuers: UnitIssuerMap::new(),
        },
        rave_agreements: CommonRAVEAgreements {
            credit_limit_adjustment: Some(credit_limit_adjustment.clone().into()),
            bridging_agreement,
            proof_of_service: credit_limit_adjustment.into(),
        },
        additional_special_agents: vec![],
        additional_rave_agreements: vec![],
    };

    let unit_definitions = vec![
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: zfuel::fuel::Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "HF".to_string(),
            unit_name: "Fuel".to_string(),
            unit_description: "Fuel".to_string(),
            unit_color: "#02b4b3".to_string(),
        },
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: zfuel::fuel::Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "ETH".to_string(),
            unit_name: "ETH".to_string(),
            unit_description: "ETH".to_string(),
            unit_color: "#02b4b3".to_string(),
        },
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: zfuel::fuel::Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "MATIC".to_string(),
            unit_name: "MATIC".to_string(),
            unit_description: "MATIC".to_string(),
            unit_color: "#02b4b3".to_string(),
        },
    ];

    Ok(LaneInit {
        basic_properties,
        definition,
        unit_definitions,
    })
}

/// `script_prefix` is prepended to the template's execution code, for a
/// scenario that needs the same agreement to do something else first.
pub async fn create_verify_signature_rave(
    agent: &crate::unyt_agent::UnytAgent,
    script_prefix: &str,
) -> Result<ActionHash> {
    let rave_template = RaveTemplate::load("test_verify_signatures")?;

    let execution_code = if script_prefix.is_empty() {
        rave_template.execution_code
    } else {
        let code: String = rmp_serde::from_slice(&rave_template.execution_code)?;
        rmp_serde::to_vec(&format!("{script_prefix}\n{code}"))?
    };

    let code_template = CodeTemplate {
        title: rave_template.title,
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code,
        runtime_input_signature: rave_template.runtime_input_signature,
        output_signature: rave_template.output_signature,
        agreement_definition_input: rave_template.agreement_definition_input,
        one_time_run: rave_template.one_time_run,
        aggregate_execution: rave_template.aggregate_execution,
        permissions: rave_template.permissions,
        tags: rave_template.tags,
    };

    let code_template = agent.create_code_template(code_template).await?.expect();

    let agreement = &rave_template.agreements[0];

    let input_rules = agreement.input_rules.clone();
    let roles = agreement.roles.clone();
    let permissions = agreement.permissions.clone();

    let smart_agreement = SmartAgreement {
        title: agreement.title.clone(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template,
        input_rules,
        roles,
        executor_rules: ExecutorRules::AuthorizedExecutor(agent.pubkey.clone().into()),
        tags: vec![],
        permissions,
    };

    let smart_agreement_hash = agent
        .create_smart_agreement(smart_agreement)
        .await?
        .expect();

    Ok(smart_agreement_hash)
}

pub async fn setup_aggregate_requests(
    executor: &crate::unyt_agent::UnytAgent,
    spender: &crate::unyt_agent::UnytAgent,
) -> Result<ActionHash> {
    let rave_template = RaveTemplate::load("aggregate_requests")?;

    let code_template = CodeTemplate {
        title: rave_template.title,
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rave_template.execution_code,
        runtime_input_signature: rave_template.runtime_input_signature,
        output_signature: rave_template.output_signature,
        agreement_definition_input: rave_template.agreement_definition_input,
        one_time_run: rave_template.one_time_run,
        aggregate_execution: rave_template.aggregate_execution,
        permissions: rave_template.permissions,
        tags: rave_template.tags,
    };

    let code_template = executor.create_code_template(code_template).await?.expect();

    let agreement = &rave_template.agreements[0];

    let mut roles = agreement.roles.clone();

    for role in &mut roles {
        if role.ct_role_id == "spender" {
            role.qualification = RoleQualification::Authorized(vec![spender.pubkey.clone().into()]);
        }
    }

    let input_rules = agreement.input_rules.clone();
    let tags = agreement.tags.clone();
    let permissions = agreement.permissions.clone();

    let smart_agreement = SmartAgreement {
        title: agreement.title.clone(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: code_template,
        input_rules,
        roles,
        executor_rules: ExecutorRules::AuthorizedExecutor(executor.pubkey.clone().into()),
        tags,
        permissions,
    };

    let smart_agreement_hash = executor
        .create_smart_agreement(smart_agreement)
        .await?
        .expect();

    Ok(smart_agreement_hash)
}
