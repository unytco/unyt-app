use crate::bounded::MAX_DETAIL_BYTES;
use crate::rhai_engine::memory::peak;
use crate::rhai_engine::tests::{
    blob_answers_every_read, blob_bytes_answer_every_read, holding_most_of_the_budget,
    shipped_template, take_longest_log_line,
};
use crate::rhai_engine::{
    PresetVariables, RhaiEngine, RhaiEngineConfig, RhaiEngineOutput, MAX_ARRAY_SIZE,
    MAX_CALL_LEVELS, MAX_JSON_DEPTH, MAX_MAP_SIZE, MAX_RUN_BYTES,
};
use crate::utils::is_deferrable_host_error;
use hdi::prelude::*;
use serde_json::{json, Value};

#[test]
fn test_max_operations() {
    // Create config with a specific operation limit
    let config = RhaiEngineConfig::default().with_max_operations(1000);
    let engine = RhaiEngine::with_config(config);
    let input = json!({});

    // Script that will exceed the operation limit
    let script = r#"
        let x = 0;
        for i in 0..2000 { x += i; } // This will exceed 1000 operations
    "#;
    let script_bytes = rmp_serde::to_vec(&script).unwrap();
    let result = engine.execute(&input, script_bytes, None);
    println!("result: {result:?}");
    assert!(matches!(result, Err(e) if e.to_string().contains("ErrorTooManyOperations")));
}

#[test]
fn the_default_operation_cap_ends_an_unbounded_loop() {
    // The cap the network runs under, not one a test configured. Rhai reads a
    // cap of 0 as unlimited and `no_time` leaves no timeout beside it, so this
    // default is the only thing between a runaway script and Holochain's
    // instruction meter, which traps every validator rather than judging.
    //
    // Bounded far above the cap rather than unbounded, so a cap that stopped
    // working fails this quickly instead of hanging CI until its timeout.
    let over_the_cap = RhaiEngineConfig::default().max_operations * 10;
    assert_refused(
        RhaiEngine::new().execute(
            &json!({}),
            rmp_serde::to_vec(&format!(
                "let x = 0; for i in 0..{over_the_cap} {{ x += i; }}"
            ))
            .expect("encode the script"),
            None,
        ),
        "ErrorTooManyOperations",
    );
}

#[test]
fn test_max_script_size() {
    let config = RhaiEngineConfig::default().with_max_script_size(1000); // 1KB script size limit
    let engine = RhaiEngine::with_config(config);

    // Test input size limit
    let large_input = json!({
        "data": "x".repeat(2000) // 2KB input
    });
    let small_script = r#"let x = 0;"#;
    let small_script_bytes = rmp_serde::to_vec(&small_script).unwrap();
    let result = engine.execute(&large_input, small_script_bytes, None);
    assert!(matches!(result, Err(e) if e.to_string().contains("Input too large")));

    // Test code size limit
    let small_input = json!({});
    let large_script = "let x = 0;".repeat(200); // ~2KB script
    let large_script_bytes = rmp_serde::to_vec(&large_script).unwrap();
    let result = engine.execute(&small_input, large_script_bytes, None);
    assert!(matches!(result, Err(e) if e.to_string().contains("Script size limit exceeded")));
}

#[test]
fn test_max_call_depth() {
    let config = RhaiEngineConfig::default().with_max_call_depth(5); // Set a low call depth limit
    let max_depth = config.max_recursion_depth;
    let engine = RhaiEngine::with_config(config);
    let input = json!({});

    // Script that will exceed the call depth limit
    let script = r#"
        fn recursive(n) {
            if n <= 0 { return 0; }
            return recursive(n - 1);
        }
        recursive(10);
    "#;

    let script_bytes = rmp_serde::to_vec(&script).unwrap();
    let result = engine.execute(&input, script_bytes, None);
    assert!(matches!(
        result,
        Err(e) if e.to_string().contains(&format!("Recursion depth exceeded: {max_depth} levels"))
    ));
}

#[test]
fn test_input_size_limit() {
    let config = RhaiEngineConfig::default().with_max_script_size(1000);
    let engine = RhaiEngine::with_config(config);

    // Create a large input object that exceeds the size limit
    let large_input = json!({
        "data": "x".repeat(2000) // 2KB input
    });

    let script = r#"let x = 0;"#;
    let script_bytes = rmp_serde::to_vec(&script).unwrap();
    let result = engine.execute(&large_input, script_bytes, None);
    assert!(matches!(result, Err(e) if e.to_string().contains("Input too large")));
}

#[test]
fn the_input_is_measured_at_its_written_length() {
    // At the cap and one byte under it, measured as the input is written out:
    // escapes and multi-byte characters count at their written width.
    let written = |text: &str| {
        json!({ "inputs": { "note": { "data": text } } })
            .to_string()
            .len()
    };
    let text = "é\u{1}\"".repeat(10);
    let cap = written(&text);
    let engine =
        |cap: usize| RhaiEngine::with_config(RhaiEngineConfig::default().with_max_script_size(cap));
    let run = |cap: usize| {
        engine(cap).execute(
            &json!({ "inputs": { "note": { "data": text } } }),
            rmp_serde::to_vec("#{}").expect("encode the script"),
            None,
        )
    };
    assert!(run(cap).is_ok(), "an input at the cap runs");
    assert_refused(run(cap - 1), "Input too large");
}

#[test]
fn test_module_imports() {
    let engine = RhaiEngine::new();
    let input = json!({});

    // Script that tries to import a module
    let script = r#"
        import "some_module";
    "#;

    let script_bytes = rmp_serde::to_vec(&script).unwrap();
    let result = engine.execute(&input, script_bytes, None);
    assert!(matches!(result, Err(e) if e.to_string().contains("Module import not allowed")));
}

// ---------------------------------------------------------------------------
// Value size, call depth and `sleep`: each one is a verdict the whole network
// reaches, never a panic or a stack overflow, which trap and retry forever.
// ---------------------------------------------------------------------------

fn run_with_input(input: &Value, script: &str) -> ExternResult<RhaiEngineOutput> {
    RhaiEngine::new().execute(
        input,
        rmp_serde::to_vec(script).expect("encode the script"),
        Some(PresetVariables {
            ea_id: ActionHash::from_raw_32(vec![200; 32]),
            executor: AgentPubKey::from_raw_32(vec![201; 32]),
            executed_timestamp: Timestamp::from_micros(1),
        }),
    )
}

fn run(script: &str) -> ExternResult<RhaiEngineOutput> {
    run_with_input(&json!({}), script)
}

fn assert_refused<T: std::fmt::Debug>(result: ExternResult<T>, expected: &str) {
    let error = result.expect_err("the run must fail rather than trap");
    assert!(
        !is_deferrable_host_error(&error),
        "a resource limit is a verdict every node reaches, not a retry: {error:?}"
    );
    let message = error.to_string();
    assert!(
        message.contains(expected),
        "expected an error naming {expected:?}, got {message}"
    );
}

/// A script that nests `depth` arrays deep, in `v`.
fn nested_array(depth: usize) -> String {
    format!("let v = 0; for i in 0..{depth} {{ v = [v]; }}")
}

/// A JSON value nested `depth` arrays deep.
fn deep_json(depth: usize) -> Value {
    let mut value = json!(0);
    for _ in 0..depth {
        value = json!([value]);
    }
    value
}

/// A script that nests `depth` maps deep, in `m`. Seeded with an integer, as
/// [`nested_array`] is, so that `depth` counts the maps and nothing else.
fn nested_map(depth: usize) -> String {
    format!(r#"let m = 0; for i in 0..{depth} {{ m = #{{ "a": m }}; }}"#)
}

#[test]
fn padding_an_array_past_the_cap_is_an_error() {
    // Sized at the cap plus one: `pad` allocates in a single operation, so a
    // removed cap costs one element here rather than the machine's memory.
    assert_refused(
        run(&format!("let a = []; a.pad({}, 0); a", MAX_ARRAY_SIZE + 1)),
        "Size of array/BLOB",
    );
}

#[test]
fn a_blob_past_the_cap_is_an_error() {
    assert_refused(
        run(&format!("blob({})", MAX_ARRAY_SIZE + 1)),
        "Size of array/BLOB",
    );
}

#[test]
fn doubling_an_array_is_an_error() {
    // Rhai's `array += array` measures the array it appends to, not the result,
    // so the first doubling lands past the cap and the second is refused. That
    // bounds a doubling loop at twice the cap, never further. Sized from half
    // the cap, so removing the cap costs three arrays, not the machine.
    assert_refused(
        run(&format!(
            "let a = []; a.pad({}, 0); let b = a; a += b; a += b; a",
            MAX_ARRAY_SIZE / 2 + 1
        )),
        "Size of array/BLOB",
    );
}

#[test]
fn doubling_a_map_is_an_error() {
    assert_refused(
        run(&format!(
            r#"let m = #{{}}; for i in 0..{} {{ m["k" + i] = 1; }} m = #{{ "x": m, "y": m }}; m"#,
            MAX_MAP_SIZE / 2 + 1
        )),
        "Size of object map",
    );
}

#[test]
fn sleep_is_an_error_not_a_panic() {
    // On wasm32 the standard library's `sleep` panics, and a panic inside
    // validation traps. Both of rhai's overloads have to be ours, however a
    // script reaches them.
    for call in [
        "sleep(1)",
        "sleep(1.0)",
        r#"Fn("sleep").call(1)"#,
        r#"call(Fn("sleep"), 1.0)"#,
        "let seconds = 1; seconds.sleep()",
        "let seconds = 1.0; seconds.sleep()",
    ] {
        assert_refused(run(call), "sleep is not available");
    }
}

#[test]
fn a_string_grown_past_its_cap_by_concatenation_is_an_error() {
    for grow in ["let t = s + s;", "s += s;"] {
        assert_refused(run(&format!("{MEGABYTE} {grow} #{{}}")), "Length of string");
    }
}

#[test]
fn eval_is_refused() {
    // A script that builds its own source hides what it does from anyone
    // reviewing the template. Refused while compiling, so a call rhai never
    // reaches is refused too.
    assert_refused(run(r#"eval("40 + 2")"#), "'eval' is disabled");
    assert_refused(
        run(r#"if false { eval("40 + 2") } #{}"#),
        "'eval' is disabled",
    );
    // The name taken as a function pointer instead, which the compiler never
    // sees as a call. `FnPtr::try_from` refuses it for being reserved, so the
    // refusal names that rather than the lexer's disabled symbol.
    assert_refused(
        run(r#"let f = Fn("eval"); f.call("40 + 2")"#),
        "ErrorParsing(Reserved(",
    );
}

#[test]
fn the_deepest_nesting_the_caps_allow_is_two_thousand_levels() {
    // Nesting costs one element or one property per level, so the deepest a
    // script reaches is the smaller cap doubled by alternating the two, or the
    // map cap alone. Rhai counts, clones and drops a value by recursing that
    // deep in rust, so the run has to reach the end on the stack wasm runs it
    // on rather than overflow, and no deeper nesting has to be reachable.
    on_a_stack(WASM_STACK, || {
        let alternating = format!(
            r#"let v = 0; for i in 0..{} {{ v = [#{{ "a": v }}]; }} #{{}}"#,
            MAX_ARRAY_SIZE
        );
        assert!(run(&alternating).is_ok(), "{MAX_ARRAY_SIZE} levels of each");
        assert_refused(
            run(&alternating.replace(
                &format!("0..{MAX_ARRAY_SIZE}"),
                &format!("0..{}", MAX_ARRAY_SIZE + 1),
            )),
            "Size of array/BLOB",
        );

        let maps_alone = format!(
            r#"let v = 0; for i in 0..{} {{ v = #{{ "a": v }}; }} #{{}}"#,
            MAX_MAP_SIZE
        );
        assert!(run(&maps_alone).is_ok(), "{MAX_MAP_SIZE} levels of map");
        assert_refused(
            run(&maps_alone.replace(
                &format!("0..{MAX_MAP_SIZE}"),
                &format!("0..{}", MAX_MAP_SIZE + 1),
            )),
            "Size of object map",
        );
    });
}

#[test]
fn recursion_inside_the_call_limit_runs() {
    // Rhai's own default is 8 levels in a debug build, so this fails unless the
    // engine sets the limit itself and a host test measures what wasm runs.
    let script = format!(
        "fn down(n) {{ if n <= 0 {{ return 0; }} return down(n - 1); }} down({}); #{{}}",
        MAX_CALL_LEVELS - 2
    );
    let result = run(&script);
    assert!(
        result.is_ok(),
        "a script must reach {} levels deep, got {result:?}",
        MAX_CALL_LEVELS - 2
    );
}

#[test]
fn recursion_past_the_call_limit_is_an_error() {
    // And 64 in a release build, so this is the other half of the same pin.
    let script = format!(
        "fn down(n) {{ if n <= 0 {{ return 0; }} return down(n - 1); }} down({})",
        MAX_CALL_LEVELS + 1
    );
    assert_refused(run(&script), "ErrorStackOverflow");
}

// ---------------------------------------------------------------------------
// What a run holds in bytes, which rhai's counts do not see.
// ---------------------------------------------------------------------------

/// A string of about a megabyte, in `s`. A key built from it holds that much
/// and counts as one property.
const MEGABYTE: &str = r#"let s = ""; s.pad(1048000, "x");"#;

/// Keys of a megabyte holding more than twice the budget, so a budget checked
/// only when the run ends fails the peak assertion, and a removed budget costs
/// a test about 120 MiB rather than the machine.
const KEYS_PAST_THE_BUDGET: usize = 2 * MAX_RUN_BYTES / 1_000_000 + 16;

fn run_watched(input: &Value, script: &str) -> (ExternResult<RhaiEngineOutput>, usize) {
    let from = peak::watch();
    let result = run_with_input(input, script);
    (result, peak::above(from))
}

fn assert_refused_for_memory((result, peak): (ExternResult<RhaiEngineOutput>, usize)) {
    assert_refused(result, "Memory limit exceeded");
    assert!(
        peak < 2 * MAX_RUN_BYTES,
        "a run is refused near its budget, not after it has held {peak} bytes"
    );
}

#[test]
fn a_map_whose_keys_outgrow_the_budget_is_an_error() {
    assert_refused_for_memory(run_watched(
        &json!({}),
        &format!(
            "{MEGABYTE} let m = #{{}}; for i in 0..{KEYS_PAST_THE_BUDGET} {{ m[s + i] = i; }} #{{}}"
        ),
    ));
}

#[test]
fn a_script_cannot_catch_its_way_past_the_memory_budget() {
    assert_refused_for_memory(run_watched(
        &json!({}),
        &format!(
            "{MEGABYTE} let m = #{{}}; try {{ for i in 0..{KEYS_PAST_THE_BUDGET} {{ m[s + i] = i; }} }} catch (e) {{}} m = (); #{{}}"
        ),
    ));
}

#[test]
fn padding_is_charged_a_copy_at_a_time() {
    // Two keys of a megabyte padded to the array cap are two properties a
    // copy, inside the map cap, and under rhai's own `pad` two gigabytes
    // copied in one call.
    assert_refused_for_memory(run_watched(
        &json!({}),
        &format!(
            "{MEGABYTE} let m = #{{}}; m[s + 1] = 1; m[s + 2] = 2; let a = []; a.pad({MAX_ARRAY_SIZE}, m); #{{}}"
        ),
    ));
}

#[test]
fn padding_is_held_to_the_counts_rhai_checks_after_it() {
    // Ours copies without rhai's own check of the counts the result reaches,
    // which rhai makes again on the array once `pad` returns.
    assert_refused(
        run("let inner = []; inner.pad(600, 0); let a = []; a.pad(2, inner); a"),
        "Size of array/BLOB",
    );
}

#[test]
fn letting_go_of_what_a_run_started_with_is_not_over_its_budget() {
    let input = json!({ "inputs": { "big": { "data": "x".repeat(900_000) } } });
    run_with_input(&input, "inputs = (); #{}").expect("a run holding less than it started with");
}

#[test]
fn currying_is_refused() {
    // After a dot the disabled keyword is not a property name, so that
    // spelling reads as a syntax error rather than naming `curry`.
    assert_refused(
        run(r#"fn g(a) { a } curry(Fn("g"), [1])"#),
        "'curry' is disabled",
    );
    assert_refused(
        run(r#"fn g(a) { a } Fn("g").curry([1])"#),
        "Expecting name of a property",
    );
    // By name at run time, which `disable_symbol` does not reach: rhai refuses
    // any keyword there on its own.
    assert_refused(
        run(r#"fn g(a) { a } Fn("curry").call(Fn("g"), [1])"#),
        r#"ErrorParsing(Reserved(\"curry\")"#,
    );
}

#[test]
fn records_the_memo_keeps_are_outside_the_runs_memory_budget() {
    // 256 data blobs of about 30 KB are near 8 MB the memo keeps, and the
    // script then holds most of the budget: both together are past it.
    blob_answers_every_read(&json!("x".repeat(30_000)));
    let reads: Vec<String> = (0..=u8::MAX)
        .map(|seed| {
            format!(
                r#"get_data_blob("{}");"#,
                ActionHash::from_raw_32(vec![seed; 32])
            )
        })
        .collect();
    run(&format!(
        "{} {} #{{}}",
        reads.join(" "),
        holding_most_of_the_budget()
    ))
    .expect("what the memo keeps is not the script's to hold");
}

#[test]
fn a_closure_cannot_capture() {
    // Captures are what would let closures nest without rhai counting them.
    assert_refused(
        run(r#"let y = 5; let f = |a| a + y; f.call(1)"#),
        r#"ErrorVariableNotFound(\"y\""#,
    );
}

#[test]
fn closures_do_not_nest() {
    // Each closure here would capture the one before it, and dropping the
    // last would recurse through all of them.
    let script = "let f = || 0; for i in 0..15000 { let g = f; f = || g.call(); } #{}";
    on_a_stack(SHALLOW_STACK, || run(script)).expect("a closure holds nothing to nest");
}

#[test]
fn an_anonymous_function_still_runs() {
    // As the shipped Holo Hosting template maps its invoice payloads.
    let output = run(r#"#{ "output": #{ "computed_values": #{ "v": [1, 2].map(|x| x + 1) } } }"#)
        .expect("an anonymous function that captures nothing");
    assert_eq!(
        output.output.computed_values.expect("the script reports")["v"],
        json!([2, 3])
    );
}

// ---------------------------------------------------------------------------
// Every entry point into the recursive JSON conversions, in both directions.
// ---------------------------------------------------------------------------

#[test]
fn a_deep_output_is_an_error() {
    assert_refused(
        run(&format!("{} v", nested_array(MAX_JSON_DEPTH + 1))),
        "nested deeper than",
    );
}

#[test]
fn a_deep_signature_payload_is_an_error() {
    let script = format!(
        r#"let sig = []; sig.pad(64, 0); {} hdi_verify_signature("{}", sig, v)"#,
        nested_array(MAX_JSON_DEPTH + 1),
        AgentPubKey::from_raw_32(vec![5; 32])
    );
    assert_refused(run(&script), "nested deeper than");
}

#[test]
fn a_deep_record_is_an_error() {
    let script = format!(
        "{} hdi_verify_record_signature(m)",
        nested_map(MAX_JSON_DEPTH + 1)
    );
    assert_refused(run(&script), "nested deeper than");
}

#[test]
fn a_record_at_the_deepest_the_guard_allows_is_not_a_depth_error() {
    // The map conversion counts the same levels now that its caller descends
    // ahead of the cast rather than the callee descending after it.
    let script = format!(
        "{} hdi_verify_record_signature(m)",
        nested_map(MAX_JSON_DEPTH)
    );
    let error = run(&script).expect_err("a map of maps is not a record");
    assert!(
        !error.to_string().contains("nested deeper than"),
        "one level short of the guard must not be a depth error: {error}"
    );
}

#[test]
fn a_deep_data_blob_is_an_error() {
    blob_answers_every_read(&deep_json(MAX_JSON_DEPTH + 1));
    assert_refused(
        run(&format!(
            r#"get_data_blob("{}")"#,
            ActionHash::from_raw_32(vec![9; 32])
        )),
        "nested deeper than",
    );
}

#[test]
fn a_data_blob_that_will_not_parse_is_reported_by_its_size() {
    // Anyone can store a malformed blob of up to 4 MB, and every node that
    // reads it builds this error, so what it costs must not follow the blob's
    // size. `0xc1` is msgpack's never-used byte, so the decode stops on the
    // first one and the length below is the blob's, not the parser's reach.
    const STORED: usize = 100_000;
    blob_bytes_answer_every_read(vec![0xc1; STORED]);
    let error = run(&format!(
        r#"get_data_blob("{}")"#,
        ActionHash::from_raw_32(vec![9; 32])
    ))
    .expect_err("a blob that will not parse is an error");
    let message = error.to_string();
    assert!(
        message.contains(&format!("{STORED} bytes")),
        "the error must name the size it refused: {message}"
    );
    // Bounded by the prefix and the parser's own words, not by what was stored.
    assert!(
        message.len() < 512,
        "the error must not carry the blob: {} chars",
        message.len()
    );
}

// ---------------------------------------------------------------------------
// The guard reaches a value before anything here that copies it: cloning or
// serializing a `serde_json::Value` recurses through the subtree the guard is
// about to refuse.
// ---------------------------------------------------------------------------

/// The deepest a decode here builds: every decode on these paths starts
/// `rmp-serde` afresh and it stops one short of 1024 nested containers. A
/// nested array costs a byte a level, so this is far under the 1 MB input cap.
const DEEPEST_DECODED: usize = 1023;

/// Room for the levels the guard allows and little else. Measured under this
/// workspace's dev profile, which is what CI runs the tests in: the guarded
/// conversions need 32 KB whatever the nesting, and the copy this ordering
/// removed needed 384 KB at [`DEEPEST_DECODED`]. Moving either that or
/// [`MAX_JSON_DEPTH`] means measuring again.
const SHALLOW_STACK: usize = 128 * 1024;

/// The stack wasmer runs guest code on by default, which Holochain keeps.
/// Recursion a cap bounds rather than a guard needs less of it in the wasm
/// build than here under the dev profile, measured with wasmer 7.1.0 and
/// Cranelift: at most 704 KiB against at least 736 KiB for rhai at the deepest
/// value the caps allow, and at most 192 KiB against at least 288 KiB for
/// `uniqueItems` at the deepest item a decode builds. So a test on it
/// overflows before the network would.
const WASM_STACK: usize = 1024 * 1024;

/// An overflow on this stack aborts the test binary rather than unwinding, so
/// a regression shows as the binary dying and not as a named failure.
fn on_a_stack<T: Send>(bytes: usize, work: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .stack_size(bytes)
            .spawn_scoped(scope, work)
            .expect("a thread with a stack of its own")
            .join()
            .expect("the work must not panic")
    })
}

#[test]
fn a_deep_input_is_refused_before_it_is_measured() {
    // `execute` serializes the whole input for the size cap, and serializing
    // recurses through it with no limit of its own. This input is past the cap
    // too, so a size check reached first would answer with its own error.
    let input = json!({ "inputs": deep_json(DEEPEST_DECODED) });
    let engine = RhaiEngine::with_config(RhaiEngineConfig::default().with_max_script_size(1000));
    assert_refused(
        engine
            .execute(&input, rmp_serde::to_vec("#{}").expect("encode"), None)
            .map(|_| ()),
        "nested deeper than",
    );
}

#[test]
fn a_deep_input_is_refused_before_it_is_converted() {
    let input = json!({ "inputs": deep_json(DEEPEST_DECODED) });
    assert_refused(
        on_a_stack(SHALLOW_STACK, || {
            RhaiEngine::input_to_scope(&input).map(|_| ())
        }),
        "nested deeper than",
    );
}

#[test]
fn a_deep_value_from_a_host_call_is_refused_before_it_is_converted() {
    // The conversion `get_data_blob` hands what it read to.
    let value = deep_json(DEEPEST_DECODED);
    assert_refused(
        on_a_stack(SHALLOW_STACK, || {
            RhaiEngine::json_to_rhai_dynamic(&value).map(|_| ())
        }),
        "nested deeper than",
    );
}

#[test]
fn unique_items_hashes_and_compares_the_deepest_decoded_item() {
    // Nothing guards the depth `uniqueItems` hashes and compares an item
    // through: the decoder bounds it, and the executor chooses the item.
    let schema = json!({ "type": "array", "uniqueItems": true, "items": {} });
    let item = deep_json(DEEPEST_DECODED - 1);
    let twice = json!([item, item]);
    let verdict = on_a_stack(WASM_STACK, || {
        crate::json_schema_validator::validate_json_schema(&schema, &twice)
    })
    .expect_err("the item is there twice");
    assert_eq!(
        verdict.reason(),
        "Array contains duplicate items at positions 0 and 1"
    );
}

#[test]
fn the_deepest_data_blob_that_decodes_is_a_verdict() {
    // The whole path, on the ordinary stack: a decode that had failed instead
    // would name the parse rather than the depth.
    blob_answers_every_read(&deep_json(DEEPEST_DECODED));
    assert_refused(
        run(&format!(
            r#"get_data_blob("{}")"#,
            ActionHash::from_raw_32(vec![9; 32])
        )),
        "nested deeper than",
    );
}

// ---------------------------------------------------------------------------
// What the caps must not refuse.
// ---------------------------------------------------------------------------

#[test]
fn an_input_at_the_deepest_the_guard_allows_runs() {
    // The same boundary as every other entry point: what `execute` takes is
    // each field, not the object holding them.
    assert!(run_with_input(&json!({ "inputs": deep_json(MAX_JSON_DEPTH) }), "#{}").is_ok());
    assert_refused(
        run_with_input(&json!({ "inputs": deep_json(MAX_JSON_DEPTH + 1) }), "#{}"),
        "nested deeper than",
    );
}

#[test]
fn the_heaviest_shipped_template_fits_the_caps() {
    // Holo Hosting proof-of-service is the largest consumer in the library: it
    // holds the funding allocations, every invoice payload and its own output
    // at once. The coordinator caps an execution at 256 consumed links, and the
    // operation budget stops this template at 100 invoice links, so this is the
    // most it ever runs, and it peaks at 656 array elements and 1600 map
    // properties, the floor the caps are set above.
    blob_answers_every_read(&json!({
        "base_per_st": "5", "base_per_gsp": "0.5", "base_per_get": "2", "base_per_wt1": "3",
    }));
    let funding: Vec<Value> = (0..156)
        .map(|i| {
            json!({ "data": {
                "amount": { "0": "100" },
                "source": ActionHash::from_raw_32(vec![i as u8; 32]).to_string(),
            }})
        })
        .collect();
    let invoices: Vec<Value> = (0..100)
        .map(|i| {
            json!({
                "link_hash": ActionHash::from_raw_32(vec![i as u8; 32]).to_string(),
                "data": [
                    { "host_pub_key": AgentPubKey::from_raw_32(vec![2; 32]).to_string(), "logs": [
                        {"k": "AgentInfo", "s": "2", "g": "1", "gt": "1"},
                        {"k": "AgentInfo", "s": "1", "gt": "1"},
                    ]},
                    { "host_pub_key": AgentPubKey::from_raw_32(vec![3; 32]).to_string(), "logs": [
                        {"k": "AgentInfo", "wt1": "4", "wt2": "5"},
                    ]},
                ],
            })
        })
        .collect();
    let input = json!({
        "consumed_inputs": {
            "edge_node_customer_spender_allocations": funding,
            "invoice_payloads": invoices,
        },
        "inputs": {
            "price_sheet_data_blob_hash": { "data": ActionHash::from_raw_32(vec![9; 32]).to_string() },
            "previous_execution": { "data": null },
        },
    });
    // Another test thread can hand this one a regex cache of `zfuel`'s to grow
    // or to free, which moves this thread's count, so the run's own peak is
    // the middle of three.
    let mut peaks = [0; 3];
    let mut output = None;
    for peak in &mut peaks {
        let (result, held) =
            run_watched(&input, &shipped_template("holo_hosting_proof_of_service"));
        output = Some(result.expect("the heaviest shipped template must run inside the caps"));
        *peak = held;
    }
    peaks.sort_unstable();
    let (output, held) = (output.expect("three runs"), peaks[1]);
    assert!(
        held * 8 < MAX_RUN_BYTES,
        "the byte budget leaves room for eight times the heaviest honest run, which held {held}"
    );
    assert_eq!(
        output
            .output
            .unyt_allocation
            .expect("the hosts and the executor are paid")
            .len(),
        201,
        "two host payments per invoice link, and the executor's dimension credit"
    );
}

// ---------------------------------------------------------------------------
// What a failed run reports: every node that validates it builds the report,
// so none of it is a whole value the script or its inputs sized.
// ---------------------------------------------------------------------------

/// Inputs holding `items` numbers, far past any bound on what a report carries.
fn bulky_input(items: usize) -> Value {
    json!({ "inputs": { "bulk": { "data": (0..items).collect::<Vec<_>>() } } })
}

fn report_of(result: ExternResult<RhaiEngineOutput>) -> String {
    result.expect_err("the run fails").to_string()
}

#[test]
fn a_thrown_input_is_reported_bounded() {
    let report = report_of(run_with_input(&bulky_input(50_000), "throw inputs;"));
    assert!(
        report.contains("Rhai Engine Execution Error: ErrorRuntime("),
        "the report still says what failed: {report}"
    );
    assert!(
        report.len() < 2 * MAX_DETAIL_BYTES,
        "the report copied the thrown value: {} bytes",
        report.len()
    );
}

/// What a host function's refusal says, caught inside the script so that
/// nothing on the way out of the run bounds it a second time. `big` is the
/// inputs as text, which a script may put in a container, as it may not put
/// an array past rhai's size cap.
fn caught_refusal(call: &str) -> String {
    let script = format!(
        r#"
        let big = `${{inputs}}`;
        let message = "";
        try {{ {call}; }} catch (err) {{ message = `${{err}}`; }}
        #{{ "output": #{{ "computed_values": #{{ "message": message }} }} }}
        "#
    );
    let output = run_with_input(&bulky_input(5_000), &script)
        .unwrap_or_else(|e| panic!("{call} is refused inside the script, got {e:?}"));
    let computed = output.output.computed_values.expect("the script reports");
    computed["message"]
        .as_str()
        .expect("the refusal as text")
        .to_string()
}

#[test]
fn a_host_function_names_a_value_it_refuses_bounded() {
    for (call, refusal_says) in [
        ("to_num(inputs)", "expected a number or numeric string"),
        ("to_num(`x${big}`)", "is not a finite number"),
        ("add_units(#{ \"1\": big }, #{})", "Failed to parse unit amount"),
        ("add_fuel(big, \"1\")", "Failed to parse unit a amount"),
        ("add_fuel(\"1\", big)", "Failed to parse fuel b amount"),
        ("sub_fuel(big, \"1\")", "Failed to parse fuel amount"),
        (
            "consume_allocations([#{ data: #{ amount: #{ \"1\": big }, source: \"s\" } }], \"1\", \"5\")",
            "allocation 0 amount",
        ),
        ("consume_allocations([], \"1\", big)", "is not a valid fuel amount"),
        (
            "let needed = \"-1\"; for i in 0..10000 { needed += \"_\"; } consume_allocations([], \"1\", needed)",
            "must not be negative",
        ),
        (
            "parse_record_to_parked_amount_and_source(#{ signed_action: big })",
            "Failed to convert to Record",
        ),
    ] {
        let refusal = caught_refusal(call);
        assert!(
            refusal.contains(refusal_says),
            "{call} was not refused where it names the value: {refusal}"
        );
        assert!(
            refusal.len() < 2 * MAX_DETAIL_BYTES,
            "{call} named the value it refused whole: {} bytes",
            refusal.len()
        );
    }
}

#[test]
fn an_output_that_will_not_parse_is_reported_bounded() {
    for (credit_limit, report_says) in [
        ("`${inputs}`", "A unit map must be a map"),
        ("#{ \"1\": `${inputs}` }", "Invalid z Fuel amount"),
    ] {
        let report = report_of(run_with_input(
            &bulky_input(50_000),
            &format!(r#"#{{ "output": #{{ "credit_limit": {credit_limit} }} }}"#),
        ));
        assert!(
            report.contains(report_says),
            "the report does not say what failed: {report}"
        );
        assert!(
            report.len() < 2 * MAX_DETAIL_BYTES,
            "the report copied the output: {} bytes",
            report.len()
        );
    }
}

#[test]
fn reading_a_data_blob_logs_its_size_not_its_contents() {
    let contents: Vec<String> = (0..1_000).map(|i| format!("{i:0>40}")).collect();
    blob_answers_every_read(&json!(contents));
    let read = format!(
        r#"get_data_blob("{}"); #{{ "output": #{{}} }}"#,
        ActionHash::from_raw_32(vec![9; 32])
    );
    // A line caches whether it is wanted when it is first reached, asking the
    // thread that reaches it, and another test's thread wants nothing. So the
    // read runs once under the subscriber, which reaches every line on it, and
    // the cache is then rebuilt from this thread.
    let _guest =
        hdi::prelude::tracing::subscriber::set_default(hdi::trace::WasmSubscriber::default());
    run(&read).expect("the blob reads");
    hdi::prelude::tracing::callsite::rebuild_interest_cache();
    take_longest_log_line();
    run(&read).expect("the blob reads");
    let longest = take_longest_log_line();
    assert!(longest > 0, "the guest subscriber handed the host no line");
    assert!(
        longest < 4 * MAX_DETAIL_BYTES,
        "a log line copied the blob: {longest} bytes"
    );
}
