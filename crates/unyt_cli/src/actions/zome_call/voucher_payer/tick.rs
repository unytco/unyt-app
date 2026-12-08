use super::payload::{check_proposal, decode_payload, Mismatch, PayloadError};
use super::worker::{is_lair_error, is_worker_transport_error, WorkerClient, WorkerReply};
use crate::{ALLIANCE, TRANSACTOR};
use anyhow::{anyhow, Result};
use chrono::{DateTime, Utc};
use ed25519_dalek::VerifyingKey;
use ham::{is_connection_error, is_request_timeout};
use holochain_types::dna::{ActionHashB64, AgentPubKeyB64};
use holochain_types::prelude::Link;
use rave_engine::types::entries::{GlobalDefinitionExt, UnitFee};
use rave_engine::types::{
    Actionable, CommitmentToProposalInput, Ledger as LedgerState, Payload as NotePayload,
    RejectInput, Transaction, TransactionDetails, UnitMap, ZomeFnInput,
};
use std::fmt;
use tracing::{info, warn};
use zfuel::fuel::ZFuel;

#[derive(Debug, Clone)]
pub struct Inbound {
    pub id: String,
    pub creator: String,
    pub amount: UnitMap,
    pub note: Option<String>,
}

pub fn inbound(tx: &Transaction) -> Inbound {
    let note = match &tx.details {
        TransactionDetails::Proposal {
            payload: NotePayload::SimpleNote(n),
            ..
        } => Some(n.clone()),
        _ => None,
    };
    Inbound {
        id: tx.id.to_string(),
        creator: tx.creator.to_string(),
        amount: tx.amount.clone(),
        note,
    }
}

#[allow(async_fn_in_trait)]
pub trait Ledger {
    /// This agent's key, as the network's fee terms name agents.
    fn me(&self) -> String;
    async fn inbound_requests(&self) -> Result<Vec<Inbound>>;
    /// Whether the proposal still waits for this agent's answer. A commit that landed closes it.
    async fn is_open(&self, proposal: &str) -> Result<bool>;
    async fn balance(&self, unit_index: &str) -> Result<ZFuel>;
    /// The fee terms of the global definition in force.
    async fn unit_fees(&self) -> Result<Vec<UnitFee>>;
    async fn commit(&self, proposal: &str) -> Result<String, CommitError>;
    async fn reject(&self, proposal: &str, note: &str) -> Result<()>;
}

/// Why a commit failed. A refusal is the zome's answer, so nothing landed. An undecided error
/// (a timeout, a lost connection, the workflow deadline, an unreadable answer) may come
/// while the commit still runs or after it landed.
#[derive(Debug)]
pub enum CommitError {
    Refused(anyhow::Error),
    Undecided(anyhow::Error),
}

/// Not ham's `is_source_chain_pressure`: holochain reports every validation refusal and a
/// moved head as "Source chain error: ...", and in both nothing was written. Only the
/// workflow deadline is undecided among those.
pub fn commit_error(e: anyhow::Error) -> CommitError {
    let text = format!("{e:#}");
    if is_connection_error(&e)
        || is_request_timeout(&e)
        || text.contains("deadline has elapsed")
        || text.contains("Failed to deserialize response")
    {
        CommitError::Undecided(e)
    } else {
        CommitError::Refused(e)
    }
}

fn hash(s: &str) -> Result<ActionHashB64> {
    ActionHashB64::from_b64_str(s).map_err(|e| anyhow!("{s} is not an action hash: {e:?}"))
}

impl Ledger for ham::Ham {
    fn me(&self) -> String {
        AgentPubKeyB64::from(self.cell_id().agent_pubkey().clone()).to_string()
    }
    async fn inbound_requests(&self) -> Result<Vec<Inbound>> {
        let actionable: Actionable = self
            .call_zome(
                ALLIANCE,
                TRANSACTOR,
                "get_actionable_transactions",
                ZomeFnInput::<Vec<Link>>::new(vec![], Some(false)),
            )
            .await?;
        Ok(actionable.proposal_actionable.iter().map(inbound).collect())
    }
    async fn is_open(&self, proposal: &str) -> Result<bool> {
        Ok(self
            .inbound_requests()
            .await?
            .iter()
            .any(|r| r.id == proposal))
    }
    /// The balance alone: a spend takes its fee from the balance as it is charged, and
    /// `fees_owed` only records what of that is still to be dropped off.
    async fn balance(&self, unit_index: &str) -> Result<ZFuel> {
        let l: LedgerState = self
            .call_zome(ALLIANCE, TRANSACTOR, "get_ledger", ())
            .await?;
        Ok(l.balance.get(unit_index).unwrap_or_else(ZFuel::zero))
    }
    async fn unit_fees(&self) -> Result<Vec<UnitFee>> {
        let g: GlobalDefinitionExt = self
            .call_zome(ALLIANCE, TRANSACTOR, "get_current_global_definition", ())
            .await?;
        Ok(g.system_rave_agreements.compute_transaction_fee.unit_fees)
    }
    async fn commit(&self, proposal: &str) -> Result<String, CommitError> {
        let input = CommitmentToProposalInput {
            proposal: hash(proposal).map_err(CommitError::Refused)?,
            note: Some("HoloFuel voucher redemption".into()),
        };
        let h: ActionHashB64 = self
            .call_zome(ALLIANCE, TRANSACTOR, "create_commit_to_proposal", input)
            .await
            .map_err(commit_error)?;
        Ok(h.to_string())
    }
    async fn reject(&self, proposal: &str, note: &str) -> Result<()> {
        let _: ActionHashB64 = self
            .call_zome(
                ALLIANCE,
                TRANSACTOR,
                "create_reject_proposal",
                RejectInput {
                    proposal: hash(proposal)?,
                    note: Some(note.to_string()),
                },
            )
            .await?;
        Ok(())
    }
}

#[allow(async_fn_in_trait)]
pub trait Worker {
    async fn call(&self, action: &str, claim_id: &str, detail: &str) -> Result<WorkerReply>;
    /// The key the worker serves at `GET /v1/public-key`, as hex.
    async fn public_key_hex(&self) -> Result<String>;
}
impl Worker for WorkerClient {
    async fn call(&self, action: &str, claim_id: &str, detail: &str) -> Result<WorkerReply> {
        WorkerClient::call(self, action, claim_id, detail).await
    }
    async fn public_key_hex(&self) -> Result<String> {
        WorkerClient::public_key_hex(self).await
    }
}

pub struct Payer {
    pub unit_index: String,
    pub worker_pub: VerifyingKey,
}

#[derive(Debug, Default)]
pub struct TickReport {
    pub paid: Vec<String>,
    pub rejected: Vec<(String, String)>,
    pub skipped: Vec<(String, String)>,
    /// Proposals an error left for the next tick, with the error.
    pub failed: Vec<(String, String)>,
    pub low_balance: Option<(String, String)>,
}

/// An error after which the rest of the tick is pointless or unsafe: the payer or the worker
/// is misconfigured, or the worker answers outside its contract. To go on would reject every
/// user's request for the payer's own fault. Any other error stays with its proposal.
#[derive(Debug)]
pub struct Halt(pub String);

impl fmt::Display for Halt {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Halt {}

fn halt(message: String) -> anyhow::Error {
    anyhow::Error::new(Halt(message))
}

/// Whether an error stops the tick. Besides a `Halt`, a lost conductor, lair or worker is
/// one: every proposal left would fail the same way, and the daemon has to recover first.
pub fn halts(e: &anyhow::Error) -> bool {
    e.chain().any(|c| c.is::<Halt>())
        || is_lair_error(e)
        || is_worker_transport_error(e)
        || is_connection_error(e)
}

/// The spender's fee the chain charges on `amount` in `unit_index`, by the network's fee
/// terms: the rule of rave_engine's `Ledger::charge` for one unit and one spender. A unit
/// not listed is free, and so is an exempt agent. (The recovery agent and the fee collector
/// pay nothing either, but the payer is neither.)
pub fn fee(amount: ZFuel, unit_index: &str, me: &str, unit_fees: &[UnitFee]) -> Result<ZFuel> {
    let Some(terms) = unit_fees.iter().find(|f| f.index_key() == unit_index) else {
        return Ok(ZFuel::zero());
    };
    if terms.exempt_agents.iter().any(|a| a.to_string() == me) {
        return Ok(ZFuel::zero());
    }
    let mut fee = (amount * terms.spender_pay_percent)?;
    if let Some(cap) = terms.fee_cap {
        if fee > cap {
            fee = cap;
        }
    }
    Ok(fee)
}

/// A worker answer the tick may act on. Any error whose code is not in `expected` halts: a
/// `forbidden`, `bad_request` or `invalid_signature` means the payer or the worker is
/// misconfigured.
fn answer(reply: WorkerReply, expected: &[&str]) -> Result<WorkerReply> {
    match &reply {
        WorkerReply::Error {
            code,
            message,
            status,
        } if !expected.contains(&code.as_str()) => Err(halt(format!(
            "the worker answered {status} {code}: {message}"
        ))),
        _ => Ok(reply),
    }
}

/// `answer` for the calls that return a claim (`get`, `accept`, `reject`). A 2xx reply with
/// no claim object is outside the worker's contract.
fn claim_answer(reply: WorkerReply, expected: &[&str]) -> Result<WorkerReply> {
    match answer(reply, expected)? {
        WorkerReply::Ok => Err(halt("the worker answered without a claim".into())),
        reply => Ok(reply),
    }
}

/// Commits to the proposal. The outer `Err` is undecided: the commit may still be running or
/// may have landed. The inner `Err` is a refusal with the proposal still open.
/// A refusal does not prove nothing landed (an earlier undecided commit may have landed
/// since), so a proposal that is no longer open counts as committed.
async fn commit(ledger: &impl Ledger, proposal: &str) -> Result<Result<String>> {
    match ledger.commit(proposal).await {
        Ok(c) => Ok(Ok(c)),
        Err(CommitError::Undecided(e)) => Err(e),
        Err(CommitError::Refused(e)) if ledger.is_open(proposal).await? => Ok(Err(e)),
        Err(CommitError::Refused(e)) => {
            warn!("ignoring the commit error for {proposal}, which is no longer open: {e}");
            Ok(Ok(format!("unknown: {e}")))
        }
    }
}

/// Rejects the proposal on the ledger. The caller makes sure the proposal does not hold the
/// claim's reservation: the claim is unknown, rejected, or held by another proposal.
async fn reject_proposal(
    ledger: &impl Ledger,
    claim_id: &str,
    proposal: &str,
    reason: &str,
) -> Result<()> {
    ledger.reject(proposal, reason).await?;
    info!(claim_id, proposal, reason, "rejected the proposal");
    Ok(())
}

/// One tick's state: what is read once per tick, and the report.
struct Tick<'a, L: Ledger, W: Worker> {
    payer: &'a Payer,
    ledger: &'a L,
    worker: &'a W,
    now: DateTime<Utc>,
    balance: Option<ZFuel>,
    unit_fees: Option<Vec<UnitFee>>,
    needed: ZFuel,
    report: TickReport,
}

impl<L: Ledger, W: Worker> Tick<'_, L, W> {
    async fn have(&mut self) -> Result<ZFuel> {
        if let Some(b) = self.balance {
            return Ok(b);
        }
        let b = self.ledger.balance(&self.payer.unit_index).await?;
        self.balance = Some(b);
        Ok(b)
    }

    /// The amount plus the fee the chain will charge on it.
    async fn cost(&mut self, amount: ZFuel) -> Result<ZFuel> {
        if self.unit_fees.is_none() {
            self.unit_fees = Some(self.ledger.unit_fees().await?);
        }
        let fee = fee(
            amount,
            &self.payer.unit_index,
            &self.ledger.me(),
            self.unit_fees.as_deref().unwrap_or_default(),
        )?;
        Ok((amount + fee)?)
    }

    /// Whether the worker holds the claim reserved for this proposal.
    async fn holds(&self, claim_id: &str, proposal: &str) -> Result<bool> {
        Ok(matches!(
            claim_answer(self.worker.call("get", claim_id, "").await?, &["unknown_claim"])?,
            WorkerReply::Claim(c) if c.status == "paid" && c.accepted.as_deref() == Some(proposal)
        ))
    }

    async fn reject(&mut self, claim_id: &str, proposal: &str, reason: &str) -> Result<()> {
        reject_proposal(self.ledger, claim_id, proposal, reason).await?;
        self.report
            .rejected
            .push((claim_id.to_string(), reason.to_string()));
        Ok(())
    }

    /// Settles one proposal: rejects it, pays it, or leaves it for the next tick.
    async fn settle(&mut self, req: &Inbound) -> Result<()> {
        let Some(note) = &req.note else { return Ok(()) };
        let payload = match decode_payload(note, &self.payer.worker_pub) {
            Ok(p) => p,
            Err(e) => {
                if e == PayloadError::BadSignature {
                    // Forged, or signed by a key the worker rotated to. Rejecting the latter
                    // would reject every user's request, so the worker's key is asked first.
                    let served = self.worker.public_key_hex().await?;
                    let pinned = hex::encode(self.payer.worker_pub.as_bytes());
                    if !served.eq_ignore_ascii_case(&pinned) {
                        return Err(halt(format!(
                            "the worker serves public key {served}, not the pinned {pinned}"
                        )));
                    }
                }
                // No claim id can be read, so no claim was reserved for it.
                reject_proposal(self.ledger, "-", &req.id, "voucher payload invalid").await?;
                self.report
                    .rejected
                    .push((req.id.clone(), format!("{e:?}")));
                return Ok(());
            }
        };
        let claim_id = payload.claim_id.as_str();
        if payload.unit_index != self.payer.unit_index {
            // The worker signed the payload for its configured unit, so one of the two is set up
            // wrong, and the user's request is not at fault.
            return Err(halt(format!(
                "claim {claim_id} is for unit {}, and this payer is set to pay unit {}",
                payload.unit_index, self.payer.unit_index
            )));
        }
        let mismatch = check_proposal(&payload, &req.creator, &req.amount, self.now).err();
        // Only expiry can newly fail for a proposal that already reserved its claim, and an
        // expired claim still counts against its voucher, so paying it is safe.
        let held = match &mismatch {
            Some(Mismatch::Expired(_)) => self.holds(claim_id, &req.id).await?,
            _ => false,
        };
        if let (Some(mismatch), false) = (mismatch, held) {
            let reason = mismatch.reason();
            // A payload another agent sent leaves the claim alone, so a leaked payload cannot
            // cancel its owner's claim. `already_accepted` means another proposal holds the
            // claim, which is left alone too.
            if !matches!(mismatch, Mismatch::NotTheClaimant(_)) {
                let reply = claim_answer(
                    self.worker.call("reject", claim_id, reason).await?,
                    &["unknown_claim", "already_accepted"],
                )?;
                if let WorkerReply::Claim(_) = reply {
                    info!(claim_id, proposal = %req.id, reason, "rejected the claim at the worker");
                }
            }
            return self.reject(claim_id, &req.id, reason).await;
        }
        let reserved = held
            || match claim_answer(
                self.worker.call("get", claim_id, "").await?,
                &["unknown_claim"],
            )? {
                WorkerReply::Claim(c) if c.status == "pending" => false,
                WorkerReply::Claim(c)
                    if c.status == "paid" && c.accepted.as_deref() == Some(req.id.as_str()) =>
                {
                    true
                }
                WorkerReply::Claim(c) if c.status == "paid" => {
                    return self.reject(claim_id, &req.id, "already paid").await;
                }
                WorkerReply::Claim(c) if c.status == "rejected" => {
                    return self.reject(claim_id, &req.id, "claim is not open").await;
                }
                WorkerReply::Error { .. } => {
                    return self.reject(claim_id, &req.id, "unknown claim").await;
                }
                other => return Err(halt(format!("unexpected get reply: {other:?}"))),
            };
        let cost = self.cost(payload.amount.parse()?).await?;
        let have = self.have().await?;
        if have < cost {
            self.needed = (self.needed + cost)?;
            self.report
                .skipped
                .push((payload.claim_id.clone(), "balance too low".into()));
            return Ok(());
        }
        if !reserved {
            match claim_answer(
                self.worker.call("accept", claim_id, &req.id).await?,
                &["already_accepted"],
            )? {
                WorkerReply::Claim(_) => {
                    info!(claim_id, proposal = %req.id, "reserved the claim");
                }
                // Another proposal reserved the claim since the `get`.
                WorkerReply::Error { .. } => {
                    return self.reject(claim_id, &req.id, "claim paid elsewhere").await;
                }
                WorkerReply::Ok => unreachable!("claim_answer refuses a reply with no claim"),
            }
        }
        // From here the claim is reserved by this proposal, and stays so: the payer never gives a
        // reservation back, since a commit it could not see land may still land. A refused or
        // undecided commit is tried again by the next tick, and a commit that landed closes the
        // proposal, so no tick sees it again.
        match commit(self.ledger, &req.id).await {
            Ok(Ok(commitment)) => {
                info!(claim_id, proposal = %req.id, %commitment, "committed to the proposal");
                self.balance = Some((have - cost)?);
                self.report.paid.push(payload.claim_id.clone());
            }
            Ok(Err(e)) => {
                warn!(claim_id, proposal = %req.id, error = %e, "the commit was refused; trying again next tick");
                self.report
                    .skipped
                    .push((payload.claim_id.clone(), format!("commit refused: {e}")));
            }
            Err(e) if halts(&e) => return Err(e),
            Err(e) => {
                warn!(claim_id, proposal = %req.id, error = %e, "the commit is undecided; the next tick decides");
                self.report
                    .skipped
                    .push((payload.claim_id.clone(), format!("commit undecided: {e}")));
            }
        }
        Ok(())
    }
}

/// One pass over the agent's open proposals. Each pass derives what to do from the ledger's
/// actionable set and the worker's claims alone, so a pass that stopped anywhere is finished
/// by the next one: a claim `paid` with `accepted` set to a proposal that is still open is
/// committed; a proposal a commit closed has left the actionable set, so no pass sees it
/// again. The pass never rejects on the ledger a proposal that holds a claim's reservation,
/// and never gives a reservation back.
///
/// An error on one proposal leaves that proposal for the next pass. An error that would fail
/// every proposal (see `halts`) stops the pass.
pub async fn run_once(
    payer: &Payer,
    ledger: &impl Ledger,
    worker: &impl Worker,
    now: DateTime<Utc>,
) -> Result<TickReport> {
    let mut tick = Tick {
        payer,
        ledger,
        worker,
        now,
        balance: None,
        unit_fees: None,
        needed: ZFuel::zero(),
        report: TickReport::default(),
    };
    for req in ledger.inbound_requests().await? {
        if let Err(e) = tick.settle(&req).await {
            if halts(&e) {
                return Err(e);
            }
            warn!(proposal = %req.id, error = format!("{e:#}"), "leaving the proposal for the next tick");
            tick.report.failed.push((req.id.clone(), format!("{e:#}")));
        }
    }
    if tick.needed > ZFuel::zero() {
        // The balance can be below zero, and the worker takes no negative number.
        let have = tick
            .balance
            .filter(|b| *b > ZFuel::zero())
            .unwrap_or_else(ZFuel::zero);
        tick.report.low_balance = Some((have.to_string(), tick.needed.to_string()));
        answer(
            worker
                .call("low-balance", "-", &format!("{have}/{}", tick.needed))
                .await?,
            &[],
        )?;
    }
    Ok(tick.report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::actions::zome_call::voucher_payer::worker::{Claim, WorkerReply};
    use base64::Engine;
    use chrono::{SecondsFormat, TimeDelta};
    use ed25519_dalek::{Signer, SigningKey};
    use holochain_types::prelude::{ActionHash, AgentPubKey};
    use std::cell::RefCell;
    use std::collections::{HashMap, HashSet};
    use std::rc::Rc;
    use zfuel::fraction::Fraction;

    // The texts holochain 0.7.1 and the transactor zome answer with.
    const HEAD_MOVED: &str = "Source chain error: Attempted to commit a bundle to the source chain, but the source chain head has moved since the bundle began. Bundle head: None, Current head: None";
    const INVALID_COMMIT: &str =
        "Source chain error: InvalidCommit error: proposal already used elsewhere";
    const LINK_GONE: &str = "Wasm error: WasmError { file: \"remove_link.rs\", line: 41, error: Guest(\"Link does not exist\") }";

    type Claims = Rc<RefCell<HashMap<String, Claim>>>;

    const REQUESTER: &str = "uhCAkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

    /// The payer's own agent key.
    fn me_key() -> AgentPubKeyB64 {
        AgentPubKey::from_raw_32(vec![0xBB; 32]).into()
    }
    fn me() -> String {
        me_key().to_string()
    }

    fn signed_note_in_unit(
        sk: &SigningKey,
        claim_id: &str,
        agent: &str,
        amount: &str,
        unit_index: &str,
        expires: &str,
    ) -> String {
        let fields = [
            ("claim_id", claim_id),
            ("cert_id", "cert-1"),
            ("agent_key", agent),
            ("amount", amount),
            ("unit_index", unit_index),
            ("created_at", "2026-10-15T00:00:00.000Z"),
            ("expires_at", expires),
        ];
        let text = fields
            .iter()
            .map(|(_, v)| *v)
            .collect::<Vec<_>>()
            .join("\n");
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let mut obj = serde_json::Map::new();
        for (k, v) in fields {
            obj.insert(k.to_string(), serde_json::Value::String(v.to_string()));
        }
        obj.insert(
            "sig".into(),
            serde_json::Value::String(b64.encode(sk.sign(text.as_bytes()).to_bytes())),
        );
        b64.encode(serde_json::Value::Object(obj).to_string())
    }

    fn signed_note(
        sk: &SigningKey,
        claim_id: &str,
        agent: &str,
        amount: &str,
        expires: &str,
    ) -> String {
        signed_note_in_unit(sk, claim_id, agent, amount, "0", expires)
    }

    fn request(id: &str, creator: &str, amount: &str, note: Option<&str>) -> Inbound {
        Inbound {
            id: id.into(),
            creator: creator.into(),
            amount: serde_json::from_str(&format!(r#"{{"0":"{amount}"}}"#)).unwrap(),
            note: note.map(String::from),
        }
    }

    fn percent(numerator: i64, denominator: i64) -> Fraction {
        Fraction {
            numerator,
            denominator,
        }
    }

    fn unit_fee(unit_index: u8, spender_pay_percent: Fraction, cap: Option<&str>) -> UnitFee {
        UnitFee {
            unit_definition: ActionHash::from_raw_32(vec![unit_index; 32]).into(),
            unit_index,
            spender_pay_percent,
            fee_cap: cap.map(|c| c.parse().unwrap()),
            fee_trigger: ZFuel::zero(),
            exempt_agents: vec![],
        }
    }

    /// The HoloFuel network's 1% spender fee on the base unit.
    fn one_percent() -> Vec<UnitFee> {
        vec![unit_fee(0, percent(1, 100), None)]
    }

    /// `fail_commit`: every commit is refused. `commit_lands`: the commit lands but the call
    /// answers a timeout. `in_flight`: a commit to that proposal answers a timeout and lands
    /// only when `land` is called; a second commit meanwhile is refused as a moved head.
    /// `landing`: an earlier undecided commit to that proposal lands just as the next one is
    /// tried, so the next one is refused. `reject_fails`: the ledger refuses to reject that
    /// proposal. A closed proposal is no longer open. `watch` gives the ledger the worker's
    /// claims, and a reject then checks that the proposal holds no reservation.
    struct FakeLedger {
        inbound: Vec<Inbound>,
        balance: ZFuel,
        fees: Vec<UnitFee>,
        fail_commit: bool,
        /// What a failed commit answers, through the real classifier.
        refusal: &'static str,
        commit_lands: bool,
        in_flight: RefCell<HashSet<String>>,
        landing: RefCell<HashSet<String>>,
        reject_fails: HashSet<String>,
        watched: RefCell<Option<Claims>>,
        closed: RefCell<HashSet<String>>,
        commits: RefCell<Vec<String>>,
        rejects: RefCell<Vec<(String, String)>>,
    }
    impl FakeLedger {
        fn new(inbound: Vec<Inbound>, balance: &str) -> Self {
            Self {
                inbound,
                balance: balance.parse().unwrap(),
                fees: one_percent(),
                fail_commit: false,
                refusal: HEAD_MOVED,
                commit_lands: false,
                in_flight: RefCell::new(HashSet::new()),
                landing: RefCell::new(HashSet::new()),
                reject_fails: HashSet::new(),
                watched: RefCell::new(None),
                closed: RefCell::new(HashSet::new()),
                commits: RefCell::new(vec![]),
                rejects: RefCell::new(vec![]),
            }
        }
        /// Marks a proposal as no longer open, as after a commit that landed.
        fn close(&self, proposal: &str) {
            self.closed.borrow_mut().insert(proposal.into());
        }
        /// The in-flight commit to the proposal lands.
        fn land(&self, proposal: &str) {
            assert!(self.in_flight.borrow_mut().remove(proposal));
            self.commits.borrow_mut().push(proposal.into());
            self.close(proposal);
        }
        fn watch(&self, worker: &FakeWorker) {
            *self.watched.borrow_mut() = Some(worker.claims.clone());
        }
    }
    impl Ledger for FakeLedger {
        fn me(&self) -> String {
            me()
        }
        async fn inbound_requests(&self) -> Result<Vec<Inbound>> {
            let closed = self.closed.borrow();
            Ok(self
                .inbound
                .iter()
                .filter(|r| !closed.contains(&r.id))
                .cloned()
                .collect())
        }
        async fn is_open(&self, proposal: &str) -> Result<bool> {
            Ok(self.inbound.iter().any(|r| r.id == proposal)
                && !self.closed.borrow().contains(proposal))
        }
        async fn balance(&self, _unit: &str) -> Result<ZFuel> {
            Ok(self.balance)
        }
        async fn unit_fees(&self) -> Result<Vec<UnitFee>> {
            Ok(self.fees.clone())
        }
        async fn commit(&self, proposal: &str) -> Result<String, CommitError> {
            // The chain refuses a second commit to one proposal.
            if self.commits.borrow().iter().any(|c| c == proposal) {
                return Err(CommitError::Refused(anyhow!("already committed")));
            }
            if self.in_flight.borrow().contains(proposal) {
                return Err(commit_error(
                    anyhow!(HEAD_MOVED).context("Failed to call zome"),
                ));
            }
            if self.landing.borrow_mut().remove(proposal) {
                self.commits.borrow_mut().push(proposal.into());
                self.close(proposal);
                return Err(commit_error(
                    anyhow!(HEAD_MOVED).context("Failed to call zome"),
                ));
            }
            if self.fail_commit {
                return Err(commit_error(
                    anyhow!(self.refusal).context("Failed to call zome"),
                ));
            }
            if self.commit_lands {
                self.commits.borrow_mut().push(proposal.into());
                self.close(proposal);
                return Err(CommitError::Undecided(anyhow!("Websocket error: Timeout")));
            }
            self.commits.borrow_mut().push(proposal.into());
            self.close(proposal);
            Ok(format!("commit-of-{proposal}"))
        }
        async fn reject(&self, proposal: &str, note: &str) -> Result<()> {
            if let Some(claims) = &*self.watched.borrow() {
                if let Some(c) = claims
                    .borrow()
                    .values()
                    .find(|c| c.status == "paid" && c.accepted.as_deref() == Some(proposal))
                {
                    panic!(
                        "rejected {proposal} on the ledger while it holds {}",
                        c.claim_id
                    );
                }
            }
            if self.reject_fails.contains(proposal) {
                anyhow::bail!("Failed to call zome: Source chain error: InvalidCommit error: no such proposal");
            }
            self.rejects
                .borrow_mut()
                .push((proposal.into(), note.into()));
            Ok(())
        }
    }

    /// A ledger whose commit to `stuck` never answers in time and never lands while the test
    /// runs: the payer sees it as undecided.
    struct StuckLedger {
        inner: FakeLedger,
        stuck: String,
    }
    impl Ledger for StuckLedger {
        fn me(&self) -> String {
            self.inner.me()
        }
        async fn inbound_requests(&self) -> Result<Vec<Inbound>> {
            self.inner.inbound_requests().await
        }
        async fn is_open(&self, proposal: &str) -> Result<bool> {
            self.inner.is_open(proposal).await
        }
        async fn balance(&self, unit: &str) -> Result<ZFuel> {
            self.inner.balance(unit).await
        }
        async fn unit_fees(&self) -> Result<Vec<UnitFee>> {
            self.inner.unit_fees().await
        }
        async fn commit(&self, proposal: &str) -> Result<String, CommitError> {
            if proposal == self.stuck {
                self.inner.in_flight.borrow_mut().insert(proposal.into());
                return Err(CommitError::Undecided(anyhow!("Websocket error: Timeout")));
            }
            self.inner.commit(proposal).await
        }
        async fn reject(&self, proposal: &str, note: &str) -> Result<()> {
            self.inner.reject(proposal, note).await
        }
    }

    /// With `refuse` set, every call answers that error, like a misconfigured worker. With
    /// `lose` set to (action, n), the n-th call (from 0) of that action changes the claim but
    /// its reply is lost. `served_key` is what `GET /v1/public-key` answers.
    struct FakeWorker {
        claims: Claims,
        calls: RefCell<Vec<(String, String, String)>>,
        refuse: Option<(&'static str, u16)>,
        lose: Option<(&'static str, usize)>,
        served_key: RefCell<String>,
    }
    impl FakeWorker {
        fn with_pending(claim_id: &str, amount: &str) -> Self {
            let w = Self {
                claims: Rc::new(RefCell::new(HashMap::new())),
                calls: RefCell::new(vec![]),
                refuse: None,
                lose: None,
                served_key: RefCell::new(hex::encode(signing_key().verifying_key().as_bytes())),
            };
            w.add_pending(claim_id, amount);
            w
        }
        fn add_pending(&self, claim_id: &str, amount: &str) {
            self.claims.borrow_mut().insert(
                claim_id.into(),
                Claim {
                    claim_id: claim_id.into(),
                    cert_id: "cert-1".into(),
                    agent_key: REQUESTER.into(),
                    dna_hash: "uhC0k".into(),
                    amount: amount.into(),
                    status: "pending".into(),
                    accepted: None,
                    expires_at: "2099-01-01T00:00:00.000Z".into(),
                    payload: "".into(),
                },
            );
        }
        fn set(&self, claim_id: &str, status: &str, accepted: Option<&str>) {
            let mut claims = self.claims.borrow_mut();
            let c = claims.get_mut(claim_id).unwrap();
            c.status = status.into();
            c.accepted = accepted.map(String::from);
        }
        fn expire(&self, claim_id: &str) {
            self.claims
                .borrow_mut()
                .get_mut(claim_id)
                .unwrap()
                .expires_at = "2020-01-01T00:00:00.000Z".into();
        }
        fn status(&self, claim_id: &str) -> String {
            self.claims.borrow()[claim_id].status.clone()
        }
        fn accepted(&self, claim_id: &str) -> Option<String> {
            self.claims.borrow()[claim_id].accepted.clone()
        }
        fn actions(&self) -> Vec<String> {
            self.calls.borrow().iter().map(|c| c.0.clone()).collect()
        }
    }
    impl Worker for FakeWorker {
        async fn call(&self, action: &str, claim_id: &str, detail: &str) -> Result<WorkerReply> {
            self.calls
                .borrow_mut()
                .push((action.into(), claim_id.into(), detail.into()));
            if let Some((code, status)) = self.refuse {
                return Ok(WorkerReply::Error {
                    code: code.into(),
                    message: "".into(),
                    status,
                });
            }
            if action == "low-balance" {
                return Ok(WorkerReply::Ok);
            }
            let mut claims = self.claims.borrow_mut();
            let Some(c) = claims.get_mut(claim_id) else {
                return Ok(WorkerReply::Error {
                    code: "unknown_claim".into(),
                    message: "".into(),
                    status: 404,
                });
            };
            // The transitions of the worker's src/agent-claims.ts, with the codes its routes send.
            let refused = |code: &str, message: &str, status: u16| {
                Ok(WorkerReply::Error {
                    code: code.into(),
                    message: message.into(),
                    status,
                })
            };
            let expired = DateTime::parse_from_rfc3339(&c.expires_at).unwrap() <= Utc::now();
            match (action, c.status.as_str()) {
                ("get", _) => {}
                ("accept", "pending") if expired => {
                    return refused("bad_request", "The claim expired", 400)
                }
                ("accept", "pending") => {
                    c.status = "paid".into();
                    c.accepted = Some(detail.into());
                }
                ("accept", "paid") if c.accepted.as_deref() == Some(detail) => {}
                ("accept", "paid") => {
                    return refused(
                        "already_accepted",
                        "Another proposal already paid this claim",
                        409,
                    )
                }
                ("accept", _) => return refused("bad_request", "The claim is rejected", 400),
                ("reopen", _) => panic!("the payer never gives a reservation back"),
                ("reject", "pending") => c.status = "rejected".into(),
                ("reject", "rejected") => {}
                ("reject", _) => {
                    return refused(
                        "already_accepted",
                        "Another proposal already paid this claim",
                        409,
                    )
                }
                _ => unreachable!(),
            }
            let nth = self.calls.borrow().iter().filter(|c| c.0 == action).count() - 1;
            if self.lose == Some((action, nth)) {
                anyhow::bail!("worker request: connection reset by peer");
            }
            Ok(WorkerReply::Claim(c.clone()))
        }
        async fn public_key_hex(&self) -> Result<String> {
            Ok(self.served_key.borrow().clone())
        }
    }

    fn signing_key() -> SigningKey {
        SigningKey::from_bytes(&[7u8; 32])
    }

    fn payer(sk: &SigningKey) -> Payer {
        Payer {
            unit_index: "0".into(),
            worker_pub: sk.verifying_key(),
        }
    }

    fn now() -> DateTime<Utc> {
        Utc::now()
    }

    const LATER: &str = "2099-01-01T00:00:00.000Z";

    #[test]
    fn charges_the_fee_the_network_defines() {
        let amount: ZFuel = "250".parse().unwrap();
        let fee_of = |fees: &[UnitFee]| fee(amount, "0", &me(), fees).unwrap().to_string();
        assert_eq!(fee_of(&one_percent()), "2.5");
        assert_eq!(fee_of(&[unit_fee(0, percent(1, 100), Some("1"))]), "1");
        assert_eq!(fee_of(&[unit_fee(1, percent(1, 100), None)]), "0");
        assert_eq!(fee_of(&[]), "0");
        let mut exempting = unit_fee(0, percent(1, 100), None);
        exempting.exempt_agents = vec![me_key()];
        assert_eq!(fee_of(&[exempting]), "0");
        // Any remainder rounds the fee away from zero, as the chain does.
        let tiny: ZFuel = "0.000001".parse().unwrap();
        assert_eq!(
            fee(tiny, "0", &me(), &one_percent()).unwrap().to_string(),
            "0.000001"
        );
    }

    #[tokio::test]
    async fn pays_a_valid_request_in_the_right_order() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
        assert!(report.failed.is_empty());
        assert_eq!(worker.actions(), vec!["get", "accept"]);
        assert_eq!(*ledger.commits.borrow(), vec!["uhCkkP1"]);
        assert!(ledger.rejects.borrow().is_empty());
        assert_eq!(worker.accepted("clm-1").as_deref(), Some("uhCkkP1"));
    }

    #[tokio::test]
    async fn rejects_an_expired_or_mismatched_request() {
        let sk = signing_key();
        let payer = payer(&sk);
        let expired = signed_note(&sk, "clm-1", REQUESTER, "250", "2020-01-01T00:00:00.000Z");
        let other = signed_note(&sk, "clm-2", "uhCAkOTHER", "250", LATER);
        let soon =
            (Utc::now() + TimeDelta::minutes(1)).to_rfc3339_opts(SecondsFormat::Millis, true);
        let almost = signed_note(&sk, "clm-3", REQUESTER, "250", &soon);
        let ledger = FakeLedger::new(
            vec![
                request("uhCkkP1", REQUESTER, "250", Some(&expired)),
                request("uhCkkP2", REQUESTER, "250", Some(&other)),
                request("uhCkkP3", REQUESTER, "250", Some("not a payload")),
                request("uhCkkP4", REQUESTER, "250", None),
                request("uhCkkP5", REQUESTER, "250", Some(&almost)),
            ],
            "1000",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        worker.add_pending("clm-2", "250");
        worker.add_pending("clm-3", "250");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert!(report.paid.is_empty());
        assert_eq!(report.rejected.len(), 4);
        // The claims that expired are rejected at the worker too, after a `get` shows this
        // proposal does not hold them. The payload another agent sent is not.
        assert_eq!(
            *worker.calls.borrow(),
            vec![
                ("get".to_string(), "clm-1".to_string(), "".to_string()),
                (
                    "reject".to_string(),
                    "clm-1".to_string(),
                    "the claim expires at 2020-01-01T00:00:00.000Z".to_string()
                ),
                ("get".to_string(), "clm-3".to_string(), "".to_string()),
                (
                    "reject".to_string(),
                    "clm-3".to_string(),
                    format!("the claim expires at {soon}")
                ),
            ]
        );
        assert_eq!(worker.status("clm-2"), "pending");
        assert_eq!(
            ledger
                .rejects
                .borrow()
                .iter()
                .map(|r| r.0.as_str())
                .collect::<Vec<_>>(),
            vec!["uhCkkP1", "uhCkkP2", "uhCkkP3", "uhCkkP5"]
        );
        assert!(ledger.commits.borrow().is_empty());
    }

    #[tokio::test]
    async fn does_not_pay_twice() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP9", REQUESTER, "250", Some(&note))],
            "1000",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        worker.set("clm-1", "paid", Some("uhCkkOther"));
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert!(report.paid.is_empty());
        assert_eq!(
            ledger.rejects.borrow()[0],
            ("uhCkkP9".to_string(), "already paid".to_string())
        );
        assert!(ledger.commits.borrow().is_empty());
    }

    #[tokio::test]
    async fn rejects_a_request_for_an_unknown_or_rejected_claim() {
        let sk = signing_key();
        let payer = payer(&sk);
        let unknown = signed_note(&sk, "clm-9", REQUESTER, "250", LATER);
        let rejected = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![
                request("uhCkkP1", REQUESTER, "250", Some(&unknown)),
                request("uhCkkP2", REQUESTER, "250", Some(&rejected)),
            ],
            "1000",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        worker.set("clm-1", "rejected", None);
        run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(worker.actions(), vec!["get", "get"]);
        assert_eq!(
            *ledger.rejects.borrow(),
            vec![
                ("uhCkkP1".to_string(), "unknown claim".to_string()),
                ("uhCkkP2".to_string(), "claim is not open".to_string()),
            ]
        );
    }

    /// A worker that refuses the payer itself (here as `forbidden`) stops the tick: to go on
    /// would reject every user's request for the payer's own fault.
    #[tokio::test]
    async fn stops_the_tick_on_a_worker_error_it_does_not_expect() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![
                request("uhCkkP1", REQUESTER, "250", Some(&note)),
                request("uhCkkP2", REQUESTER, "250", Some(&note)),
            ],
            "1000",
        );
        let mut worker = FakeWorker::with_pending("clm-1", "250");
        worker.refuse = Some(("forbidden", 403));
        let e = run_once(&payer, &ledger, &worker, now()).await.unwrap_err();
        assert!(halts(&e), "{e:#}");
        assert_eq!(
            worker.actions(),
            vec!["get"],
            "the second proposal is not reached"
        );
        assert!(ledger.rejects.borrow().is_empty());
        assert!(ledger.commits.borrow().is_empty());
    }

    /// Answers every call with a 2xx and no claim, as `WorkerClient` does for an unparseable body.
    struct BareWorker;
    impl Worker for BareWorker {
        async fn call(&self, _action: &str, _claim_id: &str, _detail: &str) -> Result<WorkerReply> {
            Ok(WorkerReply::Ok)
        }
        async fn public_key_hex(&self) -> Result<String> {
            Ok(hex::encode(signing_key().verifying_key().as_bytes()))
        }
    }

    #[tokio::test]
    async fn stops_the_tick_on_a_reply_with_no_claim() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        let e = run_once(&payer, &ledger, &BareWorker, now())
            .await
            .unwrap_err();
        assert!(halts(&e), "{e:#}");
        assert!(ledger.rejects.borrow().is_empty());
        assert!(ledger.commits.borrow().is_empty());
    }

    /// A payload the worker signed for another unit than this payer pays is the operator's
    /// mistake on one side or the other, so the tick stops instead of rejecting the user.
    #[tokio::test]
    async fn stops_the_tick_when_the_payload_unit_is_not_the_payers() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note_in_unit(&sk, "clm-1", REQUESTER, "250", "1", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        let e = run_once(&payer, &ledger, &worker, now()).await.unwrap_err();
        assert!(halts(&e), "{e:#}");
        assert!(format!("{e:#}").contains("unit 1"), "{e:#}");
        assert!(worker.actions().is_empty());
        assert!(ledger.rejects.borrow().is_empty());
    }

    /// A payload the pinned key does not verify is rejected as forged, unless the worker now
    /// serves another key: then every payload would fail, and the tick stops.
    #[tokio::test]
    async fn a_bad_signature_is_the_users_fault_only_while_the_worker_keeps_its_key() {
        let sk = signing_key();
        let payer = payer(&sk);
        let other = SigningKey::from_bytes(&[8u8; 32]);
        let note = signed_note(&other, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.rejected.len(), 1);
        assert_eq!(ledger.rejects.borrow()[0].1, "voucher payload invalid");

        *worker.served_key.borrow_mut() = hex::encode(other.verifying_key().as_bytes());
        ledger.rejects.borrow_mut().clear();
        let e = run_once(&payer, &ledger, &worker, now()).await.unwrap_err();
        assert!(halts(&e), "{e:#}");
        assert!(ledger.rejects.borrow().is_empty());
    }

    /// An error on one proposal is reported and leaves the others to be paid.
    #[tokio::test]
    async fn one_failing_proposal_does_not_stop_the_others() {
        let sk = signing_key();
        let payer = payer(&sk);
        let bad = signed_note(&sk, "clm-9", REQUESTER, "250", LATER);
        let good = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let mut ledger = FakeLedger::new(
            vec![
                request("uhCkkP1", REQUESTER, "250", Some(&bad)),
                request("uhCkkP2", REQUESTER, "250", Some(&good)),
            ],
            "1000",
        );
        ledger.reject_fails.insert("uhCkkP1".into());
        let worker = FakeWorker::with_pending("clm-1", "250");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.failed.len(), 1);
        assert_eq!(report.failed[0].0, "uhCkkP1");
        assert!(
            report.failed[0].1.contains("no such proposal"),
            "{}",
            report.failed[0].1
        );
        assert_eq!(report.paid, vec!["clm-1"]);
        assert_eq!(*ledger.commits.borrow(), vec!["uhCkkP2"]);
    }

    /// A worker that cannot be reached stops the tick, and the error is one the daemon leaves
    /// alone (no conductor reconnect).
    #[tokio::test]
    async fn stops_the_tick_when_the_worker_cannot_be_reached() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        let mut worker = FakeWorker::with_pending("clm-1", "250");
        worker.lose = Some(("get", 0));
        let e = run_once(&payer, &ledger, &worker, now()).await.unwrap_err();
        assert!(halts(&e), "{e:#}");
        assert!(is_worker_transport_error(&e));
    }

    #[tokio::test]
    async fn leaves_room_for_the_fee_and_reports_a_low_balance() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "252",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert!(report.paid.is_empty());
        assert_eq!(
            report.low_balance,
            Some(("252".to_string(), "252.5".to_string()))
        );
        assert_eq!(
            worker.calls.borrow().last().unwrap(),
            &(
                "low-balance".to_string(),
                "-".to_string(),
                "252/252.5".to_string()
            )
        );
        assert!(ledger.commits.borrow().is_empty());
        assert_eq!(worker.status("clm-1"), "pending");
    }

    /// With no fee defined on the unit, the amount alone is checked.
    #[tokio::test]
    async fn pays_the_bare_amount_where_the_network_charges_no_fee() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let mut ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "250",
        );
        ledger.fees = vec![];
        let worker = FakeWorker::with_pending("clm-1", "250");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
    }

    /// A refused commit leaves the claim reserved by this proposal: the next tick tries again,
    /// with no second accept. Nothing is given back to the worker.
    #[tokio::test]
    async fn keeps_the_claim_reserved_when_the_commit_is_refused() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let mut ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        ledger.fail_commit = true;
        let worker = FakeWorker::with_pending("clm-1", "250");
        ledger.watch(&worker);
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert!(report.paid.is_empty());
        assert_eq!(report.skipped.len(), 1);
        assert!(report.skipped[0].1.starts_with("commit refused"));
        assert_eq!(worker.actions(), vec!["get", "accept"]);
        assert_eq!(worker.status("clm-1"), "paid");
        assert_eq!(worker.accepted("clm-1").as_deref(), Some("uhCkkP1"));

        ledger.fail_commit = false;
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
        assert_eq!(worker.actions(), vec!["get", "accept", "get"]);
        assert_eq!(*ledger.commits.borrow(), vec!["uhCkkP1"]);
    }

    /// A commit refused for lack of funds after the claim was reserved: the claim stays
    /// reserved, and the next tick reports the low balance instead of trying the commit.
    #[tokio::test]
    async fn a_reserved_claim_waits_for_the_balance() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let mut ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "100",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        ledger.watch(&worker);
        worker.set("clm-1", "paid", Some("uhCkkP1"));
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert!(report.paid.is_empty());
        assert_eq!(
            report.low_balance,
            Some(("100".to_string(), "252.5".to_string()))
        );
        assert_eq!(worker.actions(), vec!["get", "low-balance"]);
        assert_eq!(worker.accepted("clm-1").as_deref(), Some("uhCkkP1"));

        ledger.balance = "1000".parse().unwrap();
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
        assert_eq!(*ledger.commits.borrow(), vec!["uhCkkP1"]);
    }

    #[tokio::test]
    async fn reports_a_negative_balance_as_zero() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "-0.5",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(
            report.low_balance,
            Some(("0".to_string(), "252.5".to_string()))
        );
        assert_eq!(worker.calls.borrow().last().unwrap().2, "0/252.5");
    }

    #[test]
    fn tells_an_undecided_commit_from_a_refused_one() {
        let undecided = [
            anyhow!("Websocket error: Timeout").context("Failed to call zome"),
            anyhow!("Websocket closed: No connection").context("Failed to call zome"),
            anyhow!("Source chain error: deadline has elapsed").context("Failed to call zome"),
            anyhow!("Connection reset without closing handshake").context("Failed to call zome"),
            anyhow!("invalid type").context("Failed to deserialize response"),
        ];
        for e in undecided {
            assert!(matches!(commit_error(e), CommitError::Undecided(_)));
        }
        for text in [HEAD_MOVED, INVALID_COMMIT, LINK_GONE] {
            let e = anyhow!(text).context("Failed to call zome");
            assert!(matches!(commit_error(e), CommitError::Refused(_)), "{text}");
        }
    }

    #[tokio::test]
    async fn commits_an_expired_claim_this_proposal_reserved() {
        let sk = signing_key();
        let payer = payer(&sk);
        let expired = "2020-01-01T00:00:00.000Z";
        let mine = signed_note(&sk, "clm-1", REQUESTER, "250", expired);
        let theirs = signed_note(&sk, "clm-2", REQUESTER, "250", expired);
        let ledger = FakeLedger::new(
            vec![
                request("uhCkkP1", REQUESTER, "250", Some(&mine)),
                request("uhCkkP2", REQUESTER, "250", Some(&theirs)),
            ],
            "1000",
        );
        // clm-1 is reserved by this proposal (reserved before it expired, the commit never
        // ran), so it is committed. clm-2 is reserved by another proposal, which this one must
        // leave alone.
        let worker = FakeWorker::with_pending("clm-1", "250");
        worker.add_pending("clm-2", "250");
        ledger.watch(&worker);
        worker.set("clm-1", "paid", Some("uhCkkP1"));
        worker.set("clm-2", "paid", Some("uhCkkOther"));
        worker.expire("clm-1");
        worker.expire("clm-2");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
        assert_eq!(report.rejected.len(), 1);
        assert_eq!(worker.actions(), vec!["get", "get", "reject"]);
        assert_eq!(*ledger.commits.borrow(), vec!["uhCkkP1"]);
        assert_eq!(worker.status("clm-1"), "paid");
        assert_eq!(worker.status("clm-2"), "paid");
        assert_eq!(worker.accepted("clm-2").as_deref(), Some("uhCkkOther"));
        assert_eq!(
            ledger
                .rejects
                .borrow()
                .iter()
                .map(|r| r.0.as_str())
                .collect::<Vec<_>>(),
            vec!["uhCkkP2"]
        );
    }

    /// An expired claim this proposal reserved, whose commit the rules refuse with the
    /// proposal open: the claim stays reserved and the commit is tried again next tick.
    #[tokio::test]
    async fn keeps_an_expired_reserved_claim_whose_commit_is_refused() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", "2020-01-01T00:00:00.000Z");
        let mut ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        ledger.fail_commit = true;
        ledger.refusal = INVALID_COMMIT;
        let worker = FakeWorker::with_pending("clm-1", "250");
        ledger.watch(&worker);
        worker.set("clm-1", "paid", Some("uhCkkP1"));
        worker.expire("clm-1");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.skipped.len(), 1);
        assert_eq!(worker.actions(), vec!["get"]);
        assert_eq!(worker.status("clm-1"), "paid");
        assert!(ledger.rejects.borrow().is_empty());

        ledger.fail_commit = false;
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
        assert_eq!(worker.actions(), vec!["get", "get"]);
    }

    /// An expired claim this proposal reserved, whose earlier commit lands as this tick tries
    /// again: the retry is refused, the proposal is closed, and the claim stays paid.
    #[tokio::test]
    async fn counts_an_expired_reserved_claim_paid_when_its_earlier_commit_lands() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", "2020-01-01T00:00:00.000Z");
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        ledger.landing.borrow_mut().insert("uhCkkP1".into());
        let worker = FakeWorker::with_pending("clm-1", "250");
        ledger.watch(&worker);
        worker.set("clm-1", "paid", Some("uhCkkP1"));
        worker.expire("clm-1");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
        assert_eq!(worker.actions(), vec!["get"]);
        assert_eq!(worker.status("clm-1"), "paid");
        assert!(ledger.rejects.borrow().is_empty());
    }

    /// The payer stopped after the accept, before the commit. The next tick commits, with no
    /// second accept.
    #[tokio::test]
    async fn next_tick_commits_a_claim_reserved_before_a_crash() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        worker.set("clm-1", "paid", Some("uhCkkP1"));
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
        assert_eq!(*ledger.commits.borrow(), vec!["uhCkkP1"]);
        assert_eq!(worker.actions(), vec!["get"]);
        assert_eq!(worker.accepted("clm-1").as_deref(), Some("uhCkkP1"));
    }

    /// The accept landed at the worker but its reply was lost. The tick stops (the worker is
    /// unreachable), and the next tick finds the claim reserved and commits.
    #[tokio::test]
    async fn next_tick_commits_a_claim_whose_accept_reply_was_lost() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        let mut worker = FakeWorker::with_pending("clm-1", "250");
        ledger.watch(&worker);
        worker.lose = Some(("accept", 0));
        assert!(run_once(&payer, &ledger, &worker, now()).await.is_err());
        assert_eq!(worker.accepted("clm-1").as_deref(), Some("uhCkkP1"));
        assert!(ledger.commits.borrow().is_empty());

        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
        assert_eq!(worker.actions(), vec!["get", "accept", "get"]);
        assert_eq!(*ledger.commits.borrow(), vec!["uhCkkP1"]);
    }

    /// The commit landed but its call timed out. The proposal is left for the next tick,
    /// which no longer sees it, since the commit closed it.
    #[tokio::test]
    async fn next_tick_leaves_a_commit_that_timed_out_and_landed() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let mut ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        ledger.commit_lands = true;
        let worker = FakeWorker::with_pending("clm-1", "250");
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.skipped.len(), 1);
        assert!(report.skipped[0].1.starts_with("commit undecided"));
        assert_eq!(worker.actions(), vec!["get", "accept"]);

        ledger.commit_lands = false;
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert!(report.paid.is_empty() && report.rejected.is_empty() && report.skipped.is_empty());
        assert_eq!(worker.actions(), vec!["get", "accept"]);
        assert_eq!(*ledger.commits.borrow(), vec!["uhCkkP1"]);
        assert!(ledger.rejects.borrow().is_empty());
        assert_eq!(worker.status("clm-1"), "paid");
        assert_eq!(worker.accepted("clm-1").as_deref(), Some("uhCkkP1"));
    }

    /// A commit still running on the conductor when the next tick starts. The retry is refused
    /// (the chain head moved), the proposal is still open, and the claim is left reserved:
    /// nothing is given back, and nothing is rejected. When the first commit lands, the
    /// proposal closes and the claim is paid once.
    #[tokio::test]
    async fn a_commit_still_running_at_the_next_tick_is_left_alone() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = StuckLedger {
            inner: FakeLedger::new(
                vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
                "1000",
            ),
            stuck: "uhCkkP1".into(),
        };
        let worker = FakeWorker::with_pending("clm-1", "250");
        ledger.inner.watch(&worker);
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert!(report.skipped[0].1.starts_with("commit undecided"));

        // The next tick, while the first commit still runs.
        let report = run_once(&payer, &ledger.inner, &worker, now())
            .await
            .unwrap();
        assert!(report.paid.is_empty());
        assert!(report.skipped[0].1.starts_with("commit refused"));
        assert_eq!(worker.actions(), vec!["get", "accept", "get"]);
        assert_eq!(worker.accepted("clm-1").as_deref(), Some("uhCkkP1"));
        assert!(ledger.inner.rejects.borrow().is_empty());

        ledger.inner.land("uhCkkP1");
        let report = run_once(&payer, &ledger.inner, &worker, now())
            .await
            .unwrap();
        assert!(report.paid.is_empty() && report.skipped.is_empty() && report.rejected.is_empty());
        assert_eq!(*ledger.inner.commits.borrow(), vec!["uhCkkP1"]);
        assert_eq!(worker.status("clm-1"), "paid");
    }

    /// The earlier undecided commit lands while this tick runs, with the balance spent by it:
    /// the retry is refused, the proposal is closed, and the claim stays paid.
    #[tokio::test]
    async fn counts_a_reserved_claim_paid_when_its_earlier_commit_lands() {
        let sk = signing_key();
        let payer = payer(&sk);
        let note = signed_note(&sk, "clm-1", REQUESTER, "250", LATER);
        let ledger = FakeLedger::new(
            vec![request("uhCkkP1", REQUESTER, "250", Some(&note))],
            "1000",
        );
        ledger.landing.borrow_mut().insert("uhCkkP1".into());
        let worker = FakeWorker::with_pending("clm-1", "250");
        worker.set("clm-1", "paid", Some("uhCkkP1"));
        let report = run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(report.paid, vec!["clm-1"]);
        assert_eq!(worker.actions(), vec!["get"]);
        assert_eq!(worker.status("clm-1"), "paid");
        assert!(ledger.rejects.borrow().is_empty());
    }

    /// Every ledger reject is for a proposal that holds no reservation: an undecodable payload,
    /// a claim unknown, rejected or held by another proposal, or a payload another agent sent.
    /// An expired claim this proposal holds is committed, not rejected. The watched ledger
    /// panics on a reject of a proposal that holds its claim, and the worker panics on a
    /// reopen.
    #[tokio::test]
    async fn never_rejects_a_proposal_that_holds_the_reservation() {
        let sk = signing_key();
        let payer = payer(&sk);
        let expired = "2020-01-01T00:00:00.000Z";
        let note = |claim: &str, agent: &str, expires: &str| {
            signed_note(&sk, claim, agent, "250", expires)
        };
        let ledger = FakeLedger::new(
            vec![
                request(
                    "uhCkkP1",
                    REQUESTER,
                    "250",
                    Some(&note("clm-1", REQUESTER, expired)),
                ),
                request(
                    "uhCkkP2",
                    REQUESTER,
                    "250",
                    Some(&note("clm-2", REQUESTER, expired)),
                ),
                request("uhCkkP3", REQUESTER, "250", Some("not a payload")),
                request(
                    "uhCkkP4",
                    REQUESTER,
                    "250",
                    Some(&note("clm-9", REQUESTER, LATER)),
                ),
                request(
                    "uhCkkP5",
                    REQUESTER,
                    "250",
                    Some(&note("clm-5", REQUESTER, LATER)),
                ),
                request(
                    "uhCkkP6",
                    REQUESTER,
                    "250",
                    Some(&note("clm-6", REQUESTER, LATER)),
                ),
                request(
                    "uhCkkP7",
                    REQUESTER,
                    "250",
                    Some(&note("clm-7", "uhCAkOTHER", LATER)),
                ),
                request(
                    "uhCkkP8",
                    REQUESTER,
                    "250",
                    Some(&note("clm-8", REQUESTER, LATER)),
                ),
                request(
                    "uhCkkP9",
                    REQUESTER,
                    "250",
                    Some(&note("clm-1", REQUESTER, LATER)),
                ),
            ],
            "1000",
        );
        let worker = FakeWorker::with_pending("clm-1", "250");
        for c in ["clm-2", "clm-5", "clm-6", "clm-7", "clm-8"] {
            worker.add_pending(c, "250");
        }
        ledger.watch(&worker);
        worker.set("clm-1", "paid", Some("uhCkkP1"));
        worker.expire("clm-1");
        worker.set("clm-2", "paid", Some("uhCkkOther"));
        worker.expire("clm-2");
        worker.set("clm-5", "rejected", None);
        worker.set("clm-6", "paid", Some("uhCkkOther"));
        worker.set("clm-8", "paid", Some("uhCkkP8"));
        run_once(&payer, &ledger, &worker, now()).await.unwrap();
        assert_eq!(
            ledger
                .rejects
                .borrow()
                .iter()
                .map(|r| r.0.as_str())
                .collect::<Vec<_>>(),
            vec!["uhCkkP2", "uhCkkP3", "uhCkkP4", "uhCkkP5", "uhCkkP6", "uhCkkP7", "uhCkkP9"]
        );
        // The reserved claims are paid, not rejected.
        assert_eq!(*ledger.commits.borrow(), vec!["uhCkkP1", "uhCkkP8"]);
        assert_eq!(worker.status("clm-1"), "paid");
        assert_eq!(worker.status("clm-7"), "pending");
    }
}
