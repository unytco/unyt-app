mod author_chain;

use super::voucher_payer::tick::{commit_error, CommitError};
use super::Transactor;
use crate::CommonOpts;
use anyhow::{anyhow, Context, Result};
use ham::{
    connect_with_backoff, install_shutdown_handler, is_connection_error, BackoffConfig, Ham,
    HamConfig,
};
use holochain_types::dna::{ActionHash, ActionHashB64, AgentPubKey, AgentPubKeyB64};
use holochain_types::prelude::{GetStrategy, Link, Record, Timestamp};
use rave_engine::prelude::rhai_functions::prelude::seconds_before;
use rave_engine::reserve::{allowance, fixed_value, ApprovedList, Counted, ReserveUnits};
use rave_engine::types::entries::{
    DataBlobExt, GlobalDefinitionExt, LaneDefinition, LaneExt, RAVEExecuteInputs,
    SmartAgreementExt, EXECUTED_TIMESTAMP_TOLERANCE,
};
use rave_engine::types::{
    AcceptInput, Actionable, History, Ledger, Pagination, RejectHash, RejectInput, Transaction,
    TransactionDetails, UnitMap, ZomeFnInput,
};
use serde::de::IgnoredAny;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Debug;
use std::time::Duration;
use tracing::warn;
use zfuel::fuel::ZFuel;

const HISTORY_PAGE: u32 = 50;

/// A reserve from an earlier pass can land up to `EXECUTED_TIMESTAMP_TOLERANCE`
/// after its run's time, and a reject that read the chain before it would leave
/// its credit.
const GRACE: Duration = Duration::from_secs(600);
const _: () = assert!(GRACE.as_nanos() > EXECUTED_TIMESTAMP_TOLERANCE.as_nanos());

pub async fn reserver(
    value: CommonOpts,
    run_interval_sec: Option<u64>,
    hot_exit_list: Option<ActionHashB64>,
) -> Result<()> {
    let mut hot_exit = hot_exit_list.map(HotExitList::named);
    match run_interval_sec {
        None => {
            let agent = Ham::connect(value.ham_config()?).await?;
            run_once(&agent, &mut hot_exit, &mut None).await
        }
        Some(interval) => run_daemon(value, Duration::from_secs(interval), &mut hot_exit).await,
    }
}

/// Swap outs this agent accepted, or may have accepted, that no run names yet,
/// each with the time a pass reads its chain back to for it. The first pass
/// after a start or a reconnect finds them on the whole chain, and later passes
/// keep them here.
type Unlowered = BTreeMap<ActionHashB64, Timestamp>;

const NOT_NOW: &str = "The HOT Reserve could not take this swap now.";

struct HotExitList {
    version: ActionHash,
    list: Option<ApprovedList>,
}

impl HotExitList {
    fn named(version: ActionHashB64) -> Self {
        Self {
            version: version.into(),
            list: None,
        }
    }

    async fn read(&mut self, agent: &impl Transactor) -> Result<&ApprovedList> {
        let list = match self.list.take() {
            Some(list) => list,
            None => {
                let blob: DataBlobExt = agent.call("get_data_blob", self.version.clone()).await?;
                ApprovedList::read(&blob.data)?
            }
        };
        Ok(self.list.insert(list))
    }
}

async fn run_daemon(
    value: CommonOpts,
    interval: Duration,
    hot_exit: &mut Option<HotExitList>,
) -> Result<()> {
    let mut shutdown = install_shutdown_handler();
    let backoff = BackoffConfig::default();
    let ham_cfg = value.ham_config()?;

    let connect =
        || -> std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<Ham>> + Send>> {
            let cfg: HamConfig = ham_cfg.clone();
            Box::pin(async move { Ham::connect(cfg).await })
        };

    let mut unlowered = None;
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
            Ok(()) => run_once(&agent, hot_exit, &mut unlowered).await,
            Err(e) => Err(e),
        };
        if let Err(e) = pass {
            if is_connection_error(&e) {
                warn!(event = "ham.disconnected", error = %e);
                match connect_with_backoff(connect, &backoff, &mut shutdown).await {
                    Some(reconnected) => {
                        agent = reconnected;
                        unlowered = None;
                    }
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

async fn run_once(
    agent: &impl Transactor,
    hot_exit: &mut Option<HotExitList>,
    unlowered: &mut Option<Unlowered>,
) -> Result<()> {
    let me: AgentPubKey = agent.call("whoami", ()).await?;
    let global: GlobalDefinitionExt = agent.call("get_current_global_definition", ()).await?;
    let lanes = lanes_in_force(agent).await?;
    let lane = reserved_lane(&me.clone().into(), &global.lane_def, &lanes)
        .map_err(|why| anyhow!("Nothing to reserve: {why}"))?;
    let agreement: SmartAgreementExt = agent
        .call("get_smart_agreement", lane.adjustment.clone())
        .await?;
    let nothing = || format!("Nothing to reserve under the adjustment {}", agreement.id);
    let units = ReserveUnits::fixed_in(&agreement)
        .map_err(anyhow::Error::msg)
        .with_context(nothing)?;
    let window = reserve_window(&agreement).with_context(nothing)?;

    let actionable = actionable(agent).await?;
    let waiting: BTreeSet<ActionHashB64> = actionable
        .commitment_actionable
        .iter()
        .map(|commitment| commitment.id.clone())
        .collect();
    let pending = pending(agent, actionable.commitment_actionable).await;
    let swap_outs = match hot_exit {
        None => SwapOuts::Off,
        Some(named) => match named.read(agent).await {
            Ok(list) => match agent.call::<_, Ledger>("get_ledger", ()).await {
                Ok(ledger) => SwapOuts::Listed {
                    list,
                    hot: ledger.balance.get_safe(&units.debit_unit_index),
                },
                Err(e) => {
                    eprintln!("Swap outs wait: the reserver's HOT does not read: {e:#}");
                    SwapOuts::Waiting
                }
            },
            Err(e) => {
                eprintln!(
                    "Swap outs wait: the HOT exit list {} does not read: {e:#}",
                    named.version
                );
                SwapOuts::Waiting
            }
        },
    };
    let conductor = Conductor {
        agent,
        reserver: me,
        global_definition: global.id.into(),
        lane,
    };
    work_through(
        &conductor,
        &units,
        &Window::at(Timestamp::now(), window)?,
        &swap_outs,
        unlowered,
        &waiting,
        &oldest_first(pending),
    )
    .await
}

/// How a pass answers a swap out.
enum SwapOuts<'a> {
    /// Rejected, as any commitment that is not a swap in.
    Off,
    /// Not at all: the list or the reserver's HOT does not read.
    Waiting,
    /// `hot` is what this agent held as the pass began: an accept in the pass
    /// does not lower it.
    Listed { list: &'a ApprovedList, hot: ZFuel },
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

async fn actionable(agent: &impl Transactor) -> Result<Actionable> {
    agent
        .call(
            "get_actionable_transactions",
            ZomeFnInput::<Vec<Link>>::new(vec![], Some(false)),
        )
        .await
}

trait Calls {
    async fn history(&self, high_boundary: Option<u32>) -> Result<History>;
    async fn author_chain(&self, commitment: &ActionHashB64)
        -> Result<(AgentPubKey, Vec<Counted>)>;
    async fn reserve(&self, commitment: &ActionHashB64) -> Result<()>;
    async fn accept(&self, commitment: &ActionHashB64) -> Result<()>;
    async fn waits(&self, commitment: &ActionHashB64) -> Result<bool>;
    async fn reject(&self, commitment: &ActionHashB64, note: String) -> Result<()>;
    fn reserver(&self) -> &AgentPubKey;
}

struct Conductor<'a, T> {
    agent: &'a T,
    reserver: AgentPubKey,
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

    async fn author_chain(
        &self,
        commitment: &ActionHashB64,
    ) -> Result<(AgentPubKey, Vec<Counted>)> {
        author_chain::counted_below(self.agent, &commitment.clone().into()).await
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

    async fn waits(&self, commitment: &ActionHashB64) -> Result<bool> {
        Ok(actionable(self.agent)
            .await?
            .commitment_actionable
            .iter()
            .any(|waiting| &waiting.id == commitment))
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

    fn reserver(&self) -> &AgentPubKey {
        &self.reserver
    }
}

fn reserving(commitment: &ActionHashB64) -> Value {
    json!({ "call_method": "reserve", "commitment": commitment.to_string() })
}

/// This agent's chain, read back past `since`, or to its start. A run is dated
/// after the commitment it cites, so reading back past a commitment finds every
/// run citing it.
async fn chain_back_to(calls: &impl Calls, since: Option<Timestamp>) -> Result<Vec<Transaction>> {
    let mut items = Vec::new();
    let mut high_boundary = None;
    loop {
        let page = calls.history(high_boundary).await?;
        let past = since.is_some_and(|since| page.items.iter().any(|item| item.timestamp < since));
        items.extend(page.items);
        if page.end_of_chain || past {
            return Ok(items);
        }
        high_boundary = Some(page.low_boundary);
    }
}

fn accepted_commitment(item: &Transaction) -> Option<&Transaction> {
    let TransactionDetails::Accept { .. } = item.details else {
        return None;
    };
    item.history
        .iter()
        .find(|answered| matches!(answered.details, TransactionDetails::Commitment { .. }))
}

fn accepted_swap_out(
    units: &ReserveUnits,
    item: &Transaction,
) -> Option<(ActionHashB64, Timestamp)> {
    accepted_commitment(item)
        .filter(|commitment| units.swaps_out(&commitment.amount).is_some())
        .map(|commitment| (commitment.id.clone(), commitment.timestamp))
}

fn answered_commitment(item: &Transaction) -> Option<ActionHashB64> {
    match &item.details {
        TransactionDetails::Reject {
            rejected_hash: RejectHash::Commitment(commitment),
            ..
        } => Some(commitment.clone().into()),
        _ => accepted_commitment(item).map(|commitment| commitment.id.clone()),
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

/// Refused where the agreement refuses it, through the function the agreement
/// reads it with.
fn reserve_window(agreement: &SmartAgreementExt) -> Result<Duration> {
    let value = fixed_value(agreement, "reserve_window_seconds").map_err(anyhow::Error::msg)?;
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
    commitments.dedup_by(|a, b| a.id == b.id);
    commitments
}

/// The commitments runs on this agent's chain cite. A run of an earlier
/// adjustment counts: the total a later one opens at already holds its change.
fn cited_by_runs(items: &[Transaction]) -> BTreeSet<ActionHashB64> {
    items
        .iter()
        .filter_map(|item| match &item.details {
            TransactionDetails::RAVE {
                required_inputs, ..
            } => required_inputs
                .recorded_action_hash("commitment")
                .map(Into::into),
            _ => None,
        })
        .collect()
}

enum Swap {
    In,
    Out(ZFuel),
}

impl Swap {
    fn of(units: &ReserveUnits, amount: &UnitMap) -> Option<Self> {
        if units.accepts(amount) {
            return Some(Self::In);
        }
        units.swaps_out(amount).map(Self::Out)
    }
}

#[derive(Debug, PartialEq)]
enum Step<'a> {
    Reject(String),
    Wait,
    Hold,
    Accept,
    ReserveThenAccept,
    ListUnread,
    SwapOut {
        paid: ZFuel,
        list: &'a ApprovedList,
        hot: ZFuel,
    },
}

struct Window {
    now: Timestamp,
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
            now,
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

fn step<'a>(
    commitment: &Pending,
    units: &ReserveUnits,
    swap_outs: &SwapOuts<'a>,
    reserved: &BTreeSet<ActionHashB64>,
    window: &Window,
) -> Step<'a> {
    // Rejecting a commitment a run names would leave that run's change to the
    // total in place.
    if reserved.contains(&commitment.id) {
        return Step::Accept;
    }
    let swap_out = match (Swap::of(units, &commitment.amount), swap_outs) {
        (Some(Swap::In), _) => None,
        (Some(Swap::Out(paid)), SwapOuts::Listed { list, hot }) => Some(Step::SwapOut {
            paid,
            list,
            hot: *hot,
        }),
        (Some(Swap::Out(_)), SwapOuts::Waiting) => return Step::ListUnread,
        _ => {
            let (debit, credit) = (&units.debit_unit_index, &units.credit_unit_index);
            let either_way = match swap_outs {
                SwapOuts::Off => String::new(),
                _ => format!(", or an amount of unit {credit} for the same amount of unit {debit}"),
            };
            return Step::Reject(format!(
                "The HOT reserver takes only a commitment paying an amount of unit {debit} for the same amount of unit {credit}{either_way}"
            ));
        }
    };
    // A run must be dated after the commitment it cites: `reserve` refuses a
    // swap in that is not, and a pass reads its chain back only past the
    // commitment.
    if commitment.committed_at >= window.now {
        return Step::Wait;
    }
    if let Some(swap_out) = swap_out {
        return swap_out;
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
    window: &Window,
    swap_outs: &SwapOuts<'_>,
    unlowered: &mut Option<Unlowered>,
    waiting: &BTreeSet<ActionHashB64>,
    commitments: &[Pending],
) -> Result<()> {
    let chain = read_chain(calls, unlowered.as_ref(), commitments, window.now).await?;
    let reserved = cited_by_runs(&chain);
    let answered: BTreeSet<ActionHashB64> = chain.iter().filter_map(answered_commitment).collect();
    let accepted: Unlowered = chain
        .iter()
        .filter_map(|item| accepted_swap_out(units, item))
        .collect();
    let unlowered = unlowered.get_or_insert_with(|| accepted.clone());
    unlowered.retain(|id, _| {
        !reserved.contains(id) && (accepted.contains_key(id) || waiting.contains(id))
    });
    lower(calls, unlowered, &accepted).await;
    // The DNA lets a sender list its commitment more than once, and an answer
    // removes one listing.
    for commitment in commitments
        .iter()
        .filter(|commitment| !answered.contains(&commitment.id))
    {
        let id = &commitment.id;
        let done = match step(commitment, units, swap_outs, &reserved, window) {
            Step::Reject(note) => calls
                .reject(id, note)
                .await
                .map(|()| "rejected".to_string()),
            Step::Wait => {
                println!("Commitment {id} is dated at or after now; it waits for a later pass");
                continue;
            }
            Step::Hold => {
                println!("Commitment {id} is past the window; it is rejected once its grace ends");
                continue;
            }
            Step::ListUnread => continue,
            Step::Accept => calls.accept(id).await.map(|()| "accepted".to_string()),
            Step::ReserveThenAccept => match calls.reserve(id).await {
                Ok(()) => calls
                    .accept(id)
                    .await
                    .map(|()| "reserved and accepted".to_string()),
                Err(e) => Err(e.context("reserving")),
            },
            Step::SwapOut { paid, list, hot } => {
                swap_out(calls, units, list, hot, commitment, paid, unlowered).await
            }
        };
        match done {
            Ok(done) => println!("Commitment {id} {done}"),
            Err(e) => eprintln!("Commitment {id} left for the next pass: {e:#}"),
        }
    }
    Ok(())
}

async fn read_chain(
    calls: &impl Calls,
    unlowered: Option<&Unlowered>,
    commitments: &[Pending],
    now: Timestamp,
) -> Result<Vec<Transaction>> {
    match unlowered {
        None => chain_back_to(calls, None).await,
        Some(unlowered) => {
            let oldest = commitments
                .iter()
                .map(|commitment| commitment.committed_at)
                .filter(|committed_at| *committed_at < now)
                .chain(unlowered.values().copied())
                .min();
            match oldest {
                Some(since) => chain_back_to(calls, Some(since)).await,
                None => Ok(Vec::new()),
            }
        }
    }
}

async fn lower(calls: &impl Calls, unlowered: &mut Unlowered, accepted: &Unlowered) {
    let mut oldest_first: Vec<(Timestamp, ActionHashB64)> = unlowered
        .iter()
        .filter(|(id, _)| accepted.contains_key(*id))
        .map(|(id, at)| (*at, id.clone()))
        .collect();
    oldest_first.sort();
    for (_, id) in oldest_first {
        match calls.reserve(&id).await {
            Ok(()) => {
                unlowered.remove(&id);
                println!("Commitment {id} reserved");
            }
            Err(e) => eprintln!("Commitment {id} left for the next pass: reserving: {e:#}"),
        }
    }
}

async fn swap_out(
    calls: &impl Calls,
    units: &ReserveUnits,
    list: &ApprovedList,
    hot: ZFuel,
    commitment: &Pending,
    paid: ZFuel,
    unlowered: &mut Unlowered,
) -> Result<String> {
    let id = &commitment.id;
    if paid > hot {
        let why = format!("it pays {paid} HF and the reserver holds {hot} HOT");
        return reject_swap_out(calls, commitment, NOT_NOW, why, unlowered).await;
    }
    let (author, chain) = calls
        .author_chain(id)
        .await
        .context("reading its author's chain")?;
    let allowed = allowance(units, &author, calls.reserver(), list, &chain)
        .map_err(|e| anyhow!("counting its author's allowance: {e:?}"))?;
    if paid > allowed.swappable {
        let why = format!(
            "it pays {paid} HF and its author can swap {} (collected {}, swapped {})",
            allowed.swappable, allowed.collected, allowed.swapped
        );
        let note = "This swap is more than the HF you can swap now.";
        return reject_swap_out(calls, commitment, note, why, unlowered).await;
    }
    if let Err(e) = calls.accept(id).await {
        return match commit_error(e) {
            CommitError::Refused(e) => {
                let why = format!("its accept is invalid: {e:#}");
                reject_swap_out(calls, commitment, NOT_NOW, why, unlowered).await
            }
            CommitError::Undecided(e) => {
                // An accept that answers with an error can still land: once it
                // does, a pass lowers for it.
                unlowered.insert(id.clone(), commitment.committed_at);
                Err(e.context("accepting"))
            }
        };
    }
    match calls.reserve(id).await {
        Ok(()) => Ok("accepted and reserved".to_string()),
        Err(e) => {
            unlowered.insert(id.clone(), commitment.committed_at);
            Ok(format!(
                "accepted; its reserve is left for the next pass: {e:#}"
            ))
        }
    }
}

/// The DNA refuses to reject a commitment its receiver accepted, so a refused
/// reject of a commitment that no longer waits means an earlier accept landed.
async fn reject_swap_out(
    calls: &impl Calls,
    commitment: &Pending,
    note: &str,
    why: String,
    unlowered: &mut Unlowered,
) -> Result<String> {
    let id = &commitment.id;
    let Err(e) = calls.reject(id, note.to_string()).await else {
        return Ok(format!("rejected: {why}"));
    };
    match commit_error(e) {
        CommitError::Refused(e)
            if !calls
                .waits(id)
                .await
                .context("checking it still waits after a refused reject")? =>
        {
            unlowered.insert(id.clone(), commitment.committed_at);
            Ok(format!(
                "accepted earlier, as it no longer waits after a refused reject ({e:#}); \
                 its reserve is left for the next pass"
            ))
        }
        CommitError::Refused(e) | CommitError::Undecided(e) => {
            Err(e.context(format!("rejecting it, as {why}")))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::author_chain::tests::Reads;
    use super::*;
    use holochain_types::prelude::{
        Action, ActionData, ActionHeader, AppEntryDef, CreateData, Entry, EntryHash, EntryType,
        EntryVisibility, ExternIO, RecordEntry, Signature, SignedActionHashed,
    };
    use rave_engine::types::entries::{
        AddressBook, CommonRAVEAgreements, CommonSpecialAgents, DataFetchInstruction, InputRules,
        Instruction, LaneBasicPropertiesExt, LaneDefinitionExt, UnitIssuerMap,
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

    pub(super) fn agent(seed: u8) -> AgentPubKeyB64 {
        AgentPubKey::from_raw_32(vec![seed; 32]).into()
    }

    pub(super) fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_32(vec![seed; 32])
    }

    pub(super) fn at(micros: i64) -> Timestamp {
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
            ReserveUnits::fixed_in(&fixing(
                json!({ "debit_unit_index": "1", "credit_unit_index": "0" })
            )),
            Ok(hot_for_hf())
        );
        for (agreement, refusal) in [
            (fixing(json!("1")), "do not read"),
            (
                agreement_fixing(vec![("reserve_units", Instruction::ExecutorProvided)]),
                "not Fixed",
            ),
            (agreement_fixing(vec![]), "names no reserve_units"),
        ] {
            let refused = ReserveUnits::fixed_in(&agreement).unwrap_err();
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
    fn a_run_of_any_adjustment_names_a_commitment_reserved() {
        let reserved = cited_by_runs(&[
            run_of(hash(40), Some(hash(1).into()), 50),
            run_of(hash(39), Some(hash(2).into()), 50),
            run_of(hash(40), None, 50),
            committed(50),
        ]);
        assert_eq!(reserved, BTreeSet::from([hash(1).into(), hash(2).into()]));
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
        reserver: AgentPubKey,
        calls: RefCell<Vec<String>>,
        notes: RefCell<Vec<String>>,
        failing: Vec<&'static str>,
        timing_out: Vec<&'static str>,
        waiting: bool,
        pages: Vec<History>,
        asked: RefCell<Vec<Option<u32>>>,
        author_chains: HashMap<ActionHashB64, Vec<Counted>>,
    }

    impl Recorded {
        fn on(pages: Vec<History>) -> Self {
            Self {
                reserver: reserver(),
                calls: RefCell::default(),
                notes: RefCell::default(),
                failing: vec![],
                timing_out: vec![],
                waiting: true,
                pages,
                asked: RefCell::default(),
                author_chains: HashMap::new(),
            }
        }

        fn authoring(mut self, commitment: u8, chain: Vec<Counted>) -> Self {
            self.author_chains.insert(hash(commitment).into(), chain);
            self
        }

        fn failing(mut self, calls: &[&'static str]) -> Self {
            self.failing = calls.to_vec();
            self
        }

        fn timing_out(mut self, calls: &[&'static str]) -> Self {
            self.timing_out = calls.to_vec();
            self
        }

        fn accepted_earlier(mut self) -> Self {
            self.waiting = false;
            self
        }

        fn made(&self, call: &'static str, commitment: &ActionHashB64) -> Result<()> {
            self.calls.borrow_mut().push(format!("{call} {commitment}"));
            if self.failing.contains(&call) {
                anyhow::bail!("{call} failed");
            }
            if self.timing_out.contains(&call) {
                anyhow::bail!("Websocket error: Timeout");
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
        async fn author_chain(
            &self,
            commitment: &ActionHashB64,
        ) -> Result<(AgentPubKey, Vec<Counted>)> {
            self.made("author_chain", commitment)?;
            let chain = self.author_chains.get(commitment).context("no chain")?;
            Ok((sender(), chain.clone()))
        }
        async fn reserve(&self, commitment: &ActionHashB64) -> Result<()> {
            self.made("reserve", commitment)
        }
        async fn accept(&self, commitment: &ActionHashB64) -> Result<()> {
            self.made("accept", commitment)
        }
        async fn waits(&self, commitment: &ActionHashB64) -> Result<bool> {
            self.made("waits", commitment).map(|()| self.waiting)
        }
        async fn reject(&self, commitment: &ActionHashB64, note: String) -> Result<()> {
            self.notes.borrow_mut().push(note);
            self.made("reject", commitment)
        }
        fn reserver(&self) -> &AgentPubKey {
            &self.reserver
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
        worked_on(&SwapOuts::Off, window, calls, commitments).await
    }

    async fn worked_on(
        swap_outs: &SwapOuts<'_>,
        window: Duration,
        calls: &Recorded,
        commitments: Vec<Pending>,
    ) -> Vec<String> {
        work_through(
            calls,
            &hot_for_hf(),
            &Window::at(at(100), window).unwrap(),
            swap_outs,
            &mut Some(Unlowered::default()),
            &BTreeSet::new(),
            &oldest_first(commitments),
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
        assert!(work_through(
            &unread,
            &hot_for_hf(),
            &Window::at(at(100), window).unwrap(),
            &SwapOuts::Off,
            &mut Some(Unlowered::default()),
            &BTreeSet::new(),
            &past_it,
        )
        .await
        .is_err());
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
    async fn a_commitment_that_is_not_the_reserve_swap_is_rejected_once_and_nothing_else() {
        let swap_in_only = "The HOT reserver takes only a commitment paying an amount of unit 1 for the same amount of unit 0";
        let unequal = || vec![commitment(1, 10, vec![(1, "-5"), (0, "6")])];
        let calls = Recorded::on(chain(&[]));
        assert_eq!(worked(&calls, unequal()).await, called(1, &["reject"]));
        assert_eq!(calls.notes.take(), vec![swap_in_only]);
        let rejected = Recorded::on(vec![page(vec![rejecting(&unequal()[0], 60)], 0, true)]);
        assert!(worked(&rejected, unequal()).await.is_empty());
        let swapped_out = Recorded::on(chain(&[]));
        assert_eq!(
            worked(&swapped_out, vec![swapping_out(1, 10, "5")]).await,
            called(1, &["reject"])
        );
        assert_eq!(swapped_out.notes.take(), vec![swap_in_only]);

        let list = ApprovedList::default();
        for swap_outs in [SwapOuts::Waiting, holding(&list, "100")] {
            let calls = Recorded::on(chain(&[]));
            worked_on(&swap_outs, THREE_HOURS, &calls, unequal()).await;
            assert_eq!(
                calls.notes.take(),
                vec![format!(
                    "{swap_in_only}, or an amount of unit 0 for the same amount of unit 1"
                )]
            );
        }
    }

    #[tokio::test]
    async fn a_commitment_a_run_names_is_accepted_with_or_without_a_list() {
        let list = ApprovedList::default();
        for swap_outs in [SwapOuts::Off, SwapOuts::Waiting, holding(&list, "100")] {
            let calls = Recorded::on(chain(&[1]));
            assert_eq!(
                worked_on(
                    &swap_outs,
                    THREE_HOURS,
                    &calls,
                    vec![swapping_out(1, 10, "5")]
                )
                .await,
                called(1, &["accept"])
            );
        }
    }

    pub(super) fn reserver() -> AgentPubKey {
        agent(ME).into()
    }

    fn swapping_out(seed: u8, micros: i64, hf: &str) -> Pending {
        let paid = format!("-{hf}");
        commitment(seed, micros, vec![(0, paid.as_str()), (1, hf)])
    }

    fn sender() -> AgentPubKey {
        agent(1).into()
    }

    /// An author's chain whose runs of the listed agreement paid it `collected`
    /// from another agent's funding.
    fn collecting(collected: &str) -> Vec<Counted> {
        vec![Counted::RunReceipt {
            agreement: hash(50),
            funders: vec![agent(2).into()],
            amount: UnitMap::from(vec![(0, collected)]),
        }]
    }

    fn listing_50() -> ApprovedList {
        ApprovedList {
            agreements: vec![hash(50).into()],
        }
    }

    fn holding<'a>(list: &'a ApprovedList, hot: &str) -> SwapOuts<'a> {
        SwapOuts::Listed {
            list,
            hot: hot.parse().unwrap(),
        }
    }

    #[tokio::test]
    async fn a_swap_out_its_author_can_afford_is_accepted_then_reserved_and_one_more_is_rejected() {
        let list = listing_50();
        let mut paid_before = collecting("5");
        paid_before.push(Counted::RunReceipt {
            agreement: hash(50),
            funders: vec![sender()],
            amount: UnitMap::from(vec![(0, "100")]),
        });
        paid_before.push(Counted::Commitment {
            id: hash(1),
            counterparty: reserver(),
            amount: UnitMap::from(vec![(0, "-3"), (1, "3")]),
        });
        let calls = Recorded::on(chain(&[]))
            .authoring(1, collecting("5"))
            .authoring(2, paid_before);
        assert_eq!(
            worked_on(
                &holding(&list, "3"),
                THREE_HOURS,
                &calls,
                vec![
                    swapping_out(1, 10, "3"),
                    swapping_out(2, 20, "2.000001"),
                    swapping_out(3, 30, "3.000001")
                ]
            )
            .await,
            [
                called(1, &["author_chain", "accept", "reserve"]),
                called(2, &["author_chain", "reject"]),
                called(3, &["reject"])
            ]
            .concat()
        );
        assert_eq!(
            calls.notes.take(),
            vec!["This swap is more than the HF you can swap now.", NOT_NOW]
        );

        let pending = swapping_out(2, 20, "2.000001");
        assert_eq!(
            swap_out_answer(&calls, &list, "3", &pending, &mut Unlowered::default()).await,
            "rejected: it pays 2.000001 HF and its author can swap 2 (collected 5, swapped 3)"
        );
        let unpayable = swapping_out(3, 30, "3.000001");
        assert_eq!(
            swap_out_answer(&calls, &list, "3", &unpayable, &mut Unlowered::default()).await,
            "rejected: it pays 3.000001 HF and the reserver holds 3 HOT"
        );
    }

    async fn swap_out_answer(
        calls: &Recorded,
        list: &ApprovedList,
        hot: &str,
        commitment: &Pending,
        unlowered: &mut Unlowered,
    ) -> String {
        let paid = hot_for_hf().swaps_out(&commitment.amount).unwrap();
        let hot = hot.parse().unwrap();
        swap_out(calls, &hot_for_hf(), list, hot, commitment, paid, unlowered)
            .await
            .unwrap_or_else(|e| format!("left: {e:#}"))
    }

    #[tokio::test]
    async fn a_swap_out_waits_while_its_list_or_its_authors_chain_does_not_read_or_it_is_not_due() {
        let calls = Recorded::on(chain(&[]));
        assert!(worked_on(
            &SwapOuts::Waiting,
            THREE_HOURS,
            &calls,
            vec![swapping_out(1, 10, "1")]
        )
        .await
        .is_empty());

        let list = listing_50();
        let calls = Recorded::on(chain(&[])).authoring(2, collecting("1"));
        assert_eq!(
            worked_on(
                &holding(&list, "100"),
                THREE_HOURS,
                &calls,
                vec![swapping_out(1, 10, "1"), swapping_out(2, 100, "1")]
            )
            .await,
            called(1, &["author_chain"])
        );
        assert_eq!(
            swap_out_answer(
                &calls,
                &list,
                "100",
                &swapping_out(1, 10, "1"),
                &mut Unlowered::default()
            )
            .await,
            "left: reading its author's chain: no chain"
        );
    }

    #[tokio::test]
    async fn a_swap_out_whose_accept_or_reserve_fails_is_lowered_each_pass_until_a_run_names_it_or_it_ends_unaccepted(
    ) {
        let list = listing_50();
        let failing = |calls: &[&'static str]| {
            Recorded::on(chain(&[]))
                .authoring(1, collecting("1"))
                .failing(calls)
        };
        let mut unlowered = Unlowered::default();
        let timing_out = failing(&[])
            .timing_out(&["accept"])
            .authoring(6, collecting("1"));
        for timed_out in [swapping_out(1, 10, "1"), swapping_out(6, 60, "1")] {
            assert_eq!(
                swap_out_answer(&timing_out, &list, "100", &timed_out, &mut unlowered).await,
                "left: accepting: Websocket error: Timeout"
            );
        }
        let reserve_failing = failing(&["reserve"]).authoring(2, collecting("1"));
        assert_eq!(
            swap_out_answer(
                &reserve_failing,
                &list,
                "100",
                &swapping_out(2, 20, "1"),
                &mut unlowered
            )
            .await,
            "accepted; its reserve is left for the next pass: reserve failed"
        );
        assert_eq!(
            reserve_failing.calls.take(),
            called(2, &["author_chain", "accept", "reserve"])
        );
        let refused = failing(&["accept"]).authoring(3, collecting("1"));
        assert_eq!(
            swap_out_answer(
                &refused,
                &list,
                "100",
                &swapping_out(3, 30, "1"),
                &mut unlowered
            )
            .await,
            "rejected: its accept is invalid: accept failed"
        );
        assert_eq!(
            refused.calls.take(),
            called(3, &["author_chain", "accept", "reject"])
        );
        assert_eq!(refused.notes.take(), vec![NOT_NOW]);
        let accepted_earlier = failing(&["accept", "reject"])
            .authoring(4, collecting("1"))
            .accepted_earlier();
        assert_eq!(
            swap_out_answer(
                &accepted_earlier,
                &list,
                "100",
                &swapping_out(4, 40, "1"),
                &mut unlowered
            )
            .await,
            "accepted earlier, as it no longer waits after a refused reject (reject failed); \
             its reserve is left for the next pass"
        );
        assert_eq!(
            accepted_earlier.calls.take(),
            called(4, &["author_chain", "accept", "reject", "waits"])
        );
        let over_hot = failing(&["reject"]).accepted_earlier();
        assert_eq!(
            swap_out_answer(
                &over_hot,
                &list,
                "0.5",
                &swapping_out(5, 50, "1"),
                &mut unlowered
            )
            .await,
            "accepted earlier, as it no longer waits after a refused reject (reject failed); \
             its reserve is left for the next pass"
        );
        assert_eq!(over_hot.calls.take(), called(5, &["reject", "waits"]));

        let pass = |calls: Recorded, unlowered: Unlowered| async move {
            let mut kept = Some(unlowered);
            work_through(
                &calls,
                &hot_for_hf(),
                &Window::at(at(100), THREE_HOURS).unwrap(),
                &SwapOuts::Off,
                &mut kept,
                &BTreeSet::new(),
                &[],
            )
            .await
            .expect("the chain reads");
            (calls.calls.take(), kept.unwrap())
        };
        let accepting_and = |accepted: &[u8], reserved: &[u8]| {
            let mut pages = chain(reserved);
            pages[0].items.extend(
                accepted
                    .iter()
                    .map(|seed| accepting(&swapping_out(*seed, 10, "1"), 60)),
            );
            pages
        };
        let (calls, unlowered) = pass(
            Recorded::on(accepting_and(&[1, 2, 4, 5], &[])).failing(&["reserve"]),
            unlowered,
        )
        .await;
        assert_eq!(
            calls,
            [
                called(1, &["reserve"]),
                called(2, &["reserve"]),
                called(4, &["reserve"]),
                called(5, &["reserve"])
            ]
            .concat()
        );
        let (calls, unlowered) =
            pass(Recorded::on(accepting_and(&[4, 5], &[1, 2])), unlowered).await;
        assert_eq!(
            calls,
            [called(4, &["reserve"]), called(5, &["reserve"])].concat()
        );
        assert_eq!(unlowered, Unlowered::default());
    }

    fn accepting(commitment: &Pending, micros: i64) -> Transaction {
        Transaction {
            details: TransactionDetails::Accept {
                payload: Payload::None,
                ledger: Ledger::empty(),
                global_definition: hash(42).into(),
                lane_definitions: vec![],
            },
            history: vec![Transaction {
                id: commitment.id.clone(),
                amount: commitment.amount.clone(),
                timestamp: commitment.committed_at,
                ..committed(0)
            }],
            ..run_of(hash(40), None, micros)
        }
    }

    fn rejecting(commitment: &Pending, micros: i64) -> Transaction {
        Transaction {
            details: TransactionDetails::Reject {
                rejected_hash: RejectHash::Commitment(commitment.id.clone().into()),
                payload: Payload::None,
                ledger: Ledger::empty(),
            },
            ..accepting(commitment, micros)
        }
    }

    #[tokio::test]
    async fn the_first_pass_reads_the_whole_chain_lowers_each_accepted_swap_out_no_run_names_and_decides_no_commitment_it_shows_answered_while_still_listed(
    ) {
        let (unlowered, lowered, swapped_in, rejected) = (
            swapping_out(1, 10, "1"),
            swapping_out(2, 20, "1"),
            swap(3, 30),
            swapping_out(4, 35, "1"),
        );
        let calls = Recorded::on(vec![
            page(
                vec![
                    run_of(hash(39), Some(lowered.id.clone()), 60),
                    accepting(&lowered, 50),
                    rejecting(&rejected, 45),
                    accepting(&swapped_in, 40),
                ],
                30,
                false,
            ),
            page(vec![accepting(&unlowered, 15)], 0, true),
        ])
        .authoring(1, collecting("1"))
        .authoring(4, collecting("1"));
        let listed = [unlowered, swapped_in, rejected];
        let list = listing_50();
        let mut kept = None;
        work_through(
            &calls,
            &hot_for_hf(),
            &Window::at(at(100), THREE_HOURS).unwrap(),
            &holding(&list, "100"),
            &mut kept,
            &listed
                .iter()
                .map(|commitment| commitment.id.clone())
                .collect(),
            &oldest_first(listed.to_vec()),
        )
        .await
        .expect("the chain reads");
        assert_eq!(calls.asked.take(), vec![None, Some(30)]);
        assert_eq!(calls.calls.take(), called(1, &["reserve"]));
        assert_eq!(kept, Some(Unlowered::default()));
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
    async fn commitments_are_answered_once_each_oldest_first() {
        let listed_twice = vec![swap(2, 20), swap(1, 10), swap(2, 20), swap(1, 10)];
        assert_eq!(
            worked(&Recorded::on(chain(&[2])), listed_twice).await,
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
        chain: Vec<Transaction>,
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
                "get_history" => ExternIO::encode(page(self.chain.clone(), 0, true)),
                "get_data_blob" => {
                    let id: ActionHash = input.decode()?;
                    ExternIO::encode(DataBlobExt::from(listing_50().blob()?, id, at(0), agent(1)))
                }
                "get_ledger" => anyhow::bail!("no ledger"),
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
        created_after(Some(hash(98)), 0, timestamp, entry)
    }

    pub(super) fn created_after(
        prev_action: Option<ActionHash>,
        entry_index: u8,
        timestamp: Timestamp,
        entry: RecordEntry,
    ) -> Record {
        let action = Action {
            header: ActionHeader {
                author: agent(1).into(),
                timestamp,
                action_seq: 1,
                prev_action,
            },
            data: ActionData::Create(CreateData {
                entry_type: EntryType::App(AppEntryDef {
                    entry_index: entry_index.into(),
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
    async fn a_pass_answers_on_the_lane_in_force_naming_it_what_its_records_date_before_now_lowers_a_swap_out_only_once_its_accept_lands_and_no_swap_out_while_its_hot_does_not_read(
    ) {
        let named = lane(Some(ME), Some(41));
        let lapsed = lane(Some(ME), Some(43));
        let now = Timestamp::now().as_micros();
        let swapped_out = swapping_out(5, now - 60_000_000, "1");
        let commitments = [
            swap(4, now - 1_500_000_000),
            commitment(3, 20, vec![(1, "5"), (0, "5")]),
            swap(1, now - 60_000_000),
            swap(2, now + 60_000_000),
            swapped_out.clone(),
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
            chain: vec![],
            runs: RefCell::default(),
            answered: RefCell::default(),
        };

        let mut unlowered = Some(Unlowered::from([(swapped_out.id.clone(), at(5))]));
        let mut hot_exit = Some(HotExitList::named(hash(70).into()));
        run_once(&served, &mut hot_exit, &mut unlowered)
            .await
            .expect("the pass runs");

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

        let accepted = Served {
            commitments: vec![],
            chain: vec![accepting(&swapped_out, now)],
            ..served
        };
        run_once(&accepted, &mut hot_exit, &mut unlowered)
            .await
            .expect("the pass runs");
        let lowered: Vec<_> = accepted
            .runs
            .take()
            .into_iter()
            .map(|run| run.executor_inputs)
            .collect();
        assert_eq!(lowered, vec![reserving(&swapped_out.id)]);
        assert_eq!(unlowered, Some(Unlowered::default()));
    }

    #[tokio::test]
    async fn the_named_list_is_read_until_it_reads_then_kept() {
        let reads = Reads {
            list: listing_50(),
            ..Reads::default()
        };
        let mut named = HotExitList::named(hash(70).into());
        assert!(named.read(&reads).await.is_err());
        assert_eq!(named.read(&reads).await.unwrap(), &listing_50());
        assert_eq!(named.read(&reads).await.unwrap(), &listing_50());
        assert_eq!(reads.asked.take().len(), 2);
    }
}
