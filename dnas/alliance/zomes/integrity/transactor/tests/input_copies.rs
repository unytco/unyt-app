//! What reading a RAVE's inputs costs, in walks of the value they carry.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/rave/create.rs`.
//!
//! Counted in bytes allocated rather than timed, so the count is the same on
//! every machine, and against a walk measured in the same run rather than a
//! number written here.

mod common;

use common::*;
use hdi::prelude::{tracing, ActionHash, ExternResult, Timestamp, ValidateCallbackResult};
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::bounded::MAX_DETAIL_BYTES;
use rave_engine::prelude::RhaiEngine;
use rave_engine::types::entries::smart_agreement::{DataFetchInstruction, InputRules, Instruction};
use rave_engine::types::{
    ExecutorRules, PermissionSpace, RAVEInput, RAVEInputHandler, RAVEInputStdPayload,
    RAVEInputStdPayloadInner, RAVEOutput, RAVE,
};
use serde_json::{json, Value};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::sync::{Mutex, MutexGuard};
use transactor_integrity::prelude::validate_create_rave;

thread_local! {
    static ALLOCATED: Cell<usize> = const { Cell::new(0) };
}

/// Held by every test that validates, one at a time. A log line's callsite
/// caches whether it is wanted when first reached, from whichever thread
/// reaches it, so a run logging as the guest does cannot share the binary with
/// one that is not.
static VALIDATING: Mutex<()> = Mutex::new(());

fn validating() -> MutexGuard<'static, ()> {
    VALIDATING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct Counting;

// Counted per thread, so tests running at the same time do not count each
// other's, and an allocation during thread teardown simply has nowhere to land.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = ALLOCATED.try_with(|allocated| allocated.set(allocated.get() + layout.size()));
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// Bytes `work` allocates on this thread, with what it produced still alive.
fn allocated_by<T>(work: impl FnOnce() -> T) -> usize {
    let before = ALLOCATED.with(Cell::get);
    let produced = work();
    let after = ALLOCATED.with(Cell::get);
    drop(std::hint::black_box(produced));
    after - before
}

/// Big enough that one walk of it dwarfs the maps, names and verdicts around it.
const PAYLOAD: usize = 20_000;

fn payload() -> Value {
    payload_of(PAYLOAD)
}

fn payload_of(items: usize) -> Value {
    Value::Array((0..items as u64).map(Value::from).collect())
}

/// One walk of the payload, measured rather than computed: what a copy costs is
/// the allocator's business, not this test's.
fn one_walk() -> usize {
    let value = payload();
    allocated_by(|| value.clone())
}

fn single(data: Value) -> RAVEInputStdPayload {
    RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
        data: Box::new(data),
        link_hash: None,
    })
}

/// A map holding the payload under `bulk`, and a small value under `amount` for
/// a rule to name.
fn bulky_map() -> RAVEInputHandler {
    bulky_map_of(PAYLOAD)
}

fn bulky_map_of(items: usize) -> RAVEInputHandler {
    let mut handler = RAVEInputHandler::new();
    handler.insert("bulk".to_string(), single(payload_of(items)));
    handler.insert("amount".to_string(), single(json!("1")));
    handler
}

fn rave_recording(consumed_inputs: RAVEInputHandler, inputs: RAVEInputHandler) -> RAVE {
    RAVE {
        code_template: action_hash_from_seed(11),
        smart_agreement: action_hash_from_seed(13),
        required_inputs: Box::new(RAVEInput::new(consumed_inputs, inputs)),
        output: Box::new(RAVEOutput::default()),
        global_definition: rave_global_definition(),
        lane_definitions: Vec::new(),
        executed_timestamp: Timestamp::from_micros(1),
    }
}

#[test]
fn the_engines_input_holds_one_copy_of_each_map() {
    // The builder alone, where `the_script_and_the_schema_check_read_one_root`
    // takes the pair of readers: handing it a clone to build from costs a walk
    // that no reader asked for.
    let input = RAVEInput::new(bulky_map(), bulky_map());
    let walk = one_walk();
    let built = allocated_by(|| Value::from(&input));
    assert!(
        built < 3 * walk,
        "building the engine's input walked the two maps more than once each: {built} bytes against {walk} for one walk"
    );
}

#[test]
fn building_the_inputs_moves_the_entries_it_is_given() {
    // The execution side of the same value: the coordinator builds a
    // `RAVEInput` from maps it owns, so writing one entry out is a move.
    let consumed = bulky_map();
    let inputs = bulky_map();
    let walk = one_walk();
    let built = allocated_by(move || RAVEInput::new(consumed, inputs));
    assert!(
        built < walk / 100,
        "building the RAVE's inputs copied the entries it owns: {built} bytes against {walk} for one walk"
    );
}

#[test]
fn parsing_a_map_reads_it_where_it_lies() {
    let input = RAVEInput::new(bulky_map(), RAVEInputHandler::new());
    let walk = one_walk();
    let parsed = allocated_by(|| input.get_consumed_inputs().expect("the map parses"));
    assert!(
        parsed < 3 * walk / 2,
        "parsing the consumed map copied it before reading it: {parsed} bytes against {walk} for one walk"
    );
}

#[test]
fn the_input_rules_walk_the_inputs_once_for_the_run() {
    // `validate_input_rules` judges a rule against the value the RAVE records
    // for its name, so a rule count that multiplies the walks is a price the
    // agreement sets and the executor pays for. A per-link rule reads each
    // entry's `link_hash`, never its `data`.
    let _validating = validating();
    set_hdk(MockHdkT::new());
    let mut agreement = dummy_smart_agreement(action_hash_from_seed(11));
    agreement.input_rules = InputRules(
        (0..32)
            .map(|_| DataFetchInstruction {
                name: "amount".to_string(),
                instruction: Instruction::Fixed(json!("1")),
            })
            .chain([DataFetchInstruction {
                name: "per_link".to_string(),
                instruction: Instruction::ExecutorProvidedPerLink,
            }])
            .collect(),
    );
    let mut inputs = bulky_map();
    inputs.insert(
        "per_link".to_string(),
        RAVEInputStdPayload::Vec(vec![RAVEInputStdPayloadInner {
            data: Box::new(payload()),
            link_hash: Some(ActionHash::from_raw_32(vec![1; 32]).into()),
        }]),
    );
    let rave = rave_recording(RAVEInputHandler::new(), inputs);
    let action = create_app_action(agent_pub_key_from_seed(20));
    // The strict parse of both maps is the caller's, done once for the whole
    // validation and priced there; what is measured below is the rule loop.
    rave.required_inputs
        .get_consumed_inputs()
        .expect("the consumed map parses");
    rave.required_inputs
        .get_inputs()
        .expect("the inputs map parses");

    let walk = one_walk();
    let judged = allocated_by(|| {
        assert_valid(agreement.validate_input_rules(&rave, &action, &mut no_runs()));
    });
    assert!(
        judged < walk / 100,
        "judging the rules walked the inputs rather than reading them where they lie: {judged} bytes against {walk} for one walk"
    );
}

#[test]
fn the_engine_measures_its_input_without_writing_it_out() {
    // A single long string, so the input costs its length in memory and the
    // same written out. Handing it to the script costs two copies of it;
    // writing it out to measure it would be a third. Against a run on an empty
    // string, so the engine's own setup is not counted.
    let _validating = validating();
    let text = "x".repeat(900_000);
    let run_on = |text: &str| {
        let input = json!({ "inputs": { "note": { "data": text } } });
        let script = rmp_serde::to_vec("#{}").expect("encode the script");
        allocated_by(|| {
            RhaiEngine::new()
                .execute(&input, script, None)
                .expect("an input under the cap runs")
        })
    };
    let empty = run_on("");
    let full = run_on(&text);
    assert!(
        full < empty + 5 * text.len() / 2,
        "the engine copied its input more than twice: {full} bytes against {empty} for an empty one, and {} of input",
        text.len()
    );
}

/// An input name ten times what a refusal or a log line copies of one.
fn long_name() -> String {
    "n".repeat(10 * MAX_DETAIL_BYTES)
}

/// The agreement, code template and global definition `validate_create_rave`
/// resolves, the author's chain as genesis alone, and the lines a guest's log
/// hands the host. The agreement declares every input a RAVE here records, as
/// the executor's to provide.
fn expect_agreement_and_template(
    agreement: ActionHash,
    executor_rules: ExecutorRules,
    script: &str,
    input_signature: Value,
) {
    let template = action_hash_from_seed(11);
    let mut sa = dummy_smart_agreement(template.clone());
    sa.executor_rules = executor_rules;
    sa.input_rules = InputRules(
        ["bulk".to_string(), "amount".to_string(), long_name()]
            .into_iter()
            .map(|name| DataFetchInstruction {
                name,
                instruction: Instruction::ExecutorProvided,
            })
            .collect(),
    );
    let mut ct = dummy_code_template(PermissionSpace::Default);
    ct.execution_code = rmp_serde::to_vec(script).expect("encode the rhai script");
    ct.runtime_input_signature = input_signature;
    let mut mock = MockHdkT::new();
    expect_log_lines(&mut mock);
    expect_records_by_hash(
        &mut mock,
        vec![
            (agreement, smart_agreement_record_from(sa)),
            (template, code_template_record(ct)),
            rave_global_definition_in_effect(),
        ],
    );
    expect_must_get_agent_activity_at_genesis(&mut mock);
    set_hdk(mock);
}

/// A script that reproduces the empty output every RAVE here records, so Rule 1
/// passes and Rule 2 is reached.
const EMPTY_OUTPUT: &str = r#"#{ "output": #{} }"#;

#[test]
fn the_script_and_the_schema_check_read_one_root() {
    // Rules 1 and 2 in one run: the script reproduces the RAVE's empty output,
    // so Rule 2 is reached and refuses the inputs against the signature. Both
    // read the same root, which is what keeps the second of them free.
    let _validating = validating();
    let agreement = action_hash_from_seed(13);
    expect_agreement_and_template(
        agreement.clone(),
        ExecutorRules::Any,
        EMPTY_OUTPUT,
        json!({ "type": "string" }),
    );
    let mut rave = rave_recording(bulky_map(), bulky_map());
    rave.smart_agreement = agreement;
    let action = create_app_action(agent_pub_key_from_seed(20));

    let walk = one_walk();
    let run = allocated_by(|| {
        assert_invalid_contains(
            validate_create_rave(action, rave),
            "RAVE inputs do not match expected input signature",
        );
    });
    // Six walks of the two maps, near enough, for the parses, the root, and
    // what the engine makes of it. A root built per reader is two more, which
    // is the only thing this bound is about: a baseline that moves for another
    // reason belongs in the number, not in a failure.
    assert!(
        run < 7 * walk,
        "Rules 1 and 2 built the inputs twice: {run} bytes against {walk} for one walk"
    );
}

#[test]
fn validation_reads_the_inputs_once_before_it_runs_the_script() {
    // Everything before the executor rules, which refuse it, so what is
    // measured is that stretch and no more.
    let _validating = validating();
    let agreement = action_hash_from_seed(13);
    expect_agreement_and_template(
        agreement.clone(),
        ExecutorRules::AuthorizedExecutor(agent_pub_key_from_seed_32(77).into()),
        "#{}",
        json!({ "type": "string" }),
    );
    let mut rave = rave_recording(bulky_map(), RAVEInputHandler::new());
    rave.smart_agreement = agreement;
    let action = create_app_action(agent_pub_key_from_seed(20));

    let walk = one_walk();
    let read = allocated_by(|| {
        assert_invalid_contains(
            validate_create_rave(action, rave),
            "does not match authorized executor",
        );
    });
    assert!(
        read < 3 * walk / 2,
        "reaching the executor rules walked the inputs more than once: {read} bytes against {walk} for one walk"
    );
}

// ---------------------------------------------------------------------------
// What a refusal and a log line are built from: never the inputs themselves.
// ---------------------------------------------------------------------------

/// An input signature that holds `inputs.bulk` to `bulk` and `inputs.amount`
/// to `amount`.
fn signature_holding(bulk: Value, amount: Value) -> Value {
    json!({
        "type": "object",
        "properties": {
            "inputs": { "type": "object", "properties": { "bulk": bulk, "amount": amount } },
        },
    })
}

fn accepting_signature() -> Value {
    signature_holding(json!({ "type": "array" }), json!({ "type": "string" }))
}

/// Refuses the payload, an array, where a string is expected.
fn refusing_the_bulk() -> Value {
    signature_holding(json!({ "type": "string" }), json!({ "type": "string" }))
}

/// Refuses the small `amount`, a string, where a number is expected.
fn refusing_the_amount() -> Value {
    signature_holding(json!({ "type": "array" }), json!({ "type": "number" }))
}

/// What one validation came to.
struct Validation {
    verdict: ExternResult<ValidateCallbackResult>,
    allocated: usize,
    longest_log_line: usize,
}

/// Validates a RAVE holding `items` numbers under `inputs.bulk`, and beside
/// them an input whose name is longer than any bound on a line, against
/// `input_signature`.
///
/// `logging` installs the guest's own subscriber; otherwise one that wants
/// nothing is installed, so that no callsite answers from an earlier test's.
fn validate_bulk(items: usize, input_signature: Value, logging: bool) -> Validation {
    let _validating = validating();
    let agreement = action_hash_from_seed(13);
    expect_agreement_and_template(
        agreement.clone(),
        ExecutorRules::Any,
        EMPTY_OUTPUT,
        input_signature,
    );
    let mut inputs = bulky_map_of(items);
    inputs.insert(long_name(), single(json!("1")));
    let mut rave = rave_recording(RAVEInputHandler::new(), inputs);
    rave.smart_agreement = agreement;
    let action = create_app_action(agent_pub_key_from_seed(20));
    let _subscriber = if logging {
        tracing::subscriber::set_default(hdi::trace::WasmSubscriber::default())
    } else {
        tracing::subscriber::set_default(tracing::subscriber::NoSubscriber::default())
    };
    take_longest_log_line();
    let mut verdict = None;
    let allocated = allocated_by(|| verdict = Some(validate_create_rave(action, rave)));
    Validation {
        verdict: verdict.expect("the run reached a verdict"),
        allocated,
        longest_log_line: take_longest_log_line(),
    }
}

fn invalid_message(verdict: ExternResult<ValidateCallbackResult>) -> String {
    match verdict {
        Ok(ValidateCallbackResult::Invalid(message)) => message,
        other => panic!("expected Invalid, got {other:?}"),
    }
}

/// Room for a refusal to name an input, and far short of any payload here.
const SMALL_REFUSAL: usize = 128;

/// Room for one bounded message and where it was logged from.
const SMALL_LOG_LINE: usize = 4 * MAX_DETAIL_BYTES;

#[test]
fn a_refusal_names_the_input_whatever_its_size() {
    let refusals: Vec<String> = [PAYLOAD, 4 * PAYLOAD]
        .into_iter()
        .map(|items| invalid_message(validate_bulk(items, refusing_the_bulk(), true).verdict))
        .collect();
    assert!(
        refusals[0].contains("inputs.bulk"),
        "the refusal does not name the input that failed: {}",
        refusals[0]
    );
    assert!(
        refusals[0].len() < SMALL_REFUSAL,
        "the refusal carries more than the input's name: {} bytes",
        refusals[0].len()
    );
    assert_eq!(refusals[0], refusals[1], "the refusal grew with the input");
}

#[test]
fn a_refusal_of_a_whole_map_names_the_map() {
    let verdict = validate_bulk(
        PAYLOAD,
        json!({ "type": "object", "properties": { "inputs": { "type": "string" } } }),
        false,
    )
    .verdict;
    assert_eq!(
        invalid_message(verdict),
        "RAVE input inputs does not match expected input signature"
    );
}

#[test]
fn refusing_a_large_input_costs_what_refusing_a_small_one_does() {
    // The same run either way, logged as the guest logs it, up to the input
    // Rule 2 refuses. A refusal is its verdict and its log line, and neither
    // may copy what it refuses.
    let walk = one_walk();
    let small = validate_bulk(PAYLOAD, refusing_the_amount(), true);
    assert!(invalid_message(small.verdict).contains("inputs.amount"));
    let large = validate_bulk(PAYLOAD, refusing_the_bulk(), true);
    assert!(invalid_message(large.verdict).contains("inputs.bulk"));
    assert!(
        large.allocated < small.allocated + walk / 10,
        "refusing the large input built something its size: {} bytes against {} to refuse a small one, and {walk} for one walk",
        large.allocated,
        small.allocated
    );
    assert!(
        large.longest_log_line < SMALL_LOG_LINE,
        "a log line copied what was refused: {} bytes",
        large.longest_log_line
    );
}

#[test]
fn logging_a_validation_formats_nothing_the_size_of_its_inputs() {
    let walk = one_walk();
    let quiet = validate_bulk(PAYLOAD, accepting_signature(), false);
    assert_valid(quiet.verdict);
    assert_eq!(quiet.longest_log_line, 0, "the quiet run logged");
    let logged = validate_bulk(PAYLOAD, accepting_signature(), true);
    assert_valid(logged.verdict);
    assert!(
        logged.longest_log_line > 0,
        "the guest's subscriber logged nothing"
    );
    assert!(
        logged.longest_log_line < SMALL_LOG_LINE,
        "a log line copied the inputs or their names: {} bytes",
        logged.longest_log_line
    );
    assert!(
        logged.allocated < quiet.allocated + walk / 10,
        "the log lines copied the inputs: {} bytes logged against {} quiet, and {walk} for one walk",
        logged.allocated,
        quiet.allocated
    );
}
