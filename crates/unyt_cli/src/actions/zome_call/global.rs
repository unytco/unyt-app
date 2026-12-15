use crate::actions::extend_windows::{
    check_until, extended_global, extension, window, Window, MAX_DAYS,
};
use crate::actions::holofuel::{reserve_hot_for_hf, GLOBAL_CREDIT_ADJUSTMENT, HF_INDEX};
use crate::actions::{expires, DAY_SECS};
use crate::library::{
    create_agreement, fixed_input, load_template, set_executor, Library, LoadedTemplate,
};
use crate::CommonOpts;
use crate::{ALLIANCE, TRANSACTOR};
use anyhow::{bail, Context, Result};
use ham::Ham;
use holochain_types::dna::{ActionHash, ActionHashB64, AgentPubKeyB64, DnaHashB64};
use holochain_types::prelude::Timestamp;
use rave_engine::types::entries::{
    GlobalDefinitionExt, LaneDefinition, MigrationConfig, PredecessorTrust, SystemRAVEAgreements,
    UnitDefinition, UnitDefinitionExt, UnitRecovery,
};
use rave_engine::types::ext_types::InitializeGlobalDefinition;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;

/// JSON view of the GD's [`MigrationConfig`](rave_engine::types::entries::MigrationConfig).
///
/// The on-chain `MigrationConfig` stores notaries as raw `holo_hash::AgentPubKey`,
/// which serde-serialize as a 39-byte integer array — useless to a downstream `jq`
/// reader. This mirror holds them as [`AgentPubKeyB64`], which serializes as the
/// base64 `uhCAk…` string the migration registry and the readiness gate compare
/// against. Field names
/// match the on-chain struct so a consumer reads one shape regardless of the source.
#[derive(Debug, Serialize, Deserialize)]
struct PredecessorTrustJson {
    dna_hash: DnaHashB64,
    notaries: Vec<AgentPubKeyB64>,
    threshold: u32,
}

#[derive(Debug, Serialize, Deserialize)]
struct MigrationConfigJson {
    #[serde(default)]
    closing_notaries: Vec<AgentPubKeyB64>,
    #[serde(default)]
    closing_threshold: u32,
    #[serde(default)]
    upgrade_targets: Vec<DnaHashB64>,
    #[serde(default)]
    opening_predecessors: Vec<PredecessorTrustJson>,
}

impl From<MigrationConfigJson> for MigrationConfig {
    fn from(j: MigrationConfigJson) -> Self {
        MigrationConfig {
            closing_notaries: j.closing_notaries.into_iter().map(Into::into).collect(),
            closing_threshold: j.closing_threshold,
            upgrade_targets: j.upgrade_targets.into_iter().map(Into::into).collect(),
            opening_predecessors: j
                .opening_predecessors
                .into_iter()
                .map(|p| PredecessorTrust {
                    dna_hash: p.dna_hash.into(),
                    notaries: p.notaries.into_iter().map(Into::into).collect(),
                    threshold: p.threshold,
                })
                .collect(),
        }
    }
}

/// JSON view of a [`GlobalDefinitionExt`] for machine consumption — the GD's action
/// hash plus its migration config under a `migration` key. The readiness gate's
/// `read_gd_migration_config` accepts either a bare migration object or a full GD
/// with a `.migration` field, so this wrapper feeds its `--source-gd` / `--target-gd`
/// inputs directly.
#[derive(Debug, Serialize)]
struct GlobalDefinitionJson {
    id: String,
    migration: MigrationConfigJson,
}

impl From<&MigrationConfig> for MigrationConfigJson {
    fn from(m: &MigrationConfig) -> Self {
        MigrationConfigJson {
            closing_notaries: to_b64(&m.closing_notaries),
            closing_threshold: m.closing_threshold,
            upgrade_targets: m
                .upgrade_targets
                .iter()
                .cloned()
                .map(DnaHashB64::from)
                .collect(),
            opening_predecessors: m
                .opening_predecessors
                .iter()
                .map(|p| PredecessorTrustJson {
                    dna_hash: DnaHashB64::from(p.dna_hash.clone()),
                    notaries: to_b64(&p.notaries),
                    threshold: p.threshold,
                })
                .collect(),
        }
    }
}

impl From<&GlobalDefinitionExt> for GlobalDefinitionJson {
    fn from(gd: &GlobalDefinitionExt) -> Self {
        GlobalDefinitionJson {
            id: gd.id.to_string(),
            migration: MigrationConfigJson::from(&gd.migration),
        }
    }
}

/// The pricing oracle as base64 — the on-chain `Oracles` holds a raw `AgentPubKey`.
#[derive(Debug, Serialize)]
struct OraclesJson {
    pricing_oracle: Option<AgentPubKeyB64>,
}

/// Full applied-config view of a [`GlobalDefinitionExt`] for `progenitor global get`,
/// with agent/hash keys as base64 (the raw `AgentPubKey`s in `oracles`/`migration`
/// would otherwise print as byte arrays, useless to `jq`). `lane_def` is the GD's
/// default lane template — its global bridging/infra agents + system agreements —
/// and is already base64/string-keyed throughout, so it serializes as-is.
#[derive(Debug, Serialize)]
struct GlobalConfigJson {
    id: String,
    lane_def: LaneDefinition,
    oracles: OraclesJson,
    system_rave_agreements: SystemRAVEAgreements,
    migration: MigrationConfigJson,
    unit_recovery: Option<UnitRecovery>,
}

impl From<&GlobalDefinitionExt> for GlobalConfigJson {
    fn from(gd: &GlobalDefinitionExt) -> Self {
        GlobalConfigJson {
            id: gd.id.to_string(),
            lane_def: gd.lane_def.clone(),
            oracles: OraclesJson {
                pricing_oracle: gd.oracles.pricing_oracle.clone().map(AgentPubKeyB64::from),
            },
            system_rave_agreements: gd.system_rave_agreements.clone(),
            migration: MigrationConfigJson::from(&gd.migration),
            unit_recovery: gd.unit_recovery.clone(),
        }
    }
}

fn to_b64<K>(keys: &[K]) -> Vec<AgentPubKeyB64>
where
    K: Clone,
    AgentPubKeyB64: From<K>,
{
    keys.iter().cloned().map(AgentPubKeyB64::from).collect()
}

/// The definition in force, or the newest: the one a write replaces, pending
/// while an edit waits for the window in force to end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Definition {
    Current,
    Latest,
}

impl Definition {
    pub(crate) fn zome_fn(self) -> &'static str {
        match self {
            Definition::Current => "get_current_global_definition",
            Definition::Latest => "get_latest_global_definition",
        }
    }
}

/// Reads a GlobalDefinition and prints its id and migration config as JSON to
/// stdout.
///
/// Output is pure JSON (no banner) so it pipes straight into `jq` — the readiness
/// gate SSHes a fleet node, runs this, and parses `.migration`. Agent keys are
/// emitted base64 so they compare equal to the registry's recorded notary keys.
pub async fn print_global_definition(value: CommonOpts, definition: Definition) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let result: GlobalDefinitionExt = agent
        .call_zome(ALLIANCE, TRANSACTOR, definition.zome_fn(), ())
        .await?;

    let json = GlobalDefinitionJson::from(&result);
    println!("{}", serde_json::to_string_pretty(&json)?);

    Ok(())
}

/// Read-modify-write through the DNA's one-channel rule: the newest GD is
/// read back as the payload's `global_definition` (its nested `.migration`
/// round-trips as-read, which the extern accepts), and the new config rides
/// ONLY the top-level `migration` override. Progenitor-only, like every other
/// GD write. The input file is either a bare migration object
/// (`{closing_notaries, closing_threshold, upgrade_targets,
/// opening_predecessors}`, base64 keys) or a full GD JSON with a `.migration`
/// field: the same two shapes the readiness gate reads.
pub async fn set_migration_config(value: CommonOpts, file: String, end: WindowEnd) -> Result<()> {
    let raw = std::fs::read_to_string(&file).with_context(|| format!("reading {file}"))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&raw).with_context(|| format!("parsing {file}"))?;
    let migration_value = parsed.get("migration").cloned().unwrap_or(parsed);
    let migration_json: MigrationConfigJson = serde_json::from_value(migration_value)
        .with_context(|| format!("{file} is not a migration config"))?;
    let migration: MigrationConfig = migration_json.into();

    let agent = Ham::connect(value.ham_config()?).await?;
    let newest = latest_global_definition(&agent).await?;
    let (payload, placed) = set_migration_payload(newest, migration, Timestamp::now(), end)?;
    write_definition(
        &agent,
        payload,
        &placed,
        "GlobalDefinition migration config applied.",
    )
    .await
}

async fn write_definition(
    agent: &Ham,
    payload: InitializeGlobalDefinition,
    placed: &Window,
    written: &str,
) -> Result<()> {
    let result: ActionHash = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "initialize_global_definition",
            payload,
        )
        .await?;

    println!("{written}");
    println!("Action Hash: {result:?}");
    println!(
        "It takes effect at {} and runs until {}.",
        placed.start, placed.expiry
    );

    Ok(())
}

/// The newest, not the one in force, since a write replaces the newest.
async fn latest_global_definition(agent: &Ham) -> Result<GlobalDefinitionExt> {
    agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_latest_global_definition", ())
        .await
}

pub const UNIT_RECOVERY_TEMPLATE: &str = "__system_unit_recovery";

pub async fn set_unit_recovery(
    value: CommonOpts,
    recovery_agent: AgentPubKeyB64,
    end: WindowEnd,
) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;
    let newest = latest_global_definition(&agent).await?;
    let placed = migration_window(&Window::of(&newest.lane_def), Timestamp::now(), end)?;
    if let Some(named) = already_named(&newest, &recovery_agent) {
        eprintln!(
            "The newest GlobalDefinition already names this recovery agent. Nothing written."
        );
        println!("{}", serde_json::to_string_pretty(named)?);
        return Ok(());
    }
    let template = recovery_template(&recovery_agent)?;
    name_new_agreement(
        &agent,
        newest,
        &placed,
        template,
        (
            "Unit recovery",
            "GlobalDefinition naming the recovery agent written.",
        ),
        |newest, placed, agreement| {
            let recovery = UnitRecovery {
                agent: recovery_agent,
                agreement,
            };
            with_unit_recovery(newest, placed, recovery)
        },
    )
    .await
}

async fn name_new_agreement(
    agent: &Ham,
    newest: GlobalDefinitionExt,
    placed: &Window,
    template: LoadedTemplate,
    (what, written): (&str, &str),
    naming: impl FnOnce(GlobalDefinitionExt, &Window, ActionHashB64) -> InitializeGlobalDefinition,
) -> Result<()> {
    let agreement = create_agreement(agent, template).await?;
    println!("{what} agreement: {agreement}");
    write_definition(
        agent,
        naming(newest, placed, agreement.clone()),
        placed,
        written,
    )
    .await
    .with_context(|| {
        format!(
            "The {} agreement {agreement} is published, but no definition names it",
            what.to_lowercase()
        )
    })
}

/// A new recovery agreement comes with a new agent: one agreement's recovered
/// credit and set do not carry to the next.
fn already_named<'a>(
    newest: &'a GlobalDefinitionExt,
    agent: &AgentPubKeyB64,
) -> Option<&'a UnitRecovery> {
    newest
        .unit_recovery
        .as_ref()
        .filter(|named| named.agent == *agent)
}

fn recovery_template(recovery_agent: &AgentPubKeyB64) -> Result<LoadedTemplate> {
    let mut template = load_template(&Library::Embedded, UNIT_RECOVERY_TEMPLATE)?;
    set_executor(
        &mut template.agreement.executor_rules,
        recovery_agent.clone(),
    );
    Ok(template)
}

fn with_unit_recovery(
    newest: GlobalDefinitionExt,
    placed: &Window,
    recovery: UnitRecovery,
) -> InitializeGlobalDefinition {
    let mut payload = extended_global(newest, placed, None);
    payload.global_definition.unit_recovery = Some(recovery);
    payload
}

pub async fn set_adjustment(
    value: CommonOpts,
    opening_total: String,
    end: WindowEnd,
) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;
    let newest = latest_global_definition(&agent).await?;
    let placed = migration_window(&Window::of(&newest.lane_def), Timestamp::now(), end)?;
    let template = adjustment_template(&newest, &opening_total)?;
    name_new_agreement(
        &agent,
        newest,
        &placed,
        template,
        (
            "Credit limit adjustment",
            "GlobalDefinition naming the credit limit adjustment written.",
        ),
        with_adjustment,
    )
    .await
}

fn adjustment_template(
    newest: &GlobalDefinitionExt,
    opening_total: &str,
) -> Result<LoadedTemplate> {
    let reserver = newest
        .lane_def
        .special_agents
        .reserver
        .as_ref()
        .context("The newest GlobalDefinition names no reserver")?;
    let mut template = load_template(&Library::Embedded, GLOBAL_CREDIT_ADJUSTMENT.template)?;
    reserve_hot_for_hf(&mut template)?;
    fixed_input(
        &mut template.agreement.input_rules,
        "opening_credit_limit",
        json!({ reserver.pub_key.to_string(): { HF_INDEX: opening_total } }),
    )?;
    Ok(template)
}

fn with_adjustment(
    newest: GlobalDefinitionExt,
    placed: &Window,
    agreement: ActionHashB64,
) -> InitializeGlobalDefinition {
    let mut payload = extended_global(newest, placed, None);
    payload
        .global_definition
        .lane_def
        .rave_agreements
        .credit_limit_adjustment = Some(agreement);
    payload
}

fn set_migration_payload(
    newest: GlobalDefinitionExt,
    migration: MigrationConfig,
    now: Timestamp,
    end: WindowEnd,
) -> Result<(InitializeGlobalDefinition, Window)> {
    let placed = migration_window(&Window::of(&newest.lane_def), now, end)?;
    Ok((extended_global(newest, &placed, Some(migration)), placed))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowEnd {
    KeepLength,
    Days(u32),
    Until(Timestamp),
}

/// The shortest length a write without `--days` or `--until` keeps, so the
/// global definition that replaces setup's minutes-long one runs a day. No
/// longer, because each edit queued behind it waits for it to end.
const STANDUP_WINDOW: Duration = Duration::from_secs(DAY_SECS);

/// Over a lapse, a `--days` or kept length runs past now, since a window
/// ending before the action writing it is refused. A replaced length past what
/// `--days` may ask for is refused: a window that recovered a lapse runs the
/// lapse as well, and every later edit would wait that long.
fn migration_window(replaced: &Window, now: Timestamp, end: WindowEnd) -> Result<Window> {
    let length = match end {
        WindowEnd::Until(until) => {
            check_until(now, until)?;
            return extension(replaced.expiry, until).with_context(|| {
                format!(
                    "--until {until} is not after {}, where the definition this replaces \
                     ends and this one would start",
                    replaced.expiry
                )
            });
        }
        WindowEnd::Days(days) => window(days),
        WindowEnd::KeepLength => {
            let replaced_length = replaced.length().context(
                "the definition this replaces has no length to keep: pass --days or --until",
            )?;
            if replaced_length > window(MAX_DAYS) {
                bail!(
                    "the definition this replaces runs more than the {MAX_DAYS} days a write may \
                     ask for: pass --days or --until"
                );
            }
            replaced_length.max(STANDUP_WINDOW)
        }
    };
    Ok(Window {
        start: replaced.expiry,
        expiry: expires(replaced.expiry.max(now), length)?,
    })
}

pub async fn add_global_units(value: CommonOpts, unit_definition: UnitDefinition) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let result: ActionHash = agent
        .call_zome(ALLIANCE, TRANSACTOR, "add_global_units", unit_definition)
        .await?;

    println!("Global Units Added:");
    println!("Action Hash: {:?}", result);

    Ok(())
}

pub async fn update_unit_def(value: CommonOpts, unit_definition: UnitDefinitionExt) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let result: ActionHash = agent
        .call_zome(ALLIANCE, TRANSACTOR, "update_unit_def", unit_definition)
        .await?;

    println!("Global Units Updated:");
    println!("Action Hash: {:?}", result);

    Ok(())
}

pub async fn get_global_units_details(value: CommonOpts) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let result: Vec<UnitDefinitionExt> = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_global_units_details", ())
        .await?;

    println!("{}", serde_json::to_string_pretty(&result)?);

    Ok(())
}

/// Reads the current GlobalDefinition and prints its applied config as JSON, with base64 keys.
pub async fn get_global_config(value: CommonOpts) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let result: GlobalDefinitionExt = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_current_global_definition", ())
        .await?;

    let json = GlobalConfigJson::from(&result);
    println!("{}", serde_json::to_string_pretty(&json)?);

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use holochain_client::AgentPubKey;
    use holochain_types::dna::DnaHash;
    use rave_engine::types::entries::Instruction;
    use std::str::FromStr;

    // Two valid base64 agent keys (the `uhCAk…` form a deploy-result records and the
    // migration registry / readiness gate compare against).
    const K1: &str = "uhCAkIvv3yjHL18FjfMg1XWX-bDP8gUoQ0ySGpy74_t_ZKhuVFB-N";
    const K2: &str = "uhCAkaCBxu-DgbmcQBUfmPdDmmPVIe0b-YlJaH4LcSYA6CMT_w-kb";

    // Round-trip a base64 key string into the raw `AgentPubKey` the on-chain
    // MigrationConfig actually stores (and which serde would otherwise emit as a
    // 39-byte integer array).
    fn raw_key(b64: &str) -> AgentPubKey {
        AgentPubKeyB64::from_str(b64).unwrap().into()
    }

    #[test]
    fn to_b64_emits_base64_strings_not_byte_arrays() {
        let keys = vec![raw_key(K1), raw_key(K2)];
        let json = serde_json::to_value(to_b64(&keys)).unwrap();
        // The whole point of the fix: each notary key is the base64 string, not the
        // raw byte sequence serde gives `holo_hash::AgentPubKey`.
        assert_eq!(json, serde_json::json!([K1, K2]));
    }

    #[test]
    fn global_config_json_emits_base64_oracle() {
        // `progenitor global get` must emit the pricing oracle as base64, not the
        // raw byte array serde gives `holo_hash::AgentPubKey`.
        let json = serde_json::to_value(OraclesJson {
            pricing_oracle: Some(AgentPubKeyB64::from_str(K1).unwrap()),
        })
        .unwrap();
        assert_eq!(json["pricing_oracle"], serde_json::json!(K1));
    }

    #[test]
    fn global_config_json_names_the_global_reserver_and_the_unit_recovery_with_base64_keys() {
        let json =
            serde_json::to_value(GlobalConfigJson::from(&naming(Some(recovery(5))))).unwrap();
        assert_eq!(
            json["lane_def"]["special_agents"]["reserver"]["pub_key"],
            serde_json::json!(AgentPubKeyB64::from(AgentPubKey::from_raw_32(vec![8; 32])))
        );
        assert_eq!(
            json["unit_recovery"],
            serde_json::json!({
                "agent": recovery(5).agent.to_string(),
                "agreement": recovery(5).agreement.to_string(),
            })
        );
    }

    #[test]
    fn migration_config_json_matches_readiness_shape() {
        let target = DnaHashB64::from(DnaHash::from_raw_36(vec![1; 36]));
        let pred = DnaHashB64::from(DnaHash::from_raw_36(vec![2; 36]));
        let cfg = MigrationConfigJson {
            closing_notaries: vec![
                AgentPubKeyB64::from_str(K1).unwrap(),
                AgentPubKeyB64::from_str(K2).unwrap(),
            ],
            closing_threshold: 2,
            upgrade_targets: vec![target.clone()],
            opening_predecessors: vec![PredecessorTrustJson {
                dna_hash: pred.clone(),
                notaries: vec![AgentPubKeyB64::from_str(K1).unwrap()],
                threshold: 1,
            }],
        };
        let json = serde_json::to_value(&cfg).unwrap();
        // Exact shape `check-migration-readiness.sh` parses from a bare migration object
        // (.closing_notaries / .closing_threshold / .upgrade_targets / .opening_predecessors).
        assert_eq!(
            json,
            serde_json::json!({
                "closing_notaries": [K1, K2],
                "closing_threshold": 2,
                "upgrade_targets": [target.to_string()],
                "opening_predecessors": [{
                    "dna_hash": pred.to_string(),
                    "notaries": [K1],
                    "threshold": 1,
                }],
            })
        );
    }

    #[test]
    fn global_definition_json_wraps_migration_under_migration_key() {
        let gd = GlobalDefinitionJson {
            id: "uhCkkSOMEACTIONHASH".to_string(),
            migration: MigrationConfigJson {
                closing_notaries: vec![AgentPubKeyB64::from_str(K1).unwrap()],
                closing_threshold: 1,
                upgrade_targets: vec![],
                opening_predecessors: vec![],
            },
        };
        let json = serde_json::to_value(&gd).unwrap();
        // The readiness gate accepts a full GD and reads `.migration`; assert the
        // wrapper exposes exactly that, with the migration fields + base64 keys.
        let migration = &json["migration"];
        assert_eq!(migration["closing_notaries"], serde_json::json!([K1]));
        assert_eq!(migration["closing_threshold"], 1);
        assert_eq!(migration["upgrade_targets"], serde_json::json!([]));
        assert_eq!(migration["opening_predecessors"], serde_json::json!([]));
        assert_eq!(json["id"], "uhCkkSOMEACTIONHASH");
    }

    const MINUTE: i64 = 60 * 1_000_000;
    const DAY: i64 = 24 * 60 * MINUTE;

    fn at(micros: i64) -> Timestamp {
        Timestamp::from_micros(micros)
    }

    fn window_from(start: i64, expiry: i64) -> Window {
        Window {
            start: at(start),
            expiry: at(expiry),
        }
    }

    #[test]
    fn set_migration_keeps_the_length_of_the_definition_it_replaces() {
        let settled = window_from(0, 30 * DAY);

        assert_eq!(
            migration_window(&settled, at(DAY), WindowEnd::KeepLength).unwrap(),
            window_from(30 * DAY, 60 * DAY)
        );
    }

    #[test]
    fn set_migration_replacing_setups_placeholder_runs_a_standup_window() {
        let setup = window_from(0, 5 * MINUTE);

        assert_eq!(
            migration_window(&setup, at(MINUTE), WindowEnd::KeepLength).unwrap(),
            window_from(5 * MINUTE, 5 * MINUTE + DAY)
        );
    }

    #[test]
    fn set_migration_days_choose_the_length() {
        let settled = window_from(0, 30 * DAY);

        assert_eq!(
            migration_window(&settled, at(DAY), WindowEnd::Days(7)).unwrap(),
            window_from(30 * DAY, 37 * DAY)
        );
        assert_eq!(
            migration_window(&window_from(0, 5 * MINUTE), at(MINUTE), WindowEnd::Days(1)).unwrap(),
            window_from(5 * MINUTE, 5 * MINUTE + DAY)
        );
    }

    #[test]
    fn set_migration_on_a_lapsed_network_reaches_the_length_past_now() {
        let lapsed = window_from(0, 30 * DAY);

        assert_eq!(
            migration_window(&lapsed, at(75 * DAY), WindowEnd::KeepLength).unwrap(),
            window_from(30 * DAY, 105 * DAY)
        );
    }

    #[test]
    fn set_migration_behind_a_pending_edit_takes_effect_after_it() {
        let pending = window_from(30 * DAY, 60 * DAY);

        assert_eq!(
            migration_window(&pending, at(DAY), WindowEnd::KeepLength).unwrap(),
            window_from(60 * DAY, 90 * DAY)
        );
    }

    #[test]
    fn set_migration_refuses_to_inherit_more_than_days_may_ask_for() {
        let recovered_a_lapse = window_from(30 * DAY, 121 * DAY);

        let refused =
            migration_window(&recovered_a_lapse, at(100 * DAY), WindowEnd::KeepLength).unwrap_err();
        assert!(
            refused.to_string().contains("pass --days or --until"),
            "{refused}"
        );
        let an_hour_over = window_from(30 * DAY, 120 * DAY + 60 * MINUTE);
        assert!(migration_window(&an_hour_over, at(100 * DAY), WindowEnd::KeepLength).is_err());
        assert_eq!(
            migration_window(
                &window_from(30 * DAY, 120 * DAY),
                at(100 * DAY),
                WindowEnd::KeepLength
            )
            .unwrap(),
            window_from(120 * DAY, 210 * DAY)
        );
        assert_eq!(
            migration_window(&recovered_a_lapse, at(100 * DAY), WindowEnd::Days(30)).unwrap(),
            window_from(121 * DAY, 151 * DAY)
        );
    }

    #[test]
    fn set_migration_until_runs_from_where_the_replaced_one_ends_to_until() {
        let setup = window_from(0, 5 * MINUTE);
        let lapsed = window_from(0, 30 * DAY);

        assert_eq!(
            migration_window(&setup, at(MINUTE), WindowEnd::Until(at(14 * DAY))).unwrap(),
            window_from(5 * MINUTE, 14 * DAY)
        );
        assert_eq!(
            migration_window(&lapsed, at(75 * DAY), WindowEnd::Until(at(80 * DAY))).unwrap(),
            window_from(30 * DAY, 80 * DAY)
        );
    }

    #[test]
    fn set_migration_refuses_an_until_at_or_before_the_replaced_one_ends() {
        let pending = window_from(30 * DAY, 60 * DAY);

        for until in [60 * DAY, 45 * DAY] {
            let refused =
                migration_window(&pending, at(DAY), WindowEnd::Until(at(until))).unwrap_err();
            assert!(
                refused
                    .to_string()
                    .contains("where the definition this replaces ends"),
                "{refused}"
            );
        }
        assert_eq!(
            migration_window(&pending, at(DAY), WindowEnd::Until(at(60 * DAY + 1))).unwrap(),
            window_from(60 * DAY, 60 * DAY + 1)
        );
    }

    #[test]
    fn set_migration_refuses_an_until_extend_windows_refuses() {
        let lapsed = window_from(0, 30 * DAY);
        let now = at(75 * DAY);
        let furthest = 75 * DAY + 90 * DAY;

        let past = migration_window(&lapsed, now, WindowEnd::Until(now)).unwrap_err();
        assert!(past.to_string().contains("is not after now"), "{past}");
        let too_far =
            migration_window(&lapsed, now, WindowEnd::Until(at(furthest + 1))).unwrap_err();
        assert!(
            too_far.to_string().contains("more than 90 days"),
            "{too_far}"
        );
        assert_eq!(
            migration_window(&lapsed, now, WindowEnd::Until(at(furthest))).unwrap(),
            window_from(30 * DAY, furthest)
        );
    }

    #[test]
    fn set_migration_measures_until_ninety_days_from_now_even_behind_a_pending_edit() {
        let pending = window_from(30 * DAY, 60 * DAY);
        let now = at(DAY);
        let furthest = DAY + 90 * DAY;

        let refused =
            migration_window(&pending, now, WindowEnd::Until(at(furthest + 1))).unwrap_err();
        assert!(
            refused.to_string().contains("more than 90 days"),
            "{refused}"
        );
        assert_eq!(
            migration_window(&pending, now, WindowEnd::Until(at(furthest))).unwrap(),
            window_from(60 * DAY, furthest)
        );
    }

    #[test]
    fn set_migration_writes_its_override_in_its_window() {
        let newest = crate::actions::extend_windows::tests::global(at(0), at(30 * DAY));
        let migration = MigrationConfig {
            closing_threshold: 2,
            ..newest.migration.clone()
        };
        let reserver = newest.lane_def.special_agents.reserver.clone();
        assert!(reserver.is_some());

        let (payload, placed) =
            set_migration_payload(newest, migration.clone(), at(DAY), WindowEnd::KeepLength)
                .unwrap();

        assert_eq!(
            payload.global_definition.lane_def.special_agents.reserver,
            reserver
        );

        assert_eq!(payload.migration, Some(migration));
        assert_eq!(placed, window_from(30 * DAY, 60 * DAY));
        assert_eq!(Window::of(&payload.global_definition.lane_def), placed);
    }

    fn recovery(agent: u8) -> UnitRecovery {
        UnitRecovery {
            agent: AgentPubKey::from_raw_32(vec![agent; 32]).into(),
            agreement: ActionHash::from_raw_32(vec![agent; 32]).into(),
        }
    }

    fn naming(recovery: Option<UnitRecovery>) -> GlobalDefinitionExt {
        GlobalDefinitionExt {
            unit_recovery: recovery,
            ..crate::actions::extend_windows::tests::global(at(0), at(30 * DAY))
        }
    }

    #[test]
    fn a_recovery_write_names_it_in_its_window_and_keeps_the_rest() {
        let placed = window_from(30 * DAY, 60 * DAY);
        for newest in [naming(Some(recovery(6))), naming(None)] {
            let payload = with_unit_recovery(newest.clone(), &placed, recovery(5));
            assert_eq!(payload.global_definition.unit_recovery, Some(recovery(5)));
            assert_eq!(payload.migration, None);
            assert_eq!(
                payload.global_definition.lane_def.special_agents.reserver,
                newest.lane_def.special_agents.reserver
            );
            assert_eq!(Window::of(&payload.global_definition.lane_def), placed);
        }
    }

    #[test]
    fn set_recovery_until_writes_the_requested_end_and_keeps_the_recovery_it_names() {
        let newest = naming(Some(recovery(6)));
        let placed = migration_window(
            &Window::of(&newest.lane_def),
            at(DAY),
            WindowEnd::Until(at(40 * DAY)),
        )
        .unwrap();

        let payload = with_unit_recovery(newest.clone(), &placed, recovery(5));

        assert_eq!(
            Window::of(&payload.global_definition.lane_def),
            window_from(30 * DAY, 40 * DAY)
        );
        assert_eq!(payload.global_definition.unit_recovery, Some(recovery(5)));
        assert_eq!(payload.migration, None);
        let mut rest = payload.global_definition;
        rest.lane_def.effective_start_date = newest.lane_def.effective_start_date;
        rest.lane_def.expiration_date = newest.lane_def.expiration_date;
        rest.unit_recovery = newest.unit_recovery.clone();
        assert_eq!(
            serde_json::to_value(&rest).unwrap(),
            serde_json::to_value(rave_engine::types::GlobalDefinition::from(newest)).unwrap()
        );
    }

    #[test]
    fn set_recovery_writes_nothing_for_the_agent_already_named() {
        let named = naming(Some(recovery(5)));
        assert_eq!(
            already_named(&named, &recovery(5).agent),
            Some(&recovery(5))
        );
        assert_eq!(already_named(&named, &recovery(6).agent), None);
        assert_eq!(already_named(&naming(None), &recovery(5).agent), None);
    }

    #[test]
    fn set_recovery_publishes_the_shipped_agreement_its_agent_runs() {
        let agent = recovery(5).agent;
        let template = recovery_template(&agent).unwrap();
        assert!(crate::library::unfilled_placeholders(&template)
            .unwrap()
            .is_empty());
        let agreement = &template.agreement;
        assert_eq!(
            agreement.executor_rules,
            rave_engine::types::ExecutorRules::AuthorizedExecutor(agent)
        );
        assert!(agreement.roles.is_empty());
        assert_eq!(
            serde_json::to_value(&agreement.input_rules).unwrap(),
            serde_json::json!([
                { "name": "call_method", "instruction": "ExecutorProvided" },
                { "name": "evidence", "instruction": "ExecutorProvided" },
                { "name": "previous_execution", "instruction": { "Custom": "GetPreviousExecution" } },
            ])
        );
    }

    #[test]
    fn set_adjustment_publishes_setups_adjustment_opening_the_reserver_and_names_it_keeping_the_rest(
    ) {
        let newest = crate::actions::extend_windows::tests::global(at(0), at(30 * DAY));
        let reserver = newest
            .lane_def
            .special_agents
            .reserver
            .clone()
            .expect("the fixture names a reserver")
            .pub_key;
        let template = adjustment_template(&newest, "1234.5").unwrap();
        let rule = |name: &str| {
            template
                .agreement
                .input_rules
                .0
                .iter()
                .find(|rule| rule.name == name)
                .map(|rule| rule.instruction.clone())
        };
        assert_eq!(
            rule("opening_credit_limit"),
            Some(Instruction::Fixed(
                json!({ reserver.to_string(): { "0": "1234.5" } })
            ))
        );
        assert_eq!(
            rule("reserve_units"),
            Some(Instruction::Fixed(
                json!({ "debit_unit_index": "1", "credit_unit_index": "0" })
            ))
        );

        let mut no_reserver = newest.clone();
        no_reserver.lane_def.special_agents.reserver = None;
        let refused = adjustment_template(&no_reserver, "1").err().unwrap();
        assert!(
            refused.to_string().contains("names no reserver"),
            "{refused}"
        );

        let placed = window_from(30 * DAY, 60 * DAY);
        let agreement = ActionHashB64::from(ActionHash::from_raw_32(vec![9; 32]));
        let payload = with_adjustment(newest.clone(), &placed, agreement.clone());
        assert_eq!(payload.migration, None);
        assert_eq!(Window::of(&payload.global_definition.lane_def), placed);
        let mut rest = payload.global_definition;
        assert_eq!(
            rest.lane_def.rave_agreements.credit_limit_adjustment,
            Some(agreement)
        );
        rest.lane_def.effective_start_date = newest.lane_def.effective_start_date;
        rest.lane_def.expiration_date = newest.lane_def.expiration_date;
        rest.lane_def.rave_agreements.credit_limit_adjustment = newest
            .lane_def
            .rave_agreements
            .credit_limit_adjustment
            .clone();
        assert_eq!(
            serde_json::to_value(&rest).unwrap(),
            serde_json::to_value(rave_engine::types::GlobalDefinition::from(newest)).unwrap()
        );
    }

    #[test]
    fn a_definition_with_no_window_is_refused() {
        assert!(migration_window(&window_from(DAY, DAY), at(0), WindowEnd::KeepLength).is_err());
        assert!(migration_window(&window_from(DAY, 0), at(0), WindowEnd::KeepLength).is_err());
    }
}
