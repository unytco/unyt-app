//! Every test drives its host function through a real script, so the `Engine`
//! registration is covered along with the function body. Each function is
//! tested both ways: a fetch that could not complete defers, and a failure
//! every node would reach identically stays a verdict.

use crate::json_schema_validator::validate_json_schema;
use crate::rhai_engine::host_calls::{last_run, ENTRY_BYTES_PER_CHARGE, MAX_HOST_CALLS};
use crate::rhai_engine::tests::evidence::hash_of_record;
use crate::rhai_engine::tests::{
    assert_defers_as, assert_judges_invalid, blob_answers_every_read, blob_record, parked_spend,
    run, run_with_input, shipped_template, shipped_template_file, timestamp_string, zome_info,
};
use crate::rhai_engine::RhaiEngineOutput;
use crate::rhai_engine::MAX_MAP_SIZE;
use crate::test_errors::{guest_error, host_error, host_short_circuit};
use crate::test_support::chain::{serve_chains, TestChain};
use crate::test_support::evidence::key_of;
use crate::types::{CodeTemplate, UnitMap};
use ::hdk::hdk::set_hdk;
use ::hdk::prelude::MockHdkT;
use hdi::prelude::*;
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// A hash whose location bytes are computed, so the b64 checksum
/// `ActionHash::try_from(String)` runs on `to_string()`'s output passes.
fn hash_string(byte: u8) -> String {
    ActionHash::from_raw_32(vec![byte; 32]).to_string()
}

fn assert_defers(result: ExternResult<RhaiEngineOutput>) {
    assert_defers_as(result, WasmErrorInner::Host(String::new()));
}

/// Every `must_get_valid_record` fails with `error`.
fn records_fail_with(error: fn() -> WasmError) {
    let mut mock = MockHdkT::new();
    mock.expect_must_get_valid_record()
        .returning(move |_| Err(error()));
    set_hdk(mock);
}

/// The `sources` array a script hands back through `computed_values`.
fn computed_sources(output: RhaiEngineOutput) -> Vec<String> {
    output
        .output
        .computed_values
        .expect("the script returns computed_values")["sources"]
        .as_array()
        .expect("sources is an array")
        .iter()
        .map(|s| {
            s["source"]
                .as_str()
                .expect("each entry carries a source")
                .to_string()
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Fixtures for the calls that are only reachable once an earlier fetch succeeds.
// ---------------------------------------------------------------------------

/// Resolving a link's type reads `zome_info`, so any record that must parse
/// as a parked link needs this.
fn expect_zome_info(mock: &mut MockHdkT) {
    mock.expect_zome_info().returning(|_| Ok(zome_info()));
}

/// A create-link record that parses as a `ParkedLink`, so a host function gets
/// past its parked-link fetch to whatever it does next.
fn parked_spend_record(timestamp: Timestamp) -> Record {
    parked_spend_record_for(
        timestamp,
        UnitMap::new(),
        ActionHash::from_raw_36(vec![93; 36]),
    )
}

/// A parked spend of `amount` to `agreement`, leaving no balance.
fn parked_spend_record_for(timestamp: Timestamp, amount: UnitMap, agreement: ActionHash) -> Record {
    parked_spend(
        91,
        1,
        ActionHash::from_raw_36(vec![92; 36]),
        timestamp,
        amount,
        UnitMap::new(),
        agreement,
    )
}

/// A `Record` whose JSON form round-trips back through `try_into_record`.
fn app_entry_record() -> Record {
    let action: Action = TypedAction {
        header: ActionHeader {
            author: AgentPubKey::from_raw_36(vec![71; 36]),
            timestamp: Timestamp::from_micros(1),
            action_seq: 1,
            prev_action: Some(ActionHash::from_raw_36(vec![72; 36])),
        },
        data: CreateData {
            entry_type: EntryType::App(AppEntryDef {
                entry_index: 0.into(),
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![73; 36]),
        },
    }
    .into();
    Record::new(
        SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
        RecordEntry::NotStored,
    )
}

fn record_input(record: Record) -> serde_json::Value {
    json!({ "record": serde_json::to_value(record).expect("Record as JSON") })
}

// ---------------------------------------------------------------------------
// Every host-calling function preserves a deferrable error.
// ---------------------------------------------------------------------------

#[test]
fn get_spend_links_author_preserves_a_host_error() {
    records_fail_with(host_error);
    assert_defers(run(&format!(
        r#"get_spend_links_author("{}")"#,
        hash_string(61)
    )));
}

#[test]
fn get_spend_links_author_preserves_a_host_short_circuit() {
    // The other deferrable variant. A real wasm guest never sees it, but the
    // host-target paths this suite runs on do, and both must survive the trip.
    records_fail_with(host_short_circuit);
    assert_defers_as(
        run(&format!(r#"get_spend_links_author("{}")"#, hash_string(61))),
        WasmErrorInner::HostShortCircuit(Vec::new()),
    );
}

#[test]
fn get_data_blob_preserves_a_host_error() {
    records_fail_with(host_error);
    assert_defers(run(&format!(r#"get_data_blob("{}")"#, hash_string(62))));
}

#[test]
fn check_cool_down_period_preserves_a_parked_link_host_error() {
    records_fail_with(host_error);
    assert_defers(run(&format!(
        r#"check_cool_down_period("{}", "{}", "{}", "60", "0")"#,
        hash_string(63),
        hash_string(64),
        timestamp_string(1_000_000_000)
    )));
}

#[test]
fn check_cool_down_period_preserves_a_chain_walk_host_error() {
    // Its second host call. The parked link has to resolve first, or this would
    // pass on the first call's error and prove nothing about the chain walk.
    let mut mock = MockHdkT::new();
    expect_zome_info(&mut mock);
    let record = parked_spend_record(Timestamp::from_micros(1));
    mock.expect_must_get_valid_record()
        .returning(move |_| Ok(record.clone()));
    mock.expect_must_get_agent_activity()
        .returning(|_| Err(host_error()));
    set_hdk(mock);

    assert_defers(run(&format!(
        r#"check_cool_down_period("{}", "{}", "{}", "60", "0")"#,
        hash_string(63),
        hash_string(64),
        timestamp_string(1_000_000_000)
    )));
}

#[test]
fn check_cool_down_period_preserves_a_host_error_reading_a_walked_link() {
    // The link the script names resolves its type first, or this would pass on
    // that failure and prove nothing about reading what the walk returned.
    let mut mock = MockHdkT::new();
    let resolved = AtomicUsize::new(0);
    mock.expect_zome_info().returning(move |_| {
        if resolved.fetch_add(1, Ordering::Relaxed) == 0 {
            Ok(zome_info())
        } else {
            Err(host_error())
        }
    });
    let executed_micros = 10_000_000_000;
    let record = parked_spend_record(Timestamp::from_micros(executed_micros - 1_000_000));
    let walked = record.clone();
    mock.expect_must_get_agent_activity().returning(move |_| {
        Ok(vec![AgentActivity {
            action: walked.signed_action().clone(),
            cached_entry: None,
        }])
    });
    mock.expect_must_get_valid_record()
        .returning(move |_| Ok(record.clone()));
    set_hdk(mock);

    assert_defers(run(&format!(
        r#"check_cool_down_period("{}", "{}", "{}", "60", "0")"#,
        hash_string(63),
        hash_string(64),
        timestamp_string(executed_micros)
    )));
}

#[test]
fn get_commitment_preserves_a_host_error() {
    records_fail_with(host_error);
    assert_defers(run(&format!(r#"get_commitment("{}")"#, hash_string(70))));
}

#[test]
fn find_run_citing_preserves_a_host_error() {
    records_fail_with(host_error);
    assert_defers(run(&format!(
        r#"find_run_citing("{}", "{}", "{}")"#,
        hash_string(70),
        hash_string(71),
        hash_string(72)
    )));
}

#[test]
fn check_key_is_hash_of_record_preserves_a_host_error() {
    let unread = ActionHash::from_raw_32(vec![72; 32]);
    records_fail_with(host_error);
    assert_defers(run(&hash_of_record(&key_of(&unread), &unread)));
}

#[test]
fn hdi_verify_signature_preserves_a_host_error() {
    let mut mock = MockHdkT::new();
    mock.expect_verify_signature()
        .returning(|_| Err(host_error()));
    set_hdk(mock);

    let signer = AgentPubKey::from_raw_32(vec![70; 32]).to_string();
    let signature = ["0"; 64].join(", ");
    assert_defers(run(&format!(
        r#"hdi_verify_signature("{signer}", [{signature}], "payload")"#
    )));
}

#[test]
fn hdi_verify_record_signature_preserves_a_host_error() {
    // Its `Record` argument arrives through the engine's own input scope, the
    // way a RAVE's `spend_data` does.
    let mut mock = MockHdkT::new();
    mock.expect_verify_signature()
        .returning(|_| Err(host_error()));
    set_hdk(mock);

    assert_defers(run_with_input(
        &record_input(app_entry_record()),
        "hdi_verify_record_signature(record)",
    ));
}

#[test]
fn parse_record_to_parked_amount_and_source_preserves_a_host_error() {
    // Its link-type resolution reads `zome_info`, which is a host call too.
    let mut mock = MockHdkT::new();
    mock.expect_zome_info().returning(|_| Err(host_error()));
    set_hdk(mock);

    assert_defers(run_with_input(
        &record_input(parked_spend_record(Timestamp::from_micros(1))),
        "parse_record_to_parked_amount_and_source(record)",
    ));
}

#[test]
fn acceding_sort_allocation_defers_rather_than_silently_dropping_a_source() {
    // This one swallows the error and drops the allocation, so the script sees
    // a shorter list and still returns output. That output is this node's
    // alone, so the deferral has to reach `execute` anyway.
    records_fail_with(host_error);
    assert_defers(run(&format!(
        r#"
        let sorted = acceding_sort_allocation([#{{ "source": "{}" }}]);
        #{{ "output": #{{}} }}
        "#,
        hash_string(65)
    )));
}

#[test]
fn acceding_sort_allocation_keeps_the_sources_that_resolve() {
    // The drop must take only the allocation that failed. Two resolvable
    // sources with different timestamps also pin the ascending order.
    let older = ActionHash::from_raw_32(vec![41; 32]);
    let newer = ActionHash::from_raw_32(vec![42; 32]);
    let mut mock = MockHdkT::new();
    expect_zome_info(&mut mock);
    let (older_key, newer_key) = (older.clone(), newer.clone());
    mock.expect_must_get_valid_record().returning(move |input| {
        if input.0 == older_key {
            Ok(parked_spend_record(Timestamp::from_micros(1)))
        } else if input.0 == newer_key {
            Ok(parked_spend_record(Timestamp::from_micros(2)))
        } else {
            Err(guest_error("no such parked link"))
        }
    });
    set_hdk(mock);

    let output = run(&format!(
        r#"
        let sorted = acceding_sort_allocation([
            #{{ "source": "{newer}" }},
            #{{ "source": "{unresolvable}" }},
            #{{ "source": "{older}" }},
        ]);
        #{{ "output": #{{ "computed_values": #{{ "sources": sorted }} }} }}
        "#,
        newer = newer,
        older = older,
        unresolvable = hash_string(43)
    ))
    .expect("a deterministic drop leaves the rest usable");

    assert_eq!(
        computed_sources(output),
        vec![older.to_string(), newer.to_string()]
    );
}

#[test]
fn a_deferral_rhai_itself_discards_still_defers() {
    // `Array::sort_by` calls its comparator with `.ok()` and falls back to
    // comparing type ids, so a deferral raised inside one never reaches the
    // script or `eval` at all: the script sorts on whatever this node holds and
    // returns output no other node would compute.
    records_fail_with(host_error);
    assert_defers(run(&format!(
        r#"
        let sources = ["{a}", "{b}"];
        sources.sort(|x, y| if get_spend_links_author(x) > get_spend_links_author(y) {{ 1 }} else {{ -1 }});
        #{{ "output": #{{}} }}
        "#,
        a = hash_string(51),
        b = hash_string(52)
    )));
}

// ---------------------------------------------------------------------------
// A script that catches the error still cannot hide the deferral.
// ---------------------------------------------------------------------------

#[test]
fn a_caught_host_error_still_defers() {
    // `test_verify_signatures` in the agreement library wraps its host calls in
    // `try`/`catch` and continues past a failure. Left alone, a deferral there
    // would quietly shorten the output and the RAVE would be judged on it.
    records_fail_with(host_error);
    assert_defers(run(&format!(
        r#"
        let author = "none";
        try {{
            author = get_spend_links_author("{}");
        }} catch(error) {{ }}
        #{{ "output": #{{}} }}
        "#,
        hash_string(66)
    )));
}

#[test]
fn a_caught_deterministic_error_leaves_the_run_authoritative() {
    // The mirror image: catching a script-level failure is the script's own
    // business, and must not make the whole run defer.
    set_hdk(MockHdkT::new());
    run(r#"
        let author = "none";
        try {
            author = get_spend_links_author("not-a-hash");
        } catch(error) { }
        #{ "output": #{} }
    "#)
    .expect("a caught deterministic failure still produces output");
}

// ---------------------------------------------------------------------------
// Deterministic failures stay deterministic.
// ---------------------------------------------------------------------------

#[test]
fn an_unparseable_hash_is_invalid_not_a_deferral() {
    set_hdk(MockHdkT::new());
    assert_judges_invalid(run(r#"get_spend_links_author("not-a-hash")"#), "ActionHash");
}

#[test]
fn a_deterministic_parked_link_failure_is_invalid_not_a_deferral() {
    // A `Guest` error from the fetch means the record resolved and did not
    // parse: the RAVE cites something that is not a parked link.
    let mut mock = MockHdkT::new();
    mock.expect_must_get_valid_record()
        .returning(|_| Err(guest_error("not a parked link")));
    set_hdk(mock);

    // The verdict names the script function that failed: the adapter at
    // registration is the only place that builds a rhai error, and the name it
    // is registered under is the context it has.
    assert_judges_invalid(
        run(&format!(r#"get_spend_links_author("{}")"#, hash_string(67))),
        "get_spend_links_author",
    );
}

#[test]
fn a_deterministic_data_blob_failure_is_invalid_not_a_deferral() {
    let mut mock = MockHdkT::new();
    mock.expect_must_get_valid_record()
        .returning(|_| Err(guest_error("not a data blob")));
    set_hdk(mock);

    assert_judges_invalid(
        run(&format!(r#"get_data_blob("{}")"#, hash_string(62))),
        "get_data_blob",
    );
}

#[test]
fn a_deterministic_cool_down_fetch_failure_is_invalid_not_a_deferral() {
    let mut mock = MockHdkT::new();
    mock.expect_must_get_valid_record()
        .returning(|_| Err(guest_error("not a parked link")));
    set_hdk(mock);

    assert_judges_invalid(
        run(&format!(
            r#"check_cool_down_period("{}", "{}", "{}", "60", "0")"#,
            hash_string(63),
            hash_string(64),
            timestamp_string(1_000_000_000)
        )),
        "check_cool_down_period",
    );
}

#[test]
fn a_cool_down_window_whose_spends_do_not_sum_is_invalid_not_a_pass() {
    // The window's total is what the balance is measured against. Discard the
    // sum and it reads as empty, the difference stays the full balance, and the
    // cool-down passes: the gate off, from inside validation.
    let agreement = ActionHash::from_raw_32(vec![80; 32]);
    let executed_micros = 10_000_000_000;
    let inside_the_window = Timestamp::from_micros(executed_micros - 1_000_000);
    // Each half is a legal `ZFuel` at precision 0; the pair sums past the cap.
    let half = UnitMap::from(vec![(0u32, "5000000000000")]);
    let mut chain = TestChain::new(AgentPubKey::from_raw_36(vec![91; 36]));
    for _ in 0..2 {
        let spend = parked_spend(
            91,
            chain.len() as u32,
            chain.top().action_address().clone(),
            inside_the_window,
            half.clone(),
            UnitMap::new(),
            agreement.clone(),
        );
        chain.extend([spend]);
    }
    let top = chain.top().action_address().clone();

    let mut mock = MockHdkT::new();
    expect_zome_info(&mut mock);
    serve_chains(&mut mock, vec![chain], vec![]);
    set_hdk(mock);

    assert_judges_invalid(
        run(&format!(
            r#"check_cool_down_period("{}", "{}", "{}", "60", "0")"#,
            top,
            agreement,
            timestamp_string(executed_micros)
        )),
        "do not sum",
    );
}

#[test]
fn a_deterministic_evidence_failure_is_invalid_not_a_deferral() {
    for script in [
        format!(r#"get_commitment("{}")"#, hash_string(70)),
        format!(
            r#"find_accept_or_reject_before_close("{}", "{}")"#,
            hash_string(70),
            hash_string(71)
        ),
        format!(
            r#"find_run_citing("{}", "{}", "{}")"#,
            hash_string(70),
            hash_string(71),
            hash_string(72)
        ),
        hash_of_record(
            &AgentPubKey::from_raw_32(vec![72; 32]),
            &ActionHash::from_raw_32(vec![72; 32]),
        ),
    ] {
        records_fail_with(|| guest_error("not a commitment"));
        let function = &script[..script.find('(').expect("a call")];
        assert_judges_invalid(run(&script), function);
    }
}

#[test]
fn a_deterministic_signature_failure_is_invalid_not_a_deferral() {
    let mut mock = MockHdkT::new();
    mock.expect_verify_signature()
        .returning(|_| Err(guest_error("malformed signature")));
    set_hdk(mock);

    let signer = AgentPubKey::from_raw_32(vec![70; 32]).to_string();
    let signature = ["0"; 64].join(", ");
    assert_judges_invalid(
        run(&format!(
            r#"hdi_verify_signature("{signer}", [{signature}], "payload")"#
        )),
        "hdi_verify_signature",
    );
}

#[test]
fn a_hash_string_that_does_not_start_with_u_is_invalid_not_a_trap() {
    set_hdk(MockHdkT::new());
    let agent = AgentPubKey::from_raw_32(vec![70; 32]).to_string();
    let source = hash_string(61);
    for hash in [String::new(), format!("é{}", "A".repeat(51))] {
        for script in [
            format!(r#"get_commitment("{hash}")"#),
            format!(r#"find_accept_or_reject_before_close("{hash}", "{source}")"#),
            format!(r#"find_accept_or_reject_before_close("{source}", "{hash}")"#),
            format!(r#"find_run_citing("{hash}", "{source}", "{source}")"#),
            format!(r#"find_run_citing("{source}", "{hash}", "{source}")"#),
            format!(r#"find_run_citing("{source}", "{source}", "{hash}")"#),
            format!(r#"check_key_is_hash_of_record("{hash}", "{source}")"#),
            format!(r#"check_key_is_hash_of_record("{agent}", "{hash}")"#),
            format!(r#"check_key_is_not_a_public_key("{hash}")"#),
        ] {
            assert_judges_invalid(run(&script), "a hash string starts with u");
        }
    }
}

#[test]
fn a_record_that_will_not_deserialize_is_invalid_not_a_deferral() {
    set_hdk(MockHdkT::new());
    assert_judges_invalid(
        run(r#"hdi_verify_record_signature(#{ "not": "a record" })"#),
        "Record",
    );
}

#[test]
fn an_output_that_will_not_parse_is_invalid_not_an_empty_output() {
    // Defaulting it let a RAVE that also declares the default match at Rule 1
    // and conserve trivially, while Rule 5 still recorded its inputs as spent:
    // the payer's parked links burned for no payment, and no signal anywhere.
    set_hdk(MockHdkT::new());
    assert_judges_invalid(
        run(r#" #{ "output": #{ "locked": "not a unit map" } } "#),
        "Failed to parse output",
    );
}

#[test]
fn a_script_bug_is_invalid_not_a_deferral() {
    set_hdk(MockHdkT::new());
    assert_judges_invalid(run("this_function_does_not_exist()"), "Rhai Engine");
}

// ---------------------------------------------------------------------------
// Panic regressions. A panic traps the wasm instance, which is worse than any
// verdict: the conductor gets no callback result at all.
// ---------------------------------------------------------------------------

#[test]
fn a_cool_down_period_that_runs_off_the_epoch_errors_rather_than_panicking() {
    // `Timestamp - Duration` returns a `Result`, and `.expect()` on it panicked
    // for any cool-down the executed timestamp cannot absorb.
    set_hdk(MockHdkT::new());
    assert_judges_invalid(
        run(&format!(
            r#"check_cool_down_period("{}", "{}", "{}", "{}", "0")"#,
            hash_string(68),
            hash_string(69),
            timestamp_string(1_000_000_000),
            u64::MAX
        )),
        "does not fit before",
    );
}

#[test]
fn an_impossible_cool_down_is_refused_even_when_the_fetch_would_defer() {
    // The arithmetic sits ahead of the fetches so a request no node can answer
    // is refused the same way everywhere, whatever their sync state. Reordering
    // it back would make this a deferral on an unsynced node only.
    records_fail_with(host_error);
    assert_judges_invalid(
        run(&format!(
            r#"check_cool_down_period("{}", "{}", "{}", "{}", "0")"#,
            hash_string(68),
            hash_string(69),
            timestamp_string(1_000_000_000),
            u64::MAX
        )),
        "does not fit before",
    );
}

#[test]
fn an_allocation_without_a_source_errors_rather_than_panicking() {
    // `allocation["source"]` panics on a missing key, and the map is whatever
    // the script passed in.
    set_hdk(MockHdkT::new());
    let output = run(r#"
        let sorted = acceding_sort_allocation([#{ "not_source": "x" }]);
        #{ "output": #{ "computed_values": #{ "sources": sorted } } }
    "#)
    .expect("a sourceless allocation is dropped, not a panic");
    assert!(computed_sources(output).is_empty());
}

// ---------------------------------------------------------------------------
// What a run may ask of the host: read once, and a budget of calls.
// ---------------------------------------------------------------------------

/// Every `must_get_valid_record` answers with `record`, counting the reads.
pub(crate) fn records_answer_with(record: Record) -> Arc<AtomicUsize> {
    let reads = Arc::new(AtomicUsize::new(0));
    let counted = reads.clone();
    let mut mock = MockHdkT::new();
    expect_zome_info(&mut mock);
    mock.expect_must_get_valid_record().returning(move |_| {
        counted.fetch_add(1, Ordering::Relaxed);
        Ok(record.clone())
    });
    set_hdk(mock);
    reads
}

#[test]
fn a_run_reads_one_record_once_however_often_it_asks() {
    let reads = records_answer_with(parked_spend_record(Timestamp::from_micros(1)));
    let script = format!(
        r#"for i in 0..32 {{ get_spend_links_author("{}"); }} #{{}}"#,
        hash_string(61)
    );
    assert!(run(&script).is_ok());
    assert_eq!(reads.load(Ordering::Relaxed), 1, "the record is read once");
    assert_eq!(
        last_run::calls(),
        33,
        "32 calls and the one read they shared"
    );
}

#[test]
fn a_run_inside_its_host_call_budget_runs() {
    records_answer_with(parked_spend_record(Timestamp::from_micros(1)));
    // One read, shared by every call, so this is the budget exactly.
    let script = format!(
        r#"for i in 0..{} {{ get_spend_links_author("{}"); }} #{{}}"#,
        MAX_HOST_CALLS - 1,
        hash_string(61)
    );
    assert!(run(&script).is_ok());
    assert_eq!(last_run::calls(), MAX_HOST_CALLS);
}

#[test]
fn a_call_that_reads_per_element_is_charged_per_element() {
    // `acceding_sort_allocation` reads a record per element of the array it is
    // given, so charging its call alone would let one call read thousands.
    records_answer_with(parked_spend_record(Timestamp::from_micros(1)));
    let sources: Vec<String> = (0..16)
        .map(|seed| format!(r#"#{{ "source": "{}" }}"#, hash_string(seed)))
        .collect();
    let script = format!("acceding_sort_allocation([{}]); #{{}}", sources.join(", "));
    assert!(run(&script).is_ok());
    assert_eq!(
        last_run::calls(),
        17,
        "the call, and a read for each of its 16 distinct sources"
    );
}

#[test]
fn a_run_past_its_host_call_budget_is_refused() {
    records_answer_with(parked_spend_record(Timestamp::from_micros(1)));
    let script = format!(
        r#"for i in 0..{} {{ get_spend_links_author("{}"); }} #{{}}"#,
        MAX_HOST_CALLS + 1,
        hash_string(61)
    );
    assert_judges_invalid(run(&script), "which may make");
}

#[test]
fn a_script_cannot_catch_its_way_past_the_budget() {
    // A resource limit is the engine's verdict, like rhai's own operation and
    // size limits, which a script cannot catch either.
    records_answer_with(parked_spend_record(Timestamp::from_micros(1)));
    let script = format!(
        r#"for i in 0..{} {{ try {{ get_spend_links_author("{}"); }} catch(e) {{}} }} #{{}}"#,
        MAX_HOST_CALLS + 1,
        hash_string(61)
    );
    assert_judges_invalid(run(&script), "which may make");
}

#[test]
fn a_script_cannot_catch_a_read_past_the_budget_either() {
    // The budget lands on a read inside a call rather than on the call itself.
    // `acceding_sort_allocation` reads a record per element and drops an
    // element it could not read, so the `try` has nothing to catch and the
    // script hands back an output of its own choosing. The run is refused on
    // the refusal the engine recorded, not on what the script returned.
    let reads = records_answer_with(parked_spend_record(Timestamp::from_micros(1)));
    let script = format!(
        r#"try {{
            for i in 0..{} {{ get_spend_links_author("{}"); }}
            acceding_sort_allocation([#{{ "source": "{}" }}]);
        }} catch(e) {{}}
        #{{ "computed_values": #{{ "sources": ["chosen"] }} }}"#,
        // The loop charges a call each and one read between them, leaving the
        // budget for the next call and refusing the read it makes.
        MAX_HOST_CALLS - 2,
        hash_string(61),
        hash_string(62),
    );
    assert_judges_invalid(run(&script), "reading a record is host call");
    assert_eq!(
        reads.load(Ordering::Relaxed),
        1,
        "the refused read is not made, only the one the loop shared"
    );
}

#[test]
fn a_fetch_this_node_could_not_complete_outranks_the_budget() {
    // A node whose fetch fails charges for every retry of a hash an honest
    // node reads once, so it can spend the budget where the network does not.
    // Judging that run Invalid would warrant the author for data only this
    // node is missing, so the deferral has to win. Rhai's array `sort` drops
    // the comparator's error, which is how a run reaches both records.
    records_fail_with(host_error);
    // A sort compares at least once per element after the first, and a failed
    // read is charged again every time, so this spends the budget twice over.
    let script = format!(
        r#"let a = []; a.pad({}, 0); a.sort(|x, y| {{ get_spend_links_author("{}"); 0 }}); #{{}}"#,
        MAX_HOST_CALLS,
        hash_string(61)
    );
    let result = run(&script);
    assert_eq!(
        last_run::calls(),
        MAX_HOST_CALLS,
        "a sort that propagated the comparator's error would not reach the budget"
    );
    assert_defers_as(result, WasmErrorInner::Host(String::new()));
}

#[test]
fn a_fetch_this_node_could_not_complete_outranks_the_memory_budget() {
    // Judging the run on its memory would warrant the author for a fetch only
    // this node is missing. Rhai's array `sort` drops the comparator's error,
    // which is how the run goes on past it.
    records_fail_with(host_error);
    let script = format!(
        r#"let a = [1, 2]; a.sort(|x, y| {{ get_spend_links_author("{}"); 0 }});
        let s = ""; s.pad(1048000, "x"); let m = #{{}}; for i in 0..{} {{ m[s + i] = i; }} #{{}}"#,
        hash_string(61),
        2 * crate::rhai_engine::MAX_RUN_BYTES / 1_000_000
    );
    assert_defers(run(&script));
}

#[test]
fn the_heaviest_shipped_template_stays_inside_the_budget() {
    // `ioen_rec` reads a data blob per consumed log link, and the coordinator
    // caps an execution at 256 consumed links, so at these blob sizes this is
    // the most a run of it charges and still succeeds.
    // `test_verify_signatures` makes two calls per record, and a run holding
    // more than two records fails the engine's value caps at its `return`.
    let code = shipped_template("ioen_rec");
    let output_signature: serde_json::Value =
        serde_json::from_str(&shipped_template_file("ioen_rec", "output_signature.json"))
            .expect("the output signature is JSON");
    let computed_values_schema = CodeTemplate::computed_values_schema(&output_signature)
        .expect("the template declares its computed values");
    let logs: Vec<serde_json::Value> = (0..=u8::MAX)
        .map(|seed| json!({ "data": hash_string(seed) }))
        .collect();
    let allocations: Vec<serde_json::Value> = (0..=u8::MAX)
        .map(|seed| json!({ "data": { "amount": { "0": "1" }, "source": hash_string(seed) } }))
        .collect();
    let input = json!({
        "consumed_inputs": { "logs": logs, "spender_allocations": allocations },
        "inputs": {},
    });
    // A log of a year's readings in the template README's format, padded by
    // its `source` to the blob's size: what the engine's value caps admit of a
    // blob is mostly text, so an ASCII blob's entry is within a few percent of
    // its data.
    let months: Vec<serde_json::Value> = (1..=12)
        .map(|month| json!({ "date": format!("2024-{month:02}"), "value": "91.62" }))
        .collect();
    for (blob_bytes, charges) in [(30_000, 512), (100_000, 768)] {
        blob_answers_every_read(&json!([{
            "source": "x".repeat(blob_bytes),
            "project": "TBV-R1",
            "site": "GRG1-1",
            "owner_address": AgentPubKey::from_raw_32(vec![4; 32]).to_string(),
            "data": months,
        }]));

        let output = run_with_input(&input, &code).expect("the heaviest honest run succeeds");
        assert_eq!(
            validate_json_schema(
                computed_values_schema,
                output.output.computed_values.as_ref().expect("a total"),
            ),
            Ok(()),
            "what the template reports fits what it declares"
        );
        assert_eq!(
            last_run::calls(),
            charges,
            "a call and a blob read per consumed log link, the read one charge per {ENTRY_BYTES_PER_CHARGE} bytes"
        );
        assert!(
            last_run::calls() * 4 <= MAX_HOST_CALLS * 3,
            "the heaviest honest run stays inside three quarters of the budget"
        );
    }
}

/// A map of one key whose encoding is about `BLOB_BYTES`: rhai's value caps do
/// not count a key, so a script can hold it, and a lone key compares nothing.
const BLOB_BYTES: usize = 3_900_000;

fn served_blob_of_long_keys() -> Arc<AtomicUsize> {
    blob_answers_every_read(&json!({ "k".repeat(BLOB_BYTES): 0 }))
}

/// 2048 keys of 45 bytes compare more than half the decode budget.
fn over_half_the_decode_budget() -> serde_json::Value {
    serde_json::Value::Object(
        (0..MAX_MAP_SIZE)
            .map(|at| (format!("{at:0>45}"), json!(0)))
            .collect(),
    )
}

fn served_blob_over_half_the_decode_budget() -> Arc<AtomicUsize> {
    blob_answers_every_read(&over_half_the_decode_budget())
}

#[test]
fn a_fetch_this_node_could_not_complete_outranks_the_decode_budget() {
    // A node missing a record can go on to reads an honest node never makes,
    // so the deferral has to win over what those reads cost.
    let missing = ActionHash::try_from(hash_string(61)).expect("a hash");
    let heavy = blob_record(rmp_serde::to_vec(&over_half_the_decode_budget()).expect("encodes"));
    let mut mock = MockHdkT::new();
    mock.expect_must_get_valid_record().returning(move |input| {
        if input.0 == missing {
            Err(host_error())
        } else {
            Ok(heavy.clone())
        }
    });
    mock.expect_trace().returning(|_| Ok(()));
    set_hdk(mock);
    let script = format!(
        r#"let a = [1, 2]; a.sort(|x, y| {{ get_data_blob("{}"); 0 }});
        get_data_blob("{1}"); get_data_blob("{1}"); #{{}}"#,
        hash_string(61),
        hash_string(62)
    );
    assert_defers(run(&script));
}

#[test]
fn a_run_decodes_every_blob_it_reads_under_one_budget() {
    served_blob_over_half_the_decode_budget();
    let read = format!(r#"get_data_blob("{}");"#, hash_string(62));

    assert!(run(&format!("{read} #{{}}")).is_ok());
    assert_judges_invalid(run(&format!("{read} {read} #{{}}")), "bytes of object keys");
    assert!(
        run(&format!("{read} #{{}}")).is_ok(),
        "the next run has a budget of its own"
    );
}

/// A map of 2040 keys `prefix_bytes` long and more, near the most rhai lets a
/// script return nested in its output.
fn returning_a_map_keyed_past(prefix_bytes: usize) -> String {
    let prefix = "k".repeat(prefix_bytes);
    format!(
        r#"let m = #{{}}; for i in 0..2040 {{ m["{prefix}" + i] = 0; }}
        #{{ "output": #{{ "computed_values": m }} }}"#
    )
}

#[test]
fn a_run_whose_output_keys_compare_past_the_budget_is_refused() {
    run(&returning_a_map_keyed_past(60)).expect("under the budget");
    assert_judges_invalid(run(&returning_a_map_keyed_past(96)), "bytes of object keys");
}

#[test]
fn a_run_whose_read_the_decode_budget_refused_is_refused_though_the_script_catches_it() {
    served_blob_over_half_the_decode_budget();
    let read = format!(
        r#"try {{ get_data_blob("{}"); }} catch {{}}"#,
        hash_string(62)
    );

    assert_judges_invalid(
        run(&format!("{read} {read} #{{}}")),
        "a run may compare 200000000 bytes of object keys",
    );
}

#[test]
fn reading_a_large_blob_over_and_over_is_refused_by_the_bytes_it_decodes() {
    // The memo keeps no entry over 32 KB, so each read of a blob as large as
    // an entry may be fetches and decodes it again. At a charge for the call
    // and one for the read, the loop's 512 reads decoded two gigabytes.
    let reads = served_blob_of_long_keys();
    let script = format!(
        r#"for i in 0..1024 {{ get_data_blob("{}"); }} #{{}}"#,
        hash_string(62)
    );

    assert_judges_invalid(run(&script), "which may make");
    assert_eq!(
        reads.load(Ordering::Relaxed),
        17,
        "sixteen reads decoded, and the one the budget refuses fetched"
    );
}

#[test]
fn a_read_refused_inside_a_sort_is_the_last_one_fetched() {
    // Rhai's `sort` drops its comparator's error, so a refused read that let
    // a smaller charge through after it would fetch the blob again on every
    // comparison left.
    let reads = served_blob_of_long_keys();
    let script = format!(
        r#"let a = []; for i in 0..100 {{ a.push(i); }} a.sort(|x, y| {{ get_data_blob("{}"); 0 }}); #{{}}"#,
        hash_string(62)
    );

    assert_judges_invalid(run(&script), "which may make");
    assert_eq!(reads.load(Ordering::Relaxed), 17);
}
