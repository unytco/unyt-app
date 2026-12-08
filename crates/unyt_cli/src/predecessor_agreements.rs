//! The predecessor half of a migration's carry-forward wiring: the map read off a
//! live v1 fleet, naming the agreement ActionHash each role held there.
//!
//! A migrating agent's per-agreement state (a bridging agreement's `carryover`, a
//! credit-limit adjustment's running total) is snapshotted into its close summary
//! keyed by the predecessor agreement's hash, so a successor agreement recovers it
//! only by being published with `GetCarryForward(Some(<v1 hash>))` in place of its
//! usual `GetPreviousExecution`. Applying the map is a network-level act performed
//! once at v2 standup, and is then good for every agent that migrates then or later.
//!
//! An agent joining v2 fresh is unaffected: with no local RAVE and no opening
//! summary, `GetCarryForward` returns Null and the accumulator starts at zero.
//!
//! [`PredecessorAgreements`] reads the map on the successor, and [`build`] writes it
//! from the agreements active on the predecessor, so both sides of
//! `unyt.predecessor-agreements/1` live here.

use crate::actions::holofuel::hot_bridge::{LockVault, LOCK_VAULT_INPUT};
use anyhow::{bail, ensure, Context, Result};
use holochain_types::dna::{ActionHashB64, AgentPubKeyB64, DnaHashB64};
use holochain_types::prelude::Timestamp;
use rave_engine::types::entries::{
    CommonRAVEAgreements, GlobalDefinitionExt, InputRules, Instruction, LaneExt, SmartAgreementExt,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::str::FromStr;

/// The only document version this reads. A later one may key `roles` off different
/// on-chain fields, and reading it as this one would point an agreement at another
/// agreement's hash, which fails silently at migration time rather than at standup.
const SCHEMA: &str = "unyt.predecessor-agreements/1";

#[derive(Deserialize)]
struct RoleEntry {
    /// Taken untyped so a null or a byte array is refused under the role's own name
    /// rather than as a serde type error somewhere in the document.
    hash: Value,
}

#[derive(Deserialize)]
struct Document {
    schema: String,
    #[serde(default)]
    generated: Value,
    #[serde(default)]
    predecessor: Value,
    roles: BTreeMap<String, RoleEntry>,
    /// The lock vault the predecessor's HOT bridge keys its carried state on, as the
    /// producer read it off that bridge. Absent or null when the producer did not.
    #[serde(default)]
    hot_lock_vault: Value,
    #[serde(default)]
    lane_default: Value,
    #[serde(default)]
    lanes: Value,
}

/// What a standup did about one agreement's carried state.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub enum CarriedState {
    /// Published pulling this predecessor agreement's carried state.
    From(ActionHashB64),
    /// It accumulates, the map named no predecessor, and
    /// `--allow-missing-carry-forward` permitted it: every agent that migrates onto
    /// this network resumes it from zero.
    FromZero,
    /// It accumulates nothing across its own executions, so there is nothing to
    /// carry and the map has no say.
    NothingToCarry,
    /// The predecessor's global lane named no adjustment, so it reserved nothing
    /// and the global adjustment starts from zero.
    NoGlobalAdjustment,
    /// The predecessor's global lane shared this adjustment with a lane, so it
    /// ran no `reserve` and the global adjustment starts from zero.
    SharedWithALane(ActionHashB64),
}

/// The v1 agreement each role is published against.
///
/// `scope` is read past on purpose. A role is `some-lanes` only when a v1 lane
/// carried no agreement for it, and an agent from such a lane has no close-summary
/// entry under the hash, so `GetCarryForward` returns Null and it correctly starts
/// at zero. Applying one hash network-wide is therefore safe for the layout this
/// standup publishes, which is one agreement per role wherever the role is named.
/// The global lane's adjustment is the one exception, read from `lane_default`.
#[derive(Debug)]
pub struct PredecessorAgreements {
    roles: BTreeMap<String, ActionHashB64>,
    global_adjustment: Option<ActionHashB64>,
    lane_adjustments: BTreeSet<ActionHashB64>,
    hot_lock_vault: Option<String>,
    allow_missing: bool,
    provenance: Value,
}

impl PredecessorAgreements {
    pub fn load(path: &str, allow_missing: bool) -> Result<Self> {
        let json = std::fs::read_to_string(path)
            .with_context(|| format!("reading the predecessor-agreement map {path}"))?;
        Self::parse(&json, allow_missing)
            .with_context(|| format!("in the predecessor-agreement map {path}"))
    }

    pub fn parse(json: &str, allow_missing: bool) -> Result<Self> {
        let doc: Document = serde_json::from_str(json)
            .context("this is not a predecessor-agreement map: parsing it as one failed")?;
        if doc.schema != SCHEMA {
            bail!(
                "schema is `{}`, not `{SCHEMA}`. Refusing to read it: the role names are the \
                 on-chain field names a version of the map was built from, so another version's \
                 may not mean what these mean.",
                doc.schema
            );
        }
        let mut roles: BTreeMap<String, ActionHashB64> = BTreeMap::new();
        for (role, entry) in doc.roles {
            let text = entry.hash.as_str().ok_or_else(|| {
                anyhow::anyhow!(
                    "roles.{role}.hash is {}, expected an agreement ActionHash string",
                    entry.hash
                )
            })?;
            let hash = ActionHashB64::from_str(text).map_err(|e| {
                anyhow::anyhow!("roles.{role}.hash `{text}` is not an agreement ActionHash: {e:?}")
            })?;
            // Distinct v1 agreements fill distinct roles, so a repeat means two
            // successor agreements would pull one predecessor's carried state. That
            // yields a plausible wrong running total rather than a zero, which is the
            // harder of the two to notice on a fleet.
            if let Some((other, _)) = roles.iter().find(|(_, h)| **h == hash) {
                bail!(
                    "roles.{role} and roles.{other} both name {text}. Two successor agreements \
                     pulling one predecessor's carried state would each resume on the other's \
                     running total."
                );
            }
            roles.insert(role, hash);
        }
        let hot_lock_vault = match doc.hot_lock_vault {
            Value::Null => None,
            Value::String(vault) => Some(vault),
            other => bail!("hot_lock_vault is {other}, expected the vault address as a string"),
        };
        let global_adjustment = adjustment_of(&doc.lane_default, "lane_default")?;
        let lanes = match doc.lanes {
            Value::Null => vec![],
            Value::Array(lanes) => lanes,
            other => bail!("lanes is {other}, expected an array"),
        };
        let mut lane_adjustments: BTreeSet<ActionHashB64> = roles
            .get("credit_limit_adjustment")
            .cloned()
            .into_iter()
            .collect();
        for (at, lane) in lanes.iter().enumerate() {
            lane_adjustments.extend(adjustment_of(lane, &format!("lanes[{at}]"))?);
        }
        Ok(Self {
            roles,
            global_adjustment,
            lane_adjustments,
            hot_lock_vault,
            allow_missing,
            provenance: json!({ "generated": doc.generated, "predecessor": doc.predecessor }),
        })
    }

    pub fn hot_lock_vault(&self) -> Option<&str> {
        self.hot_lock_vault.as_deref()
    }

    /// The map's own account of the fleet it was read from. This tool cannot check a
    /// map against a live predecessor, so putting the claim on the standup's record
    /// is the whole of what it can do about a map read off the wrong fleet.
    pub fn into_provenance(self) -> Value {
        self.provenance
    }

    /// Roles the map names that this standup publishes no agreement for. Not an
    /// error, since the map describes a whole fleet, but a misspelled role reads
    /// exactly like one the predecessor never had, so it is said out loud.
    pub fn roles_not_asked_for(&self, asked: &[&str]) -> Vec<&str> {
        self.roles
            .keys()
            .map(String::as_str)
            .filter(|role| !asked.contains(role))
            .collect()
    }

    /// A map that pointed nothing has wired nothing. Either it describes a network
    /// whose roles this standup does not publish, or the template library has drifted
    /// and no agreement reads a previous execution any more. Reporting success there
    /// is the silent restart the map exists to prevent.
    pub fn require_something_pointed(&self, pointed: bool) -> Result<()> {
        ensure!(
            pointed || self.allow_missing,
            "a predecessor map was given, but no agreement this standup publishes reads a \
             previous execution, so nothing was pointed at the predecessor and every migrating \
             agent would resume from zero. Check that the map is this network's predecessor and \
             that the template library still carries its `previous_execution` rules."
        );
        Ok(())
    }

    /// Point `rules` at the predecessor agreement holding `role`'s carried state.
    pub fn point_at_predecessor(&self, role: &str, rules: &mut InputRules) -> Result<CarriedState> {
        if !rules.reads_previous_execution() {
            return Ok(CarriedState::NothingToCarry);
        }
        let Some(hash) = self.roles.get(role) else {
            if self.allow_missing {
                eprintln!(
                    "warning: the predecessor map names no `{role}`, so it is published with no \
                     predecessor and every agent migrating onto this network resumes it from \
                     zero (--allow-missing-carry-forward)."
                );
                return Ok(CarriedState::FromZero);
            }
            bail!(
                "the predecessor map names no `{role}`, but the agreement filling that role \
                 accumulates across its own executions. Published against nothing, every agent \
                 that migrates onto this network silently resumes it from zero. A role whose \
                 lanes disagreed is left out of `roles` by design, so read the map's \
                 `role_conflicts` and `roles_absent` before deciding. Pass \
                 --allow-missing-carry-forward to publish it with no predecessor anyway."
            );
        };
        pull_from(role, hash, rules)
    }

    /// Point `rules` at the predecessor's own global lane adjustment, whose runs
    /// hold the reserved total.
    pub fn point_global_adjustment(&self, rules: &mut InputRules) -> Result<CarriedState> {
        if !rules.reads_previous_execution() {
            return Ok(CarriedState::NothingToCarry);
        }
        let Some(hash) = &self.global_adjustment else {
            return Ok(CarriedState::NoGlobalAdjustment);
        };
        if self.lane_adjustments.contains(hash) {
            return Ok(CarriedState::SharedWithALane(hash.clone()));
        }
        pull_from("lane_default.credit_limit_adjustment", hash, rules)
    }
}

fn pull_from(role: &str, hash: &ActionHashB64, rules: &mut InputRules) -> Result<CarriedState> {
    ensure!(
        rules.pull_previous_execution_from(&hash.clone().into()),
        "`{role}` reads a previous execution but no rule took the predecessor. That is a bug \
         in this tool, not in the map."
    );
    Ok(CarriedState::From(hash.clone()))
}

fn adjustment_of(lane: &Value, at: &str) -> Result<Option<ActionHashB64>> {
    if !(lane.is_null() || lane.is_object()) {
        bail!("{at} is {lane}, expected an object");
    }
    let agreements = &lane["agreements"];
    if !(agreements.is_null() || agreements.is_object()) {
        bail!("{at}.agreements is {agreements}, expected an object");
    }
    match agreements.get("credit_limit_adjustment") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => ActionHashB64::from_str(text).map(Some).map_err(|e| {
            anyhow::anyhow!(
                "{at}.agreements.credit_limit_adjustment `{text}` is not an agreement ActionHash: {e:?}"
            )
        }),
        Some(other) => bail!(
            "{at}.agreements.credit_limit_adjustment is {other}, expected an agreement ActionHash string"
        ),
    }
}

// --- the writer: `progenitor active-agreements` ---

/// The roles a lane's `CommonRAVEAgreements` names, in the order it declares them.
const LANE_ROLES: [&str; 3] = [
    "credit_limit_adjustment",
    "bridging_agreement",
    "proof_of_service",
];

const ABOUT: &str = "ActionHashes of the agreements active on the predecessor network, read by \
    `unyt_cli progenitor active-agreements`. `progenitor holofuel setup --carry-forward-from` \
    publishes each successor agreement that accumulates with GetCarryForward(Some(<hash>)) in \
    place of GetPreviousExecution, pulling the carried state every close summary files under \
    the predecessor hash. A some-lanes role is applied network-wide all the same: an agent \
    from a lane that had none has no carried state under the hash and starts from zero. \
    hot_lock_vault is the lock vault the predecessor HOT bridge pays out of, in lower case, or \
    null when it was not read.";

/// Where a map was read. The reader keeps it as the map's own account of itself.
pub struct Provenance {
    pub generated: Timestamp,
    pub app_id: String,
    pub agent: AgentPubKeyB64,
    /// Lets a caller check that the map was read off the network it names as the
    /// predecessor.
    pub dna_hash: DnaHashB64,
}

/// A map ready to print, and what an operator should look at before using it.
#[derive(Debug)]
pub struct Built {
    pub json: String,
    pub warnings: Vec<String>,
}

/// The fields `extract-predecessor-agreements.sh` writes, so a map from either
/// producer reads the same.
#[derive(Serialize)]
struct MapDocument {
    about: &'static str,
    schema: &'static str,
    generated: String,
    hot_lock_vault: Option<LockVault>,
    predecessor: Predecessor,
    roles: BTreeMap<&'static str, Role>,
    lanes: Vec<LaneRow>,
    lane_default: LaneDefault,
    roles_absent: Vec<&'static str>,
    /// A lane read back without its definition is refused rather than recorded, so a
    /// printed map has none here.
    lanes_incomplete: [(); 0],
    role_conflicts: Vec<Conflict>,
}

#[derive(Serialize)]
struct Predecessor {
    app_id: String,
    agent: AgentPubKeyB64,
    dna_hash: DnaHashB64,
    global_definition_id: ActionHashB64,
}

#[derive(Serialize)]
struct Role {
    hash: ActionHashB64,
    scope: Scope,
    /// Absent for a role the global definition names network-wide.
    #[serde(flatten)]
    carried_by: Option<CarriedBy>,
    from: String,
}

#[derive(Serialize)]
struct CarriedBy {
    lanes: Vec<String>,
    /// A lane's name is free text two lanes may share, so this is what joins an
    /// entry back to `lanes`.
    lane_ids: Vec<ActionHashB64>,
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum Scope {
    Network,
    AllLanes,
    SomeLanes,
}

#[derive(Serialize)]
struct LaneRow {
    name: String,
    lane_id: ActionHashB64,
    definition_hash: ActionHashB64,
    agreements: BTreeMap<&'static str, ActionHashB64>,
    additional_rave_agreements: Vec<ActionHashB64>,
}

#[derive(Serialize)]
struct LaneDefault {
    agreements: BTreeMap<&'static str, ActionHashB64>,
    additional_rave_agreements: Vec<ActionHashB64>,
    from: &'static str,
}

/// A role the lanes name different agreements for.
#[derive(Serialize)]
struct Conflict {
    role: &'static str,
    hashes: Vec<ActionHashB64>,
    lanes: Vec<String>,
    by_lane: Vec<ByLane>,
}

#[derive(Serialize)]
struct ByLane {
    name: String,
    lane_id: ActionHashB64,
    hash: ActionHashB64,
}

impl Role {
    fn network(hash: &ActionHashB64, from: &str) -> Self {
        Self {
            hash: hash.clone(),
            scope: Scope::Network,
            carried_by: None,
            from: from.to_string(),
        }
    }
}

impl Conflict {
    fn describe(&self) -> String {
        let by_lane: Vec<String> = self
            .by_lane
            .iter()
            .map(|lane| format!("{} [{}] = {}", lane.name, lane.lane_id, lane.hash))
            .collect();
        format!("  {}: {}", self.role, by_lane.join("; "))
    }
}

/// The agreement [`build`] names as `roles.bridging_agreement`, so the caller can read
/// it for its vault first: the one hash every lane naming a bridge agrees on.
pub fn bridging_agreement(lanes: &[LaneExt]) -> Option<ActionHashB64> {
    let named: BTreeSet<&ActionHashB64> = lanes
        .iter()
        .filter_map(|lane| {
            lane.definition
                .as_ref()?
                .rave_agreements
                .bridging_agreement
                .as_ref()
        })
        .collect();
    match named.len() {
        1 => named.into_iter().next().cloned(),
        _ => None,
    }
}

/// The map of the agreements active on a network, from its global definition in
/// force, every lane `get_all_lane` returned, and the agreement [`bridging_agreement`]
/// named, as read back. Refuses a read that cannot be mapped as a whole, and a map that would
/// not read back as one.
pub fn build(
    global: &GlobalDefinitionExt,
    lanes: &[LaneExt],
    bridge: Option<&SmartAgreementExt>,
    provenance: Provenance,
    allow_lane_conflict: bool,
) -> Result<Built> {
    ensure!(
        !lanes.is_empty(),
        "get_all_lane returned no lanes, so there are no active lane agreements to map. Is \
         this the progenitor, on a network that has been set up?"
    );
    let mut undefined = vec![];
    let mut rows = vec![];
    for lane in lanes {
        let name = match lane.basic_properties.name.as_str() {
            "" => "(unnamed lane)".to_string(),
            name => name.to_string(),
        };
        let lane_id = lane.basic_properties.id.clone();
        match &lane.definition {
            None => undefined.push(format!("{name} [{lane_id}]")),
            Some(definition) => rows.push(LaneRow {
                name,
                lane_id,
                definition_hash: definition.definition_hash.clone(),
                agreements: by_role(&definition.rave_agreements),
                additional_rave_agreements: definition.additional_rave_agreements.clone(),
            }),
        }
    }

    let system = &global.system_rave_agreements;
    let mut roles = BTreeMap::from([
        (
            "compute_credit_limit",
            Role::network(
                &system.compute_credit_limit,
                "global.system_rave_agreements.compute_credit_limit",
            ),
        ),
        (
            "compute_transaction_fee",
            Role::network(
                &system.compute_transaction_fee.agreement,
                "global.system_rave_agreements.compute_transaction_fee.agreement",
            ),
        ),
    ]);
    let mut roles_absent = vec![];
    let mut role_conflicts = vec![];
    for role in LANE_ROLES {
        let by_lane: Vec<ByLane> = rows
            .iter()
            .filter_map(|row| {
                Some(ByLane {
                    name: row.name.clone(),
                    lane_id: row.lane_id.clone(),
                    hash: row.agreements.get(role)?.clone(),
                })
            })
            .collect();
        let hashes: Vec<ActionHashB64> = by_lane
            .iter()
            .map(|lane| lane.hash.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let names: Vec<String> = by_lane.iter().map(|lane| lane.name.clone()).collect();
        match hashes.len() {
            0 => roles_absent.push(role),
            1 => {
                let scope = if by_lane.len() == rows.len() {
                    Scope::AllLanes
                } else {
                    Scope::SomeLanes
                };
                roles.insert(
                    role,
                    Role {
                        hash: hashes[0].clone(),
                        scope,
                        carried_by: Some(CarriedBy {
                            lanes: names,
                            lane_ids: by_lane.into_iter().map(|lane| lane.lane_id).collect(),
                        }),
                        from: format!("lane.definition.rave_agreements.{role}"),
                    },
                );
            }
            _ => role_conflicts.push(Conflict {
                role,
                hashes,
                lanes: names,
                by_lane,
            }),
        }
    }

    // Every refusal is reported at once, so one read inside a migration window says
    // everything wrong with it.
    let mut refusals = vec![];
    if !undefined.is_empty() {
        refusals.push(format!(
            "lane(s) returned no definition: {}. get_all_lane drops the error reading a lane's \
             definition, so a failed DHT get and a lane with nothing published look the same \
             here. Run the read again first; if it persists, check that the lane has a \
             definition published.",
            undefined.join("; ")
        ));
    }
    if !role_conflicts.is_empty() && !allow_lane_conflict {
        let described: Vec<String> = role_conflicts.iter().map(Conflict::describe).collect();
        refusals.push(format!(
            "{} role(s) name different agreements on different lanes, and a flat role map would \
             have to pick one:\n{}\nWhich one a successor resumes from is a decision about the \
             successor's own lanes, not one this command may make. Pass --allow-lane-conflict \
             to print the map anyway, with each such role under `role_conflicts` and left out \
             of `roles`.",
            role_conflicts.len(),
            described.join("\n")
        ));
    }
    if !refusals.is_empty() {
        bail!("{}", refusals.join("\n"));
    }

    let template = by_role(&global.lane_def.rave_agreements);
    let mut warnings = vec![];
    for row in &rows {
        if !row.additional_rave_agreements.is_empty() {
            warnings.push(format!(
                "lane \"{}\" carries {} additional_rave_agreements, which have no role name for \
                 the map to key on: {}. Point the successor at these by hand.",
                row.name,
                row.additional_rave_agreements.len(),
                listed(&row.additional_rave_agreements)
            ));
        }
    }
    let template_additional = &global.lane_def.additional_rave_agreements;
    if !template_additional.is_empty() {
        warnings.push(format!(
            "the GD lane template carries {} additional_rave_agreements, which have no role name \
             for the map to key on: {}.",
            template_additional.len(),
            listed(template_additional)
        ));
    }
    for role in LANE_ROLES {
        // The template's adjustment is the global lane's own, which the reader takes
        // from `lane_default` as a role of its own. One that differs from the lanes'
        // is the layout `holofuel setup` writes.
        if role == "credit_limit_adjustment" {
            continue;
        }
        if let (Some(theirs), Some(entry)) = (template.get(role), roles.get(role)) {
            if *theirs != entry.hash {
                warnings.push(format!(
                    "the GD lane template names {theirs} as its {role}, against {} on the lanes. \
                     The lanes are what agents transact on, and are what the map records.",
                    entry.hash
                ));
            }
        }
    }
    for role in &roles_absent {
        let mut warning = format!(
            "no lane carries a {role}, so `roles` names none, and the successor's {role} has no \
             predecessor to resume from."
        );
        if let Some(theirs) = template.get(role) {
            warning +=
                &format!(" The GD lane template names one, {theirs}, which no lane took up.");
        }
        warnings.push(warning);
    }
    for (role, entry) in &roles {
        if let (Scope::SomeLanes, Some(carried_by)) = (entry.scope, &entry.carried_by) {
            warnings.push(format!(
                "{role} comes from {} of {} lanes ({}). An agent migrating from any other lane \
                 has no carried state under it and starts from zero.",
                carried_by.lanes.len(),
                rows.len(),
                carried_by.lanes.join(", ")
            ));
        }
    }
    if !role_conflicts.is_empty() {
        let conflicted: Vec<&str> = role_conflicts
            .iter()
            .map(|conflict| conflict.role)
            .collect();
        warnings.push(format!(
            "--allow-lane-conflict: {} recorded under `role_conflicts` and left out of `roles`. \
             Resolve them per lane from `lanes` before standing up the successor.",
            conflicted.join(", ")
        ));
    }

    let bridging = roles.get("bridging_agreement").map(|role| &role.hash);
    ensure!(
        bridge.map(|agreement| &agreement.id) == bridging,
        "the bridging agreement read for its vault is {:?}, but `roles` names {:?}. That is a \
         bug in this tool.",
        bridge.map(|agreement| agreement.id.to_string()),
        bridging.map(ToString::to_string)
    );
    let hot_lock_vault = match bridge {
        None => {
            warnings.push(
                "hot_lock_vault is null: `roles` names no single bridging_agreement to read the \
                 vault off."
                    .to_string(),
            );
            None
        }
        Some(agreement) => match lock_vault(&agreement.input_rules) {
            Ok(vault) => Some(vault),
            Err(why) => {
                warnings.push(format!(
                    "hot_lock_vault is null: the bridging agreement {} {why}. The successor's \
                     setup then relies on --hot-lock-vault as the operator's statement of the \
                     carried vault.",
                    agreement.id
                ));
                None
            }
        },
    };

    let document = MapDocument {
        about: ABOUT,
        schema: SCHEMA,
        generated: provenance.generated.to_string(),
        hot_lock_vault,
        predecessor: Predecessor {
            app_id: provenance.app_id,
            agent: provenance.agent,
            dna_hash: provenance.dna_hash,
            global_definition_id: global.id.clone(),
        },
        roles,
        lanes: rows,
        lane_default: LaneDefault {
            agreements: template,
            additional_rave_agreements: template_additional.clone(),
            from: "global.lane_def",
        },
        roles_absent,
        lanes_incomplete: [],
        role_conflicts,
    };
    let json = serde_json::to_string_pretty(&document)?;
    // The reader's checks guard the writer too: a malformed hash, or one agreement
    // filling two roles, is refused here rather than at the successor's standup.
    PredecessorAgreements::parse(&json, false)
        .context("the map read off this network does not read back as one, so it is not printed")?;
    Ok(Built { json, warnings })
}

/// The agreements a lane definition names, by role. Destructured, so a role
/// `CommonRAVEAgreements` gains fails to compile here rather than going unmapped.
fn by_role(agreements: &CommonRAVEAgreements) -> BTreeMap<&'static str, ActionHashB64> {
    let CommonRAVEAgreements {
        credit_limit_adjustment,
        bridging_agreement,
        proof_of_service,
    } = agreements;
    [
        ("credit_limit_adjustment", credit_limit_adjustment.as_ref()),
        ("bridging_agreement", bridging_agreement.as_ref()),
        ("proof_of_service", Some(proof_of_service)),
    ]
    .into_iter()
    .filter_map(|(role, hash)| Some((role, hash?.clone())))
    .collect()
}

/// The vault [`HotBridgeNetwork::fill`](crate::actions::holofuel::hot_bridge::HotBridgeNetwork::fill)
/// fixed into a bridge, which is the one the bridge runs on, or why there is none.
fn lock_vault(rules: &InputRules) -> Result<LockVault, String> {
    let rule = rules.0.iter().find(|rule| rule.name == LOCK_VAULT_INPUT);
    match rule.map(|rule| &rule.instruction) {
        Some(Instruction::Fixed(Value::String(vault))) => vault
            .parse()
            .map_err(|e: String| format!("fixes a {LOCK_VAULT_INPUT} that is no vault: {e}")),
        Some(other) => Err(format!(
            "reads its {LOCK_VAULT_INPUT} as {other:?}, not as a fixed address"
        )),
        None => Err(format!(
            "has no {LOCK_VAULT_INPUT} input rule, which every bridge published since 0.113.0 \
             carries"
        )),
    }
}

fn listed(hashes: &[ActionHashB64]) -> String {
    hashes
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::actions::holofuel::hot_bridge::HotBridgeNetwork;
    use crate::library::{load_template, Library};
    use holochain_types::dna::{ActionHash, AgentPubKey, DnaHash};
    use rave_engine::types::entries::{
        CustomQuery, DataFetchInstruction, LaneBasicPropertiesExt, LaneDefinitionExt,
    };

    /// A distinct agreement hash per seed. `from_raw_32` computes the location bytes,
    /// so the value survives the base64 round trip the map puts it through.
    pub(crate) fn hash(seed: u8) -> ActionHashB64 {
        ActionHashB64::from(ActionHash::from_raw_32(vec![seed; 32]))
    }

    /// A seed's hash as the map spells it.
    fn v1(seed: u8) -> String {
        hash(seed).to_string()
    }

    fn carried_from(seed: u8) -> CarriedState {
        CarriedState::From(ActionHashB64::from_str(&v1(seed)).unwrap())
    }

    fn map(roles: Value) -> String {
        json!({ "schema": SCHEMA, "roles": roles }).to_string()
    }

    fn accumulating() -> InputRules {
        InputRules(vec![DataFetchInstruction {
            name: "previous_execution".to_string(),
            instruction: Instruction::Custom(CustomQuery::GetPreviousExecution),
        }])
    }

    fn stateless() -> InputRules {
        InputRules(vec![DataFetchInstruction {
            name: "receiver".to_string(),
            instruction: Instruction::ExecutorProvided,
        }])
    }

    fn pointed_at(rules: &InputRules) -> Option<String> {
        rules.0.iter().find_map(|rule| match &rule.instruction {
            Instruction::Custom(CustomQuery::GetCarryForward(Some(hash))) => {
                Some(ActionHashB64::from(hash.clone()).to_string())
            }
            _ => None,
        })
    }

    #[test]
    fn points_an_accumulating_agreement_at_its_own_role_hash() {
        let m = PredecessorAgreements::parse(
            &map(json!({
                "bridging_agreement": { "hash": v1(13), "scope": "some-lanes" },
                "credit_limit_adjustment": { "hash": v1(12), "scope": "all-lanes" },
            })),
            false,
        )
        .unwrap();

        let mut rules = accumulating();
        let used = m
            .point_at_predecessor("bridging_agreement", &mut rules)
            .unwrap();
        // The role's OWN hash, not the other role's: a wrong pairing here is the one
        // that fails silently on the fleet.
        assert_eq!(used, carried_from(13));
        assert_eq!(pointed_at(&rules), Some(v1(13)));
    }

    /// A role only some v1 lanes carried is still applied network-wide: an agent from
    /// a lane that had none has no close-summary entry under the hash, so it starts
    /// at zero on its own.
    #[test]
    fn a_some_lanes_role_is_applied_network_wide() {
        let m = PredecessorAgreements::parse(
            &map(json!({
                "bridging_agreement": {
                    "hash": v1(13), "scope": "some-lanes", "lanes": ["Holo Hosting"]
                }
            })),
            false,
        )
        .unwrap();

        let mut rules = accumulating();
        assert_eq!(
            m.point_at_predecessor("bridging_agreement", &mut rules)
                .unwrap(),
            carried_from(13)
        );
    }

    #[test]
    fn leaves_an_agreement_that_accumulates_nothing_alone() {
        let m = PredecessorAgreements::parse(
            &map(json!({ "proof_of_service": { "hash": v1(14) } })),
            false,
        )
        .unwrap();

        let mut rules = stateless();
        let before = rules.clone();
        assert_eq!(
            m.point_at_predecessor("proof_of_service", &mut rules)
                .unwrap(),
            CarriedState::NothingToCarry
        );
        assert_eq!(rules, before);
    }

    #[test]
    fn refuses_an_accumulating_agreement_the_map_does_not_name() {
        let m = PredecessorAgreements::parse(
            &map(json!({ "credit_limit_adjustment": { "hash": v1(12) } })),
            false,
        )
        .unwrap();

        let mut rules = accumulating();
        let err = m
            .point_at_predecessor("bridging_agreement", &mut rules)
            .unwrap_err()
            .to_string();
        assert!(err.contains("bridging_agreement"), "{err}");
        assert!(err.contains("--allow-missing-carry-forward"), "{err}");
        assert!(err.contains("role_conflicts"), "{err}");
        assert_eq!(pointed_at(&rules), None, "nothing is pointed on a refusal");
    }

    #[test]
    fn allow_missing_downgrades_the_refusal_to_no_predecessor() {
        let m = PredecessorAgreements::parse(&map(json!({})), true).unwrap();

        let mut rules = accumulating();
        let before = rules.clone();
        assert_eq!(
            m.point_at_predecessor("bridging_agreement", &mut rules)
                .unwrap(),
            CarriedState::FromZero
        );
        assert_eq!(rules, before, "the rule keeps reading its own history");
    }

    #[test]
    fn a_map_that_pointed_nothing_is_refused_unless_missing_roles_are_allowed() {
        let refusing = PredecessorAgreements::parse(&map(json!({})), false).unwrap();
        assert!(refusing.require_something_pointed(true).is_ok());
        let err = refusing
            .require_something_pointed(false)
            .unwrap_err()
            .to_string();
        assert!(err.contains("previous execution"), "{err}");

        let allowing = PredecessorAgreements::parse(&map(json!({})), true).unwrap();
        assert!(allowing.require_something_pointed(false).is_ok());
    }

    #[test]
    fn names_the_roles_this_standup_asks_nothing_about() {
        let m = PredecessorAgreements::parse(
            &map(json!({
                "bridging_agreement": { "hash": v1(13) },
                "briding_agreement": { "hash": v1(15) },
                "some_future_role": { "hash": v1(16) },
            })),
            false,
        )
        .unwrap();

        assert_eq!(
            m.roles_not_asked_for(&["bridging_agreement", "proof_of_service"]),
            vec!["briding_agreement", "some_future_role"]
        );
        assert!(m
            .roles_not_asked_for(&[
                "bridging_agreement",
                "briding_agreement",
                "some_future_role"
            ])
            .is_empty());
    }

    #[test]
    fn refuses_two_roles_naming_one_predecessor() {
        let err = PredecessorAgreements::parse(
            &map(json!({
                "bridging_agreement": { "hash": v1(13) },
                "credit_limit_adjustment": { "hash": v1(13) },
            })),
            false,
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("bridging_agreement"), "{err}");
        assert!(err.contains("credit_limit_adjustment"), "{err}");
    }

    /// The whole document the extractor emits, not the two fields consumed from it:
    /// the two halves live in separate repos, so a shape the consumer never sees is
    /// how they drift apart.
    #[test]
    fn reads_a_whole_extractor_document() {
        let doc = json!({
            "about": "Agreement ActionHashes read from the predecessor (v1) fleet.",
            "schema": SCHEMA,
            "generated": "2026-08-26T09:00:00Z",
            "predecessor": {
                "source_release": "v0.6.0",
                "app_id": "unyt-progenitor",
                "progenitor": "root@203.0.113.7",
                "read_from": "live",
                "global_definition_id": v1(1),
            },
            "roles": {
                "compute_credit_limit": {
                    "hash": v1(11), "scope": "network",
                    "from": "global.system_rave_agreements.compute_credit_limit" },
                "compute_transaction_fee": {
                    "hash": v1(10), "scope": "network",
                    "from": "global.system_rave_agreements.compute_transaction_fee.agreement" },
                "credit_limit_adjustment": {
                    "hash": v1(12), "scope": "all-lanes",
                    "lanes": ["Holo Hosting", "WindTunnel"], "lane_ids": [v1(30), v1(31)],
                    "from": "lane.definition.rave_agreements.credit_limit_adjustment" },
                "bridging_agreement": {
                    "hash": v1(13), "scope": "some-lanes",
                    "lanes": ["Holo Hosting"], "lane_ids": [v1(30)],
                    "from": "lane.definition.rave_agreements.bridging_agreement" },
                "proof_of_service": {
                    "hash": v1(14), "scope": "all-lanes",
                    "lanes": ["Holo Hosting", "WindTunnel"], "lane_ids": [v1(30), v1(31)],
                    "from": "lane.definition.rave_agreements.proof_of_service" },
            },
            "lanes": [{ "name": "Holo Hosting", "lane_id": v1(30), "definition_hash": v1(40),
                        "agreements": { "credit_limit_adjustment": v1(12) },
                        "additional_rave_agreements": [] }],
            "lane_default": { "agreements": { "credit_limit_adjustment": v1(12) },
                              "additional_rave_agreements": [], "from": "global.lane_def" },
            "roles_absent": [],
            "lanes_incomplete": [],
            "role_conflicts": [],
        });

        let m = PredecessorAgreements::parse(&doc.to_string(), false).unwrap();
        let mut rules = accumulating();
        assert_eq!(
            m.point_global_adjustment(&mut rules).unwrap(),
            CarriedState::SharedWithALane(ActionHashB64::from_str(&v1(12)).unwrap()),
            "the v1 global lane named the lanes' adjustment"
        );
        let known = [
            ("compute_credit_limit", 11),
            ("compute_transaction_fee", 10),
            ("credit_limit_adjustment", 12),
            ("bridging_agreement", 13),
            ("proof_of_service", 14),
        ];
        for (role, seed) in known {
            let mut rules = accumulating();
            assert_eq!(
                m.point_at_predecessor(role, &mut rules).unwrap(),
                carried_from(seed),
                "role `{role}`"
            );
        }
        let asked: Vec<&str> = known.iter().map(|(role, _)| *role).collect();
        assert!(m.roles_not_asked_for(&asked).is_empty());
        assert_eq!(
            m.into_provenance()["predecessor"]["source_release"],
            "v0.6.0"
        );
    }

    fn naming_a_global_adjustment(global: Option<u8>, lane: Option<u8>) -> PredecessorAgreements {
        let adjustment = |seed: Option<u8>| match seed {
            Some(seed) => json!({ "credit_limit_adjustment": v1(seed) }),
            None => json!({}),
        };
        let doc = json!({
            "schema": SCHEMA,
            "roles": { "credit_limit_adjustment": { "hash": v1(12) } },
            "lanes": [{ "name": "Holo Hosting", "agreements": adjustment(lane) }],
            "lane_default": { "agreements": adjustment(global) },
        });
        PredecessorAgreements::parse(&doc.to_string(), false).unwrap()
    }

    #[test]
    fn the_global_adjustment_resumes_the_predecessors_own() {
        let mut rules = accumulating();
        assert_eq!(
            naming_a_global_adjustment(Some(17), Some(12))
                .point_global_adjustment(&mut rules)
                .unwrap(),
            carried_from(17)
        );
        assert_eq!(pointed_at(&rules), Some(v1(17)));
    }

    #[test]
    fn a_global_adjustment_the_predecessor_did_not_have_starts_from_zero() {
        for (map, state) in [
            (
                naming_a_global_adjustment(None, Some(12)),
                CarriedState::NoGlobalAdjustment,
            ),
            (
                naming_a_global_adjustment(Some(12), Some(12)),
                CarriedState::SharedWithALane(ActionHashB64::from_str(&v1(12)).unwrap()),
            ),
            (
                naming_a_global_adjustment(Some(18), Some(18)),
                CarriedState::SharedWithALane(ActionHashB64::from_str(&v1(18)).unwrap()),
            ),
        ] {
            let mut rules = accumulating();
            let before = rules.clone();
            assert_eq!(map.point_global_adjustment(&mut rules).unwrap(), state);
            assert_eq!(rules, before, "it keeps reading its own history");
        }
    }

    #[test]
    fn rejects_a_malformed_map() {
        for (why, json, expected) in [
            ("not json", "{".to_string(), "predecessor-agreement map"),
            ("no schema", json!({ "roles": {} }).to_string(), "schema"),
            (
                "another schema version",
                json!({ "schema": "unyt.predecessor-agreements/2", "roles": {} }).to_string(),
                "unyt.predecessor-agreements/2",
            ),
            (
                "no roles object",
                json!({ "schema": SCHEMA, "lanes": [] }).to_string(),
                "roles",
            ),
            (
                "roles is not an object",
                json!({ "schema": SCHEMA, "roles": [] }).to_string(),
                "predecessor-agreement map",
            ),
            (
                "a role entry with no hash",
                map(json!({ "bridging_agreement": { "scope": "all-lanes" } })),
                "hash",
            ),
            (
                "a null hash",
                map(json!({ "bridging_agreement": { "hash": null } })),
                "hash",
            ),
            (
                // The extractor gates against a CLI that regressed its base64
                // serialization, so a byte array is a shape the producer expects.
                "a byte-array hash",
                map(json!({ "bridging_agreement": { "hash": [132, 41, 36] } })),
                "hash",
            ),
            (
                "a placeholder hash",
                map(json!({ "bridging_agreement": { "hash": "uhCkkBRIDGE13" } })),
                "roles.bridging_agreement.hash",
            ),
            (
                "a placeholder global adjustment",
                json!({ "schema": SCHEMA, "roles": {},
                        "lane_default": { "agreements": { "credit_limit_adjustment": "uhCkkX" } } })
                .to_string(),
                "lane_default.agreements.credit_limit_adjustment",
            ),
            (
                "a lane that is not an object",
                json!({ "schema": SCHEMA, "roles": {}, "lanes": ["Holo Hosting"] }).to_string(),
                "lanes[0]",
            ),
            (
                "lanes that are not a list",
                json!({ "schema": SCHEMA, "roles": {}, "lanes": {} }).to_string(),
                "lanes is",
            ),
            (
                "global agreements that are not an object",
                json!({ "schema": SCHEMA, "roles": {}, "lane_default": { "agreements": "x" } })
                    .to_string(),
                "lane_default.agreements",
            ),
            (
                // An agent key is a well-formed holo hash of the wrong kind, so only
                // the typed parse catches it.
                "an agent key where an agreement hash belongs",
                map(json!({
                    "bridging_agreement": { "hash": "uhCAkIvv3yjHL18FjfMg1XWX-bDP8gUoQ0ySGpy74_t_ZKhuVFB-N" }
                })),
                "roles.bridging_agreement.hash",
            ),
        ] {
            let err = PredecessorAgreements::parse(&json, false)
                .err()
                .map(|e| format!("{e:#}"))
                .unwrap_or_else(|| panic!("accepted a map with {why}"));
            assert!(err.contains(expected), "{why}: {err}");
        }
    }

    #[test]
    fn reads_the_carried_bridges_vault_when_the_map_names_one() {
        let read = |vault: Value| {
            PredecessorAgreements::parse(
                &json!({ "schema": SCHEMA, "roles": {}, "hot_lock_vault": vault }).to_string(),
                false,
            )
        };
        assert_eq!(
            read(json!("0xE3E064e3C2EEf66cb93dA8D8114F5084E92F48D6"))
                .unwrap()
                .hot_lock_vault(),
            Some("0xE3E064e3C2EEf66cb93dA8D8114F5084E92F48D6")
        );
        assert_eq!(read(Value::Null).unwrap().hot_lock_vault(), None);
        assert_eq!(
            PredecessorAgreements::parse(&map(json!({})), false)
                .unwrap()
                .hot_lock_vault(),
            None
        );
        let err = format!("{:#}", read(json!(42)).unwrap_err());
        assert!(err.contains("hot_lock_vault"), "{err}");
    }

    #[test]
    fn allow_missing_does_not_excuse_a_malformed_map() {
        // The escape is for a role the predecessor genuinely had none of, never for a
        // map that cannot be read.
        assert!(PredecessorAgreements::parse(
            &map(json!({ "bridging_agreement": { "hash": "not-a-hash" } })),
            true
        )
        .is_err());
    }

    #[test]
    fn a_map_that_is_not_there_names_the_path_it_looked_for() {
        let err = format!(
            "{:#}",
            PredecessorAgreements::load("/nonexistent/predecessor-agreements.json", false)
                .unwrap_err()
        );
        assert!(
            err.contains("/nonexistent/predecessor-agreements.json"),
            "{err}"
        );
    }

    // --- the writer ---

    fn rave(
        adjustment: Option<u8>,
        bridge: Option<u8>,
        proof_of_service: u8,
    ) -> CommonRAVEAgreements {
        CommonRAVEAgreements {
            credit_limit_adjustment: adjustment.map(hash),
            bridging_agreement: bridge.map(hash),
            proof_of_service: hash(proof_of_service),
        }
    }

    /// A network whose global definition names `credit` and `fee` as its system
    /// agreements and `template` as its lane template's.
    pub(crate) fn network(
        credit: ActionHashB64,
        fee: ActionHashB64,
        template: CommonRAVEAgreements,
    ) -> GlobalDefinitionExt {
        let mut global = crate::actions::extend_windows::tests::global(
            Timestamp::from_micros(0),
            Timestamp::from_micros(1),
        );
        global.id = hash(1);
        global.system_rave_agreements.compute_credit_limit = credit;
        global
            .system_rave_agreements
            .compute_transaction_fee
            .agreement = fee;
        global.lane_def.rave_agreements = template;
        global
    }

    /// Lane `seed`, as `get_all_lane` returns it, naming `rave_agreements`.
    pub(crate) fn lane(seed: u8, name: &str, rave_agreements: CommonRAVEAgreements) -> LaneExt {
        let id = hash(seed);
        let definition = network(hash(11), hash(10), rave_agreements).lane_def;
        LaneExt {
            basic_properties: LaneBasicPropertiesExt {
                id: id.clone(),
                name: name.to_string(),
                abbreviation: String::new(),
                description: String::new(),
                url: String::new(),
                theme: String::new(),
                lane_editors: vec![],
            },
            definition: Some(LaneDefinitionExt::from(
                id.into(),
                hash(seed + 10).into(),
                definition,
            )),
        }
    }

    /// The HOT bridge as `holofuel setup` publishes it on TestNet, read back as `id`.
    pub(crate) fn hot_bridge(id: ActionHashB64) -> SmartAgreementExt {
        let mut template =
            load_template(&Library::Embedded, "_automation_bridging_hot_blockchain").unwrap();
        HotBridgeNetwork::testnet()
            .unwrap()
            .fill(
                &mut template.agreement.input_rules,
                &mut template.code_template.agreement_definition_input,
            )
            .unwrap();
        let agreement = template.agreement;
        SmartAgreementExt {
            id,
            author: AgentPubKey::from_raw_32(vec![2; 32]).into(),
            fulfilled: false,
            title: agreement.title,
            version: semver::Version::new(1, 0, 0),
            code_template_id: hash(16),
            input_rules: agreement.input_rules,
            roles: agreement.roles,
            executor_rules: agreement.executor_rules,
            published_at: Timestamp::from_micros(0),
            tags: agreement.tags,
            permissions: agreement.permissions,
        }
    }

    pub(crate) fn provenance() -> Provenance {
        Provenance {
            generated: Timestamp::from_micros(0),
            app_id: "unyt-progenitor".to_string(),
            agent: AgentPubKey::from_raw_32(vec![2; 32]).into(),
            dna_hash: DnaHash::from_raw_32(vec![3; 32]).into(),
        }
    }

    /// The global lane as `holofuel setup` lays it out: its own adjustment, no bridge,
    /// and the lanes' proof of service.
    fn gd() -> GlobalDefinitionExt {
        network(hash(11), hash(10), rave(Some(17), None, 14))
    }

    fn holo_hosting() -> LaneExt {
        lane(30, "Holo Hosting", rave(Some(12), Some(13), 14))
    }

    fn windtunnel() -> LaneExt {
        lane(31, "WindTunnel", rave(None, None, 14))
    }

    /// Reads `lanes` as the command does, reading the bridge [`bridging_agreement`]
    /// names back as the TestNet one.
    fn read(
        global: &GlobalDefinitionExt,
        lanes: &[LaneExt],
        allow_lane_conflict: bool,
    ) -> Result<(Value, Vec<String>)> {
        let bridge = bridging_agreement(lanes).map(hot_bridge);
        let built = build(
            global,
            lanes,
            bridge.as_ref(),
            provenance(),
            allow_lane_conflict,
        )?;
        Ok((serde_json::from_str(&built.json).unwrap(), built.warnings))
    }

    fn refusal(global: &GlobalDefinitionExt, lanes: &[LaneExt], allow: bool) -> String {
        format!("{:#}", read(global, lanes, allow).unwrap_err())
    }

    #[test]
    fn a_lane_carrying_every_role_maps_each_to_its_own_agreement() {
        let (doc, warnings) = read(&gd(), &[holo_hosting()], false).unwrap();

        assert_eq!(warnings, Vec::<String>::new());
        assert_eq!(doc["schema"], SCHEMA);
        for (role, seed, scope, from) in [
            (
                "compute_credit_limit",
                11,
                "network",
                "global.system_rave_agreements.compute_credit_limit",
            ),
            (
                "compute_transaction_fee",
                10,
                "network",
                "global.system_rave_agreements.compute_transaction_fee.agreement",
            ),
            (
                "credit_limit_adjustment",
                12,
                "all-lanes",
                "lane.definition.rave_agreements.credit_limit_adjustment",
            ),
            (
                "bridging_agreement",
                13,
                "all-lanes",
                "lane.definition.rave_agreements.bridging_agreement",
            ),
            (
                "proof_of_service",
                14,
                "all-lanes",
                "lane.definition.rave_agreements.proof_of_service",
            ),
        ] {
            let entry = &doc["roles"][role];
            assert_eq!(entry["hash"], v1(seed), "{role}");
            assert_eq!(entry["scope"], scope, "{role}");
            assert_eq!(entry["from"], from, "{role}");
            if scope == "network" {
                assert!(entry.get("lanes").is_none(), "{role}");
                assert!(entry.get("lane_ids").is_none(), "{role}");
            } else {
                assert_eq!(entry["lanes"], json!(["Holo Hosting"]), "{role}");
                assert_eq!(entry["lane_ids"], json!([v1(30)]), "{role}");
            }
        }
        assert_eq!(doc["roles"].as_object().unwrap().len(), 5);
        assert_eq!(
            doc["lanes"],
            json!([{
                "name": "Holo Hosting",
                "lane_id": v1(30),
                "definition_hash": v1(40),
                "agreements": {
                    "credit_limit_adjustment": v1(12),
                    "bridging_agreement": v1(13),
                    "proof_of_service": v1(14),
                },
                "additional_rave_agreements": [],
            }])
        );
        assert_eq!(
            doc["lane_default"],
            json!({
                "agreements": { "credit_limit_adjustment": v1(17), "proof_of_service": v1(14) },
                "additional_rave_agreements": [],
                "from": "global.lane_def",
            })
        );
        assert_eq!(
            doc["predecessor"],
            json!({
                "app_id": "unyt-progenitor",
                "agent": AgentPubKeyB64::from(AgentPubKey::from_raw_32(vec![2; 32])).to_string(),
                "dna_hash": DnaHashB64::from(DnaHash::from_raw_32(vec![3; 32])).to_string(),
                "global_definition_id": v1(1),
            })
        );
        assert_eq!(doc["generated"], "1970-01-01T00:00:00Z");
        for empty in ["roles_absent", "lanes_incomplete", "role_conflicts"] {
            assert_eq!(doc[empty], json!([]), "{empty}");
        }
        assert!(doc["about"].as_str().unwrap().contains("some-lanes"));
    }

    #[test]
    fn a_role_on_some_lanes_is_scoped_to_them_and_warned() {
        let (doc, warnings) = read(&gd(), &[holo_hosting(), windtunnel()], false).unwrap();

        for role in ["credit_limit_adjustment", "bridging_agreement"] {
            assert_eq!(doc["roles"][role]["scope"], "some-lanes", "{role}");
            assert_eq!(
                doc["roles"][role]["lanes"],
                json!(["Holo Hosting"]),
                "{role}"
            );
            assert_eq!(doc["roles"][role]["lane_ids"], json!([v1(30)]), "{role}");
            assert!(
                warnings
                    .iter()
                    .any(|w| w
                        .starts_with(&format!("{role} comes from 1 of 2 lanes (Holo Hosting)"))),
                "{role}: {warnings:?}"
            );
            assert!(
                doc["lanes"][1]["agreements"].get(role).is_none(),
                "WindTunnel names no {role}"
            );
        }
        assert_eq!(doc["roles"]["proof_of_service"]["scope"], "all-lanes");
        assert_eq!(
            doc["roles"]["proof_of_service"]["lane_ids"],
            json!([v1(30), v1(31)])
        );
    }

    #[test]
    fn lanes_naming_different_agreements_for_a_role_are_refused_unless_allowed() {
        // Three lanes, two agreeing, is what catches a writer that picks the majority.
        for lanes in [
            vec![
                holo_hosting(),
                lane(31, "WindTunnel", rave(Some(18), None, 14)),
            ],
            vec![
                holo_hosting(),
                lane(31, "WindTunnel", rave(Some(12), None, 14)),
                lane(32, "Third", rave(Some(18), None, 14)),
            ],
        ] {
            let err = refusal(&gd(), &lanes, false);
            for named in [
                "1 role(s)",
                "credit_limit_adjustment",
                &v1(12),
                &v1(18),
                &v1(30),
                &lanes.last().unwrap().basic_properties.id.to_string(),
                "--allow-lane-conflict",
            ] {
                assert!(err.contains(named), "{named}: {err}");
            }

            let (doc, warnings) = read(&gd(), &lanes, true).unwrap();
            assert!(doc["roles"].get("credit_limit_adjustment").is_none());
            let conflict = &doc["role_conflicts"][0];
            assert_eq!(conflict["role"], "credit_limit_adjustment");
            assert_eq!(conflict["hashes"].as_array().unwrap().len(), 2);
            assert_eq!(conflict["by_lane"].as_array().unwrap().len(), lanes.len());
            assert_eq!(doc["roles"]["proof_of_service"]["hash"], v1(14));
            assert!(
                warnings
                    .iter()
                    .any(|w| w.starts_with("--allow-lane-conflict")),
                "{warnings:?}"
            );
        }
    }

    #[test]
    fn a_lane_read_back_without_its_definition_is_refused() {
        let mut lost = holo_hosting();
        lost.definition = None;
        let err = refusal(&gd(), &[lost, windtunnel()], true);
        assert!(
            err.contains(&format!(
                "returned no definition: Holo Hosting [{}]",
                v1(30)
            )),
            "{err}"
        );
        assert!(err.contains("Run the read again first"), "{err}");
    }

    #[test]
    fn a_network_with_no_lanes_is_refused() {
        let err = refusal(&gd(), &[], false);
        assert!(err.contains("no lanes"), "{err}");
    }

    #[test]
    fn one_agreement_in_two_roles_is_refused_by_the_reader() {
        let err = refusal(
            &gd(),
            &[lane(30, "Holo Hosting", rave(Some(13), Some(13), 14))],
            false,
        );
        assert!(err.contains("does not read back"), "{err}");
        assert!(err.contains("both name"), "{err}");
    }

    #[test]
    fn the_reader_tells_a_shared_global_adjustment_from_the_global_lanes_own() {
        for (template, state) in [
            (
                rave(Some(12), None, 14),
                CarriedState::SharedWithALane(hash(12)),
            ),
            (rave(Some(17), None, 14), CarriedState::From(hash(17))),
        ] {
            let global = network(hash(11), hash(10), template);
            let lanes = [holo_hosting()];
            let bridge = bridging_agreement(&lanes).map(hot_bridge);
            let built = build(&global, &lanes, bridge.as_ref(), provenance(), false).unwrap();
            let map = PredecessorAgreements::parse(&built.json, false).unwrap();
            let mut rules = accumulating();
            assert_eq!(map.point_global_adjustment(&mut rules).unwrap(), state);
        }
    }

    #[test]
    fn the_vault_is_the_one_fixed_into_the_bridge() {
        let lanes = [holo_hosting()];
        let filled = hot_bridge(hash(13));
        let testnet = HotBridgeNetwork::testnet().unwrap();
        let built = build(&gd(), &lanes, Some(&filled), provenance(), false).unwrap();
        assert_eq!(
            PredecessorAgreements::parse(&built.json, false)
                .unwrap()
                .hot_lock_vault(),
            Some(testnet.lock_vault())
        );
        assert!(
            !built.warnings.iter().any(|w| w.contains("hot_lock_vault")),
            "{:?}",
            built.warnings
        );

        let unread = |rules: Vec<DataFetchInstruction>| {
            let bridge = SmartAgreementExt {
                input_rules: InputRules(rules),
                ..filled.clone()
            };
            let built = build(&gd(), &lanes, Some(&bridge), provenance(), false).unwrap();
            let doc: Value = serde_json::from_str(&built.json).unwrap();
            assert_eq!(doc["hot_lock_vault"], Value::Null);
            built
                .warnings
                .into_iter()
                .find(|w| w.starts_with("hot_lock_vault is null"))
                .expect("a null vault is warned")
        };
        let without_the_rule: Vec<DataFetchInstruction> = filled
            .input_rules
            .0
            .iter()
            .filter(|rule| rule.name != LOCK_VAULT_INPUT)
            .cloned()
            .collect();
        let warning = unread(without_the_rule);
        assert!(warning.contains(&v1(13)), "{warning}");
        assert!(warning.contains("0.113.0"), "{warning}");
        assert!(warning.contains("--hot-lock-vault"), "{warning}");

        let placeholder = vec![DataFetchInstruction {
            name: LOCK_VAULT_INPUT.to_string(),
            instruction: Instruction::Fixed(json!("SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS")),
        }];
        assert!(unread(placeholder).contains("no vault"));
    }

    #[test]
    fn with_no_single_bridge_there_is_no_vault_to_read() {
        assert_eq!(bridging_agreement(&[windtunnel()]), None);
        let (doc, warnings) = read(&gd(), &[windtunnel()], false).unwrap();
        assert_eq!(doc["hot_lock_vault"], Value::Null);
        assert!(
            warnings
                .iter()
                .any(|w| w.contains("no single bridging_agreement")),
            "{warnings:?}"
        );

        // A bridge read that is not the one `roles` names is this tool's own mistake.
        let err = build(
            &gd(),
            &[windtunnel()],
            Some(&hot_bridge(hash(13))),
            provenance(),
            false,
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("bug"), "{err}");
    }

    #[test]
    fn warns_of_agreements_the_map_has_no_role_for() {
        let mut extra = holo_hosting();
        extra
            .definition
            .as_mut()
            .unwrap()
            .additional_rave_agreements = vec![hash(19)];
        let mut global = gd();
        global.lane_def.additional_rave_agreements = vec![hash(20)];

        let (doc, warnings) = read(&global, &[extra], false).unwrap();
        assert_eq!(
            doc["lanes"][0]["additional_rave_agreements"],
            json!([v1(19)])
        );
        assert_eq!(
            doc["lane_default"]["additional_rave_agreements"],
            json!([v1(20)])
        );
        assert!(
            warnings
                .iter()
                .any(|w| w.starts_with("lane \"Holo Hosting\"") && w.contains(&v1(19))),
            "{warnings:?}"
        );
        assert!(
            warnings
                .iter()
                .any(|w| w.starts_with("the GD lane template carries") && w.contains(&v1(20))),
            "{warnings:?}"
        );
    }

    #[test]
    fn warns_where_the_gd_lane_template_and_the_lanes_part() {
        // An adjustment of its own is how the global lane is laid out, so only the
        // proof of service is a disagreement.
        let global = network(hash(11), hash(10), rave(Some(17), None, 18));
        let (doc, warnings) = read(&global, &[holo_hosting()], false).unwrap();

        assert_eq!(doc["roles"]["proof_of_service"]["hash"], v1(14));
        let parted: Vec<&String> = warnings
            .iter()
            .filter(|w| w.starts_with("the GD lane template names"))
            .collect();
        assert_eq!(parted.len(), 1, "{warnings:?}");
        assert!(parted[0].contains("proof_of_service"), "{warnings:?}");
        assert!(parted[0].contains(&v1(18)), "{warnings:?}");
    }

    #[test]
    fn a_role_no_lane_carries_is_warned_with_the_template_naming_one() {
        let global = network(hash(11), hash(10), rave(Some(17), Some(15), 14));
        let (doc, warnings) = read(&global, &[windtunnel()], false).unwrap();

        assert_eq!(
            doc["roles_absent"],
            json!(["credit_limit_adjustment", "bridging_agreement"])
        );
        let absent = |role: &str| {
            warnings
                .iter()
                .find(|w| w.starts_with(&format!("no lane carries a {role}")))
                .unwrap_or_else(|| panic!("{role}: {warnings:?}"))
                .clone()
        };
        assert!(absent("bridging_agreement").contains(&format!("names one, {}", v1(15))));
        assert!(absent("credit_limit_adjustment").contains(&v1(17)));
    }
}
