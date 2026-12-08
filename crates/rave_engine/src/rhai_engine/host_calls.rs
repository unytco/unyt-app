//! A host call costs a script one operation however much the host does, so a
//! loop of them could trap validation on Holochain's metering limit, which every
//! validator retries forever. Each call and read is charged to a budget per run.

use crate::helper_fn::{read_source_activity, records_where, AuthorsChain, ChainSource, ChainWalk};
use crate::rhai_engine::error::{rhai_terminated_error, RhaiError};
use crate::rhai_engine::memory::{self, MAX_RUN_BYTES};
use crate::types::entries::migration::close::ClosingStateSummary;
use crate::types::entries::rave::parked_link::ParkedLink;
use crate::types::entries::{
    source_of, Accept, CommitmentWrapper, DeclaredEntryType, TxSource, RAVE,
};
use crate::types::{Ledger, UnitMap};
use crate::utils::{deterministic_error, is_deferrable_host_error};
use hdi::prelude::*;
use rhai::EvalAltResult;
use std::cell::RefCell;
use std::collections::BTreeMap;

/// What one run may charge: a call to a host function, and each record or
/// chain read for it.
///
/// `ioen_rec`, the shipped template that reads the most records, reads one
/// data blob per consumed link, and the coordinator caps an execution at 256
/// consumed links, so a run whose blob entries are each at most 128 KiB
/// charges at most 768 and stays inside three quarters of this.
///
/// A cool-down is charged for the actions its walk reads, from the link it
/// names back to the newest record before its period that leaves a balance.
pub const MAX_HOST_CALLS: usize = 1024;

/// A query pays for its whole chain up to its top, since the host scans all of
/// it.
pub const WALK_ACTIONS_PER_CHARGE: usize = 64;

/// Each read is paid before it is made, so this bounds what a walk pays past
/// the depth it needs.
const PAID_WALK_READ: u32 = 4096;

/// Entry bytes a run fetches and decodes for one charge: a record read, and a
/// chain walk beside its actions. The first charge of either covers this many,
/// so a short chain costs its walk one charge, as a small record costs its
/// read one. A data blob carries up to four megabytes, and a chain of a few
/// actions can carry as much, which a loop would otherwise fetch again on
/// every call for a charge or two.
///
/// Decoding a data blob into what a script reads costs about 160 to 1010
/// metered instructions per entry byte, depending on its shape, so the most a
/// run's budget decodes at this rate, 64 MiB, costs at most about two thirds
/// of Holochain's 1e11 limit.
pub const ENTRY_BYTES_PER_CHARGE: usize = 64 * 1024;

/// Records the memo keeps, and the largest entry it keeps one for.
///
/// A `DataBlob` carries up to four megabytes and a run may name a different
/// one every call, so a large entry is read each time rather than held. What
/// the memo is for is the run that reads one thing over and over.
const MAX_MEMOIZED_RECORDS: usize = 256;
const MAX_MEMOIZED_ENTRY_BYTES: usize = 32 * 1024;

/// How much of what the memo keeps is left out of the run's memory budget, and
/// the most it may hold when it takes on a record: one it has no room for is
/// used and not kept. A script grows the memo only by naming more to read,
/// which it is charged for.
const MAX_MEMOIZED_BYTES: usize = 32 * 1024 * 1024;

#[derive(Default)]
struct Run {
    calls: usize,
    refusal: Option<WasmError>,
    records: BTreeMap<ActionHash, Record>,
    memoized_bytes: usize,
}

impl Run {
    fn has_room(&self, bytes: usize) -> bool {
        self.memoized_bytes.saturating_add(bytes) <= MAX_MEMOIZED_BYTES
    }

    /// What of `bytes` the memo leaves out of the run's memory budget, as far
    /// as [`MAX_MEMOIZED_BYTES`] reaches.
    fn exempts(&self, bytes: usize) -> usize {
        bytes.min(MAX_MEMOIZED_BYTES.saturating_sub(self.memoized_bytes))
    }

    /// Leaves what the memo just came to keep out of the run's memory budget.
    fn keep(&mut self, bytes: usize) {
        let kept = self.exempts(bytes);
        self.memoized_bytes += kept;
        memory::exempt(kept);
    }
}

/// A query's walk under way. It pays for its entries and weighs what it holds
/// as each record arrives, so a walk past either budget is refused before it
/// fetches the next record.
pub(crate) struct Walk {
    what: &'static str,
    entry_bytes: usize,
    charged_for_entries: usize,
}

impl Walk {
    fn start(what: &'static str, link_seq: u32) -> ExternResult<Self> {
        let actions = (link_seq as usize).saturating_add(1);
        charge_many(what, actions.div_ceil(WALK_ACTIONS_PER_CHARGE))?;
        Ok(Self {
            what,
            entry_bytes: 0,
            charged_for_entries: 0,
        })
    }

    pub(crate) fn records(
        &mut self,
        activity: &[AgentActivity],
        wanted: impl Fn(&Action) -> bool,
    ) -> ExternResult<Vec<Record>> {
        records_where(activity, wanted)
            .map(|record| {
                let record = record?;
                self.entry_bytes += entry_bytes(&record);
                let due = self
                    .entry_bytes
                    .saturating_sub(ENTRY_BYTES_PER_CHARGE)
                    .div_ceil(ENTRY_BYTES_PER_CHARGE);
                charge_many(self.what, due - self.charged_for_entries)?;
                self.charged_for_entries = due;
                hold(self.what)?;
                Ok(record)
            })
            .collect()
    }
}

fn memory_refusal(what: &str) -> WasmError {
    deterministic_error!("{what}: {}", RhaiError::MemoryLimitExceeded(MAX_RUN_BYTES))
}

/// Refuses `what` once the run holds more than its memory budget.
pub(crate) fn hold(what: &str) -> ExternResult<()> {
    if memory::over_budget() {
        return Err(memory_refusal(what));
    }
    Ok(())
}

/// Runs `reads` under a budget of their own, as large as a run's and cleared
/// either side of them as a run's is. Refused inside a run, whose budget it
/// would clear, as a verdict rather than a trap, since the call path alone
/// decides it.
pub(crate) fn budgeted<T>(reads: impl FnOnce() -> ExternResult<T>) -> ExternResult<T> {
    if memory::running() {
        return Err(deterministic_error!(
            "An agreement's queries cannot be read inside a run: reading them clears its budget"
        ));
    }
    reset();
    memory::start_run();
    let read = reads();
    let over_memory = memory::end_run();
    reset();
    let read = read?;
    if over_memory {
        return Err(memory_refusal("reading an agreement's queries"));
    }
    Ok(read)
}

/// A walk to the action at `top_seq`, charged by that length before `read`
/// walks it and weighed once it has.
pub(crate) fn query_walk(
    top_seq: u32,
    read: impl FnOnce() -> ExternResult<Vec<AgentActivity>>,
) -> ExternResult<(Walk, Vec<AgentActivity>)> {
    let walk = Walk::start("a query walking a chain", top_seq)?;
    let activity = read()?;
    hold(walk.what)?;
    Ok((walk, activity))
}

thread_local! {
    static RUN: RefCell<Run> = RefCell::new(Run::default());
}

/// Clears the budget and everything the memo holds.
pub fn reset() {
    RUN.with(|run| {
        let mut run = run.borrow_mut();
        #[cfg(test)]
        last_run::set(run.calls);
        *run = Run::default();
    });
}

/// Charges `what` to the run, or refuses a run that has spent its budget and
/// records the refusal. Every node whose reads all complete charges a run the
/// same way. A read that did not complete keeps nothing, so calling it again
/// charges again, and the run defers whatever it was charged.
fn charge(what: &str) -> ExternResult<()> {
    charge_many(what, 1)
}

/// A refusal spends the budget: rhai's `sort` and `acceding_sort_allocation`
/// carry on past an error, and a smaller charge after a large one refused
/// would otherwise fetch again.
fn charge_many(what: &str, charges: usize) -> ExternResult<()> {
    RUN.with(|run| {
        let mut run = run.borrow_mut();
        if let Some(refusal) = &run.refusal {
            return Err(refusal.clone());
        }
        let reached = run.calls + charges;
        if reached > MAX_HOST_CALLS {
            let refusal = if charges == 1 {
                deterministic_error!(
                    "{what} is host call {reached} of a run, which may make {MAX_HOST_CALLS}"
                )
            } else {
                deterministic_error!(
                    "{what} is host calls {} to {reached} of a run, which may make {MAX_HOST_CALLS}",
                    run.calls + 1
                )
            };
            run.refusal = Some(refusal.clone());
            return Err(refusal);
        }
        run.calls = reached;
        Ok(())
    })
}

/// `RhaiEngine::execute` answers with this, whatever the script produced.
pub(crate) fn refusal() -> Option<WasmError> {
    RUN.with(|run| run.borrow().refusal.clone())
}

/// A deterministic failure ends the run even if the script catches it, which
/// would otherwise read it as no answer.
pub(crate) fn refusing_the_run<T>(
    function: &str,
    read: impl FnOnce() -> ExternResult<T>,
) -> ExternResult<T> {
    read().inspect_err(|error| {
        if !is_deferrable_host_error(error) {
            RUN.with(|run| {
                run.borrow_mut()
                    .refusal
                    .get_or_insert_with(|| deterministic_error!("{function}: {error}"));
            });
        }
    })
}

/// Charges a script's call to a host function, and ends the run that has spent
/// its budget, as rhai ends one past its own operation and size limits: a
/// script that answered a resource limit would be answering for the engine. A
/// read charged inside a call ends the run the same way, through
/// [`crate::rhai_engine::error::adapt_host_call`].
pub(crate) fn charge_call(function: &str) -> Result<(), Box<EvalAltResult>> {
    charge(function).map_err(|error| rhai_terminated_error(error.to_string()))
}

/// What `read` answers, charged one before it reads and one per
/// [`ENTRY_BYTES_PER_CHARGE`] of entry `bytes` it answers beyond the first
/// [`ENTRY_BYTES_PER_CHARGE`].
fn charged_read<T>(
    what: &str,
    read: impl FnOnce() -> ExternResult<T>,
    bytes: impl FnOnce(&T) -> usize,
) -> ExternResult<T> {
    charge(what)?;
    let answer = read()?;
    let decoding = bytes(&answer).div_ceil(ENTRY_BYTES_PER_CHARGE);
    charge_many(what, decoding.saturating_sub(1))?;
    Ok(answer)
}

pub(crate) fn record(hash: &ActionHash) -> ExternResult<Record> {
    record_charged_as("reading a record", hash)
}

fn record_charged_as(what: &str, hash: &ActionHash) -> ExternResult<Record> {
    if let Some(record) = RUN.with(|run| run.borrow().records.get(hash).cloned()) {
        return Ok(record);
    }
    let record = charged_read(what, || must_get_valid_record(hash.to_owned()), entry_bytes)?;
    if entry_bytes(&record) <= MAX_MEMOIZED_ENTRY_BYTES {
        RUN.with(|run| {
            let mut run = run.borrow_mut();
            if run.records.len() < MAX_MEMOIZED_RECORDS {
                let before = memory::held();
                let kept = record.clone();
                if run.has_room(memory::held().saturating_sub(before)) {
                    run.records.insert(hash.to_owned(), kept);
                    run.keep(memory::held().saturating_sub(before));
                }
            }
        });
    }
    Ok(record)
}

pub(crate) fn entry_bytes(record: &Record) -> usize {
    match record.entry() {
        RecordEntry::Present(entry) => app_bytes(entry),
        _ => 0,
    }
}

fn app_bytes(entry: &Entry) -> usize {
    match entry {
        Entry::App(bytes) | Entry::CounterSign(_, bytes) => bytes.bytes().len(),
        _ => 0,
    }
}

/// The entry at `hash`, charged as a record's is.
pub(crate) fn entry(hash: &EntryHash) -> ExternResult<EntryHashed> {
    charged_read(
        "reading an entry",
        || must_get_entry(hash.to_owned()),
        |entry| app_bytes(entry.as_content()),
    )
}

/// The action at `hash`, for one charge.
pub(crate) fn action(hash: &ActionHash) -> ExternResult<SignedActionHashed> {
    charged_read(
        "reading an action",
        || must_get_action(hash.to_owned()),
        |_| 0,
    )
}

/// Never memoized, and charged only for a public entry: a private one reaches
/// its author alone, so other nodes would charge and hold differently.
pub(crate) fn valid_action(hash: &ActionHash) -> ExternResult<SignedActionHashed> {
    let public_entry_bytes = |record: &Record| match record.action().entry_type() {
        Some(EntryType::App(def)) if def.visibility == EntryVisibility::Public => {
            entry_bytes(record)
        }
        _ => 0,
    };
    charged_read(
        "reading an action",
        || must_get_valid_record(hash.to_owned()),
        public_entry_bytes,
    )
    .map(|record| record.into_inner().0)
}

/// The parked link at `hash`, read through [`record`].
pub(crate) fn parked_link(hash: &ActionHash) -> ExternResult<ParkedLink> {
    ParkedLink::try_from(&record(hash)?)
}

pub(crate) fn declared<T>(hash: &ActionHash) -> ExternResult<T>
where
    T: DeclaredEntryType + TryFrom<Record, Error = WasmError>,
{
    let record = record(hash)?;
    T::ensure_declared_by(&record)?;
    T::try_from(record)
}

/// Reads its author's activity first, as an Accept does, so a branch withheld
/// from the author's authorities is never read.
pub(crate) fn commitment(hash: &ActionHash) -> ExternResult<CommitmentWrapper> {
    let commitment = CommitmentWrapper::try_from(&record(hash)?)?;
    charged_read(
        "reading a commitment's activity",
        || read_source_activity(commitment.author.clone().into(), hash.clone()),
        |_| 0,
    )?;
    Ok(commitment)
}

pub(crate) enum Answer {
    Accept(ActionHash),
    Reject(ActionHash),
}

/// `close` must be the counterparty's `CloseChain` right after their
/// `ClosingStateSummary`, both fetched valid. That summary's validation read the
/// chain below it, and no answer predates its commitment, so the walk stops at
/// the commitment's time.
pub(crate) fn answer_before_close(
    commitment: &CommitmentWrapper,
    close: &ActionHash,
) -> ExternResult<Option<Answer>> {
    const WHAT: &str = "walking a chain for an answer";
    let counterparty = &commitment.data.counterparty;
    let close = record(close)?;
    if !matches!(close.action().data, ActionData::CloseChain(_))
        || close.action().author() != counterparty
    {
        return Err(deterministic_error!(
            "{} is not a CloseChain by the commitment's counterparty {counterparty}",
            close.action_address()
        ));
    }
    let Some(summary) = close.action().prev_action() else {
        return Err(deterministic_error!(
            "The CloseChain {} names no action before it",
            close.action_address()
        ));
    };
    let summary = record(summary)?;
    if !ClosingStateSummary::is_declared_by(summary.action())
        || summary.action().author() != counterparty
    {
        return Err(deterministic_error!(
            "The CloseChain {} does not directly follow a ClosingStateSummary by {counterparty}",
            close.action_address()
        ));
    }
    let source = TxSource::Commitment(commitment.id.clone().into());
    let mut walk =
        AuthorsChain::reading_from(close.signed_action()).in_reads_of_at_most(PAID_WALK_READ);
    let mut at = 0;
    loop {
        pay_for_read(&walk, at, WHAT)?;
        let Some(action) = walk.action(at)? else {
            return Ok(None);
        };
        hold(WHAT)?;
        if action.action().timestamp() < commitment.timestamp {
            return Ok(None);
        }
        if source.answerable_by(action.action()) {
            let answer = record_charged_as(WHAT, &action.action_address().clone())?;
            if source_of(&answer)?.as_ref() == Some(&source) {
                let id = answer.action_address().clone();
                return Ok(Some(if Accept::is_declared_by(answer.action()) {
                    Answer::Accept(id)
                } else {
                    Answer::Reject(id)
                }));
            }
        }
        at += 1;
    }
}

/// The newest run of `agreement` from `top` down whose `commitment` input names
/// `commitment`. A run that cites a commitment is dated after it, so the walk
/// stops at the commitment's time.
pub(crate) fn run_citing(
    agreement: &ActionHash,
    top: &ActionHash,
    commitment: &ActionHash,
) -> ExternResult<Option<ActionHash>> {
    const WHAT: &str = "walking a chain for a run citing a commitment";
    let committed_at = CommitmentWrapper::try_from(&record(commitment)?)?.timestamp;
    let top = record(top)?;
    if !RAVE::is_declared_by(top.action()) || RAVE::try_from(&top)?.smart_agreement != *agreement {
        return Err(deterministic_error!(
            "{} is not a run of {agreement}",
            top.action_address()
        ));
    }
    let mut walk = AuthorsChain::through(top.signed_action()).in_reads_of_at_most(PAID_WALK_READ);
    let mut at = 0;
    loop {
        pay_for_read(&walk, at, WHAT)?;
        let Some(action) = walk.action(at)? else {
            return Ok(None);
        };
        hold(WHAT)?;
        if action.action().timestamp() < committed_at {
            return Ok(None);
        }
        if RAVE::is_declared_by(action.action()) {
            let hash = action.action_address().clone();
            let run = RAVE::try_from(&record_charged_as(WHAT, &hash)?)?;
            if run.smart_agreement == *agreement
                && run
                    .required_inputs
                    .recorded_action_hash("commitment")
                    .as_ref()
                    == Some(commitment)
            {
                return Ok(Some(hash));
            }
        }
        at += 1;
    }
}

fn pay_for_read<S: ChainSource>(walk: &ChainWalk<S>, at: usize, what: &str) -> ExternResult<()> {
    if at == walk.read() {
        if let Some(asked) = walk.next_read() {
            charge_many(what, (asked as usize).div_ceil(WALK_ACTIONS_PER_CHARGE))?;
        }
    }
    Ok(())
}

/// `None` when the walk refuses the chain, since an earlier spend could sit below
/// the stop. A spend counts from its action, valid or not, which can only fail
/// the check; the balance needs a valid record, since a forged one could pass.
pub(crate) fn cool_down(
    top: &Record,
    until: Timestamp,
    agreement: &ActionHash,
) -> ExternResult<Option<(Option<UnitMap>, UnitMap)>> {
    const WHAT: &str = "walking a chain for a cool-down";
    let mut walk =
        AuthorsChain::reading_from(top.signed_action()).in_reads_of_at_most(PAID_WALK_READ);
    let mut parked = Vec::new();
    let mut at = 0;
    let balance = loop {
        pay_for_read(&walk, at, WHAT)?;
        let action = match walk.action(at) {
            Ok(Some(action)) => action,
            Ok(None) => break None,
            Err(refusal) if !is_deferrable_host_error(&refusal) => return Ok(None),
            Err(unread) => return Err(unread),
        };
        hold(WHAT)?;
        let (hash, action) = (action.action_address().clone(), action.action().clone());
        at += 1;
        if action.timestamp() > until {
            if let Some(link) = ParkedLink::from_action(&action)? {
                if link.ea_id == *agreement {
                    parked.extend(link.amount());
                }
            }
        } else if action.timestamp() < until && Ledger::may_carry(&action)? {
            if let Some(ledger) = Ledger::on_record(&record(&hash)?)? {
                break Some(ledger.balance);
            }
        }
    };
    // Discarding this sum as an empty map would leave the window's spends at
    // zero, and the cool-down would pass on the full balance.
    let spent = UnitMap::sum(&parked)
        .map_err(|e| deterministic_error!("The spends inside the cool-down do not sum: {e}"))?;
    Ok(Some((balance, spent)))
}

/// What the run that just ended charged, which a test reads after it.
#[cfg(test)]
pub(crate) mod last_run {
    use std::cell::Cell;

    thread_local! {
        static CALLS: Cell<usize> = const { Cell::new(0) };
    }

    pub(crate) fn set(calls: usize) {
        CALLS.with(|count| count.set(calls));
    }

    pub(crate) fn calls() -> usize {
        CALLS.with(|count| count.get())
    }
}
