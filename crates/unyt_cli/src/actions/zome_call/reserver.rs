use super::Transactor;
use crate::CommonOpts;
use anyhow::{anyhow, bail, Context, Result};
use ham::{
    connect_with_backoff, install_shutdown_handler, is_connection_error, BackoffConfig, Ham,
    HamConfig,
};
use holochain_types::dna::{ActionHash, ActionHashB64, AgentPubKey, AgentPubKeyB64};
use holochain_types::prelude::{GetStrategy, Link, Record, Timestamp};
use rave_engine::prelude::rhai_functions::prelude::seconds_before;
use rave_engine::reserve::ReserveUnits;
use rave_engine::types::entries::{
    GlobalDefinitionExt, Instruction, LaneDefinition, LaneExt, RAVEExecuteInputs,
    SmartAgreementExt, EXECUTED_TIMESTAMP_TOLERANCE,
};
use rave_engine::types::{
    AcceptInput, Actionable, History, Pagination, RejectInput, Transaction, TransactionDetails,
    UnitMap, ZomeFnInput,
};
use serde::de::IgnoredAny;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fmt::Debug;
use std::time::Duration;
use tracing::warn;

const HISTORY_PAGE: u32 = 50;

/// A reserve from an earlier pass can land up to `EXECUTED_TIMESTAMP_TOLERANCE`
/// after its run's time, and a reject that read the chain before it would leave
/// its credit.
const GRACE: Duration = Duration::from_secs(600);
const _: () = assert!(GRACE.as_nanos() > EXECUTED_TIMESTAMP_TOLERANCE.as_nanos());

pub async fn reserver(value: CommonOpts, run_interval_sec: Option<u64>) -> Result<()> {
    match run_interval_sec {
        None => run_once(&Ham::connect(value.ham_config()?).await?).await,
        Some(interval) => run_daemon(value, Duration::from_secs(interval)).await,
    }
}

async fn run_daemon(value: CommonOpts, interval: Duration) -> Result<()> {
    let mut shutdown = install_shutdown_handler();
    let backoff = BackoffConfig::default();
    let ham_cfg = value.ham_config()?;

    let connect =
        || -> std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<Ham>> + Send>> {
            let cfg: HamConfig = ham_cfg.clone();
            Box::pin(async move { Ham::connect(cfg).await })
        };

    let Some(mut agent) = connect_with_backoff(connect, &backoff, &mut shutdown).await else {
        println!("Shutdown received before initial connect; exiting.");
        return Ok(());
    };
    println!(
        "Reserving every {}s. Press Ctrl-C or send SIGTERM to exit.",
        interval.as_secs()
    );

    loop {
        if *shutdown.borrow() {
            break;
        }
        let pass = match agent.ping().await {
            Ok(()) => run_once(&agent).await,
            Err(e) => Err(e),
        };
        if let Err(e) = pass {
            if is_connection_error(&e) {
                warn!(event = "ham.disconnected", error = %e);
                match connect_with_backoff(connect, &backoff, &mut shutdown).await {
                    Some(reconnected) => agent = reconnected,
                    None => break,
                }
            } else {
                eprintln!("Pass failed, retrying next interval: {e:?}");
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(interval) => {}
            _ = shutdown.changed() => break,
        }
    }
    println!("Shutdown signal received; exiting.");
    Ok(())
}

async fn run_once(agent: &impl Transactor) -> Result<()> {
    let me: AgentPubKey = agent.call("whoami", ()).await?;
    let global: GlobalDefinitionExt = agent.call("get_current_global_definition", ()).await?;
    let lanes = lanes_in_force(agent).await?;
    let lane = reserved_lane(&me.into(), &global.lane_def, &lanes)
        .map_err(|why| anyhow!("Nothing to reserve: {why}"))?;
    let agreement: SmartAgreementExt = agent
        .call("get_smart_agreement", lane.adjustment.clone())
        .await?;
    let nothing = || format!("Nothing to reserve under the adjustment {}", agreement.id);
    let units = reserve_units(&agreement).with_context(nothing)?;
    let window = reserve_window(&agreement).with_context(nothing)?;

    let actionable: Actionable = agent
        .call(
            "get_actionable_transactions",
            ZomeFnInput::<Vec<Link>>::new(vec![], Some(false)),
        )
        .await?;
    let pending = pending(agent, actionable.commitment_actionable).await;
    let conductor = Conductor {
        agent,
        global_definition: global.id.into(),
        lane,
    };
    work_through(
        &conductor,
        &units,
        window,
        &oldest_first(pending),
        Timestamp::now(),
    )
    .await
}

/// A commitment to answer, dated by its action as the agreement dates it.
#[derive(Debug, Clone)]
struct Pending {
    id: ActionHashB64,
    amount: UnitMap,
    committed_at: Timestamp,
}

/// A commitment whose record does not read yet waits for a later pass.
async fn pending(agent: &impl Transactor, commitments: Vec<Transaction>) -> Vec<Pending> {
    let mut pending = Vec::with_capacity(commitments.len());
    for commitment in commitments {
        let record: Result<Record> = agent
            .call(
                "hdk_must_get_valid_record",
                ActionHash::from(commitment.id.clone()),
            )
            .await;
        match record {
            Ok(record) => pending.push(Pending {
                id: commitment.id,
                amount: commitment.amount,
                committed_at: record.action().timestamp(),
            }),
            Err(e) => eprintln!(
                "Commitment {} left for the next pass: reading it: {e:#}",
                commitment.id
            ),
        }
    }
    pending
}

async fn lanes_in_force(agent: &impl Transactor) -> Result<Vec<(ActionHash, LaneDefinition)>> {
    let lanes: Vec<LaneExt> = agent.call("get_all_lane", ()).await?;
    let newest: Vec<ActionHash> = lanes
        .into_iter()
        .filter_map(|lane| lane.definition)
        .map(|definition| definition.definition_hash.into())
        .collect();
    let in_force: Vec<ActionHash> = agent.call("get_lane_definitions_in_force", newest).await?;
    let mut definitions = Vec::with_capacity(in_force.len());
    for hash in in_force {
        let record: Record = agent
            .call("hdk_must_get_valid_record", hash.clone())
            .await?;
        let definition = LaneDefinition::try_from(record)
            .with_context(|| format!("reading the lane definition {hash}"))?;
        definitions.push((hash, definition));
    }
    Ok(definitions)
}

trait Calls {
    async fn history(&self, high_boundary: Option<u32>) -> Result<History>;
    async fn reserve(&self, commitment: &ActionHashB64) -> Result<()>;
    async fn accept(&self, commitment: &ActionHashB64) -> Result<()>;
    async fn reject(&self, commitment: &ActionHashB64, note: String) -> Result<()>;
    fn adjustment(&self) -> &ActionHash;
}

struct Conductor<'a, T> {
    agent: &'a T,
    global_definition: ActionHash,
    lane: ReservedLane,
}

impl<T: Transactor> Calls for Conductor<'_, T> {
    async fn history(&self, high_boundary: Option<u32>) -> Result<History> {
        self.agent
            .call(
                "get_history",
                Pagination {
                    high_boundary,
                    per_page: HISTORY_PAGE,
                },
            )
            .await
    }

    async fn reserve(&self, commitment: &ActionHashB64) -> Result<()> {
        let _: IgnoredAny = self
            .agent
            .call(
                "execute_rave",
                RAVEExecuteInputs {
                    executor_inputs: reserving(commitment),
                    ea_id: self.lane.adjustment.clone(),
                    links: vec![],
                    global_definition: self.global_definition.clone(),
                    lane_definitions: self.lane.lane_definitions.clone(),
                    strategy: GetStrategy::Network,
                },
            )
            .await?;
        Ok(())
    }

    async fn accept(&self, commitment: &ActionHashB64) -> Result<()> {
        let _: IgnoredAny = self
            .agent
            .call(
                "create_accept",
                AcceptInput {
                    commitment: commitment.clone(),
                    note: None,
                },
            )
            .await?;
        Ok(())
    }

    async fn reject(&self, commitment: &ActionHashB64, note: String) -> Result<()> {
        let _: IgnoredAny = self
            .agent
            .call(
                "create_reject_proposal",
                RejectInput {
                    proposal: commitment.clone(),
                    note: Some(note),
                },
            )
            .await?;
        Ok(())
    }

    fn adjustment(&self) -> &ActionHash {
        &self.lane.adjustment
    }
}

fn reserving(commitment: &ActionHashB64) -> Value {
    json!({ "call_method": "reserve", "commitment": commitment.to_string() })
}

/// The commitments that runs of the adjustment on this agent's chain cite. A
/// run is dated after the commitment it cites, so reading back to `since`
/// finds them all.
async fn reserved_since(calls: &impl Calls, since: Timestamp) -> Result<BTreeSet<ActionHashB64>> {
    let mut reserved = BTreeSet::new();
    let mut high_boundary = None;
    loop {
        let page = calls.history(high_boundary).await?;
        reserved.extend(cited_by_runs_of(calls.adjustment(), &page.items));
        if page.end_of_chain || page.items.iter().any(|item| item.timestamp < since) {
            return Ok(reserved);
        }
        high_boundary = Some(page.low_boundary);
    }
}

/// A run for the global lane cites no lane definition: the global definition
/// enforces its own lane's adjustment.
#[derive(Debug, PartialEq)]
struct ReservedLane {
    adjustment: ActionHash,
    lane_definitions: Vec<ActionHash>,
}

fn reserved_lane(
    me: &AgentPubKeyB64,
    global: &LaneDefinition,
    lanes: &[(ActionHash, LaneDefinition)],
) -> Result<ReservedLane, String> {
    let reserving = |lane: &LaneDefinition| {
        lane.special_agents
            .reserver
            .as_ref()
            .is_some_and(|reserver| reserver.pub_key == *me)
    };
    let mut named: Vec<(&LaneDefinition, Vec<ActionHash>)> = lanes
        .iter()
        .filter(|(_, lane)| reserving(lane))
        .map(|(hash, lane)| (lane, vec![hash.clone()]))
        .collect();
    if reserving(global) {
        named.push((global, vec![]));
    }
    match named.as_slice() {
        [] => Err("no lane in force names this agent its reserver".to_string()),
        [(lane, lane_definitions)] => match &lane.rave_agreements.credit_limit_adjustment {
            Some(adjustment) => Ok(ReservedLane {
                adjustment: adjustment.clone().into(),
                lane_definitions: lane_definitions.clone(),
            }),
            None => Err(
                "the lane naming this agent its reserver names no credit limit adjustment"
                    .to_string(),
            ),
        },
        many => Err(format!(
            "{} lanes in force name this agent their reserver",
            many.len()
        )),
    }
}

fn fixed<'a>(agreement: &'a SmartAgreementExt, name: &str) -> Result<&'a Value> {
    let rule = agreement
        .input_rules
        .0
        .iter()
        .find(|rule| rule.name == name)
        .with_context(|| format!("it names no {name}"))?;
    match &rule.instruction {
        Instruction::Fixed(value) => Ok(value),
        other => bail!("its {name} is not Fixed: {other:?}"),
    }
}

fn reserve_units(agreement: &SmartAgreementExt) -> Result<ReserveUnits> {
    serde_json::from_value(fixed(agreement, "reserve_units")?.clone())
        .context("its reserve_units do not read")
}

/// Refused where the agreement refuses it, through the function the agreement
/// reads it with.
fn reserve_window(agreement: &SmartAgreementExt) -> Result<Duration> {
    let value = fixed(agreement, "reserve_window_seconds")?;
    let seconds = value
        .as_str()
        .with_context(|| format!("its reserve_window_seconds is not a string: {value}"))?;
    seconds_before(Timestamp::now().to_string(), seconds.to_string())
        .map_err(|refused| anyhow!("its reserve_window_seconds do not read: {refused}"))?;
    Ok(Duration::from_secs(seconds.parse()?))
}

fn oldest_first(mut commitments: Vec<Pending>) -> Vec<Pending> {
    commitments.sort_by(|a, b| {
        a.committed_at
            .cmp(&b.committed_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    commitments
}

fn cited_by_runs_of(adjustment: &ActionHash, items: &[Transaction]) -> Vec<ActionHashB64> {
    items
        .iter()
        .filter_map(|item| match &item.details {
            TransactionDetails::RAVE {
                smart_agreement,
                required_inputs,
                ..
            } if ActionHash::from(smart_agreement.clone()) == *adjustment => required_inputs
                .recorded_action_hash("commitment")
                .map(Into::into),
            _ => None,
        })
        .collect()
}

#[derive(Debug, PartialEq)]
enum Step {
    Reject(String),
    Wait,
    Hold,
    Accept,
    ReserveThenAccept,
}

struct Window {
    length: Duration,
    start: Timestamp,
    rejects_from: Timestamp,
}

impl Window {
    fn at(now: Timestamp, length: Duration) -> Result<Self> {
        let start = (now - length)
            .with_context(|| format!("No time is {} seconds before now", length.as_secs()))?;
        let rejects_from = (start - GRACE)
            .with_context(|| format!("No time is {} seconds before {start}", GRACE.as_secs()))?;
        Ok(Self {
            length,
            start,
            rejects_from,
        })
    }

    fn spoken(&self) -> String {
        let seconds = self.length.as_secs();
        let (count, unit) = if seconds > 0 && seconds.is_multiple_of(3600) {
            (seconds / 3600, "hour")
        } else {
            (seconds, "second")
        };
        let plural = if count == 1 { "" } else { "s" };
        format!("{count} {unit}{plural}")
    }
}

fn step(
    commitment: &Pending,
    units: &ReserveUnits,
    reserved: &BTreeSet<ActionHashB64>,
    now: Timestamp,
    window: &Window,
) -> Step {
    if !units.accepts(&commitment.amount) {
        return Step::Reject(format!(
            "The HOT reserver takes only a commitment paying an amount of unit {} for the same amount of unit {}",
            units.debit_unit_index, units.credit_unit_index
        ));
    }
    // Rejecting a reserved commitment would leave the credit its run raised.
    if reserved.contains(&commitment.id) {
        return Step::Accept;
    }
    // The agreement refuses a commitment not dated before its run.
    if commitment.committed_at >= now {
        return Step::Wait;
    }
    if commitment.committed_at <= window.rejects_from {
        return Step::Reject(format!(
            "The HOT reserver takes only a commitment dated within the last {}",
            window.spoken()
        ));
    }
    if commitment.committed_at <= window.start {
        return Step::Hold;
    }
    Step::ReserveThenAccept
}

/// A failure leaves the commitment to the next pass's checks rather than
/// rejecting it: a reserve can fail on a commitment not yet gossiped, and a run
/// that landed before a failed accept shows in the next pass's chain read.
async fn work_through(
    calls: &impl Calls,
    units: &ReserveUnits,
    window: Duration,
    commitments: &[Pending],
    now: Timestamp,
) -> Result<()> {
    let window = Window::at(now, window)?;
    let reserved = match commitments
        .iter()
        .find(|commitment| units.accepts(&commitment.amount) && commitment.committed_at < now)
    {
        Some(oldest) => reserved_since(calls, oldest.committed_at).await?,
        None => BTreeSet::new(),
    };
    for commitment in commitments {
        let id = &commitment.id;
        let done = match step(commitment, units, &reserved, now, &window) {
            Step::Reject(note) => calls.reject(id, note).await.map(|()| "rejected"),
            Step::Wait => {
                println!("Commitment {id} is dated at or after now; it waits for a later pass");
                continue;
            }
            Step::Hold => {
                println!("Commitment {id} is past the window; it is rejected once its grace ends");
                continue;
            }
            Step::Accept => calls.accept(id).await.map(|()| "accepted"),
            Step::ReserveThenAccept => match calls.reserve(id).await {
                Ok(()) => calls.accept(id).await.map(|()| "reserved and accepted"),
                Err(e) => Err(e.context("reserving")),
            },
        };
        match done {
            Ok(done) => println!("Commitment {id} {done}"),
            Err(e) => eprintln!("Commitment {id} left for the next pass: {e:#}"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use holochain_types::prelude::{
        Action, ActionData, ActionHeader, AppEntryDef, CreateData, Entry, EntryHash, EntryType,
        EntryVisibility, ExternIO, RecordEntry, Signature, SignedActionHashed,
    };
    use rave_engine::types::entries::{
        AddressBook, CommonRAVEAgreements, CommonSpecialAgents, DataFetchInstruction, InputRules,
        LaneBasicPropertiesExt, LaneDefinitionExt, UnitIssuerMap,
    };
    use rave_engine::types::{
        AgreementRequiredAction, ExecutorRules, Ledger, Payload, PermissionSpace, RAVEInput,
        RAVEInputHandler, RAVEInputStdPayload, RAVEInputStdPayloadInner, RAVEOutput,
        TransactionType, UnitIndexMap, UnitMap,
    };
    use serde::de::DeserializeOwned;
    use serde::Serialize;
    use std::cell::RefCell;
    use std::collections::HashMap;

    fn agent(seed: u8) -> AgentPubKeyB64 {
        AgentPubKey::from_raw_32(vec![seed; 32]).into()
    }

    fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_32(vec![seed; 32])
    }

    fn at(micros: i64) -> Timestamp {
        Timestamp::from_micros(micros)
    }

    fn lane(reserver: Option<u8>, adjustment: Option<u8>) -> LaneDefinition {
        LaneDefinition {
            effective_start_date: at(0),
            expiration_date: at(i64::MAX),
            special_agents: CommonSpecialAgents {
                bridging_agent: AddressBook {
                    pub_key: agent(1),
                    address_book_data: serde_json::Value::Null,
                },
                reserver: reserver.map(|seed| AddressBook {
                    pub_key: agent(seed),
                    address_book_data: serde_json::Value::Null,
                }),
                ops_accounts: vec![],
                service_infrastructure_account: None,
                unit_issuers: UnitIssuerMap::new(),
            },
            rave_agreements: CommonRAVEAgreements {
                credit_limit_adjustment: adjustment.map(|seed| hash(seed).into()),
                bridging_agreement: None,
                proof_of_service: hash(90).into(),
            },
            additional_special_agents: vec![],
            additional_rave_agreements: vec![],
            service_units: UnitIndexMap::new(),
        }
    }

    const ME: u8 = 7;

    #[test]
    fn a_run_for_the_global_lane_cites_no_lane_and_one_for_a_named_lane_cites_it() {
        assert_eq!(
            reserved_lane(
                &agent(ME),
                &lane(Some(ME), Some(40)),
                &[(hash(60), lane(Some(8), Some(41)))]
            ),
            Ok(ReservedLane {
                adjustment: hash(40),
                lane_definitions: vec![],
            })
        );
        assert_eq!(
            reserved_lane(
                &agent(ME),
                &lane(None, Some(40)),
                &[(hash(60), lane(Some(ME), Some(41)))]
            ),
            Ok(ReservedLane {
                adjustment: hash(41),
                lane_definitions: vec![hash(60)],
            })
        );
    }

    #[test]
    fn with_no_lane_or_more_than_one_naming_the_agent_there_is_nothing_to_reserve() {
        let none = reserved_lane(
            &agent(ME),
            &lane(Some(8), Some(40)),
            &[(hash(60), lane(None, Some(41)))],
        );
        assert!(none.unwrap_err().contains("no lane"));
        let two = reserved_lane(
            &agent(ME),
            &lane(Some(ME), Some(40)),
            &[(hash(60), lane(Some(ME), Some(41)))],
        );
        assert!(two.unwrap_err().contains("2 lanes"));
        let unadjusted = reserved_lane(&agent(ME), &lane(Some(ME), None), &[]);
        assert!(unadjusted
            .unwrap_err()
            .contains("no credit limit adjustment"));
    }

    fn agreement_fixing(rules: Vec<(&str, Instruction)>) -> SmartAgreementExt {
        SmartAgreementExt {
            id: hash(40).into(),
            author: agent(1),
            fulfilled: false,
            title: "Global: credit limit adjustment".to_string(),
            version: semver::Version::new(0, 0, 0),
            code_template_id: hash(41).into(),
            input_rules: InputRules(
                rules
                    .into_iter()
                    .map(|(name, instruction)| DataFetchInstruction {
                        name: name.to_string(),
                        instruction,
                    })
                    .collect(),
            ),
            roles: vec![],
            executor_rules: ExecutorRules::Any,
            published_at: at(0),
            tags: vec![],
            permissions: PermissionSpace::Global(None),
        }
    }

    fn hot_for_hf() -> ReserveUnits {
        ReserveUnits {
            debit_unit_index: "1".to_string(),
            credit_unit_index: "0".to_string(),
        }
    }

    #[test]
    fn the_units_and_the_window_are_the_adjustments_fixed_inputs() {
        let fixing = |units| agreement_fixing(vec![("reserve_units", Instruction::Fixed(units))]);
        assert_eq!(
            reserve_units(&fixing(
                json!({ "debit_unit_index": "1", "credit_unit_index": "0" })
            ))
            .unwrap(),
            hot_for_hf()
        );
        for (agreement, refusal) in [
            (fixing(json!("1")), "do not read"),
            (
                agreement_fixing(vec![("reserve_units", Instruction::ExecutorProvided)]),
                "not Fixed",
            ),
            (agreement_fixing(vec![]), "names no reserve_units"),
        ] {
            let refused = format!("{:#}", reserve_units(&agreement).unwrap_err());
            assert!(refused.contains(refusal), "{refused}");
        }

        let windowed = |seconds| {
            agreement_fixing(vec![(
                "reserve_window_seconds",
                Instruction::Fixed(seconds),
            )])
        };
        assert_eq!(
            reserve_window(&windowed(json!("10800"))).unwrap(),
            Duration::from_secs(10800)
        );
        for (agreement, refusal) in [
            (windowed(json!(10800)), "is not a string: 10800"),
            (windowed(json!("3h")), "Not a whole number of seconds"),
            (windowed(json!("-1")), "Not a whole number of seconds"),
            (windowed(json!("70000000000")), "is not a time"),
            (
                agreement_fixing(vec![(
                    "reserve_window_seconds",
                    Instruction::ExecutorProvided,
                )]),
                "not Fixed",
            ),
            (agreement_fixing(vec![]), "names no reserve_window_seconds"),
        ] {
            let refused = format!("{:#}", reserve_window(&agreement).unwrap_err());
            assert!(refused.contains(refusal), "{refused}");
        }
    }

    #[test]
    fn a_reserve_run_names_its_method_and_commitment_as_the_adjustment_takes_them() {
        use crate::library::{load_template, Library};
        use rave_engine::prelude::json_schema_validator::validate_rave_inputs;

        let template =
            load_template(&Library::Embedded, "__system_credit_limit_adjustment").unwrap();
        let executor_inputs = reserving(&hash(1).into());
        let mut inputs = serde_json::Map::new();
        for rule in &template.agreement.input_rules.0 {
            let data = match &rule.instruction {
                Instruction::Fixed(value) => value.clone(),
                Instruction::ExecutorProvided => match executor_inputs.get(&rule.name) {
                    Some(value) => value.clone(),
                    None => continue,
                },
                _ => continue,
            };
            inputs.insert(rule.name.clone(), json!({ "data": data }));
        }
        let provided: Vec<&String> = executor_inputs.as_object().unwrap().keys().collect();
        assert!(
            provided.iter().all(|name| inputs.contains_key(*name)),
            "{provided:?}"
        );
        assert_eq!(
            validate_rave_inputs(
                &template.code_template.runtime_input_signature,
                &json!({ "consumed_inputs": { "proof_of_deposit": [] }, "inputs": inputs }),
            ),
            Ok(())
        );
    }

    /// A history item that is no run: this agent's own commitment at `micros`.
    fn committed(micros: i64) -> Transaction {
        Transaction {
            details: TransactionDetails::Commitment {
                proposal_hash: None,
                payload: Payload::None,
                ledger: Ledger::empty(),
                global_definition: hash(42).into(),
                lane_definitions: vec![],
            },
            ..run_of(hash(40), None, micros)
        }
    }

    fn commitment(seed: u8, micros: i64, amount: Vec<(u32, &str)>) -> Pending {
        Pending {
            id: hash(seed).into(),
            amount: UnitMap::from(amount),
            committed_at: at(micros),
        }
    }

    fn swap(seed: u8, micros: i64) -> Pending {
        commitment(seed, micros, vec![(1, "-5"), (0, "5")])
    }

    fn run_of(agreement: ActionHash, cited: Option<ActionHashB64>, micros: i64) -> Transaction {
        let mut inputs = RAVEInputHandler::new();
        if let Some(cited) = cited {
            inputs.insert(
                "commitment".to_string(),
                RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
                    data: Box::new(json!(cited.to_string())),
                    link_hash: None,
                }),
            );
        }
        Transaction {
            id: hash(99).into(),
            tx_type: TransactionType::RAVE,
            amount: UnitMap::new(),
            fee: UnitMap::new(),
            counterparty: vec![],
            history: vec![],
            timestamp: at(micros),
            creator: agent(ME),
            details: TransactionDetails::RAVE {
                total_amount: UnitMap::new(),
                spenders: vec![],
                receivers: vec![],
                code_template: hash(41).into(),
                smart_agreement: agreement.into(),
                smart_agreement_title: String::new(),
                required_inputs: RAVEInput::new(RAVEInputHandler::new(), inputs),
                output: RAVEOutput::default(),
                global_definition: hash(42).into(),
                lane_definitions: vec![],
                executed_timestamp: at(micros),
                required_action: AgreementRequiredAction::None,
            },
        }
    }

    #[test]
    fn only_runs_of_the_adjustment_name_a_commitment_reserved() {
        let reserved = cited_by_runs_of(
            &hash(40),
            &[
                run_of(hash(40), Some(hash(1).into()), 50),
                run_of(hash(41), Some(hash(2).into()), 50),
                run_of(hash(40), None, 50),
                committed(50),
            ],
        );
        assert_eq!(reserved, vec![ActionHashB64::from(hash(1))]);
    }

    fn page(items: Vec<Transaction>, low_boundary: u32, end_of_chain: bool) -> History {
        History {
            items,
            low_boundary,
            end_of_chain,
        }
    }

    /// One page of chain, its runs of the adjustment citing `reserved`.
    fn chain(reserved: &[u8]) -> Vec<History> {
        let runs = reserved
            .iter()
            .map(|seed| run_of(hash(40), Some(hash(*seed).into()), 50))
            .collect();
        vec![page(runs, 0, true)]
    }

    struct Recorded {
        adjustment: ActionHash,
        calls: RefCell<Vec<String>>,
        failing: Vec<&'static str>,
        pages: Vec<History>,
        asked: RefCell<Vec<Option<u32>>>,
    }

    impl Recorded {
        fn on(pages: Vec<History>) -> Self {
            Self {
                adjustment: hash(40),
                calls: RefCell::default(),
                failing: vec![],
                pages,
                asked: RefCell::default(),
            }
        }

        fn failing(mut self, calls: &[&'static str]) -> Self {
            self.failing = calls.to_vec();
            self
        }

        fn made(&self, call: &'static str, commitment: &ActionHashB64) -> Result<()> {
            self.calls.borrow_mut().push(format!("{call} {commitment}"));
            if self.failing.contains(&call) {
                anyhow::bail!("{call} failed");
            }
            Ok(())
        }
    }

    impl Calls for Recorded {
        async fn history(&self, high_boundary: Option<u32>) -> Result<History> {
            if self.failing.contains(&"history") {
                anyhow::bail!("history failed");
            }
            let mut asked = self.asked.borrow_mut();
            asked.push(high_boundary);
            let served = &self.pages[asked.len() - 1];
            Ok(page(
                served.items.clone(),
                served.low_boundary,
                served.end_of_chain,
            ))
        }
        async fn reserve(&self, commitment: &ActionHashB64) -> Result<()> {
            self.made("reserve", commitment)
        }
        async fn accept(&self, commitment: &ActionHashB64) -> Result<()> {
            self.made("accept", commitment)
        }
        async fn reject(&self, commitment: &ActionHashB64, _note: String) -> Result<()> {
            self.made("reject", commitment)
        }
        fn adjustment(&self) -> &ActionHash {
            &self.adjustment
        }
    }

    fn called(commitment: u8, calls: &[&str]) -> Vec<String> {
        let id = ActionHashB64::from(hash(commitment));
        calls.iter().map(|call| format!("{call} {id}")).collect()
    }

    const THREE_HOURS: Duration = Duration::from_secs(10800);

    async fn worked(calls: &Recorded, commitments: Vec<Pending>) -> Vec<String> {
        worked_within(THREE_HOURS, calls, commitments).await
    }

    async fn worked_within(
        window: Duration,
        calls: &Recorded,
        commitments: Vec<Pending>,
    ) -> Vec<String> {
        work_through(
            calls,
            &hot_for_hf(),
            window,
            &oldest_first(commitments),
            at(100),
        )
        .await
        .expect("the chain reads");
        calls.calls.take()
    }

    #[tokio::test]
    async fn a_new_swap_is_reserved_then_accepted() {
        assert_eq!(
            worked(&Recorded::on(chain(&[])), vec![swap(1, 10)]).await,
            called(1, &["reserve", "accept"])
        );
    }

    #[tokio::test]
    async fn a_swap_its_chain_shows_reserved_is_only_accepted() {
        assert_eq!(
            worked(&Recorded::on(chain(&[1])), vec![swap(1, 10)]).await,
            called(1, &["accept"])
        );
    }

    #[tokio::test]
    async fn the_chain_is_read_page_by_page_down_to_the_oldest_swap_and_no_further() {
        let calls = Recorded::on(vec![
            page(vec![run_of(hash(40), Some(hash(9).into()), 90)], 40, false),
            page(
                vec![run_of(hash(40), Some(hash(1).into()), 50), committed(5)],
                20,
                false,
            ),
            page(vec![run_of(hash(40), Some(hash(2).into()), 50)], 0, true),
        ]);
        assert_eq!(
            worked(&calls, vec![swap(1, 10), swap(2, 20)]).await,
            [called(1, &["accept"]), called(2, &["reserve", "accept"])].concat()
        );
        assert_eq!(calls.asked.take(), vec![None, Some(40)]);
    }

    #[tokio::test]
    async fn a_swap_dated_at_or_after_its_clock_waits_and_reads_no_chain() {
        let calls = Recorded::on(vec![]);
        assert!(worked(&calls, vec![swap(1, 100), swap(2, 150)])
            .await
            .is_empty());
        assert!(calls.asked.take().is_empty());
    }

    #[tokio::test]
    async fn a_swap_past_the_window_and_its_grace_is_rejected_unless_its_chain_shows_it_reserved() {
        let window = Duration::from_micros(60);
        let past_grace = 40 - GRACE.as_micros() as i64;
        let calls = Recorded::on(chain(&[2]));
        assert_eq!(
            worked_within(
                window,
                &calls,
                vec![
                    swap(1, past_grace),
                    swap(2, past_grace - 100),
                    swap(4, past_grace + 1),
                    swap(5, 40),
                    swap(3, 41)
                ]
            )
            .await,
            [
                called(2, &["accept"]),
                called(1, &["reject"]),
                called(3, &["reserve", "accept"])
            ]
            .concat()
        );
        assert_eq!(calls.asked.take(), vec![None]);

        let unread = Recorded::on(vec![]).failing(&["history"]);
        let past_it = oldest_first(vec![swap(1, past_grace), swap(2, past_grace - 100)]);
        assert!(
            work_through(&unread, &hot_for_hf(), window, &past_it, at(100))
                .await
                .is_err()
        );
        assert!(unread.calls.take().is_empty());
    }

    #[tokio::test]
    async fn the_chain_is_read_down_to_the_oldest_swap_past_the_window() {
        let calls = Recorded::on(vec![
            page(vec![run_of(hash(40), Some(hash(9).into()), 90)], 40, false),
            page(vec![committed(20)], 20, false),
            page(vec![run_of(hash(40), Some(hash(1).into()), 10)], 0, true),
        ]);
        assert_eq!(
            worked_within(Duration::from_micros(50), &calls, vec![swap(1, 5)]).await,
            called(1, &["accept"])
        );
        assert_eq!(calls.asked.take(), vec![None, Some(40), Some(20)]);
    }

    #[tokio::test]
    async fn a_commitment_that_is_not_the_reserve_swap_is_rejected_and_nothing_else() {
        let calls = Recorded::on(vec![]);
        assert_eq!(
            worked(&calls, vec![commitment(1, 10, vec![(1, "-5"), (0, "6")])]).await,
            called(1, &["reject"])
        );
        assert!(calls.asked.take().is_empty());
    }

    #[tokio::test]
    async fn every_failed_call_leaves_its_commitment_and_the_pass_goes_on() {
        let reserve_failing = Recorded::on(chain(&[])).failing(&["reserve"]);
        assert_eq!(
            worked(&reserve_failing, vec![swap(1, 10), swap(2, 20)]).await,
            [called(1, &["reserve"]), called(2, &["reserve"])].concat()
        );
        let accept_failing = Recorded::on(chain(&[2])).failing(&["accept"]);
        assert_eq!(
            worked(&accept_failing, vec![swap(1, 10), swap(2, 20)]).await,
            [called(1, &["reserve", "accept"]), called(2, &["accept"])].concat()
        );
        let reject_failing = Recorded::on(chain(&[])).failing(&["reject"]);
        assert_eq!(
            worked(
                &reject_failing,
                vec![commitment(1, 10, vec![(1, "5"), (0, "5")]), swap(2, 20)]
            )
            .await,
            [called(1, &["reject"]), called(2, &["reserve", "accept"])].concat()
        );
    }

    #[tokio::test]
    async fn commitments_are_answered_oldest_first() {
        assert_eq!(
            worked(&Recorded::on(chain(&[2])), vec![swap(2, 20), swap(1, 10)]).await,
            [called(1, &["reserve", "accept"]), called(2, &["accept"])].concat()
        );
    }

    struct Served {
        me: AgentPubKey,
        global: GlobalDefinitionExt,
        lanes: Vec<LaneExt>,
        in_force: Vec<ActionHash>,
        records: HashMap<ActionHash, Record>,
        agreement: SmartAgreementExt,
        commitments: Vec<Transaction>,
        runs: RefCell<Vec<RAVEExecuteInputs>>,
        answered: RefCell<Vec<(&'static str, ActionHashB64)>>,
    }

    impl Transactor for Served {
        async fn call<I, O>(&self, fn_name: &str, input: I) -> Result<O>
        where
            I: Serialize + Debug,
            O: DeserializeOwned,
        {
            let input = ExternIO::encode(input)?;
            let output = match fn_name {
                "whoami" => ExternIO::encode(&self.me),
                "get_current_global_definition" => ExternIO::encode(&self.global),
                "get_all_lane" => ExternIO::encode(&self.lanes),
                "get_lane_definitions_in_force" => {
                    let asked: Vec<ActionHash> = input.decode()?;
                    let in_force: Vec<ActionHash> = asked
                        .into_iter()
                        .filter(|hash| self.in_force.contains(hash))
                        .collect();
                    ExternIO::encode(in_force)
                }
                "hdk_must_get_valid_record" => {
                    let hash: ActionHash = input.decode()?;
                    ExternIO::encode(self.records.get(&hash).context("no such record")?)
                }
                "get_smart_agreement" => {
                    let id: ActionHash = input.decode()?;
                    anyhow::ensure!(id == self.agreement.id.clone().into(), "no agreement {id}");
                    ExternIO::encode(&self.agreement)
                }
                "get_actionable_transactions" => ExternIO::encode(Actionable {
                    proposal_actionable: vec![],
                    commitment_actionable: self.commitments.clone(),
                    accept_actionable: vec![],
                    reject_actionable: vec![],
                }),
                "get_history" => ExternIO::encode(page(vec![], 0, true)),
                "execute_rave" => {
                    self.runs.borrow_mut().push(input.decode()?);
                    ExternIO::encode(())
                }
                "create_accept" => {
                    let accept: AcceptInput = input.decode()?;
                    self.answered
                        .borrow_mut()
                        .push(("accept", accept.commitment));
                    ExternIO::encode(())
                }
                "create_reject_proposal" => {
                    let reject: RejectInput = input.decode()?;
                    self.answered.borrow_mut().push(("reject", reject.proposal));
                    ExternIO::encode(())
                }
                other => panic!("{other} is not served"),
            }?;
            Ok(rmp_serde::from_slice(&output.0)?)
        }
    }

    fn created(timestamp: Timestamp, entry: RecordEntry) -> Record {
        let action = Action {
            header: ActionHeader {
                author: agent(1).into(),
                timestamp,
                action_seq: 1,
                prev_action: Some(hash(98)),
            },
            data: ActionData::Create(CreateData {
                entry_type: EntryType::App(AppEntryDef {
                    entry_index: 0.into(),
                    zome_index: 0.into(),
                    visibility: EntryVisibility::Public,
                }),
                entry_hash: EntryHash::from_raw_32(vec![0; 32]),
            }),
        };
        Record::new(
            SignedActionHashed::new_unchecked(action, Signature([0; 64])),
            entry,
        )
    }

    fn listed(definition_hash: u8, definition: &LaneDefinition) -> LaneExt {
        LaneExt {
            basic_properties: LaneBasicPropertiesExt {
                id: hash(definition_hash + 1).into(),
                name: String::new(),
                abbreviation: String::new(),
                description: String::new(),
                url: String::new(),
                theme: String::new(),
                lane_editors: vec![],
            },
            definition: Some(LaneDefinitionExt::from(
                hash(definition_hash + 1),
                hash(definition_hash),
                definition.clone(),
            )),
        }
    }

    #[tokio::test]
    async fn a_pass_answers_on_the_lane_in_force_naming_it_what_its_records_date_before_now() {
        let named = lane(Some(ME), Some(41));
        let lapsed = lane(Some(ME), Some(43));
        let now = Timestamp::now().as_micros();
        let commitments = [
            swap(4, now - 1_500_000_000),
            commitment(3, 20, vec![(1, "5"), (0, "5")]),
            swap(1, now - 60_000_000),
            swap(2, now + 60_000_000),
        ];
        let served = Served {
            me: agent(ME).into(),
            global: GlobalDefinitionExt {
                lane_def: lane(Some(8), Some(40)),
                ..crate::actions::extend_windows::tests::global(at(0), at(i64::MAX))
            },
            lanes: vec![listed(60, &named), listed(62, &lapsed)],
            in_force: vec![hash(60)],
            records: commitments
                .iter()
                .map(|commitment| {
                    let record = created(commitment.committed_at, RecordEntry::NA);
                    (commitment.id.clone().into(), record)
                })
                .chain([(60, &named), (62, &lapsed)].map(|(seed, definition)| {
                    let entry = Entry::try_from(definition).unwrap();
                    (hash(seed), created(at(0), RecordEntry::Present(entry)))
                }))
                .collect(),
            agreement: SmartAgreementExt {
                id: hash(41).into(),
                ..agreement_fixing(vec![
                    (
                        "reserve_units",
                        Instruction::Fixed(serde_json::to_value(hot_for_hf()).unwrap()),
                    ),
                    ("reserve_window_seconds", Instruction::Fixed(json!("600"))),
                ])
            },
            commitments: commitments
                .iter()
                .map(|commitment| Transaction {
                    id: commitment.id.clone(),
                    amount: commitment.amount.clone(),
                    ..committed(0)
                })
                .collect(),
            runs: RefCell::default(),
            answered: RefCell::default(),
        };

        run_once(&served).await.expect("the pass runs");

        let reserved: Vec<_> = served
            .runs
            .take()
            .into_iter()
            .map(|run| {
                (
                    run.executor_inputs,
                    run.ea_id,
                    run.lane_definitions,
                    run.global_definition,
                )
            })
            .collect();
        assert_eq!(
            reserved,
            vec![(
                reserving(&hash(1).into()),
                hash(41),
                vec![hash(60)],
                served.global.id.clone().into()
            )]
        );
        assert_eq!(
            served.answered.take(),
            vec![
                ("reject", hash(3).into()),
                ("reject", hash(4).into()),
                ("accept", hash(1).into())
            ]
        );
    }
}
