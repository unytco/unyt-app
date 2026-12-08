use crate::rhai_engine::host_calls::{last_run, ENTRY_BYTES_PER_CHARGE, MAX_HOST_CALLS};
use crate::rhai_engine::tests::host_error_propagation::records_answer_with;
use crate::rhai_engine::tests::{
    assert_defers_as, assert_judges_invalid, blob_record, blob_record_as,
    holding_most_of_the_budget, run,
};
use crate::rhai_engine::RhaiEngineOutput;
use crate::test_errors::host_short_circuit;
use crate::test_support::chain::{altered, TestChain};
use crate::test_support::evidence::*;
use crate::types::entries::migration::close::ClosingStateSummary;
use crate::types::entries::{Accept, DataBlob, DeclaredEntryType, Reject, RejectHash, RAVE};
use crate::types::{
    RAVEInput, RAVEInputHandler, RAVEInputStdPayload, RAVEInputStdPayloadInner, RAVEOutput, UnitMap,
};
use crate::utils::is_deferrable_host_error;
use ::hdk::hdk::set_hdk;
use ::hdk::prelude::MockHdkT;
use hdi::prelude::*;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;

pub(crate) fn unresolvable(hash: ActionHash) -> impl FnOnce(&mut MockHdkT) {
    move |mock| {
        mock.expect_must_get_valid_record()
            .withf(move |input| input.0 == hash)
            .returning(|_| Err(host_short_circuit()));
    }
}

fn computed(script: &str) -> ExternResult<Value> {
    Ok(run(&format!(
        r#"let read = {script}; if read == () {{ read = "none"; }} #{{ "output": #{{ "computed_values": #{{ "read": read }} }} }}"#
    ))?
    .output
    .computed_values
    .expect("the script reports")["read"]
        .clone())
}

fn finding(commitment: &ActionHash, close: &ActionHash) -> String {
    format!(r#"find_accept_or_reject_before_close("{commitment}", "{close}")"#)
}

/// `"none"` for no answer.
fn answer(commitment: &ActionHash, close: &ActionHash) -> ExternResult<Value> {
    computed(&finding(commitment, close))
}

fn find(commitment: &ActionHash, close: &ActionHash) -> ExternResult<RhaiEngineOutput> {
    run(&format!("{}; #{{}}", finding(commitment, close)))
}

fn answered(id: &ActionHash, kind: &str) -> Value {
    json!({ "id": id.to_string(), "kind": kind })
}

fn at(chain: &TestChain, seq: usize) -> ActionHash {
    chain.records()[seq].action_address().clone()
}

fn shortcircuits() -> WasmErrorInner {
    WasmErrorInner::HostShortCircuit(Vec::new())
}

// ---------------------------------------------------------------------------
// get_commitment
// ---------------------------------------------------------------------------

#[test]
fn a_commitment_reads_as_what_it_committed_and_debited_holds_its_monetary_payouts() {
    // 10 of the base unit and 7 of the lane's unit paid out, 3 of unit 2 asked
    // for in return. A measurement unit is never debited.
    let victim = victim(UnitMap::from(vec![
        (0, "-10"),
        (1, "-5"),
        (2, "3"),
        (3, "-7"),
    ]));
    serve(&victim, vec![], |_| {});

    let read = computed(&format!(r#"get_commitment("{}")"#, victim.commitment))
        .expect("the commitment reads");

    assert_eq!(
        read,
        json!({
            "id": victim.commitment.to_string(),
            "author": agent(ALICE).to_string(),
            "counterparty": agent(BOB).to_string(),
            "committed_at": millis(COMMITTED).to_string(),
            "amount": { "0": "-10", "1": "-5", "2": "3", "3": "-7" },
            "debited": { "0": "10", "3": "7" },
            "fee": { "0": "1" },
            "global_definition": victim.definitions.global.to_string(),
            "lane_definitions": [victim.definitions.lane.to_string()],
        })
    );
}

#[test]
fn a_record_its_author_did_not_commit_as_a_commitment_is_refused() {
    let victim = a_victim();
    serve(&victim, vec![], |_| {});
    let not_one = at(&victim.chain, 1);
    assert_judges_invalid(
        run(&format!(r#"get_commitment("{not_one}")"#)),
        "lives at entry def index",
    );
}

#[test]
fn a_commitment_whose_activity_is_not_held_defers() {
    let victim = a_victim();
    serve(&victim, vec![], |mock| {
        mock.expect_must_get_agent_activity()
            .withf(|input| input.author == agent(ALICE))
            .returning(|_| Err(host_short_circuit()));
    });
    assert_defers_as(
        run(&format!(r#"get_commitment("{}")"#, victim.commitment)),
        shortcircuits(),
    );
}

#[test]
fn reading_a_commitment_is_charged_per_read() {
    let victim = victim(UnitMap::from(vec![(0, "-10"), (1, "-5"), (3, "-7")]));
    serve(&victim, vec![], |_| {});
    computed(&format!(r#"get_commitment("{}")"#, victim.commitment)).expect("it reads");
    assert_eq!(
        last_run::calls(),
        1 + 2 + 2 + 3,
        "the call, the commitment and its activity, the definitions it cites, and a unit definition per unit"
    );
}

// ---------------------------------------------------------------------------
// find_accept_or_reject_before_close: what it finds
// ---------------------------------------------------------------------------

#[test]
fn a_commitment_its_counterparty_never_answered_has_no_answer() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    bob.fill(3, millis(ANSWERED));
    let close = closed(&mut bob, CLOSED);
    let mut early = counterparty(BOB);
    let early_close = closed(&mut early, BEFORE);
    for (chain, close) in [(bob, close), (early, early_close)] {
        serve(&victim, vec![chain], |_| {});
        assert_eq!(answer(&victim.commitment, &close), Ok(json!("none")));
    }
}

/// At the commitment's own time, the earliest an answer may be, and past the
/// walk's first read.
#[test]
fn the_accept_or_the_reject_of_the_commitment_is_its_answer() {
    let victim = a_victim();
    for above in [2, 100] {
        for kind in ["accept", "reject"] {
            let mut bob = counterparty(BOB);
            let answer_record = if kind == "accept" {
                bob.push_entry::<Accept>(millis(COMMITTED), accept_of(&victim.commitment))
            } else {
                bob.push_entry::<Reject>(
                    millis(COMMITTED),
                    reject_of(RejectHash::Commitment(victim.commitment.clone())),
                )
            };
            bob.fill(above, millis(ANSWERED));
            let close = closed(&mut bob, CLOSED);
            serve(&victim, vec![bob], |_| {});
            assert_eq!(
                answer(&victim.commitment, &close),
                Ok(answered(answer_record.action_address(), kind)),
                "{kind} under {above} actions"
            );
        }
    }
}

#[test]
fn answers_to_anything_else_are_not_its_answer() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    bob.push_entry::<Accept>(millis(ANSWERED), accept_of(&another_commitment()));
    bob.push_entry::<Reject>(
        millis(ANSWERED),
        reject_of(RejectHash::Commitment(another_commitment())),
    );
    bob.push_entry::<Reject>(
        millis(ANSWERED),
        reject_of(RejectHash::Proposal(victim.commitment.clone())),
    );
    let close = closed(&mut bob, CLOSED);
    serve(&victim, vec![bob], |_| {});
    assert_eq!(answer(&victim.commitment, &close), Ok(json!("none")));
}

#[test]
fn the_walk_stops_at_the_commitments_time() {
    // An Accept of it dated before it, which validation refuses, is never
    // fetched.
    let victim = a_victim();
    let mut bob = TestChain::new(agent(BOB));
    bob.push_entry::<Accept>(millis(BEFORE), accept_of(&victim.commitment));
    bob.fill(3, millis(BEFORE));
    bob.fill(3, millis(ANSWERED));
    let close = closed(&mut bob, CLOSED);
    let reads = serve(&victim, vec![bob], |_| {});
    assert_eq!(answer(&victim.commitment, &close), Ok(json!("none")));
    assert_eq!(
        reads.counts(),
        (2, 3, 0),
        "the commitment's activity and one walk, and the commitment, the close and its summary"
    );
}

// ---------------------------------------------------------------------------
// find_accept_or_reject_before_close: the close it takes
// ---------------------------------------------------------------------------

#[test]
fn a_close_is_refused_unless_it_is_the_counterpartys_close_directly_after_their_summary() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    bob.fill(1, millis(ANSWERED));
    let summary_then_close = closed(&mut bob, CLOSED);
    let summary = at(&bob, bob.len() - 2);
    let mut unsummarised = counterparty(BOB);
    let bare_close = closed_without_summary(&mut unsummarised, CLOSED);
    let mut older = counterparty(BOB);
    let older_close = closed_without_summary(&mut older, BEFORE);
    let mut gapped = counterparty(BOB);
    gapped.push(
        millis(ANSWERED),
        creating::<ClosingStateSummary>(),
        RecordEntry::NA,
    );
    gapped.fill(1, millis(ANSWERED));
    let gapped_close = closed_without_summary(&mut gapped, CLOSED);
    let mut carol = counterparty(CAROL);
    let carols_close = closed(&mut carol, CLOSED);
    let not_after_a_summary = "does not directly follow a ClosingStateSummary";
    let cases = [
        (bob.clone(), summary, "is not a CloseChain"),
        (carol, carols_close, "is not a CloseChain"),
        (unsummarised, bare_close, not_after_a_summary),
        (older, older_close, not_after_a_summary),
        (gapped, gapped_close, not_after_a_summary),
    ];
    for (chain, close, refusal) in cases {
        let reads = serve(&victim, vec![chain], |_| {});
        assert_judges_invalid(find(&victim.commitment, &close), refusal);
        assert_eq!(
            reads.counts().0,
            1,
            "only the commitment's activity is read"
        );
    }
    serve(&victim, vec![bob], |_| {});
    assert_eq!(
        answer(&victim.commitment, &summary_then_close),
        Ok(json!("none"))
    );
}

/// Bob's accept, 64 actions and close, all dated before the commitment, so the
/// walk's first read of 64 ends short of the step back.
fn backdated(victim: &Victim, summary: bool) -> (TestChain, ActionHash) {
    let mut bob = counterparty(BOB);
    bob.push_entry::<Accept>(millis(ANSWERED), accept_of(&victim.commitment));
    bob.fill(64, millis(BEFORE));
    let close = if summary {
        closed(&mut bob, BEFORE)
    } else {
        closed_without_summary(&mut bob, BEFORE)
    };
    (bob, close)
}

#[test]
fn a_backdated_chain_is_refused_without_its_summary_and_defers_on_one_not_valid() {
    let victim = a_victim();
    let (bob, close) = backdated(&victim, false);
    serve(&victim, vec![bob], |_| {});
    assert_judges_invalid(
        find(&victim.commitment, &close),
        "does not directly follow a ClosingStateSummary",
    );

    let (bob, close) = backdated(&victim, true);
    let summary = at(&bob, bob.len() - 2);
    serve(&victim, vec![bob.clone()], unresolvable(summary));
    assert_defers_as(find(&victim.commitment, &close), shortcircuits());

    // A tripwire: the summary's own validation refuses this chain
    // (`migration_close.rs`, `invalid_when_the_chain_steps_back_in_time_63_actions_below`).
    serve(&victim, vec![bob], |_| {});
    assert_eq!(answer(&victim.commitment, &close), Ok(json!("none")));
}

// ---------------------------------------------------------------------------
// find_accept_or_reject_before_close: what it cannot read
// ---------------------------------------------------------------------------

fn a_counterparty() -> (TestChain, ActionHash) {
    let mut bob = counterparty(BOB);
    bob.fill(3, millis(ANSWERED));
    let close = closed(&mut bob, CLOSED);
    (bob, close)
}

fn bobs_walks_answer(
    bob: &TestChain,
    answer: fn(Vec<AgentActivity>) -> ExternResult<Vec<AgentActivity>>,
) -> impl FnOnce(&mut MockHdkT) {
    let served = bob.clone();
    move |mock| {
        mock.expect_must_get_agent_activity()
            .withf(|input| input.author == agent(BOB))
            .returning(move |input| {
                answer(served.answer(&input.chain_filter).expect("on the chain"))
            });
    }
}

#[test]
fn a_walk_it_cannot_complete_is_refused() {
    let victim = a_victim();
    let (bob, close) = a_counterparty();
    serve(
        &victim,
        vec![bob.clone()],
        bobs_walks_answer(&bob, |mut walk| {
            walk[3].action = altered(&walk[3].action, |header| header.action_seq += 1);
            Ok(walk)
        }),
    );
    assert_judges_invalid(find(&victim.commitment, &close), "chain holds it at");

    let mut back = counterparty(BOB);
    back.fill(1, millis(ANSWERED + 10));
    back.fill(1, millis(ANSWERED));
    let close = closed(&mut back, CLOSED);
    serve(&victim, vec![back], |_| {});
    assert_judges_invalid(find(&victim.commitment, &close), "runs back in time");
}

#[test]
fn a_read_of_the_counterparty_this_node_cannot_complete_defers() {
    let victim = a_victim();
    let (bob, close) = a_counterparty();
    for walks in [
        (|_| Err(host_short_circuit()))
            as fn(Vec<AgentActivity>) -> ExternResult<Vec<AgentActivity>>,
        |walk| Ok(walk[..2].to_vec()),
    ] {
        serve(&victim, vec![bob.clone()], bobs_walks_answer(&bob, walks));
        let deferred = find(&victim.commitment, &close).expect_err("the walk is incomplete");
        assert!(is_deferrable_host_error(&deferred), "{deferred:?}");
    }
    let mut answering = counterparty(BOB);
    let accept = answering
        .push_entry::<Accept>(millis(ANSWERED), accept_of(&another_commitment()))
        .action_address()
        .clone();
    let answered_close = closed(&mut answering, CLOSED);
    for (chain, close, unread) in [
        (bob, close.clone(), close),
        (answering, answered_close, accept),
    ] {
        serve(&victim, vec![chain], unresolvable(unread));
        assert_defers_as(find(&victim.commitment, &close), shortcircuits());
    }
}

#[test]
fn an_answer_that_will_not_decode_is_refused() {
    let blob = Entry::try_from(DataBlob::new(Vec::new(), None, vec![])).expect("a blob");
    for declared in [creating::<Accept>(), creating::<Reject>()] {
        let victim = a_victim();
        let mut bob = counterparty(BOB);
        bob.push(
            millis(ANSWERED),
            declared,
            RecordEntry::Present(blob.clone()),
        );
        let close = closed(&mut bob, CLOSED);
        let reads = serve(&victim, vec![bob], |_| {});
        assert_judges_invalid(find(&victim.commitment, &close), "missing field");
        assert_eq!(reads.counts().1, 4, "the answer was fetched");
    }
}

#[test]
fn a_script_that_catches_a_refusal_is_refused_all_the_same() {
    let victim = a_victim();
    let (bob, close) = a_counterparty();
    let summary = at(&bob, bob.len() - 2);
    let not_one = at(&victim.chain, 1);
    let base_point = "5866666666666666666666666666666666666666666666666666666666666666";
    for (read, refusal) in [
        (finding(&victim.commitment, &summary), "is not a CloseChain"),
        (
            format!(r#"get_commitment("{not_one}")"#),
            "lives at entry def index",
        ),
        (
            not_a_public_key(base_point),
            "is a point of Ed25519's curve",
        ),
        (
            hash_of_record(&agent(BOB), &victim.commitment),
            ANOTHER_CORE,
        ),
    ] {
        serve(&victim, vec![bob.clone()], |_| {});
        assert_judges_invalid(
            run(&format!(
                r#"let read = (); try {{ read = {read}; }} catch {{}} #{{ "output": #{{}} }}"#
            )),
            refusal,
        );
        assert_judges_invalid(
            run(&format!(
                r#"let a = [1, 2]; a.sort(|x, y| {{ {read}; 0 }}); #{{ "output": #{{}} }}"#
            )),
            refusal,
        );
    }
    serve(&victim, vec![bob], |_| {});
    assert_eq!(answer(&victim.commitment, &close), Ok(json!("none")));
}

// ---------------------------------------------------------------------------
// find_accept_or_reject_before_close: what it costs
// ---------------------------------------------------------------------------

#[test]
fn the_walk_is_charged_per_read_and_per_answer_it_reads() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    bob.push_entry::<Accept>(millis(ANSWERED), accept_of(&another_commitment()));
    bob.push_entry::<Reject>(
        millis(ANSWERED),
        reject_of(RejectHash::Commitment(another_commitment())),
    );
    bob.fill(100, millis(ANSWERED));
    let close = closed(&mut bob, CLOSED);
    serve(&victim, vec![bob], |_| {});
    assert_eq!(answer(&victim.commitment, &close), Ok(json!("none")));
    assert_eq!(
        last_run::calls(),
        1 + 2 + 2 + 2 + 2,
        "the call, the commitment and its activity, the close and its summary, reads of 64 and 46 actions, and the two answers"
    );
}

#[test]
fn a_counterparty_with_too_many_answers_to_read_is_refused() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    for _ in 0..MAX_HOST_CALLS {
        bob.push_entry::<Accept>(millis(ANSWERED), accept_of(&another_commitment()));
    }
    let close = closed(&mut bob, CLOSED);
    serve(&victim, vec![bob], |_| {});
    let refused = find(&victim.commitment, &close).expect_err("over budget");
    assert!(
        !format!("{refused:?}").contains("find_accept_or_reject_before_close:"),
        "the budget's own refusal is the one kept: {refused:?}"
    );
    assert_judges_invalid(
        Err(refused),
        "walking a chain for an answer is host call 1025",
    );
}

#[test]
fn the_actions_a_walk_holds_count_against_the_run() {
    let hold = holding_most_of_the_budget();
    for (above, refused) in [(10, false), (9_000, true)] {
        let victim = a_victim();
        let mut bob = counterparty(BOB);
        bob.fill(above, millis(ANSWERED));
        let close = closed(&mut bob, CLOSED);
        serve(&victim, vec![bob], |_| {});
        let result = run(&format!(
            "{hold} {}; #{{}}",
            finding(&victim.commitment, &close)
        ));
        if refused {
            assert_judges_invalid(result, "Memory limit exceeded");
        } else {
            result.expect("a short walk fits beside the script");
        }
    }
}

// ---------------------------------------------------------------------------
// find_run_citing
// ---------------------------------------------------------------------------

pub(crate) fn reserving() -> ActionHash {
    ActionHash::from_raw_32(vec![40; 32])
}

fn another_agreement() -> ActionHash {
    ActionHash::from_raw_32(vec![41; 32])
}

fn run_of(agreement: &ActionHash, cited: Option<&ActionHash>) -> Entry {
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
    Entry::try_from(RAVE {
        code_template: ActionHash::from_raw_32(vec![42; 32]),
        smart_agreement: agreement.clone(),
        required_inputs: Box::new(RAVEInput::new(RAVEInputHandler::new(), inputs)),
        output: Box::new(RAVEOutput::default()),
        global_definition: ActionHash::from_raw_32(vec![43; 32]),
        lane_definitions: vec![],
        executed_timestamp: millis(ANSWERED),
    })
    .expect("a run")
}

pub(crate) fn ran(
    chain: &mut TestChain,
    ms: i64,
    agreement: &ActionHash,
    cited: Option<&ActionHash>,
) -> ActionHash {
    chain
        .push_entry::<RAVE>(millis(ms), run_of(agreement, cited))
        .action_address()
        .clone()
}

fn citing(top: &ActionHash, commitment: &ActionHash) -> String {
    format!(
        r#"find_run_citing("{}", "{top}", "{commitment}")"#,
        reserving()
    )
}

fn found(run: &ActionHash) -> ExternResult<Value> {
    Ok(json!({ "id": run.to_string() }))
}

#[test]
fn the_newest_run_citing_the_commitment_is_found_from_the_top_down() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    let older = ran(&mut bob, ANSWERED, &reserving(), Some(&victim.commitment));
    let newer = ran(&mut bob, ANSWERED, &reserving(), Some(&victim.commitment));
    let top = ran(
        &mut bob,
        ANSWERED,
        &reserving(),
        Some(&another_commitment()),
    );
    serve(&victim, vec![bob], |_| {});

    assert_eq!(computed(&citing(&top, &victim.commitment)), found(&newer));
    assert_eq!(computed(&citing(&newer, &victim.commitment)), found(&newer));
    assert_eq!(computed(&citing(&older, &victim.commitment)), found(&older));
}

#[test]
fn with_no_run_citing_the_commitment_there_is_none() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    ran(&mut bob, ANSWERED, &reserving(), None);
    bob.fill(3, millis(ANSWERED));
    let top = ran(
        &mut bob,
        ANSWERED,
        &reserving(),
        Some(&another_commitment()),
    );
    serve(&victim, vec![bob], |_| {});

    assert_eq!(
        computed(&citing(&top, &victim.commitment)),
        Ok(json!("none"))
    );
}

#[test]
fn a_run_of_another_agreement_citing_the_commitment_is_passed_over() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    ran(
        &mut bob,
        ANSWERED,
        &another_agreement(),
        Some(&victim.commitment),
    );
    let top = ran(&mut bob, ANSWERED, &reserving(), None);
    serve(&victim, vec![bob], |_| {});

    assert_eq!(
        computed(&citing(&top, &victim.commitment)),
        Ok(json!("none"))
    );
}

/// A run dated before the commitment cannot validly cite it, so the walk never
/// fetches one.
#[test]
fn the_walk_reads_nothing_below_the_commitments_time() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    ran(&mut bob, BEFORE, &reserving(), Some(&victim.commitment));
    bob.fill(3, millis(BEFORE));
    let top = ran(&mut bob, ANSWERED, &reserving(), None);
    let reads = serve(&victim, vec![bob], |_| {});

    assert_eq!(
        computed(&citing(&top, &victim.commitment)),
        Ok(json!("none"))
    );
    assert_eq!(
        reads.counts(),
        (1, 2, 0),
        "one walk, and the commitment and the top"
    );
}

#[test]
fn a_top_that_is_not_a_run_of_the_agreement_is_refused() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    let not_a_run = at(&bob, 1);
    let another_run = ran(&mut bob, ANSWERED, &another_agreement(), None);
    let a_run = ran(&mut bob, ANSWERED, &reserving(), None);
    serve(&victim, vec![bob], |_| {});

    for top in [not_a_run, another_run, victim.commitment.clone()] {
        assert_judges_invalid(
            run(&format!("{}; #{{}}", citing(&top, &victim.commitment))),
            &format!("{top} is not a run of {}", reserving()),
        );
    }
    assert_judges_invalid(
        run(&format!("{}; #{{}}", citing(&a_run, &at(&victim.chain, 1)))),
        "lives at entry def index",
    );
}

#[test]
fn a_walk_from_a_long_chain_pays_only_for_the_actions_it_reads() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    bob.fill(20_000, millis(BEFORE));
    let top = ran(&mut bob, ANSWERED, &reserving(), None);
    serve(&victim, vec![bob], |_| {});

    assert_eq!(
        computed(&citing(&top, &victim.commitment)),
        Ok(json!("none"))
    );
    assert_eq!(
        last_run::calls(),
        1 + 2 + 1,
        "the call, the commitment and the top, and one read of 64 actions"
    );
}

#[test]
fn a_walk_reading_more_runs_than_the_budget_is_refused() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    for _ in 0..MAX_HOST_CALLS {
        ran(&mut bob, ANSWERED, &another_agreement(), None);
    }
    let top = ran(&mut bob, ANSWERED, &reserving(), None);
    serve(&victim, vec![bob], |_| {});

    let refused =
        run(&format!("{}; #{{}}", citing(&top, &victim.commitment))).expect_err("over budget");
    assert!(
        !format!("{refused:?}").contains("find_run_citing:"),
        "the budget's own refusal is the one kept: {refused:?}"
    );
    assert_judges_invalid(
        Err(refused),
        "walking a chain for a run citing a commitment is host call",
    );
}

#[test]
fn a_read_of_the_chain_this_node_cannot_complete_defers() {
    let victim = a_victim();
    let mut bob = counterparty(BOB);
    let unread = ran(&mut bob, ANSWERED, &reserving(), None);
    let top = ran(&mut bob, ANSWERED, &reserving(), None);
    let find = || run(&format!("{}; #{{}}", citing(&top, &victim.commitment)));

    serve(
        &victim,
        vec![bob.clone()],
        bobs_walks_answer(&bob, |_| Err(host_short_circuit())),
    );
    assert_defers_as(find(), shortcircuits());
    for unresolved in [unread, top.clone(), victim.commitment.clone()] {
        serve(&victim, vec![bob.clone()], unresolvable(unresolved));
        assert_defers_as(find(), shortcircuits());
    }
}

// ---------------------------------------------------------------------------
// The keys a commitment names
// ---------------------------------------------------------------------------

#[test]
fn a_commitment_reads_its_keys_with_their_location_bytes_recomputed() {
    let mut victim = a_victim();
    let commitment = victim.commits_to(mislocated(BOB), UnitMap::from(vec![(0, "-10")]));
    assert_ne!(mislocated(BOB), agent(BOB));
    serve(&victim, vec![], |_| {});

    let read = computed(&format!(r#"get_commitment("{commitment}")"#)).expect("it reads");
    assert_eq!(read["counterparty"], json!(agent(BOB).to_string()));
    assert_eq!(read["author"], json!(agent(ALICE).to_string()));
}

/// One private key signs as every key sharing its core, so it may hold a second
/// chain. Only the key a commitment names can answer it, so only its close counts.
#[test]
fn a_close_by_a_key_sharing_the_counterpartys_core_is_refused() {
    let mut victim = a_victim();
    let to_the_twin = victim.commits_to(mislocated(BOB), UnitMap::from(vec![(0, "-10")]));
    let mut bob = counterparty(BOB);
    let bobs_close = closed(&mut bob, CLOSED);
    let mut twin = TestChain::new(mislocated(BOB));
    twin.fill(5, millis(BEFORE));
    let twins_close = closed(&mut twin, CLOSED);
    serve(&victim, vec![bob, twin], |_| {});

    for (commitment, close) in [
        (&to_the_twin, &bobs_close),
        (&victim.commitment, &twins_close),
    ] {
        assert_judges_invalid(
            find(commitment, close),
            "is not a CloseChain by the commitment's counterparty",
        );
    }
    assert_eq!(answer(&to_the_twin, &twins_close), Ok(json!("none")));
}

// ---------------------------------------------------------------------------
// check_key_is_hash_of_record and check_key_is_not_a_public_key
// ---------------------------------------------------------------------------

const ANOTHER_CORE: &str = "nor the entry it creates shares the 32 byte core";

pub(crate) fn hash_of_record(key: &AgentPubKey, hash: &impl std::fmt::Display) -> String {
    format!(r#"check_key_is_hash_of_record("{key}", "{hash}")"#)
}

fn not_a_public_key(core: &str) -> String {
    let key = AgentPubKey::from_raw_32(hex::decode(core).expect("hex"));
    format!(r#"check_key_is_not_a_public_key("{key}")"#)
}

fn push(chain: &mut TestChain, data: ActionData, served: RecordEntry) -> ActionHash {
    chain
        .push(millis(BEFORE), data, served)
        .action_address()
        .clone()
}

fn create(entry_type: EntryType, entry: &Entry) -> ActionData {
    ActionData::Create(CreateData {
        entry_type,
        entry_hash: EntryHash::with_data_sync(entry),
    })
}

fn update(entry_type: EntryType, entry: &Entry) -> ActionData {
    ActionData::Update(UpdateData {
        original_action_address: ActionHash::from_raw_36(vec![0xcd; 36]),
        original_entry_address: EntryHash::from_raw_36(vec![0xce; 36]),
        entry_type,
        entry_hash: EntryHash::with_data_sync(entry),
    })
}

fn app_entry(visibility: EntryVisibility) -> EntryType {
    EntryType::App(AppEntryDef {
        entry_index: DataBlob::ENTRY_DEF_INDEX,
        zome_index: 0.into(),
        visibility,
    })
}

fn a_blob(byte: u8) -> Entry {
    Entry::try_from(DataBlob::new(vec![byte], None, vec![])).expect("a blob")
}

#[test]
fn a_key_is_the_hash_of_an_action_sharing_its_core_whatever_it_creates() {
    let victim = a_victim();
    let (bob, close) = a_counterparty();
    let private = app_entry(EntryVisibility::Private);
    let joined = Entry::Agent(agent(CAROL));
    let mut carol = TestChain::new(agent(CAROL));
    let seen = push(
        &mut carol,
        create(private.clone(), &a_blob(1)),
        RecordEntry::Present(a_blob(1)),
    );
    let hidden = push(&mut carol, create(private, &a_blob(2)), RecordEntry::Hidden);
    let joining = push(
        &mut carol,
        create(EntryType::AgentPubKey, &joined),
        RecordEntry::Present(joined),
    );
    serve(&victim, vec![bob, carol], |_| {});
    for action in [victim.commitment.clone(), close, seen, hidden, joining] {
        assert_eq!(
            computed(&hash_of_record(&key_of(&action), &action)),
            Ok(json!({ "id": action.to_string(), "kind": "action" }))
        );
        assert_eq!(last_run::calls(), 2, "the call and its read");
    }
}

#[test]
fn a_key_sharing_a_public_app_entrys_core_is_the_hash_of_the_action_creating_or_updating_it() {
    let victim = a_victim();
    let public = app_entry(EntryVisibility::Public);
    let (first, second) = (a_blob(1), a_blob(2));
    let mut carol = TestChain::new(agent(CAROL));
    let created = push(
        &mut carol,
        create(public.clone(), &first),
        RecordEntry::Present(first.clone()),
    );
    let updated = push(
        &mut carol,
        update(public, &second),
        RecordEntry::Present(second.clone()),
    );
    serve(&victim, vec![carol], |_| {});
    for (action, entry) in [(created, first), (updated, second)] {
        assert_eq!(
            computed(&hash_of_record(
                &key_of(&EntryHash::with_data_sync(&entry)),
                &action
            )),
            Ok(json!({ "id": action.to_string(), "kind": "entry" }))
        );
    }
}

#[test]
fn a_key_sharing_a_private_entrys_core_is_the_hash_of_no_record() {
    let victim = a_victim();
    let private = app_entry(EntryVisibility::Private);
    let entry = a_blob(1);
    let hash = EntryHash::with_data_sync(&entry);
    for (data, served) in [
        (
            create(private.clone(), &entry),
            RecordEntry::Present(entry.clone()),
        ),
        (create(private.clone(), &entry), RecordEntry::Hidden),
        (
            update(private.clone(), &entry),
            RecordEntry::Present(entry.clone()),
        ),
        (update(private, &entry), RecordEntry::Hidden),
        (create(EntryType::CapGrant, &entry), RecordEntry::Hidden),
        (create(EntryType::CapClaim, &entry), RecordEntry::Hidden),
    ] {
        let mut carol = TestChain::new(agent(CAROL));
        let action = push(&mut carol, data, served);
        serve(&victim, vec![carol], |_| {});
        assert_judges_invalid(
            run(&format!(
                "{}; #{{}}",
                hash_of_record(&key_of(&hash), &action)
            )),
            "creates no public app entry",
        );
    }
    assert_judges_invalid(
        run(&format!("{}; #{{}}", hash_of_record(&key_of(&hash), &hash))),
        "Not an action's hash",
    );
}

#[test]
fn a_joined_agents_own_agent_entry_is_refused_as_a_record() {
    let victim = a_victim();
    let joined = Entry::Agent(agent(CAROL));
    let agents_entry = EntryHash::with_data_sync(&joined);
    assert_eq!(agents_entry.get_raw_32(), agent(CAROL).get_raw_32());
    let mut carol = TestChain::new(agent(CAROL));
    let joining = push(
        &mut carol,
        create(EntryType::AgentPubKey, &joined),
        RecordEntry::Present(joined.clone()),
    );
    serve(&victim, vec![carol], |_| {});
    for (script, refusal) in [
        (
            hash_of_record(&agent(CAROL), &joining),
            "creates no public app entry",
        ),
        (
            hash_of_record(&agent(CAROL), &agents_entry),
            "Not an action's hash",
        ),
    ] {
        assert_judges_invalid(run(&format!("{script}; #{{}}")), refusal);
    }
}

#[test]
fn a_key_is_not_the_hash_of_a_record_of_another_core_or_of_no_action() {
    let victim = a_victim();
    serve(&victim, vec![], |_| {});
    for (script, refusal) in [
        (
            hash_of_record(&agent(BOB), &victim.commitment),
            ANOTHER_CORE,
        ),
        (
            hash_of_record(&agent(BOB), &victim.definitions.global),
            ANOTHER_CORE,
        ),
        (
            hash_of_record(&agent(BOB), &agent(BOB)),
            "Not an action's hash",
        ),
        (
            format!(
                r#"check_key_is_hash_of_record("{}", "{}")"#,
                victim.commitment, victim.commitment
            ),
            "Invalid agent key",
        ),
    ] {
        assert_judges_invalid(run(&format!("{script}; #{{}}")), refusal);
    }
}

fn as_update(record: Record) -> Record {
    let (signed, entry) = record.into_inner();
    let mut action = signed.action().clone();
    let ActionData::Create(create) = action.data else {
        panic!("a create");
    };
    action.data = ActionData::Update(UpdateData {
        original_action_address: ActionHash::from_raw_36(vec![74; 36]),
        original_entry_address: EntryHash::from_raw_36(vec![75; 36]),
        entry_type: create.entry_type,
        entry_hash: create.entry_hash,
    });
    Record::new(
        SignedActionHashed::new_unchecked(action, Signature([0; 64])),
        entry,
    )
}

fn hidden(record: Record) -> Record {
    Record::new(record.into_inner().0, RecordEntry::Hidden)
}

#[test]
fn a_record_check_is_charged_per_64_kib_of_the_public_entry_it_reads() {
    let large = blob_record(vec![0; ENTRY_BYTES_PER_CHARGE * 2 + 1]);
    for record in [large.clone(), as_update(large)] {
        let hash = record.action_address().clone();
        records_answer_with(record);
        for core in [hash.get_raw_32(), &[73; 32][..]] {
            run(&format!(
                "{}; #{{}}",
                hash_of_record(&AgentPubKey::from_raw_32(core.to_vec()), &hash)
            ))
            .expect("the check passes");
            assert_eq!(
                last_run::calls(),
                4,
                "the call, and three for reading an entry just over 128 KiB"
            );
        }
    }
}

#[test]
fn a_record_check_counts_no_private_entry_bytes_and_keeps_no_record_for_the_run() {
    let private = blob_record_as(vec![0; ENTRY_BYTES_PER_CHARGE], EntryVisibility::Private);
    let checks = 8;
    for record in [private.clone(), hidden(private)] {
        let check = hash_of_record(&key_of(record.action_address()), record.action_address());
        let reads = records_answer_with(record);
        run(&format!("for i in 0..{checks} {{ {check}; }} #{{}}")).expect("the check passes");
        assert_eq!(reads.load(Ordering::Relaxed), checks, "read every time");
        assert_eq!(last_run::calls(), 2 * checks, "each call and its read");
    }

    let public = blob_record(vec![0; 1]);
    let check = hash_of_record(&key_of(public.action_address()), public.action_address());
    let blob = format!(r#"get_data_blob("{}")"#, public.action_address());
    let reads = records_answer_with(public);
    run(&format!("{check}; {blob}; #{{}}")).expect("the check passes");
    assert_eq!(reads.load(Ordering::Relaxed), 2, "the blob is read again");
    assert_eq!(last_run::calls(), 4, "each call and its read");
}

#[test]
fn a_script_repeating_a_record_check_on_a_large_public_entry_runs_out_of_budget() {
    let checks = MAX_HOST_CALLS / 2;
    let repeating = |record: Record| {
        let check = hash_of_record(&key_of(record.action_address()), record.action_address());
        let reads = records_answer_with(record);
        let run = run(&format!("for i in 0..{checks} {{ {check}; }} #{{}}"));
        (run, reads.load(Ordering::Relaxed))
    };
    let (small, reads) = repeating(blob_record(vec![0; 1]));
    small.expect("each call and its read spend the budget exactly");
    assert_eq!(reads, checks, "read every time");
    assert_eq!(last_run::calls(), MAX_HOST_CALLS);
    let (large, _) = repeating(blob_record(vec![0; ENTRY_BYTES_PER_CHARGE * 16]));
    assert_judges_invalid(large, &format!("which may make {MAX_HOST_CALLS}"));
}

#[test]
fn bytes_that_decode_to_no_point_of_the_curve_are_not_a_public_key() {
    set_hdk(MockHdkT::new());
    for core in [
        "0200000000000000000000000000000000000000000000000000000000000000",
        "0700000000000000000000000000000000000000000000000000000000000000",
    ] {
        assert_eq!(
            computed(&not_a_public_key(core)),
            Ok(json!("none")),
            "{core}"
        );
        assert_eq!(last_run::calls(), 1, "the call alone");
    }
}

#[test]
fn a_point_of_the_curve_may_be_a_public_key() {
    set_hdk(MockHdkT::new());
    let base_point = "5866666666666666666666666666666666666666666666666666666666666666";
    assert_judges_invalid(
        run(&format!("{}; #{{}}", not_a_public_key(base_point))),
        "is a point of Ed25519's curve",
    );
    assert_judges_invalid(
        run(&format!(
            r#"check_key_is_not_a_public_key("{}"); #{{}}"#,
            another_commitment()
        )),
        "Invalid agent key",
    );
}
