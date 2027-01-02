//! `progenitor holofuel setup` stands up the HoloFuel network: two lanes
//! (Holo Hosting + WindTunnel), seven units, six agreements, and a fee on the
//! base unit.

pub mod hot_bridge;

use crate::library::{
    authorize_role, create_agreement, fixed_input, load_template, set_executor,
    unfilled_placeholders, Library, LoadedTemplate,
};
use crate::predecessor_agreements::{CarriedState, PredecessorAgreements};
use crate::CommonOpts;
use crate::{ALLIANCE, TRANSACTOR};
use anyhow::{anyhow, bail, ensure, Context, Result};
use ham::Ham;
use holochain_types::dna::{ActionHashB64, AgentPubKey, AgentPubKeyB64};
use holochain_types::prelude::Timestamp;
use hot_bridge::{HotBridgeArgs, HotBridgeNetwork};
use itertools::Itertools;
use rave_engine::types::*;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::str::FromStr;
use std::time::Duration;
use zfuel::fraction::Fraction;
use zfuel::fuel::{Precision, ZFuel};

use super::expires;

/// Shared by the global definition and both lanes. Short, because what replaces
/// them (`global set-migration` for the global definition, `extend-windows` for
/// the lanes) takes effect only once it ends. Once it ends, every write citing
/// one not yet replaced is refused until it is.
const SETUP_WINDOW: Duration = Duration::from_secs(5 * 60);

const BASE_UNIT_FEE_PERCENT: i64 = 0;
const BASE_UNIT_FEE_CAP: Option<&str> = None;
const BASE_UNIT_FEE_TRIGGER: &str = "100";

// The DNA indexes units in creation order: the global definition creates `HF`,
// then the Holo Hosting lane creates `HOT` as its first unit.
pub(crate) const HF_INDEX: &str = "0";
const HOT_INDEX: &str = "1";

/// The agent keys, and each special agent's HF amount, that a setup run is
/// parameterized by (setup.md §Agent inputs).
/// `progenitor` is the connected agent; the rest arrive as `--flags`.
#[derive(Debug, PartialEq)]
struct AgentKeys {
    progenitor: AgentPubKeyB64,
    hot_reserver: AgentPubKeyB64,
    hot_bridging_agent: AgentPubKeyB64,
    windtunnel_admin: AgentPubKeyB64,
    pricing_oracle: AgentPubKeyB64,
    fee_collector: AgentPubKeyB64,
    oracle: AgentPubKeyB64,
    special_agents: BTreeMap<AgentPubKeyB64, String>,
    global_infra: AgentPubKeyB64,
    holo_hosting_infra: AgentPubKeyB64,
    windtunnel_infra: AgentPubKeyB64,
}

#[derive(Serialize, Clone)]
struct AgreementIds {
    fee: ActionHashB64,
    credit: ActionHashB64,
    global_credit_adjustment: ActionHashB64,
    lane_credit_adjustment: ActionHashB64,
    hot_bridge: ActionHashB64,
    proof_of_service: ActionHashB64,
}

/// One agreement this setup publishes: the library template it is built from, and
/// the name the predecessor-agreement map keys it under.
///
/// The map's role names are the on-chain field names it was read off, so a role
/// pairs with the field its hash lands in, not with the local binding that happens
/// to look like it. `credit` COMPUTES a credit limit and is therefore
/// `compute_credit_limit`, while `lane_credit_adjustment` ADJUSTS one and is
/// therefore `credit_limit_adjustment`.
/// `role_names_are_the_fields_the_agreements_land_in` holds the whole table against
/// `build_gd` and the lane builders.
pub(crate) struct AgreementSpec {
    role: &'static str,
    pub(crate) template: &'static str,
}

const FEE: AgreementSpec = AgreementSpec {
    role: "compute_transaction_fee",
    template: "__system_transaction_fee_collection",
};
const CREDIT: AgreementSpec = AgreementSpec {
    role: "compute_credit_limit",
    template: "__system_credit_limit_computation_holofuel",
};
/// The carry-forward map names the global lane's agreements under `lane_default`.
pub(crate) const GLOBAL_CREDIT_ADJUSTMENT: AgreementSpec = AgreementSpec {
    role: "lane_default.credit_limit_adjustment",
    template: "__system_credit_limit_adjustment",
};
const LANE_CREDIT_ADJUSTMENT: AgreementSpec = AgreementSpec {
    role: "credit_limit_adjustment",
    template: "_lane_credit_limit_adjustment_unyt",
};
const HOT_BRIDGE: AgreementSpec = AgreementSpec {
    role: "bridging_agreement",
    template: "_automation_bridging_hot_blockchain",
};
const PROOF_OF_SERVICE: AgreementSpec = AgreementSpec {
    role: "proof_of_service",
    template: "_lane_proof_of_service",
};

const SPECS: [&AgreementSpec; 6] = [
    &FEE,
    &CREDIT,
    &GLOBAL_CREDIT_ADJUSTMENT,
    &LANE_CREDIT_ADJUSTMENT,
    &HOT_BRIDGE,
    &PROOF_OF_SERVICE,
];

impl AgreementIds {
    fn by_role(&self) -> [(&'static str, &ActionHashB64); 6] {
        [
            (FEE.role, &self.fee),
            (CREDIT.role, &self.credit),
            (
                GLOBAL_CREDIT_ADJUSTMENT.role,
                &self.global_credit_adjustment,
            ),
            (LANE_CREDIT_ADJUSTMENT.role, &self.lane_credit_adjustment),
            (HOT_BRIDGE.role, &self.hot_bridge),
            (PROOF_OF_SERVICE.role, &self.proof_of_service),
        ]
    }
}

/// What one agreement this run published was told about its predecessor. Reported
/// for every agreement, not only the ones that carried something: "published from
/// zero under the escape hatch" and "has nothing to carry" are different networks
/// and an operator reads them off this record.
#[derive(Serialize, Debug)]
struct CarryForwardRow {
    role: &'static str,
    agreement: ActionHashB64,
    carried: CarriedState,
}

/// The carry-forward half of a standup's output: which predecessor fleet the map
/// claims to come from, and what each agreement was told.
#[derive(Serialize)]
struct CarryForwardReport {
    predecessor: Value,
    agreements: Vec<CarryForwardRow>,
}

// --- baked units (setup.md §Service units) ---

fn monetary(
    symbol: &str,
    name: &str,
    description: &str,
    color: &str,
    is_external: bool,
) -> UnitDefinition {
    UnitDefinition {
        unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
            precision: Precision::DEFAULT,
            is_external,
        }),
        unit_symbol: symbol.into(),
        unit_name: name.into(),
        unit_description: description.into(),
        unit_color: color.into(),
    }
}

fn measurement(symbol: &str, name: &str, description: &str, color: &str) -> UnitDefinition {
    UnitDefinition {
        unit_type: UnytType::MeasurementUnit(MeasurementUnitProperties {
            precision: Precision::DEFAULT,
        }),
        unit_symbol: symbol.into(),
        unit_name: name.into(),
        unit_description: description.into(),
        unit_color: color.into(),
    }
}

/// The global base unit, seeded by the GD init.
fn hf() -> UnitDefinition {
    monetary("HF", "HoloFuel", "Base Unit", "#1a5fb4", false)
}

fn holo_hosting_units() -> Vec<UnitDefinition> {
    vec![
        monetary(
            "HOT",
            "Holo Token",
            "Holo network utility token",
            "#02b4b3",
            true,
        ),
        measurement("GP", "Gossip", "Gossip measurement unit", "#4a90d9"),
        measurement("ST", "Storage", "Storage measurement unit", "#e6a532"),
        measurement("GETS", "DHT-Gets", "DHT-Gets measurement unit", "#7b5ea7"),
    ]
}

fn windtunnel_units() -> Vec<UnitDefinition> {
    vec![
        measurement(
            "WTUP",
            "Wind Tunnel Uptime",
            "node availability — seconds online and able to run tests",
            "#8ff0a4",
        ),
        measurement(
            "WTRUN",
            "Wind Tunnel Run",
            "test usage — total seconds spent running test",
            "#b2d680",
        ),
    ]
}

// --- helpers ---

fn address(pk: &AgentPubKeyB64) -> AddressBook {
    AddressBook {
        pub_key: pk.clone(),
        address_book_data: Value::Null,
    }
}

/// Setup is not resumable: the GD and lane externs do not dedup, so a re-run would
/// duplicate lanes, units and agreements. A partial or failed run is cleaned up by
/// hand first.
fn ensure_unconfigured(gd_exists: bool, lane_count: usize) -> Result<()> {
    if gd_exists || lane_count > 0 {
        bail!(
            "network already configured (GlobalDefinition {}, {lane_count} lane(s)) — refusing to \
             re-apply; setup is not resumable, so clean up a partial/failed setup manually first",
            if gd_exists { "present" } else { "absent" }
        );
    }
    Ok(())
}

// --- payload builders (setup.md) ---

/// The fee collector is deliberately absent, being exempt by a rule in the DNA.
fn base_unit_fee(keys: &AgentKeys) -> Result<FeeTerms> {
    Ok(FeeTerms {
        spender_pay_percent: Fraction::new(BASE_UNIT_FEE_PERCENT, 100)
            .map_err(|e| anyhow!("base-unit fee percent: {e:?}"))?,
        fee_cap: BASE_UNIT_FEE_CAP
            .map(ZFuel::from_str)
            .transpose()
            .map_err(|e| anyhow!("base-unit fee cap: {e:?}"))?,
        fee_trigger: ZFuel::from_str(BASE_UNIT_FEE_TRIGGER)
            .map_err(|e| anyhow!("base-unit fee trigger: {e:?}"))?,
        // One key can hold several roles, and the validator refuses a list naming
        // an agent twice.
        exempt_agents: [&keys.hot_bridging_agent, &keys.hot_reserver]
            .into_iter()
            .cloned()
            .unique()
            .collect(),
    })
}

fn build_gd(
    keys: &AgentKeys,
    ids: &AgreementIds,
    now: Timestamp,
) -> Result<InitializeGlobalDefinition> {
    let global_definition = GlobalDefinition {
        lane_def: LaneDefinition {
            effective_start_date: now,
            expiration_date: expires(now, SETUP_WINDOW)?,
            service_units: UnitIndexMap::new(),
            special_agents: CommonSpecialAgents {
                bridging_agent: address(&keys.progenitor),
                reserver: Some(address(&keys.hot_reserver)),
                ops_accounts: vec![],
                service_infrastructure_account: Some(address(&keys.global_infra)),
                unit_issuers: UnitIssuerMap::new(),
            },
            rave_agreements: CommonRAVEAgreements {
                credit_limit_adjustment: Some(ids.global_credit_adjustment.clone()),
                bridging_agreement: None,
                proof_of_service: ids.proof_of_service.clone(),
            },
            additional_special_agents: vec![],
            additional_rave_agreements: vec![],
        },
        oracles: Oracles {
            pricing_oracle: Some(keys.pricing_oracle.clone().into()),
        },
        system_rave_agreements: SystemRAVEAgreements {
            compute_credit_limit: ids.credit.clone(),
            compute_transaction_fee: TransactionFeeCompute {
                agreement: ids.fee.clone(),
                // `HF` does not exist yet, so its fee rides with it below.
                unit_fees: vec![],
            },
        },
        // One-channel rule: migration writes only through the top-level override,
        // which is None here (fresh network, no migration).
        migration: MigrationConfig::default(),
        unit_recovery: None,
    };
    Ok(InitializeGlobalDefinition {
        global_definition,
        new_unit_definitions: vec![NewUnit {
            definition: hf(),
            fee: Some(base_unit_fee(keys)?),
        }],
        migration: None,
    })
}

const IN_EFFECT_ATTEMPTS: u32 = 10;
const IN_EFFECT_INTERVAL: Duration = Duration::from_secs(1);

/// A definition is in effect only from its `effective_start_date`, judged by the
/// conductor's clock rather than this host's, so the write is given a few seconds
/// to become visible.
async fn in_effect(agent: &Ham, written: &ActionHashB64) -> Result<GlobalDefinitionExt> {
    let mut last = anyhow!("the global definition was never read");
    for attempt in 1..=IN_EFFECT_ATTEMPTS {
        let read: Result<GlobalDefinitionExt> = agent
            .call_zome(ALLIANCE, TRANSACTOR, "get_current_global_definition", ())
            .await;
        match read {
            Ok(gd) if gd.id == *written => return Ok(gd),
            Ok(gd) => last = anyhow!("the definition in effect is {:?}, not {written:?}", gd.id),
            Err(e) => last = anyhow!("{e:?}"),
        }
        if attempt < IN_EFFECT_ATTEMPTS {
            tokio::time::sleep(IN_EFFECT_INTERVAL).await;
        }
    }
    Err(last).context(
        "the definition this run wrote never became the one in effect, so setup cannot say \
         what the network is now configured with and refuses to re-run. A different \
         definition in effect means one was written alongside this; none at all means this \
         host's clock is ahead of the conductor's",
    )
}

#[derive(Debug, Clone, Copy)]
enum HotBridging {
    Offered,
    Withheld,
}

fn build_holo_hosting_lane(
    keys: &AgentKeys,
    ids: &AgreementIds,
    hot_bridging: HotBridging,
    now: Timestamp,
) -> Result<LaneInit> {
    Ok(LaneInit {
        basic_properties: LaneBasicProperties {
            name: "Holo Hosting".into(),
            abbreviation: "Holo".into(),
            description:
                "Community Owned Cloud Hosting Infrastructure for Decentralized Resilience".into(),
            url: "https://holo.host".into(),
            theme: "#02b4b3".into(),
            // The WindTunnel admin is the owner's key.
            lane_editors: vec![keys.windtunnel_admin.clone(), keys.progenitor.clone()],
        },
        definition: LaneDefinition {
            effective_start_date: now,
            expiration_date: expires(now, SETUP_WINDOW)?,
            service_units: UnitIndexMap::new(),
            special_agents: CommonSpecialAgents {
                bridging_agent: address(&keys.hot_bridging_agent),
                reserver: None,
                ops_accounts: vec![],
                service_infrastructure_account: Some(address(&keys.holo_hosting_infra)),
                unit_issuers: UnitIssuerMap::new(),
            },
            rave_agreements: CommonRAVEAgreements {
                credit_limit_adjustment: Some(ids.lane_credit_adjustment.clone()),
                bridging_agreement: match hot_bridging {
                    HotBridging::Offered => Some(ids.hot_bridge.clone()),
                    HotBridging::Withheld => None,
                },
                proof_of_service: ids.proof_of_service.clone(),
            },
            additional_special_agents: vec![],
            additional_rave_agreements: vec![],
        },
        unit_definitions: holo_hosting_units(),
    })
}

fn build_windtunnel_lane(keys: &AgentKeys, ids: &AgreementIds, now: Timestamp) -> Result<LaneInit> {
    Ok(LaneInit {
        basic_properties: LaneBasicProperties {
            name: "WindTunnel".into(),
            abbreviation: "WTL".into(),
            description: "holochain".into(),
            url: "https://holochain.org".into(),
            theme: "#084fa2".into(),
            lane_editors: vec![keys.windtunnel_admin.clone(), keys.progenitor.clone()],
        },
        definition: LaneDefinition {
            effective_start_date: now,
            expiration_date: expires(now, SETUP_WINDOW)?,
            service_units: UnitIndexMap::new(),
            special_agents: CommonSpecialAgents {
                bridging_agent: address(&keys.progenitor),
                reserver: None,
                ops_accounts: vec![],
                service_infrastructure_account: Some(address(&keys.windtunnel_infra)),
                unit_issuers: UnitIssuerMap::new(),
            },
            // WindTunnel bridges nothing in, so it names no adjustment. Naming Holo
            // Hosting's would have the app republish it for this lane's bridging agent
            // on a lane editor's edit, which the DNA refuses from anyone but the progenitor.
            rave_agreements: CommonRAVEAgreements {
                credit_limit_adjustment: None,
                bridging_agreement: None,
                proof_of_service: ids.proof_of_service.clone(),
            },
            additional_special_agents: vec![],
            additional_rave_agreements: vec![],
        },
        unit_definitions: windtunnel_units(),
    })
}

// --- agreement creation (setup.md §Agreements + §Ordered setup sequence) ---

/// Every agreement's template, loaded and injected but not yet published, and what
/// each was told about its predecessor.
///
/// Setup is not resumable, so the whole set is prepared before any of it is written:
/// a template that refuses, whether for a drifted rule or a predecessor the map does
/// not name, then fails with nothing published rather than leaving a half configured
/// network to clean up by hand.
struct PreparedAgreements {
    fee: LoadedTemplate,
    credit: LoadedTemplate,
    global_credit_adjustment: LoadedTemplate,
    lane_credit_adjustment: LoadedTemplate,
    hot_bridge: LoadedTemplate,
    proof_of_service: LoadedTemplate,
    carried: BTreeMap<&'static str, CarriedState>,
}

pub(crate) fn reserve_hot_for_hf(adjustment: &mut LoadedTemplate) -> Result<()> {
    fixed_input(
        &mut adjustment.agreement.input_rules,
        "reserve_units",
        json!({ "debit_unit_index": HOT_INDEX, "credit_unit_index": HF_INDEX }),
    )
}

impl PreparedAgreements {
    fn prepare(
        keys: &AgentKeys,
        hot_bridge_network: &HotBridgeNetwork,
        lib: &Library,
        carry: Option<&PredecessorAgreements>,
    ) -> Result<Self> {
        if let Some(carried) = carry.and_then(PredecessorAgreements::hot_lock_vault) {
            hot_bridge_network.require_carried_vault(carried)?;
        }
        let mut carried: BTreeMap<&'static str, CarriedState> = BTreeMap::new();
        let mut load = |spec: &AgreementSpec| -> Result<LoadedTemplate> {
            let mut t = load_template(lib, spec.template)?;
            if let Some(map) = carry {
                let rules = &mut t.agreement.input_rules;
                let state = if spec.role == GLOBAL_CREDIT_ADJUSTMENT.role {
                    map.point_global_adjustment(rules)
                } else {
                    map.point_at_predecessor(spec.role, rules)
                }
                .with_context(|| {
                    format!(
                        "publishing `{}` as the network's `{}`",
                        spec.template, spec.role
                    )
                })?;
                carried.insert(spec.role, state);
            }
            Ok(t)
        };

        let mut fee = load(&FEE)?;
        set_executor(
            &mut fee.agreement.executor_rules,
            keys.fee_collector.clone(),
        );
        let mut credit = load(&CREDIT)?;
        fixed_input(
            &mut credit.agreement.input_rules,
            "special_agents",
            json!(keys
                .special_agents
                .iter()
                .map(|(agent, amount)| (agent.to_string(), json!({ HF_INDEX: amount })))
                .collect::<serde_json::Map<_, _>>()),
        )?;
        let mut global_credit_adjustment = load(&GLOBAL_CREDIT_ADJUSTMENT)?;
        reserve_hot_for_hf(&mut global_credit_adjustment)?;
        let mut lane_credit_adjustment = load(&LANE_CREDIT_ADJUSTMENT)?;
        authorize_role(
            &mut lane_credit_adjustment.agreement.roles,
            "oracle",
            &keys.oracle,
        )?;
        fixed_input(
            &mut lane_credit_adjustment.agreement.input_rules,
            "unyt_index",
            Value::String(HOT_INDEX.to_string()),
        )?;
        let mut hot_bridge = load(&HOT_BRIDGE)?;
        set_executor(
            &mut hot_bridge.agreement.executor_rules,
            keys.hot_bridging_agent.clone(),
        );
        authorize_role(
            &mut hot_bridge.agreement.roles,
            "bridging_agent",
            &keys.hot_bridging_agent,
        )?;
        hot_bridge_network
            .fill(
                &mut hot_bridge.agreement.input_rules,
                &mut hot_bridge.code_template.agreement_definition_input,
            )
            .with_context(|| format!("filling `{}`", HOT_BRIDGE.template))?;
        let proof_of_service = load(&PROOF_OF_SERVICE)?;

        if let Some(map) = carry {
            let unasked = map.roles_not_asked_for(&SPECS.map(|spec| spec.role));
            if !unasked.is_empty() {
                eprintln!(
                    "warning: the predecessor map names {}, which this standup publishes no \
                     agreement for. A misspelled role reads exactly like one the predecessor \
                     never had.",
                    unasked.join(", ")
                );
            }
            map.require_something_pointed(
                carried
                    .values()
                    .any(|state| matches!(state, CarriedState::From(_))),
            )?;
        }

        let prepared = Self {
            fee,
            credit,
            global_credit_adjustment,
            lane_credit_adjustment,
            hot_bridge,
            proof_of_service,
            carried,
        };
        for (spec, template) in prepared.by_spec() {
            let unfilled = unfilled_placeholders(template)
                .with_context(|| format!("reading `{}` for placeholders", spec.template))?;
            ensure!(
                unfilled.is_empty(),
                "`{}` would be published still holding {}; refusing to publish anything",
                spec.template,
                unfilled.iter().join(", ")
            );
        }
        Ok(prepared)
    }

    fn by_spec(&self) -> [(&'static AgreementSpec, &LoadedTemplate); 6] {
        [
            (&FEE, &self.fee),
            (&CREDIT, &self.credit),
            (&GLOBAL_CREDIT_ADJUSTMENT, &self.global_credit_adjustment),
            (&LANE_CREDIT_ADJUSTMENT, &self.lane_credit_adjustment),
            (&HOT_BRIDGE, &self.hot_bridge),
            (&PROOF_OF_SERVICE, &self.proof_of_service),
        ]
    }

    async fn publish(self, agent: &Ham) -> Result<(AgreementIds, Vec<CarryForwardRow>)> {
        let ids = AgreementIds {
            fee: create_agreement(agent, self.fee).await?,
            credit: create_agreement(agent, self.credit).await?,
            global_credit_adjustment: create_agreement(agent, self.global_credit_adjustment)
                .await?,
            lane_credit_adjustment: create_agreement(agent, self.lane_credit_adjustment).await?,
            hot_bridge: create_agreement(agent, self.hot_bridge).await?,
            proof_of_service: create_agreement(agent, self.proof_of_service).await?,
        };
        let rows = carry_forward_rows(&ids, self.carried)?;
        Ok((ids, rows))
    }
}

/// Join what each agreement was told about its predecessor to the hash this run
/// published for it. Driven by [`AgreementIds::by_role`], so the pairing between a
/// role name and an agreement is stated once, and a role that pairing forgot is
/// refused rather than dropped from the record.
fn carry_forward_rows(
    ids: &AgreementIds,
    mut carried: BTreeMap<&'static str, CarriedState>,
) -> Result<Vec<CarryForwardRow>> {
    let rows: Vec<CarryForwardRow> = ids
        .by_role()
        .into_iter()
        .filter_map(|(role, agreement)| {
            carried.remove(role).map(|carried| CarryForwardRow {
                role,
                agreement: agreement.clone(),
                carried,
            })
        })
        .collect();
    ensure!(
        carried.is_empty(),
        "this standup wired {} but `AgreementIds::by_role` does not name them, so what they \
         carry would go unreported",
        carried.keys().copied().collect::<Vec<_>>().join(", ")
    );
    Ok(rows)
}

// --- the command ---

#[derive(Debug, clap::Args)]
pub struct SetupArgs {
    /// HOT reserver: the global lane's `reserver`.
    #[arg(long)]
    hot_reserver: String,
    /// HOT bridging agent: Holo Hosting bridging, and the HOT bridge's executor and
    /// `bridging_agent` role.
    #[arg(long)]
    hot_bridging_agent: String,
    /// WindTunnel admin: a lane editor of both lanes.
    #[arg(long)]
    windtunnel_admin: String,
    /// Pricing oracle: the GD `oracles.pricing_oracle`.
    #[arg(long)]
    pricing_oracle: String,
    /// Fee collector: the fee agreement's authorized executor.
    #[arg(long)]
    fee_collector: String,
    /// Oracle: authorized on the lane credit-adjustment `oracle` role.
    #[arg(long)]
    oracle: String,
    /// Special agent: the credit check lifts its HF credit by HF_AMOUNT. Repeat the flag
    /// for each agent. A key named twice keeps its last amount.
    #[arg(long, required = true, value_name = "AGENT_PUBKEY=HF_AMOUNT")]
    special_agent: Vec<String>,
    /// The global lane's `service_infrastructure_account`.
    #[arg(long)]
    global_infra_account: String,
    /// The Holo Hosting lane's `service_infrastructure_account`.
    #[arg(long)]
    holo_hosting_infra_account: String,
    /// The WindTunnel lane's `service_infrastructure_account`.
    #[arg(long)]
    windtunnel_infra_account: String,
    #[command(flatten)]
    hot_bridge: HotBridgeArgs,
    /// Leave the Holo Hosting lane's `bridging_agreement` unset, so the app offers no
    /// HOT bridging. The HOT bridge is still published, and every run of it is refused
    /// until the Holo Hosting lane names it.
    #[arg(long)]
    no_hot_bridging_agreement: bool,
    /// Read templates from this directory instead of the embedded library.
    #[arg(long)]
    library_path: Option<String>,
    /// Predecessor-agreement map, as `progenitor active-agreements` prints it on the
    /// progenitor of the network this one succeeds. Each agreement that accumulates
    /// across executions is then published pulling its predecessor's carried state,
    /// so an agent migrating onto this network resumes rather than restarts. Omit it
    /// when this network succeeds nothing.
    #[arg(long)]
    carry_forward_from: Option<String>,
    /// Publish an accumulating agreement the map does not name anyway. That agreement
    /// resumes from zero for every agent that ever migrates onto this network, so
    /// this is for a role the predecessor genuinely had none of.
    #[arg(long, requires = "carry_forward_from")]
    allow_missing_carry_forward: bool,
}

fn parse_key(flag: &str, value: &str) -> Result<AgentPubKeyB64> {
    AgentPubKeyB64::from_str(value).map_err(|e| anyhow!("invalid --{flag} `{value}`: {e:?}"))
}

fn parse_special_agent(entry: &str) -> Result<(AgentPubKeyB64, String)> {
    let (key, amount) = entry
        .split_once('=')
        .ok_or_else(|| anyhow!("--special-agent `{entry}` is not AGENT_PUBKEY=HF_AMOUNT"))?;
    let amount = ZFuel::from_str(amount)
        .map_err(|e| anyhow!("invalid --special-agent amount `{amount}`: {e:?}"))?;
    Ok((parse_key("special-agent", key)?, amount.to_string()))
}

impl SetupArgs {
    fn hot_bridging(&self) -> HotBridging {
        if self.no_hot_bridging_agreement {
            HotBridging::Withheld
        } else {
            HotBridging::Offered
        }
    }
}

impl AgentKeys {
    fn from_args(progenitor: AgentPubKeyB64, args: &SetupArgs) -> Result<Self> {
        Ok(Self {
            progenitor,
            hot_reserver: parse_key("hot-reserver", &args.hot_reserver)?,
            hot_bridging_agent: parse_key("hot-bridging-agent", &args.hot_bridging_agent)?,
            windtunnel_admin: parse_key("windtunnel-admin", &args.windtunnel_admin)?,
            pricing_oracle: parse_key("pricing-oracle", &args.pricing_oracle)?,
            fee_collector: parse_key("fee-collector", &args.fee_collector)?,
            oracle: parse_key("oracle", &args.oracle)?,
            special_agents: args
                .special_agent
                .iter()
                .map(|entry| parse_special_agent(entry))
                .collect::<Result<_>>()?,
            global_infra: parse_key("global-infra-account", &args.global_infra_account)?,
            holo_hosting_infra: parse_key(
                "holo-hosting-infra-account",
                &args.holo_hosting_infra_account,
            )?,
            windtunnel_infra: parse_key(
                "windtunnel-infra-account",
                &args.windtunnel_infra_account,
            )?,
        })
    }
}

pub async fn setup(common: CommonOpts, args: SetupArgs) -> Result<()> {
    let hot_bridge = args.hot_bridge.resolve()?;
    let hot_bridging = args.hot_bridging();
    // Setup is not resumable, so a map that cannot be read costs nothing: it is read
    // before the conductor is even reached, and every agreement it has a say in is
    // prepared before any of them is written.
    let carry = args
        .carry_forward_from
        .as_deref()
        .map(|path| PredecessorAgreements::load(path, args.allow_missing_carry_forward))
        .transpose()?;

    let agent = Ham::connect(common.ham_config()?).await?;

    let progenitor: AgentPubKey = agent.call_zome(ALLIANCE, TRANSACTOR, "whoami", ()).await?;
    let keys = AgentKeys::from_args(AgentPubKeyB64::from(progenitor), &args)?;

    // The newest, not the one in force: this asks whether the network already
    // carries a definition at all, and one whose window has not begun is still
    // one the integrity rule will refuse a second of. Reading the one in force
    // would call that network unconfigured and only fail once the write lands.
    let existing_gd: Result<GlobalDefinitionExt, _> = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_latest_global_definition", ())
        .await;
    let gd_exists = match existing_gd {
        Ok(_) => true,
        // Case-insensitive, matching migration-service's classifier — a conductor
        // or client layer may re-case/wrap the wire message.
        Err(e)
            if e.to_string()
                .to_lowercase()
                .contains("no global definition") =>
        {
            false
        }
        Err(e) => return Err(anyhow!("checking for an existing GlobalDefinition: {e:?}")),
    };
    let lanes: Vec<LaneExt> = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_all_lane", ())
        .await?;
    ensure_unconfigured(gd_exists, lanes.len())?;

    let lib = Library::from_opt(args.library_path);
    let prepared = PreparedAgreements::prepare(&keys, &hot_bridge, &lib, carry.as_ref())?;
    let (ids, carry_forward_rows) = prepared.publish(&agent).await?;
    let carry_forward = carry.map(|map| CarryForwardReport {
        predecessor: map.into_provenance(),
        agreements: carry_forward_rows,
    });

    let now = Timestamp::now();
    let global_definition: ActionHashB64 = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "initialize_global_definition",
            build_gd(&keys, &ids, now)?,
        )
        .await
        .context("writing the global definition")?;
    let unit_fees = in_effect(&agent, &global_definition)
        .await?
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees;
    let holo_hosting_lane: ActionHashB64 = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "initialize_lane",
            build_holo_hosting_lane(&keys, &ids, hot_bridging, now)?,
        )
        .await?;
    let windtunnel_lane: ActionHashB64 = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "initialize_lane",
            build_windtunnel_lane(&keys, &ids, now)?,
        )
        .await?;

    #[derive(Serialize)]
    struct Summary {
        global_definition: ActionHashB64,
        unit_fees: Vec<UnitFee>,
        holo_hosting_lane: ActionHashB64,
        windtunnel_lane: ActionHashB64,
        agreements: AgreementIds,
        hot_bridge: HotBridgeNetwork,
        /// Absent when this network succeeds nothing.
        #[serde(skip_serializing_if = "Option::is_none")]
        carry_forward: Option<CarryForwardReport>,
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&Summary {
            global_definition,
            unit_fees,
            holo_hosting_lane,
            windtunnel_lane,
            agreements: ids,
            hot_bridge,
            carry_forward,
        })?
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use holochain_types::dna::ActionHash;

    fn key(seed: u8) -> AgentPubKeyB64 {
        AgentPubKeyB64::from(AgentPubKey::from_raw_32(vec![seed; 32]))
    }
    fn hash(seed: u8) -> ActionHashB64 {
        ActionHashB64::from(ActionHash::from_raw_36(vec![seed; 36]))
    }

    fn keys() -> AgentKeys {
        AgentKeys {
            progenitor: key(0),
            hot_reserver: key(1),
            hot_bridging_agent: key(2),
            windtunnel_admin: key(3),
            pricing_oracle: key(4),
            fee_collector: key(5),
            oracle: key(6),
            special_agents: BTreeMap::from([
                (key(7), "88809716770.57".to_string()),
                (key(8), "1.5".to_string()),
            ]),
            global_infra: key(9),
            holo_hosting_infra: key(10),
            windtunnel_infra: key(11),
        }
    }

    fn ids() -> AgreementIds {
        AgreementIds {
            fee: hash(10),
            credit: hash(11),
            global_credit_adjustment: hash(15),
            lane_credit_adjustment: hash(12),
            hot_bridge: hash(13),
            proof_of_service: hash(14),
        }
    }

    #[test]
    fn idempotency_guard() {
        assert!(
            ensure_unconfigured(false, 0).is_ok(),
            "fresh network proceeds"
        );
        assert!(ensure_unconfigured(true, 0).is_err(), "existing GD aborts");
        assert!(
            ensure_unconfigured(false, 2).is_err(),
            "existing lanes abort"
        );
        assert!(ensure_unconfigured(true, 2).is_err(), "GD + lanes abort");
    }

    #[test]
    fn the_standup_gd_and_lanes_end_together_five_minutes_on() {
        use crate::actions::extend_windows::Window;

        let now = Timestamp::from_micros(0);
        let five_minutes = Window {
            start: now,
            expiry: Timestamp::from_micros(5 * 60 * 1_000_000),
        };
        let gd = build_gd(&keys(), &ids(), now).unwrap();
        let hh = build_holo_hosting_lane(&keys(), &ids(), HotBridging::Offered, now).unwrap();
        let wt = build_windtunnel_lane(&keys(), &ids(), now).unwrap();
        assert_eq!(Window::of(&gd.global_definition.lane_def), five_minutes);
        assert_eq!(Window::of(&hh.definition), five_minutes);
        assert_eq!(Window::of(&wt.definition), five_minutes);
    }

    #[test]
    fn gd_matches_setup_md() {
        let gd = build_gd(&keys(), &ids(), Timestamp::from_micros(0)).unwrap();
        // HF created by this same write; fresh network so no migration.
        assert_eq!(gd.new_unit_definitions.len(), 1);
        assert_eq!(gd.new_unit_definitions[0].definition.unit_symbol, "HF");
        assert!(gd.migration.is_none());

        let d = gd.global_definition;
        assert_eq!(d.oracles.pricing_oracle, Some(key(4).into()));
        assert_eq!(
            d.lane_def.special_agents.reserver.map(|r| r.pub_key),
            Some(key(1))
        );
        let fee = &d.system_rave_agreements.compute_transaction_fee;
        assert_eq!(fee.agreement, hash(10));
        assert_eq!(d.system_rave_agreements.compute_credit_limit, hash(11));
        assert_eq!(d.lane_def.special_agents.bridging_agent.pub_key, key(0));
        assert!(d.lane_def.special_agents.ops_accounts.is_empty());
        assert_eq!(
            d.lane_def
                .special_agents
                .service_infrastructure_account
                .map(|a| a.pub_key),
            Some(key(9))
        );
        assert_eq!(
            d.lane_def.rave_agreements.credit_limit_adjustment,
            Some(hash(15))
        );
        assert_eq!(d.lane_def.rave_agreements.proof_of_service, hash(14));
        assert!(d.lane_def.rave_agreements.bridging_agreement.is_none());
    }

    #[test]
    fn base_unit_carries_zero_percent() {
        let gd = build_gd(&keys(), &ids(), Timestamp::from_micros(0)).unwrap();

        assert!(
            gd.global_definition
                .system_rave_agreements
                .compute_transaction_fee
                .unit_fees
                .is_empty(),
            "nothing the network already holds is charged on"
        );
        let fee = gd.new_unit_definitions[0]
            .fee
            .clone()
            .expect("HF carries the fee");
        assert_eq!(fee.spender_pay_percent, Fraction::new(0, 100).unwrap());
        assert_eq!(fee.fee_trigger, ZFuel::from_str("100").unwrap());
        assert_eq!(fee.fee_cap, None);
        assert_eq!(fee.exempt_agents, vec![key(2), key(1)]);
    }

    #[test]
    fn one_key_in_both_exempt_roles_is_listed_once() {
        let mut keys = keys();
        keys.hot_reserver = keys.hot_bridging_agent.clone();
        let gd = build_gd(&keys, &ids(), Timestamp::from_micros(0)).unwrap();
        assert_eq!(
            gd.new_unit_definitions[0]
                .fee
                .as_ref()
                .expect("HF carries the fee")
                .exempt_agents,
            vec![key(2)]
        );
    }

    #[test]
    fn holo_hosting_lane_matches_setup_md() {
        let hh = build_holo_hosting_lane(
            &keys(),
            &ids(),
            HotBridging::Offered,
            Timestamp::from_micros(0),
        )
        .unwrap();
        assert_eq!(hh.basic_properties.name, "Holo Hosting");
        assert_eq!(hh.basic_properties.abbreviation, "Holo");
        assert_eq!(hh.basic_properties.lane_editors, vec![key(3), key(0)]);
        // HOT is the external (bridged) monetary unit.
        assert!(matches!(
            &hh.unit_definitions[0].unit_type,
            UnytType::MonetaryUnit(p) if p.is_external
        ));
        assert!(hh.unit_definitions[1..]
            .iter()
            .all(|u| matches!(u.unit_type, UnytType::MeasurementUnit(_))));
        assert_eq!(hh.definition.special_agents.bridging_agent.pub_key, key(2));
        assert!(hh.definition.special_agents.reserver.is_none());
        assert!(hh.definition.special_agents.ops_accounts.is_empty());
        assert_eq!(
            hh.definition
                .special_agents
                .service_infrastructure_account
                .map(|a| a.pub_key),
            Some(key(10))
        );
        assert_eq!(
            hh.definition.rave_agreements.bridging_agreement,
            Some(hash(13))
        );
        assert_eq!(
            hh.definition.rave_agreements.credit_limit_adjustment,
            Some(hash(12))
        );
        assert_eq!(hh.definition.rave_agreements.proof_of_service, hash(14));
    }

    #[test]
    fn windtunnel_lane_matches_setup_md() {
        let wt = build_windtunnel_lane(&keys(), &ids(), Timestamp::from_micros(0)).unwrap();
        assert_eq!(wt.basic_properties.name, "WindTunnel");
        assert_eq!(wt.basic_properties.abbreviation, "WTL");
        assert_eq!(wt.basic_properties.lane_editors, vec![key(3), key(0)]);
        assert_eq!(wt.definition.special_agents.bridging_agent.pub_key, key(0));
        assert!(wt.definition.special_agents.reserver.is_none());
        assert!(wt.definition.special_agents.ops_accounts.is_empty());
        assert_eq!(
            wt.definition
                .special_agents
                .service_infrastructure_account
                .map(|a| a.pub_key),
            Some(key(11))
        );
        assert!(wt.definition.rave_agreements.bridging_agreement.is_none());
        assert!(wt
            .definition
            .rave_agreements
            .credit_limit_adjustment
            .is_none());
        assert_eq!(wt.definition.rave_agreements.proof_of_service, hash(14));
    }

    #[test]
    fn units_land_at_the_indexes_setup_md_lists() {
        let now = Timestamp::from_micros(0);
        let gd = build_gd(&keys(), &ids(), now).unwrap();
        let hh = build_holo_hosting_lane(&keys(), &ids(), HotBridging::Offered, now).unwrap();
        let wt = build_windtunnel_lane(&keys(), &ids(), now).unwrap();
        let published: Vec<_> = gd
            .new_unit_definitions
            .iter()
            .map(|u| ("global", &u.definition))
            .chain(hh.unit_definitions.iter().map(|u| ("Holo Hosting", u)))
            .chain(wt.unit_definitions.iter().map(|u| ("WindTunnel", u)))
            .map(|(lane, u)| (lane, u.unit_symbol.as_str(), u.unit_name.as_str()))
            .collect();

        assert_eq!(
            published,
            vec![
                ("global", "HF", "HoloFuel"),
                ("Holo Hosting", "HOT", "Holo Token"),
                ("Holo Hosting", "GP", "Gossip"),
                ("Holo Hosting", "ST", "Storage"),
                ("Holo Hosting", "GETS", "DHT-Gets"),
                ("WindTunnel", "WTUP", "Wind Tunnel Uptime"),
                ("WindTunnel", "WTRUN", "Wind Tunnel Run"),
            ]
        );
        let index_of = |symbol| {
            published
                .iter()
                .position(|(_, s, _)| *s == symbol)
                .unwrap()
                .to_string()
        };
        assert_eq!(index_of("HF"), HF_INDEX);
        assert_eq!(index_of("HOT"), HOT_INDEX);
    }

    // --- carry-forward wiring ---

    /// A predecessor hash as the map spells it: `from_raw_32` computes the location
    /// bytes, so the value survives the base64 round trip the map puts it through.
    fn v1_hash(seed: u8) -> ActionHashB64 {
        ActionHashB64::from(ActionHash::from_raw_32(vec![seed; 32]))
    }

    /// The v1 agreements, deliberately disjoint from the v2 `ids()` seeds.
    fn v1() -> Vec<(&'static str, ActionHashB64)> {
        vec![
            (FEE.role, v1_hash(20)),
            (CREDIT.role, v1_hash(21)),
            (LANE_CREDIT_ADJUSTMENT.role, v1_hash(22)),
            (HOT_BRIDGE.role, v1_hash(23)),
            (PROOF_OF_SERVICE.role, v1_hash(24)),
        ]
    }

    fn map_doc(roles: &[(&str, ActionHashB64)]) -> Value {
        let roles: serde_json::Map<String, Value> = roles
            .iter()
            .map(|(role, hash)| {
                (
                    role.to_string(),
                    serde_json::json!({ "hash": hash.to_string(), "scope": "all-lanes" }),
                )
            })
            .collect();
        serde_json::json!({
            "schema": "unyt.predecessor-agreements/1",
            "roles": roles,
        })
    }

    fn map_of(roles: &[(&str, ActionHashB64)], allow_missing: bool) -> PredecessorAgreements {
        PredecessorAgreements::parse(&map_doc(roles).to_string(), allow_missing).unwrap()
    }

    fn map_naming_vault(vault: &str) -> PredecessorAgreements {
        let mut doc = map_doc(&v1());
        doc["hot_lock_vault"] = Value::String(vault.into());
        PredecessorAgreements::parse(&doc.to_string(), false).unwrap()
    }

    fn without(role: &str) -> Vec<(&'static str, ActionHashB64)> {
        v1().into_iter().filter(|(r, _)| *r != role).collect()
    }

    fn prepared(map: Option<&PredecessorAgreements>) -> Result<PreparedAgreements> {
        PreparedAgreements::prepare(
            &keys(),
            &hot_bridge::tests::base_sepolia(),
            &Library::Embedded,
            map,
        )
    }

    /// The predecessor the rule NAMED `previous_execution` was pointed at, and only
    /// that rule: reading the first `GetCarryForward` anywhere in the list would pass
    /// for a swap that rewrote every rule in the template.
    fn carry_forward_hash(t: &LoadedTemplate) -> Option<ActionHashB64> {
        let pointed: Vec<_> = t
            .agreement
            .input_rules
            .0
            .iter()
            .filter(|rule| {
                matches!(
                    rule.instruction,
                    Instruction::Custom(CustomQuery::GetCarryForward(Some(_)))
                )
            })
            .collect();
        match pointed.as_slice() {
            [] => None,
            [rule] => {
                assert_eq!(
                    rule.name, "previous_execution",
                    "a rule other than `previous_execution` was pointed at a predecessor"
                );
                match &rule.instruction {
                    Instruction::Custom(CustomQuery::GetCarryForward(Some(h))) => {
                        Some(h.clone().into())
                    }
                    _ => unreachable!(),
                }
            }
            many => panic!("{} rules were pointed at a predecessor", many.len()),
        }
    }

    /// The rules a template carries beside its `previous_execution` one, which
    /// pointing a predecessor must leave exactly as the injections left them.
    fn other_rules(t: &LoadedTemplate) -> Vec<&DataFetchInstruction> {
        t.agreement
            .input_rules
            .0
            .iter()
            .filter(|rule| rule.name != "previous_execution")
            .collect()
    }

    /// The role each agreement is published under, against the field it actually
    /// lands in on the GD or a lane. This is the pairing the map's hashes ride on:
    /// get it wrong and an agreement is published pointing at ANOTHER agreement's
    /// predecessor, which resolves to nothing and fails silently on the fleet.
    #[test]
    fn role_names_are_the_fields_the_agreements_land_in() {
        let ids = ids();
        let now = Timestamp::from_micros(0);
        let gd = build_gd(&keys(), &ids, now).unwrap().global_definition;
        let hh = build_holo_hosting_lane(&keys(), &ids, HotBridging::Offered, now)
            .unwrap()
            .definition;
        let wt = build_windtunnel_lane(&keys(), &ids, now)
            .unwrap()
            .definition;

        let field = |role: &str| -> ActionHashB64 {
            match role {
                "compute_transaction_fee" => gd
                    .system_rave_agreements
                    .compute_transaction_fee
                    .agreement
                    .clone(),
                "compute_credit_limit" => gd.system_rave_agreements.compute_credit_limit.clone(),
                "lane_default.credit_limit_adjustment" => gd
                    .lane_def
                    .rave_agreements
                    .credit_limit_adjustment
                    .clone()
                    .expect("the global lane carries its own adjustment"),
                "credit_limit_adjustment" => hh
                    .rave_agreements
                    .credit_limit_adjustment
                    .clone()
                    .expect("the Holo Hosting lane carries an adjustment"),
                "bridging_agreement" => hh
                    .rave_agreements
                    .bridging_agreement
                    .clone()
                    .expect("the Holo Hosting lane carries a bridge"),
                "proof_of_service" => hh.rave_agreements.proof_of_service.clone(),
                other => panic!("`{other}` names no rave_agreements field"),
            }
        };

        for (role, published) in ids.by_role() {
            assert_eq!(&field(role), published, "role `{role}` is paired wrong");
        }
        // Distinct hashes throughout, so a pairing cannot pass by two roles sharing one.
        let published: Vec<_> = ids.by_role().into_iter().map(|(_, h)| h.clone()).collect();
        let distinct: std::collections::BTreeSet<_> = published.iter().collect();
        assert_eq!(distinct.len(), published.len());

        // One role means one agreement wherever it is named, on either lane or the GD's
        // own lane template, which is what lets a flat role map be applied network-wide.
        // The global lane's adjustment is a role of its own, so only WindTunnel is
        // checked here, and it names none.
        assert_eq!(wt.rave_agreements.credit_limit_adjustment, None);
        for shared in [&wt, &gd.lane_def] {
            assert_eq!(
                shared.rave_agreements.proof_of_service,
                field("proof_of_service")
            );
        }
    }

    /// Which library template fills each role. Nothing else distinguishes the two
    /// non-accumulating lane agreements, so a transposition here would publish one
    /// template's code under the other's role and every other test would still pass.
    #[test]
    fn each_role_is_filled_by_its_own_template() {
        assert_eq!(FEE.template, "__system_transaction_fee_collection");
        assert_eq!(
            CREDIT.template,
            "__system_credit_limit_computation_holofuel"
        );
        assert_eq!(
            GLOBAL_CREDIT_ADJUSTMENT.template,
            "__system_credit_limit_adjustment"
        );
        assert_eq!(
            LANE_CREDIT_ADJUSTMENT.template,
            "_lane_credit_limit_adjustment_unyt"
        );
        assert_eq!(HOT_BRIDGE.template, "_automation_bridging_hot_blockchain");
        assert_eq!(PROOF_OF_SERVICE.template, "_lane_proof_of_service");
    }

    /// Which of the five templates accumulate across their own executions, read off
    /// the embedded library rather than assumed. A template that gains or loses a
    /// `previous_execution` rule changes what a standup must be given, so this is
    /// the fact the rest of the wiring rests on.
    #[test]
    fn only_the_adjustment_and_the_bridge_accumulate() {
        let accumulates = |spec: &AgreementSpec| {
            load_template(&Library::Embedded, spec.template)
                .unwrap()
                .agreement
                .input_rules
                .reads_previous_execution()
        };
        assert!(accumulates(&GLOBAL_CREDIT_ADJUSTMENT));
        assert!(accumulates(&LANE_CREDIT_ADJUSTMENT));
        assert!(accumulates(&HOT_BRIDGE));
        assert!(!accumulates(&FEE));
        assert!(!accumulates(&CREDIT));
        assert!(!accumulates(&PROOF_OF_SERVICE));
    }

    /// `reads_previous_execution` keys on the rule NAME, so a template pairing a
    /// previous-execution instruction with any other name would be published reading
    /// its own empty history and nothing would say so. This holds the whole library
    /// to that assumption, not just the five templates this standup publishes.
    #[test]
    fn no_library_template_accumulates_under_another_rule_name() {
        let base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../smart_agreement_library/library");
        let mut rules_read = 0;
        for template in std::fs::read_dir(&base).unwrap() {
            let agreements = template.unwrap().path().join("agreements");
            let Ok(files) = std::fs::read_dir(&agreements) else {
                continue;
            };
            for file in files {
                let path = file.unwrap().path();
                if path.extension().unwrap_or_default() != "json" {
                    continue;
                }
                let doc: Value =
                    serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
                let rules: InputRules = serde_json::from_value(doc["input_rules"].clone())
                    .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
                for rule in &rules.0 {
                    rules_read += 1;
                    let accumulates = matches!(
                        rule.instruction,
                        Instruction::Custom(CustomQuery::GetPreviousExecution)
                            | Instruction::Custom(CustomQuery::GetCarryForward(_))
                    );
                    assert!(
                        !accumulates || rule.name == "previous_execution",
                        "{} reads a previous execution under `{}`",
                        path.display(),
                        rule.name
                    );
                }
            }
        }
        assert!(rules_read > 0, "the template library was not read");
    }

    #[test]
    fn an_accumulating_template_is_published_against_its_own_predecessor() {
        let map = map_of(&v1(), false);
        let p = prepared(Some(&map)).unwrap();

        assert_eq!(
            carry_forward_hash(&p.lane_credit_adjustment),
            Some(v1_hash(22)),
            "the adjustment pulls the v1 adjustment, not the v1 bridge"
        );
        assert_eq!(
            carry_forward_hash(&p.hot_bridge),
            Some(v1_hash(23)),
            "the bridge pulls the v1 bridge"
        );

        // The injections `prepare` applies after pointing must not undo it, and
        // pointing must not disturb them.
        let unpointed = prepared(None).unwrap();
        assert_eq!(
            other_rules(&p.lane_credit_adjustment),
            other_rules(&unpointed.lane_credit_adjustment)
        );
        assert_eq!(
            other_rules(&p.hot_bridge),
            other_rules(&unpointed.hot_bridge)
        );

        let rows = carry_forward_rows(&ids(), p.carried).unwrap();
        assert_eq!(
            rows.iter()
                .map(|r| (r.role, r.agreement.clone(), r.carried.clone()))
                .collect::<Vec<_>>(),
            vec![
                (FEE.role, hash(10), CarriedState::NothingToCarry),
                (CREDIT.role, hash(11), CarriedState::NothingToCarry),
                (
                    GLOBAL_CREDIT_ADJUSTMENT.role,
                    hash(15),
                    CarriedState::NoGlobalAdjustment
                ),
                (
                    LANE_CREDIT_ADJUSTMENT.role,
                    hash(12),
                    CarriedState::From(v1_hash(22))
                ),
                (HOT_BRIDGE.role, hash(13), CarriedState::From(v1_hash(23))),
                (
                    PROOF_OF_SERVICE.role,
                    hash(14),
                    CarriedState::NothingToCarry
                ),
            ]
        );

        // The standup's JSON is the record an operator keeps, so the states have to
        // be told apart in it.
        let printed = serde_json::to_value(&rows).unwrap();
        let carried = |role: &str| {
            printed
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["role"] == role)
                .unwrap()["carried"]
                .clone()
        };
        assert_eq!(
            carried(HOT_BRIDGE.role),
            serde_json::json!({ "From": v1_hash(23).to_string() })
        );
        assert_eq!(carried(FEE.role), serde_json::json!("NothingToCarry"));
    }

    /// The map `progenitor active-agreements` writes off a network whose one lane
    /// carries every role is one this standup reads, pointing each accumulating
    /// template at the v1 agreement that held its role.
    #[test]
    fn a_map_read_off_a_network_points_each_accumulator_at_its_own_predecessor() {
        use crate::predecessor_agreements::{bridging_agreement, build, tests as written};
        let v1: BTreeMap<&str, ActionHashB64> = v1().into_iter().collect();
        let rave_agreements = CommonRAVEAgreements {
            credit_limit_adjustment: Some(v1[LANE_CREDIT_ADJUSTMENT.role].clone()),
            bridging_agreement: Some(v1[HOT_BRIDGE.role].clone()),
            proof_of_service: v1[PROOF_OF_SERVICE.role].clone(),
        };
        // A v1 global lane shared the lanes' adjustment.
        let global = written::network(
            v1[CREDIT.role].clone(),
            v1[FEE.role].clone(),
            rave_agreements.clone(),
        );
        let lanes = [written::lane(30, "Holo Hosting", rave_agreements)];
        let bridge = bridging_agreement(&lanes).map(written::hot_bridge);
        let built = build(
            &global,
            &lanes,
            bridge.as_ref(),
            written::provenance(),
            false,
        )
        .unwrap();
        let doc: Value = serde_json::from_str(&built.json).unwrap();
        for (role, hash) in &v1 {
            assert_eq!(doc["roles"][role]["hash"], hash.to_string(), "{role}");
        }

        let map = PredecessorAgreements::parse(&built.json, false).unwrap();
        let p = prepared(Some(&map)).unwrap();
        assert_eq!(
            carry_forward_hash(&p.lane_credit_adjustment),
            Some(v1[LANE_CREDIT_ADJUSTMENT.role].clone())
        );
        assert_eq!(
            carry_forward_hash(&p.hot_bridge),
            Some(v1[HOT_BRIDGE.role].clone())
        );
        for nothing_to_carry in [
            &p.fee,
            &p.credit,
            &p.proof_of_service,
            &p.global_credit_adjustment,
        ] {
            assert_eq!(carry_forward_hash(nothing_to_carry), None);
        }
        assert_eq!(
            p.carried[GLOBAL_CREDIT_ADJUSTMENT.role],
            CarriedState::SharedWithALane(v1[LANE_CREDIT_ADJUSTMENT.role].clone())
        );
    }

    fn map_naming_a_global_adjustment(adjustment: Option<ActionHashB64>) -> PredecessorAgreements {
        let mut doc = map_doc(&v1());
        if let Some(adjustment) = adjustment {
            doc["lane_default"] =
                json!({ "agreements": { "credit_limit_adjustment": adjustment.to_string() } });
        }
        PredecessorAgreements::parse(&doc.to_string(), false).unwrap()
    }

    #[test]
    fn the_global_adjustment_resumes_only_a_predecessors_own_global_adjustment() {
        let own = v1_hash(25);
        let lanes = v1_hash(22);
        for (named, pointed, state) in [
            (
                Some(own.clone()),
                Some(own.clone()),
                json!({ "From": own.to_string() }),
            ),
            (
                Some(lanes.clone()),
                None,
                json!({ "SharedWithALane": lanes.to_string() }),
            ),
            (None, None, json!("NoGlobalAdjustment")),
        ] {
            let p = prepared(Some(&map_naming_a_global_adjustment(named))).unwrap();
            assert_eq!(carry_forward_hash(&p.global_credit_adjustment), pointed);
            assert_eq!(
                carry_forward_hash(&p.lane_credit_adjustment),
                Some(lanes.clone())
            );
            let rows = carry_forward_rows(&ids(), p.carried).unwrap();
            let global = rows
                .iter()
                .find(|row| row.role == GLOBAL_CREDIT_ADJUSTMENT.role)
                .expect("the summary records the global adjustment");
            assert_eq!(global.agreement, hash(15));
            assert_eq!(serde_json::to_value(&global.carried).unwrap(), state);
        }
    }

    #[test]
    fn a_template_that_accumulates_nothing_is_untouched_by_the_map() {
        let map = map_of(&v1(), false);
        let p = prepared(Some(&map)).unwrap();
        let unpointed = prepared(None).unwrap();

        for (with_map, without_map) in [
            (&p.fee, &unpointed.fee),
            (&p.credit, &unpointed.credit),
            (&p.proof_of_service, &unpointed.proof_of_service),
        ] {
            assert_eq!(carry_forward_hash(with_map), None);
            assert_eq!(
                with_map.agreement.input_rules, without_map.agreement.input_rules,
                "`{}` has no state to carry, so the map must not touch it",
                with_map.code_template.title
            );
        }
    }

    #[test]
    fn an_accumulating_role_the_map_omits_refuses_the_standup() {
        let map = map_of(&without(HOT_BRIDGE.role), false);
        let Err(refusal) = prepared(Some(&map)) else {
            panic!(
                "`{}` accumulates and the map names no `{}`, so publishing it must refuse",
                HOT_BRIDGE.template, HOT_BRIDGE.role
            );
        };
        let err = format!("{refusal:#}");
        assert!(err.contains(HOT_BRIDGE.template), "{err}");
        assert!(err.contains(HOT_BRIDGE.role), "{err}");
    }

    #[test]
    fn allow_missing_publishes_the_omitted_role_with_no_predecessor() {
        let map = map_of(&without(HOT_BRIDGE.role), true);
        let p = prepared(Some(&map)).unwrap();

        assert_eq!(carry_forward_hash(&p.hot_bridge), None);
        assert_eq!(
            p.hot_bridge.agreement.input_rules,
            prepared(None).unwrap().hot_bridge.agreement.input_rules,
            "with no predecessor it keeps reading its own history"
        );

        let rows = carry_forward_rows(&ids(), p.carried).unwrap();
        let bridge = rows
            .iter()
            .find(|r| r.role == HOT_BRIDGE.role)
            .expect("the bridge is reported");
        assert_eq!(
            bridge.carried,
            CarriedState::FromZero,
            "the record says it was published from zero, not that it had nothing to carry"
        );
    }

    /// A drifted `--library-path`: a copy of the five templates with `edit` applied to
    /// each agreement rules file.
    fn library_copy(edit: impl Fn(&AgreementSpec, &mut Value)) -> std::path::PathBuf {
        let src = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../smart_agreement_library/library");
        let dest = std::env::temp_dir().join(format!(
            "unyt-drifted-library-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        for spec in SPECS {
            let from = src.join(spec.template);
            let to = dest.join(spec.template);
            std::fs::create_dir_all(to.join("agreements")).unwrap();
            for entry in std::fs::read_dir(&from).unwrap() {
                let path = entry.unwrap().path();
                if path.is_file() {
                    std::fs::copy(&path, to.join(path.file_name().unwrap())).unwrap();
                }
            }
            for entry in std::fs::read_dir(from.join("agreements")).unwrap() {
                let path = entry.unwrap().path();
                let mut doc: Value =
                    serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
                edit(spec, &mut doc);
                std::fs::write(
                    to.join("agreements").join(path.file_name().unwrap()),
                    doc.to_string(),
                )
                .unwrap();
            }
        }
        dest
    }

    /// No template accumulates, which is the one way a given map wires nothing.
    fn library_without_accumulators() -> std::path::PathBuf {
        library_copy(|_, doc| {
            doc["input_rules"]
                .as_array_mut()
                .unwrap()
                .retain(|rule| rule["name"] != "previous_execution")
        })
    }

    fn prepared_from(
        lib: &std::path::Path,
        map: Option<&PredecessorAgreements>,
    ) -> Result<PreparedAgreements> {
        PreparedAgreements::prepare(
            &keys(),
            &hot_bridge::tests::base_sepolia(),
            &Library::Path(lib.to_path_buf()),
            map,
        )
    }

    #[test]
    fn a_map_that_points_nothing_refuses_the_standup() {
        let lib = library_without_accumulators();
        let map = map_of(&v1(), false);
        let refused = prepared_from(&lib, Some(&map));
        // The escape hatch is the operator saying they know.
        let allowed = prepared_from(&lib, Some(&map_of(&v1(), true)));
        std::fs::remove_dir_all(&lib).unwrap();

        let Err(refusal) = refused else {
            panic!("a map given to a library that accumulates nothing must refuse")
        };
        assert!(
            format!("{refusal:#}").contains("previous execution"),
            "{refusal:#}"
        );
        assert!(allowed.is_ok());
    }

    #[test]
    fn the_hot_bridge_takes_deposits_only_from_the_hot_bridging_agent() {
        let bridge = prepared(None).unwrap().hot_bridge.agreement;
        let qualification = |role_id: &str| {
            bridge
                .roles
                .iter()
                .find(|r| r.ct_role_id == role_id)
                .map(|r| r.qualification.clone())
        };

        assert_eq!(
            qualification("bridging_agent"),
            Some(RoleQualification::Authorized(vec![key(2)]))
        );
        assert_eq!(qualification("withdrawer"), Some(RoleQualification::Any));
        assert_eq!(
            bridge.executor_rules,
            ExecutorRules::AuthorizedExecutor(key(2))
        );
    }

    fn rule(t: &LoadedTemplate, name: &str) -> Option<Instruction> {
        t.agreement
            .input_rules
            .0
            .iter()
            .find(|rule| rule.name == name)
            .map(|rule| rule.instruction.clone())
    }

    fn oracle(t: &LoadedTemplate) -> Option<RoleQualification> {
        t.agreement
            .roles
            .iter()
            .find(|role| role.ct_role_id == "oracle")
            .map(|role| role.qualification.clone())
    }

    #[test]
    fn the_global_lane_reserves_hot_for_hf_on_its_own_adjustment() {
        let p = prepared(None).unwrap();

        let global = &p.global_credit_adjustment;
        assert_eq!(
            global.code_template.title,
            GLOBAL_CREDIT_ADJUSTMENT.template
        );
        assert_eq!(
            rule(global, "reserve_units"),
            Some(Instruction::Fixed(
                json!({ "debit_unit_index": "1", "credit_unit_index": "0" })
            ))
        );
        assert_eq!(
            rule(global, "unyt_index"),
            Some(Instruction::Fixed(json!("0")))
        );
        assert_eq!(
            rule(global, "reserve_window_seconds"),
            Some(Instruction::Fixed(json!("10800")))
        );
        assert_eq!(
            rule(global, "opening_credit_limit"),
            Some(Instruction::Fixed(json!({})))
        );
        assert_eq!(oracle(global), Some(RoleQualification::Authorized(vec![])));
        assert_eq!(global.agreement.executor_rules, ExecutorRules::Any);

        let lane = &p.lane_credit_adjustment;
        let shipped = load_template(&Library::Embedded, LANE_CREDIT_ADJUSTMENT.template).unwrap();
        assert_eq!(
            rule(lane, "unyt_index"),
            Some(Instruction::Fixed(json!("1")))
        );
        assert_eq!(
            oracle(lane),
            Some(RoleQualification::Authorized(vec![key(6)]))
        );
        assert_eq!(rule(lane, "reserve_units"), rule(&shipped, "reserve_units"));
        assert_eq!(
            rule(lane, "reserve_window_seconds"),
            Some(Instruction::Fixed(json!("10800")))
        );
    }

    #[test]
    fn the_credit_check_lifts_each_special_agent_by_its_own_amount() {
        let credit = prepared(None).unwrap().credit;
        let adjusted = json!([{ "output": { "credit_limit": { "0": "5", "1": "2" } } }]);
        for (executor, adjustments, limit) in [
            (
                7,
                adjusted.clone(),
                json!({ "0": "88809716775.57", "1": "2" }),
            ),
            (8, json!([]), json!({ "0": "1.5" })),
            (0, adjusted, json!({ "0": "5", "1": "2" })),
        ] {
            assert_eq!(
                run_published(
                    &credit,
                    json!({}),
                    &[("credit_adjustment_execution", adjustments)],
                    &key(executor),
                )
                .map(|output| output["credit_limit"].clone()),
                Ok(limit),
                "run by {executor}"
            );
        }
    }

    #[test]
    fn no_map_leaves_every_template_as_the_library_ships_it() {
        let p = prepared(None).unwrap();
        for t in [
            &p.fee,
            &p.credit,
            &p.global_credit_adjustment,
            &p.lane_credit_adjustment,
            &p.hot_bridge,
            &p.proof_of_service,
        ] {
            assert_eq!(carry_forward_hash(t), None);
        }
        assert!(
            carry_forward_rows(&ids(), p.carried).unwrap().is_empty(),
            "a network that succeeds nothing reports no carry-forward at all"
        );
    }

    /// The join is driven by `by_role`, so a role it does not name would be published
    /// and then vanish from the standup's record.
    #[test]
    fn a_wired_role_the_join_does_not_name_refuses() {
        let carried = BTreeMap::from([("a_sixth_role", CarriedState::FromZero)]);
        let err = carry_forward_rows(&ids(), carried).unwrap_err().to_string();
        assert!(err.contains("a_sixth_role"), "{err}");
    }

    const MAINNET_VAULT: &str = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";

    fn setup_argv(verb: &str) -> [&str; 32] {
        [
            "unyt_cli",
            "progenitor",
            verb,
            "setup",
            "--hot-reserver",
            "a",
            "--hot-bridging-agent",
            "b",
            "--windtunnel-admin",
            "c",
            "--pricing-oracle",
            "d",
            "--fee-collector",
            "e",
            "--oracle",
            "f",
            "--special-agent",
            "g=1",
            "--special-agent",
            "h=2",
            "--global-infra-account",
            "i",
            "--holo-hosting-infra-account",
            "j",
            "--windtunnel-infra-account",
            "k",
            "--eth-network",
            "mainnet",
            "--hot-lock-vault",
            MAINNET_VAULT,
            "--hot-bridge-url",
            "https://bridge.example.org",
        ]
    }

    fn setup_args<'a>(argv: impl IntoIterator<Item = &'a str>) -> Result<SetupArgs, clap::Error> {
        use clap::Parser;
        match crate::Cli::try_parse_from(argv)?.cmd {
            crate::Command::Progenitor {
                cmd:
                    crate::ProgenitorCommand::Holofuel {
                        cmd: crate::HolofuelCmd::Setup(args),
                    },
            } => Ok(*args),
            other => panic!("parsed as {other:?}"),
        }
    }

    fn with_flag<'a>(argv: &[&'a str], flag: &str, value: Option<&'a str>) -> Vec<&'a str> {
        let at = argv.iter().position(|arg| *arg == flag).unwrap();
        let mut argv = argv.to_vec();
        match value {
            Some(value) => argv[at + 1] = value,
            None => {
                argv.drain(at..at + 2);
            }
        }
        argv
    }

    fn prepared_from_argv<'a>(
        argv: impl IntoIterator<Item = &'a str>,
    ) -> Result<PreparedAgreements> {
        let network = setup_args(argv)?.hot_bridge.resolve()?;
        PreparedAgreements::prepare(&keys(), &network, &Library::Embedded, None)
    }

    #[test]
    fn the_hot_bridge_flags_reach_the_published_bridge() {
        let p = prepared_from_argv(setup_argv("holofuel")).unwrap();
        let lower = MAINNET_VAULT.to_lowercase();
        let ui = hot_bridge::tests::ui_properties(&p.hot_bridge);

        assert_eq!(
            hot_bridge::tests::vault_input(&p.hot_bridge),
            Value::String(lower.clone())
        );
        assert_eq!(ui["transfer_out"]["contract_address"], Value::String(lower));
        assert_eq!(
            ui["transfer_in"]["source_bridging_link"],
            "https://bridge.example.org/lock"
        );
        for direction in ["transfer_out", "transfer_in"] {
            assert_eq!(ui[direction]["network_name"], "Ethereum");
            assert_eq!(ui[direction]["bridging_unit"]["name"], "Holo Token");
        }
        assert_eq!(
            ui["transfer_out"]["description"],
            "This is used to transfer Mirror HOT into Ethereum"
        );
        assert_eq!(
            ui["transfer_in"]["description"],
            "This is used to request HOT from Ethereum"
        );
    }

    fn without_flags<'a>(argv: &[&'a str], flags: &[&str]) -> Vec<&'a str> {
        flags
            .iter()
            .fold(argv.to_vec(), |argv, flag| with_flag(&argv, flag, None))
    }

    #[test]
    fn a_mainnet_setup_names_each_value_it_was_not_given() {
        let argv = setup_argv("holofuel");
        for (dropped, named) in [
            (&["--hot-lock-vault"][..], &["--hot-lock-vault"][..]),
            (&["--hot-bridge-url"], &["--hot-bridge-url"]),
            (
                &["--hot-lock-vault", "--hot-bridge-url"],
                &["--hot-lock-vault", "--hot-bridge-url"],
            ),
        ] {
            let refusal = prepared_from_argv(without_flags(&argv, dropped))
                .err()
                .unwrap_or_else(|| panic!("mainnet published without {dropped:?}"))
                .to_string();
            for flag in ["--hot-lock-vault", "--hot-bridge-url"] {
                assert_eq!(
                    refusal.contains(flag),
                    named.contains(&flag),
                    "without {dropped:?}: {refusal}"
                );
            }
        }
    }

    #[test]
    fn explicit_values_override_the_testnet_defaults() {
        let argv = without_flags(&setup_argv("holofuel"), &["--eth-network"]);
        let ui = hot_bridge::tests::ui_properties(&prepared_from_argv(argv).unwrap().hot_bridge);

        assert_eq!(
            ui["transfer_out"]["contract_address"],
            MAINNET_VAULT.to_lowercase()
        );
        assert_eq!(
            ui["transfer_in"]["source_bridging_link"],
            "https://bridge.example.org/lock"
        );
        assert_eq!(
            ui["transfer_out"]["network_name"],
            "Base Sepolia Blockchain (TestNet)"
        );
    }

    fn carrying<'a>(argv: &[&'a str]) -> Vec<&'a str> {
        argv.iter()
            .copied()
            .chain(["--carry-forward-from", "map.json"])
            .collect()
    }

    #[test]
    fn a_mainnet_carry_forward_still_needs_its_vault() {
        let argv = without_flags(&setup_argv("holofuel"), &["--hot-lock-vault"]);
        let refusal = setup_args(carrying(&argv))
            .unwrap()
            .hot_bridge
            .resolve()
            .unwrap_err()
            .to_string();
        assert!(refusal.contains("--hot-lock-vault"), "{refusal}");
    }

    #[test]
    fn the_fleet_command_line_stands_up_testnet_unchanged() {
        let fleet = [
            "unyt_cli",
            "--app-id",
            "unyt-progenitor",
            "progenitor",
            "holofuel",
            "setup",
            "--hot-reserver",
            "a",
            "--hot-bridging-agent",
            "b",
            "--windtunnel-admin",
            "c",
            "--pricing-oracle",
            "d",
            "--fee-collector",
            "e",
            "--oracle",
            "f",
            "--special-agent",
            "g=1",
            "--special-agent",
            "h=2",
            "--global-infra-account",
            "i",
            "--holo-hosting-infra-account",
            "j",
            "--windtunnel-infra-account",
            "k",
        ];
        let map = map_of(&v1(), false);
        for (argv, carry) in [
            (fleet.to_vec(), None),
            (
                [
                    &fleet[..],
                    &["--carry-forward-from", "/root/predecessor-agreements.json"],
                ]
                .concat(),
                Some(&map),
            ),
            (
                [
                    &fleet[..],
                    &[
                        "--carry-forward-from",
                        "/root/predecessor-agreements.json",
                        "--allow-missing-carry-forward",
                    ],
                ]
                .concat(),
                Some(&map),
            ),
        ] {
            let network = setup_args(argv.clone())
                .unwrap()
                .hot_bridge
                .resolve()
                .unwrap();
            let p = PreparedAgreements::prepare(&keys(), &network, &Library::Embedded, carry)
                .unwrap_or_else(|e| panic!("{argv:?}: {e:#}"));
            assert_eq!(
                hot_bridge::tests::vault_input(&p.hot_bridge),
                hot_bridge::TESTNET_LOCK_VAULT
            );
            assert_eq!(
                hot_bridge::tests::ui_properties(&p.hot_bridge),
                hot_bridge::tests::testnet_ui_properties()
            );
        }
    }

    #[test]
    fn the_testnet_default_is_checked_against_the_carried_vault() {
        let argv = without_flags(
            &setup_argv("holofuel"),
            &["--eth-network", "--hot-lock-vault", "--hot-bridge-url"],
        );
        let network = setup_args(carrying(&argv))
            .unwrap()
            .hot_bridge
            .resolve()
            .unwrap();
        let prepared = |carried: &str| {
            PreparedAgreements::prepare(
                &keys(),
                &network,
                &Library::Embedded,
                Some(&map_naming_vault(carried)),
            )
        };

        assert!(prepared("0xF9ca23d23E92C3D7BD08AfCED901Df2Ddb173937").is_ok());
        let refusal = format!(
            "{:#}",
            prepared(MAINNET_VAULT)
                .err()
                .expect("the TestNet default was published against another carried vault")
        );
        assert!(refusal.contains("--hot-lock-vault"), "{refusal}");
    }

    /// Mainnet with `MAINNET_VAULT`, carrying forward from `map`.
    fn prepared_carrying(map: &PredecessorAgreements) -> Result<PreparedAgreements> {
        let network = setup_args(carrying(&setup_argv("holofuel")))?
            .hot_bridge
            .resolve()?;
        PreparedAgreements::prepare(&keys(), &network, &Library::Embedded, Some(map))
    }

    #[test]
    fn a_vault_other_than_the_carried_one_refuses_the_standup() {
        let carried = hot_bridge::TESTNET_LOCK_VAULT;
        let refusal = format!(
            "{:#}",
            prepared_carrying(&map_naming_vault(carried))
                .err()
                .expect("a bridge on another vault than the carried one was prepared")
        );
        assert!(
            refusal.contains(carried) && refusal.contains(&MAINNET_VAULT.to_lowercase()),
            "{refusal}"
        );
    }

    #[test]
    fn the_carried_vault_matches_in_any_case() {
        for carried in [
            MAINNET_VAULT.to_lowercase(),
            MAINNET_VAULT.to_uppercase().replacen("0X", "0x", 1),
            MAINNET_VAULT.to_string(),
        ] {
            let p = prepared_carrying(&map_naming_vault(&carried))
                .unwrap_or_else(|e| panic!("{carried}: {e:#}"));
            assert_eq!(
                carry_forward_hash(&p.hot_bridge),
                Some(v1_hash(23)),
                "{carried}"
            );
        }
    }

    #[test]
    fn a_map_naming_no_vault_takes_the_explicit_flag() {
        let p = prepared_carrying(&map_of(&v1(), false)).unwrap();
        assert_eq!(
            hot_bridge::tests::vault_input(&p.hot_bridge),
            Value::String(MAINNET_VAULT.to_lowercase())
        );
    }

    #[test]
    fn a_map_naming_a_malformed_vault_refuses_the_standup() {
        let refusal = format!(
            "{:#}",
            prepared_carrying(&map_naming_vault("0x1234"))
                .err()
                .expect("a malformed carried vault was accepted")
        );
        assert!(refusal.contains("hot_lock_vault"), "{refusal}");
    }

    #[test]
    fn the_help_names_the_testnet_defaults() {
        let help = <SetupArgs as clap::Args>::augment_args(clap::Command::new("setup"))
            .render_long_help()
            .to_string();
        for default in [
            "[default: base-sepolia]",
            hot_bridge::TESTNET_LOCK_VAULT,
            "https://hot-bridge.unyt.dev",
        ] {
            assert!(help.contains(default), "{default}: {help}");
        }
    }

    #[test]
    fn a_malformed_hot_bridge_flag_is_refused() {
        let argv = setup_argv("holofuel");
        for (flag, value) in [
            ("--eth-network", "goerli"),
            ("--eth-network", "sepolia"),
            ("--eth-network", "Mainnet"),
            ("--eth-network", "ethereum"),
            (
                "--hot-lock-vault",
                "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS",
            ),
            ("--hot-lock-vault", "0x1234"),
            ("--hot-bridge-url", "hot-bridge.unyt.dev"),
            ("--hot-bridge-url", "https://hot-bridge.unyt.dev?x=1"),
            ("--hot-bridge-url", "https://hot-bridge.unyt.dev/lock"),
        ] {
            let refusal = setup_args(with_flag(&argv, flag, Some(value)))
                .unwrap_err()
                .to_string();
            assert!(
                refusal.contains(flag) && refusal.contains(value),
                "{flag} {value}: {refusal}"
            );
        }
        assert!(setup_args(with_flag(&argv, "--eth-network", Some("base-sepolia"))).is_ok());
    }

    #[test]
    fn a_bridge_url_is_an_https_origin_on_every_network() {
        let argv = setup_argv("holofuel");
        for network in ["base-sepolia", "mainnet"] {
            let argv = with_flag(&argv, "--eth-network", Some(network));
            let refusal = setup_args(with_flag(
                &argv,
                "--hot-bridge-url",
                Some("http://bridge.example.org"),
            ))
            .unwrap_err()
            .to_string();
            assert!(
                refusal.contains("--hot-bridge-url") && refusal.contains("https"),
                "{network}: {refusal}"
            );
            for url in [
                "https://bridge.example.org",
                "http://localhost:5173",
                "http://127.0.0.1:5173",
            ] {
                let p = prepared_from_argv(with_flag(&argv, "--hot-bridge-url", Some(url)))
                    .unwrap_or_else(|e| panic!("{network} {url}: {e:#}"));
                assert_eq!(
                    hot_bridge::tests::ui_properties(&p.hot_bridge)["transfer_in"]
                        ["source_bridging_link"],
                    format!("{url}/lock"),
                    "{network} {url}"
                );
            }
        }
    }

    #[test]
    fn base_sepolia_flags_reproduce_the_testnet_bridge_exactly() {
        let argv = setup_argv("holofuel");
        let argv = with_flag(&argv, "--eth-network", Some("base-sepolia"));
        let argv = with_flag(
            &argv,
            "--hot-lock-vault",
            Some(hot_bridge::TESTNET_LOCK_VAULT),
        );
        let argv = with_flag(
            &argv,
            "--hot-bridge-url",
            Some("https://hot-bridge.unyt.dev/"),
        );
        let p = prepared_from_argv(argv).unwrap();

        assert_eq!(
            hot_bridge::tests::vault_input(&p.hot_bridge),
            hot_bridge::TESTNET_LOCK_VAULT
        );
        assert_eq!(
            hot_bridge::tests::ui_properties(&p.hot_bridge),
            hot_bridge::tests::testnet_ui_properties()
        );
    }

    #[test]
    fn a_mainnet_setup_publishes_no_testnet_value() {
        let p = prepared_from_argv(setup_argv("holofuel")).unwrap();
        let vault = MAINNET_VAULT.to_lowercase();
        for (spec, template) in p.by_spec() {
            let text = crate::library::published_text(template)
                .unwrap()
                .to_lowercase();
            for testnet in [
                "sepolia",
                "testnet",
                "mock hot",
                "hot-bridge.unyt.dev",
                "0xeth_mainnet",
                "0xpolygon_mainnet",
            ] {
                assert!(
                    !text.contains(testnet),
                    "`{}` names {testnet}",
                    spec.template
                );
            }
            for (at, _) in text.match_indices("0x") {
                let digits = text[at + 2..]
                    .chars()
                    .take_while(char::is_ascii_hexdigit)
                    .count();
                if digits == 40 {
                    assert_eq!(
                        &text[at..at + 42],
                        vault,
                        "`{}` names an address",
                        spec.template
                    );
                }
            }
        }
    }

    /// `fetched` stands in for what the conductor fetches for the rules neither Fixed nor per
    /// link. A per-link rule records `[]`, so the run pays no withdrawal.
    fn run_published(
        template: &LoadedTemplate,
        consumed_inputs: Value,
        fetched: &[(&str, Value)],
        executor: &AgentPubKeyB64,
    ) -> Result<Value, String> {
        use rave_engine::prelude::json_schema_validator::validate_rave_inputs;
        use rave_engine::prelude::{PresetVariables, RhaiEngine};

        let inputs: serde_json::Map<String, Value> = template
            .agreement
            .input_rules
            .0
            .iter()
            .filter_map(|rule| match &rule.instruction {
                Instruction::Fixed(value) => Some((rule.name.clone(), json!({ "data": value }))),
                Instruction::ExecutorProvidedPerLink => Some((rule.name.clone(), json!([]))),
                _ => None,
            })
            .chain(
                fetched
                    .iter()
                    .map(|(name, data)| (name.to_string(), json!({ "data": data }))),
            )
            .collect();
        let input = json!({ "consumed_inputs": consumed_inputs, "inputs": inputs });

        assert_eq!(
            validate_rave_inputs(&template.code_template.runtime_input_signature, &input),
            Ok(())
        );
        RhaiEngine::new()
            .execute(
                &input,
                template.code_template.execution_code.clone(),
                Some(PresetVariables {
                    ea_id: ActionHash::from_raw_36(vec![31; 36]),
                    executor: executor.clone().into(),
                    executed_timestamp: Timestamp::from_micros(1_000_000),
                }),
            )
            .map(|run| serde_json::to_value(&run.output).unwrap())
            .map_err(|e| format!("{e:?}"))
    }

    #[test]
    fn the_published_mainnet_bridge_credits_its_own_vault() {
        let bridge = prepared_from_argv(setup_argv("holofuel"))
            .unwrap()
            .hot_bridge;
        let vault = MAINNET_VAULT.to_lowercase();
        let depositor = AgentPubKeyB64::from(AgentPubKey::from_raw_32(vec![7; 32])).to_string();
        let output = run_published(
            &bridge,
            json!({
                "bridging_agent_allocations": [],
                "proof_of_deposit": [{
                    "link_hash": v1_hash(30).to_string(),
                    "data": [{
                        "method": "deposit",
                        "contract_address": vault,
                        "amount": "100",
                        "depositor_wallet_address": depositor,
                    }],
                }],
                "withdrawer_allocations": [],
                "withdraw_contract_address": [],
                "withdraw_to_address": [],
            }),
            &[("previous_execution", Value::Null)],
            &key(2),
        )
        .unwrap();
        assert_eq!(output["carryover"], json!({ vault: "100" }));
        assert_eq!(output["unyt_allocation"][0]["receiver"], depositor);
    }

    #[test]
    fn a_library_without_the_vault_input_names_the_bridge_it_cannot_fill() {
        let lib = library_copy(|edited, doc| {
            if edited.template == HOT_BRIDGE.template {
                doc["input_rules"]
                    .as_array_mut()
                    .unwrap()
                    .retain(|rule| rule["name"] != "lock_vault_address");
            }
        });
        let refused = prepared_from(&lib, None);
        std::fs::remove_dir_all(&lib).unwrap();

        let err = format!(
            "{:#}",
            refused.err().expect("a bridge it cannot fill was prepared")
        );
        assert!(err.contains(HOT_BRIDGE.template), "{err}");
        assert!(err.contains("lock_vault_address"), "{err}");
    }

    #[test]
    fn an_agreement_left_holding_a_placeholder_refuses_the_standup() {
        for spec in SPECS {
            let lib = library_copy(|edited, doc| {
                if edited.template == spec.template {
                    doc["input_rules"]
                        .as_array_mut()
                        .unwrap()
                        .push(serde_json::json!({
                            "name": "planted",
                            "instruction": { "Fixed": "SHOULD_BE_REPLACED_WITH_PLANTED" },
                        }));
                }
            });
            let refused = prepared_from(&lib, None);
            std::fs::remove_dir_all(&lib).unwrap();

            let Err(refusal) = refused else {
                panic!("`{}` holding a placeholder was prepared", spec.template)
            };
            let err = format!("{refusal:#}");
            assert!(err.contains(spec.template), "{err}");
            assert!(err.contains("SHOULD_BE_REPLACED_WITH_PLANTED"), "{err}");
        }
    }

    #[test]
    fn the_network_is_stood_up_by_holofuel_setup_alone() {
        use clap::{error::ErrorKind, Parser};
        assert!(matches!(
            crate::Cli::try_parse_from(setup_argv("holofuel"))
                .unwrap()
                .cmd,
            crate::Command::Progenitor {
                cmd: crate::ProgenitorCommand::Holofuel {
                    cmd: crate::HolofuelCmd::Setup(_)
                }
            }
        ));
        assert_eq!(
            crate::Cli::try_parse_from(setup_argv("holo-hosting"))
                .unwrap_err()
                .kind(),
            ErrorKind::InvalidSubcommand
        );
    }

    #[test]
    fn each_key_flag_fills_its_own_role() {
        let [k1, k2, k3, k4, k5, k6, k9, k10, k11] =
            [1, 2, 3, 4, 5, 6, 9, 10, 11].map(|seed| key(seed).to_string());
        let agent = |seed, amount| format!("{}={amount}", key(seed));
        let [first, second, last, malformed] = [
            agent(7, "100"),
            agent(8, "1.5"),
            agent(7, "88809716770.57"),
            agent(7, "1.2.3"),
        ];
        let argv = [
            "unyt_cli",
            "progenitor",
            "holofuel",
            "setup",
            "--hot-reserver",
            &k1,
            "--hot-bridging-agent",
            &k2,
            "--windtunnel-admin",
            &k3,
            "--pricing-oracle",
            &k4,
            "--fee-collector",
            &k5,
            "--oracle",
            &k6,
            "--global-infra-account",
            &k9,
            "--holo-hosting-infra-account",
            &k10,
            "--windtunnel-infra-account",
            &k11,
            "--special-agent",
            &first,
            "--special-agent",
            &second,
            "--special-agent",
            &last,
        ];
        let from_args = |argv: &[&str]| {
            AgentKeys::from_args(key(0), &setup_args(argv.iter().copied()).unwrap())
        };

        assert_eq!(from_args(&argv).unwrap(), keys());
        let refusal = from_args(&with_flag(&argv, "--special-agent", Some(&malformed)))
            .unwrap_err()
            .to_string();
        assert!(refusal.contains("amount `1.2.3`"), "{refusal}");
    }

    #[test]
    fn allow_missing_needs_a_map_to_be_missing_from() {
        use clap::Parser;
        let argv = setup_argv("holofuel");
        assert!(crate::Cli::try_parse_from(argv).is_ok());
        assert!(
            crate::Cli::try_parse_from(
                argv.iter()
                    .copied()
                    .chain(["--allow-missing-carry-forward"])
            )
            .is_err(),
            "the escape only means something against a map"
        );
        assert!(crate::Cli::try_parse_from(argv.iter().copied().chain([
            "--carry-forward-from",
            "map.json",
            "--allow-missing-carry-forward"
        ]))
        .is_ok());
    }

    fn standup<'a>(argv: impl IntoIterator<Item = &'a str>) -> Value {
        let args = setup_args(argv).unwrap();
        let now = Timestamp::from_micros(0);
        let network = args.hot_bridge.resolve().unwrap();
        let prepared =
            PreparedAgreements::prepare(&keys(), &network, &Library::Embedded, None).unwrap();
        let published: Vec<String> = prepared
            .by_spec()
            .into_iter()
            .map(|(_, template)| crate::library::published_text(template).unwrap())
            .collect();
        json!({
            "global_definition": build_gd(&keys(), &ids(), now).unwrap(),
            "holo_hosting": build_holo_hosting_lane(&keys(), &ids(), args.hot_bridging(), now)
                .unwrap(),
            "windtunnel": build_windtunnel_lane(&keys(), &ids(), now).unwrap(),
            "agreements": published,
        })
    }

    #[test]
    fn no_hot_bridging_agreement_unsets_only_the_holo_hosting_bridge() {
        const BRIDGE: &str = "/holo_hosting/definition/rave_agreements/bridging_agreement";
        let argv = setup_argv("holofuel");
        let offered = standup(argv);
        let mut withheld = standup(argv.iter().copied().chain(["--no-hot-bridging-agreement"]));

        assert_eq!(offered.pointer(BRIDGE), Some(&json!(hash(13).to_string())));
        assert_eq!(withheld.pointer(BRIDGE), Some(&Value::Null));
        *withheld.pointer_mut(BRIDGE).unwrap() = offered.pointer(BRIDGE).unwrap().clone();
        assert_eq!(withheld, offered);
    }

    #[test]
    fn a_hot_bridge_no_lane_names_cannot_run() {
        assert!(prepared(None)
            .unwrap()
            .hot_bridge
            .code_template
            .permissions
            .is_lane());
    }
}
