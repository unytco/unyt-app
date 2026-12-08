//! Validation tests for `validate_create_rave`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/rave/create.rs`.
//!
//! Naming convention (intent-prefix), shared by every test file in this
//! directory:
//! - `valid_when_<reason>` — happy path
//! - `invalid_when_<reason>` — deterministic Invalid branch
//! - `regression_<host_call>_propagates_host_short_circuit` — Phase 1
//!   regression: host call returns `HostShortCircuit`, validator must
//!   surface it as `Err(_)`, never `Ok(Invalid(_))`.
//! - `errors_when_<reason>` — `Err(WasmError)` that is not a host short-circuit

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::bounded::MAX_DETAIL_BYTES;
use rave_engine::prelude::MAX_JSON_DEPTH;
use rave_engine::types::entries::migration::open::OpeningStateSummary;
use rave_engine::types::entries::migration::v0_2::{
    AgreementCarryForward, SummaryState, SummaryStatePayload,
};
use rave_engine::types::entries::smart_agreement::{
    CustomQuery, DataFetchInstruction, HdiCall, InputRules, Instruction, ProvidedBy, ReturnType,
    TransformInput,
};
use rave_engine::types::entries::UnitDefinition;
use rave_engine::types::{
    AddressBook, Allocation, CodeTemplate, GlobalDefinition, LaneDefinition, LinkTypes,
    MigrationConfig, PermissionSpace, RAVEInput, RAVEInputHandler, RAVEInputStdPayload,
    RAVEInputStdPayloadInner, RAVEOutput, RoleQualification, SmartAgreement, UnitAllocationsExt,
    UnitIndexMap, UnitMap, RAVE,
};
use serde_json::{json, Value};
use transactor_integrity::entries::create::validate_create_entry;
use transactor_integrity::entries::rave::{
    consumed_again, rave_conservation_totals, resolve_spend_amounts, validate_input_bindings,
    validate_per_link_bindings, validate_rave_conservation, RAVEInputMap, Spent,
};
use transactor_integrity::entries::EntryTypes;
use transactor_integrity::prelude::validate_create_rave;

/// `RAVEInput`'s two maps are private and only constructible from a parsed
/// handler, so a RAVE carrying a map that does not parse is built through serde.
fn rave_with_raw_inputs(
    smart_agreement: ActionHash,
    consumed_inputs: Value,
    inputs: Value,
) -> RAVE {
    RAVE {
        code_template: rave_code_template(),
        smart_agreement,
        required_inputs: Box::new(
            serde_json::from_value::<RAVEInput>(json!({
                "consumed_inputs": consumed_inputs,
                "inputs": inputs,
            }))
            .expect("RAVEInput from raw maps"),
        ),
        output: Box::new(RAVEOutput::default()),
        global_definition: rave_global_definition(),
        lane_definitions: Vec::new(),
        executed_timestamp: Timestamp::from_micros(1),
    }
}

fn dummy_rave(smart_agreement: ActionHash) -> RAVE {
    rave_with_raw_inputs(smart_agreement, json!({}), json!({}))
}

// ---------------------------------------------------------------------------
// Rule 7 — conservation check (`validate_rave_conservation`). Reached directly
// (the full `validate_create_rave` path is gated behind the Rule-1 Rhai
// reproduction); these drive the conservation branch and its host calls.
// ---------------------------------------------------------------------------

#[test]
fn valid_when_non_conserved_unit_differs() {
    // A non-conserved unit (a measurement) may differ between parked spend and
    // transferred output without violating conservation.
    use rave_engine::types::entries::global::unit_definition::{
        MeasurementUnitProperties, UnytType,
    };
    let gd_hash = action_hash_from_seed(50);
    // B64 fields validate their checksum on deserialize, so this hash (which lands
    // in the GD's `service_units`) must be `from_raw_32`, not a seed factory.
    let unit_def_hash = ActionHash::from_raw_32(vec![51; 32]);
    let measurement = UnitDefinition {
        unit_type: UnytType::MeasurementUnit(MeasurementUnitProperties {
            precision: zfuel::fuel::Precision::DEFAULT,
        }),
        ..Default::default()
    };
    let mut mock = MockHdkT::new();
    expect_gd_and_unit_definition(
        &mut mock,
        gd_hash.clone(),
        global_definition_with_service_unit("3", unit_def_hash.clone()),
        unit_def_hash,
        measurement,
    );
    set_hdk(mock);

    let parked = UnitMap::from(vec![(3u32, "5")]);
    let transferred = Some(UnitMap::from(vec![(3u32, "9")]));
    assert_valid(validate_rave_conservation(
        &parked,
        &transferred,
        &gd_hash,
        &[],
        &RAVEOutput::default(),
    ));
}

#[test]
fn valid_when_totals_differ_only_by_zero_amount_entry() {
    // The output total carries a phantom zero-amount index absent from the parked
    // spend: the totals differ structurally but no unit amount differs, so
    // conservation holds → Valid. (Zero-amount validity is enforced separately by
    // the ledger's unit checks.) No host call is reached.
    set_hdk(MockHdkT::new());
    let parked = UnitMap::from(vec![(0u32, "5")]);
    let transferred = Some(UnitMap::from(vec![(0u32, "5"), (7u32, "0")]));
    assert_valid(validate_rave_conservation(
        &parked,
        &transferred,
        &action_hash_from_seed(50),
        &[],
        &RAVEOutput::default(),
    ));
}

#[test]
fn invalid_when_conserved_unit_differs() {
    // A conserved (monetary) unit whose amount differs is a first-law violation.
    let gd_hash = action_hash_from_seed(50);
    // B64 fields validate their checksum on deserialize, so this hash (which lands
    // in the GD's `service_units`) must be `from_raw_32`, not a seed factory.
    let unit_def_hash = ActionHash::from_raw_32(vec![51; 32]);
    let mut mock = MockHdkT::new();
    expect_gd_and_unit_definition(
        &mut mock,
        gd_hash.clone(),
        global_definition_with_service_unit("0", unit_def_hash.clone()),
        unit_def_hash,
        UnitDefinition::default(), // MonetaryUnit → conserved
    );
    set_hdk(mock);

    let parked = UnitMap::from(vec![(0u32, "5")]);
    let transferred = Some(UnitMap::from(vec![(0u32, "3")]));
    assert_invalid_contains(
        validate_rave_conservation(&parked, &transferred, &gd_hash, &[], &RAVEOutput::default()),
        "first law",
    );
}

#[test]
fn invalid_when_masked_negative_conserved_pair() {
    // B65: a signed pair — +150 to the executor, −50 to a dummy receiver —
    // nets to +100 against 100 parked, so the SUMMED conserved total never
    // differs and the sum check alone passes while 50 was minted. The
    // per-component scan must reject the negative conserved component.
    let gd_hash = action_hash_from_seed(50);
    let unit_def_hash = ActionHash::from_raw_32(vec![51; 32]);
    let mut mock = MockHdkT::new();
    expect_gd_and_unit_definition(
        &mut mock,
        gd_hash.clone(),
        global_definition_with_service_unit("0", unit_def_hash.clone()),
        unit_def_hash,
        UnitDefinition::default(), // MonetaryUnit → conserved
    );
    set_hdk(mock);

    let output = RAVEOutput {
        unyt_allocation: Some(vec![
            Allocation {
                receiver: agent_pub_key_from_seed(21).into(),
                amounts: UnitMap::from(vec![(0u32, "150")]),
                sources: vec![action_hash_from_seed(31).into()],
            },
            Allocation {
                receiver: agent_pub_key_from_seed(22).into(),
                amounts: UnitMap::from(vec![(0u32, "-50")]),
                sources: vec![],
            },
        ]),
        ..Default::default()
    };
    let parked = UnitMap::from(vec![(0u32, "100")]);
    let transferred = Some(UnitMap::from(vec![(0u32, "100")])); // the masked sum
    assert_invalid_contains(
        validate_rave_conservation(&parked, &transferred, &gd_hash, &[], &output),
        "mask a mint",
    );
}

#[test]
fn valid_when_negative_non_conserved_component() {
    // A negative NON-conserved component (e.g. a signed measurement) is not a
    // mint vector — the per-component scan must not reject it.
    use rave_engine::types::entries::global::unit_definition::{
        MeasurementUnitProperties, UnytType,
    };
    let gd_hash = action_hash_from_seed(50);
    let unit_def_hash = ActionHash::from_raw_32(vec![51; 32]);
    let measurement = UnitDefinition {
        unit_type: UnytType::MeasurementUnit(MeasurementUnitProperties {
            precision: zfuel::fuel::Precision::DEFAULT,
        }),
        ..Default::default()
    };
    let mut mock = MockHdkT::new();
    expect_gd_and_unit_definition(
        &mut mock,
        gd_hash.clone(),
        global_definition_with_service_unit("3", unit_def_hash.clone()),
        unit_def_hash,
        measurement,
    );
    set_hdk(mock);

    let output = RAVEOutput {
        unyt_allocation: Some(vec![Allocation {
            receiver: agent_pub_key_from_seed(21).into(),
            amounts: UnitMap::from(vec![(3u32, "-2")]),
            sources: vec![],
        }]),
        ..Default::default()
    };
    let parked = UnitMap::new();
    let transferred = Some(UnitMap::from(vec![(3u32, "-2")]));
    assert_valid(validate_rave_conservation(
        &parked,
        &transferred,
        &gd_hash,
        &[],
        &output,
    ));
}

#[test]
fn invalid_when_locked_carries_negative_amount() {
    // The lock is a running balance — a negative held amount is meaningless
    // for ANY unit and is the masked pair's other face (pad the payout, park
    // the negative in `locked`). Rejected structurally, before any resolution
    // — no host call is reached.
    set_hdk(MockHdkT::new());
    let output = RAVEOutput {
        locked: Some(UnitMap::from(vec![(0u32, "-5")])),
        ..Default::default()
    };
    let parked = UnitMap::from(vec![(0u32, "5")]);
    let transferred = Some(UnitMap::from(vec![(0u32, "5")]));
    assert_invalid_contains(
        validate_rave_conservation(
            &parked,
            &transferred,
            &action_hash_from_seed(50),
            &[],
            &output,
        ),
        "negative amount",
    );
}

// ---------------------------------------------------------------------------
// Rule 7: ZFuel overflow in the allocation total.
// ---------------------------------------------------------------------------

/// The arithmetic contract Rule 7 stands on. zfuel 0.9.1 range-checks every
/// `Add` through `ZFuel::new`, so a sum past the precision's cap is `Err`,
/// never a saturated, wrapped, or panicking value. Two integer-precision
/// amounts each legal on their own can therefore sum to an error.
#[test]
fn zfuel_addition_past_the_precision_cap_returns_err() {
    use zfuel::fuel::{Precision, ZFuel};

    let integer_precision = Precision::new(0).unwrap();
    assert_eq!(ZFuel::max_units_at(integer_precision), 9_223_372_036_854);

    let half: ZFuel = "5000000000000".parse().expect("legal on its own");
    assert_eq!(half.precision, integer_precision);
    match half + half {
        Err(e) => assert!(
            format!("{e}").contains("Overflow") || format!("{e}").contains("exceeds"),
            "unexpected error: {e}"
        ),
        Ok(sum) => panic!("expected Err past the cap, got {sum}"),
    }
}

/// Rule 7 fails closed when the allocation total overflows.
///
/// `UnitAllocations::get_total_amount` sums the per-allocation `UnitMap`s, and
/// the sum is fallible. Read as an absent total and defaulted to an EMPTY one,
/// it left `differing_unit_indexes` empty, so the first-law branch was never
/// entered and 10 trillion conserved base unyt, funded by nothing, validated.
/// `rave_conservation_totals` returns the verdict instead.
#[test]
fn invalid_when_allocation_total_overflows_zfuel() {
    // No host call is reached: the totals are refused before any unit
    // definition is resolved.
    set_hdk(MockHdkT::new());

    // Each half is a legal `ZFuel` at precision 0; the pair sums past the cap.
    let half = "5000000000000";
    let output = RAVEOutput {
        unyt_allocation: Some(vec![
            Allocation {
                receiver: agent_pub_key_from_seed(21).into(),
                amounts: UnitMap::from(vec![(0u32, half)]),
                sources: vec![],
            },
            Allocation {
                receiver: agent_pub_key_from_seed(22).into(),
                amounts: UnitMap::from(vec![(0u32, half)]),
                sources: vec![],
            },
        ]),
        ..Default::default()
    };

    // The total is unsummable, and that is now an error rather than an absence.
    assert!(output
        .unyt_allocation
        .as_ref()
        .unwrap()
        .get_total_amount()
        .is_err());

    // Verbatim from `validate_create_rave`'s Rules 6 and 7: naming no sources
    // resolves to no parked inputs, and the overflowing total is the verdict.
    let sources = output.get_unique_sources();
    let (all_spend_amounts, _) =
        resolve_spend_amounts(&sources, &None, &run_by(link_executor()), &ea_id())
            .expect("no sources, so no host call")
            .expect("no sources, so nothing to reject");
    match rave_conservation_totals(all_spend_amounts, None, &output) {
        Ok(Err(ValidateCallbackResult::Invalid(message))) => {
            assert!(message.contains("do not sum"), "got: {message}")
        }
        other => panic!("an unsummable total must not be conserved, got {other:?}"),
    }
}

/// The control for `invalid_when_allocation_total_overflows_zfuel`: the same
/// unfunded two-allocation shape, with amounts that sum WITHOUT overflowing,
/// is caught. Overflow is the whole difference between the two outcomes.
#[test]
fn invalid_when_unfunded_allocation_total_is_within_the_cap() {
    let gd_hash = action_hash_from_seed(50);
    // B64 fields validate their checksum on deserialize, so this hash (which lands
    // in the GD's `service_units`) must be `from_raw_32`, not a seed factory.
    let unit_def_hash = ActionHash::from_raw_32(vec![51; 32]);
    let mut mock = MockHdkT::new();
    expect_gd_and_unit_definition(
        &mut mock,
        gd_hash.clone(),
        global_definition_with_service_unit("0", unit_def_hash.clone()),
        unit_def_hash,
        UnitDefinition::default(), // MonetaryUnit → conserved
    );
    set_hdk(mock);

    let output = RAVEOutput {
        unyt_allocation: Some(vec![
            Allocation {
                receiver: agent_pub_key_from_seed(21).into(),
                amounts: UnitMap::from(vec![(0u32, "5")]),
                sources: vec![],
            },
            Allocation {
                receiver: agent_pub_key_from_seed(22).into(),
                amounts: UnitMap::from(vec![(0u32, "5")]),
                sources: vec![],
            },
        ]),
        ..Default::default()
    };

    let (inputs, outputs) = rave_conservation_totals(vec![], None, &output)
        .expect("no host call is reached")
        .expect("these amounts sum without overflowing");
    assert_eq!(outputs, UnitMap::from(vec![(0u32, "10")]));

    assert_invalid_contains(
        validate_rave_conservation(&inputs, &Some(outputs), &gd_hash, &[], &output),
        "first law",
    );
}

#[test]
fn invalid_when_lock_source_not_predecessor() {
    // Rule 6: a named source that resolves to a valid record but is neither a
    // parked spend nor the immediately-preceding RAVE is a mint vector (an
    // arbitrary record claimed as a lock source), so it is a deterministic
    // `Ok(Err(Invalid))` — not a host error.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_not_parked_link(&mut mock);
    set_hdk(mock);

    let source: ActionHashB64 = action_hash_from_seed(31).into();
    match resolve_spend_amounts(&[source], &None, &run_by(link_executor()), &ea_id()) {
        Ok(Err(ValidateCallbackResult::Invalid(msg))) => {
            assert!(
                msg.contains("immediately-preceding RAVE"),
                "unexpected message: {msg}"
            );
        }
        other => panic!("expected Ok(Err(Invalid)), got {other:?}"),
    }
}

#[test]
fn regression_lock_source_fetch_that_could_not_complete_propagates() {
    // Rule 6's other branch. When the named source IS the predecessor, a fetch
    // that could not complete used to fall through and push NOTHING into the
    // spend total, quietly under-counting what Rule 7 then conserves against.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_missing(&mut mock, host_error);
    set_hdk(mock);

    let hash = action_hash_from_seed(30);
    let predecessor = Some((hash.clone(), dummy_rave(action_hash_from_seed(13))));
    assert_host_error(resolve_spend_amounts(
        &[hash.into()],
        &predecessor,
        &run_by(link_executor()),
        &ea_id(),
    ));
}

/// The predecessor is on the executor's own chain, so it is no source to read.
#[test]
fn a_predecessor_named_as_a_lock_source_is_no_parked_spend() {
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_not_parked_link(&mut mock);
    set_hdk(mock);

    let hash = action_hash_from_seed(30);
    let predecessor = Some((hash.clone(), dummy_rave(action_hash_from_seed(13))));
    let (amounts, parked_spends) = resolve_spend_amounts(
        &[hash.into()],
        &predecessor,
        &run_by(link_executor()),
        &ea_id(),
    )
    .expect("no host call fails")
    .expect("the predecessor is a lock source");
    assert!(amounts.is_empty(), "{amounts:?}");
    assert!(parked_spends.is_empty(), "{parked_spends:?}");
}

#[test]
fn regression_must_get_smart_agreement_propagates_host_short_circuit() {
    // Phase 1 Pattern A regression: `validate_create_rave`'s first line is
    // `SmartAgreement::must_get(&rave.smart_agreement)?`. With the Phase 1
    // fix this `?` propagates `HostShortCircuit` verbatim instead of
    // collapsing through a `.map_err` into a generic `Invalid`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(20);
    let action = create_app_action(author);
    let _ = dummy_smart_agreement(action_hash_from_seed(13));
    let rave = dummy_rave(action_hash_from_seed(13));

    assert_host_short_circuit(validate_create_rave(action, rave));
}

/// Judge one input rule against a RAVE that records nothing for it.
fn omitted_input_verdict(instruction: Instruction) -> ExternResult<ValidateCallbackResult> {
    set_hdk(MockHdkT::new());
    let mut sa = dummy_smart_agreement(rave_code_template());
    sa.input_rules = InputRules(vec![DataFetchInstruction {
        name: "unlock".to_string(),
        instruction,
    }]);
    // The RAVE's `required_inputs` is empty, so `unlock` is absent.
    let rave = dummy_rave(action_hash_from_seed(13));
    let action = create_app_action(agent_pub_key_from_seed(20));
    sa.validate_input_rules(&rave, &action, &mut no_runs())
}

#[test]
fn valid_when_a_declared_optional_input_is_omitted() {
    // Required-ness is decided by the input signature's `required` (Rule 2's schema
    // check) and by Rule 1's rhai re-execution: a script that reads a missing
    // input fails the re-run, so any input the agreement actually uses is enforced
    // there. `validate_input_rules` therefore does not reject an absent input: it
    // `continue`s past it, letting a declared-optional executor input (e.g.
    // holo_hosting's `unlock`, omitted from the signature's `required`) be left out.
    // Regression-locks the `None => continue` branches against a revert to
    // `None => Invalid`, on each instruction that reads the recorded value.
    assert_valid(omitted_input_verdict(Instruction::ExecutorProvided));
    assert_valid(omitted_input_verdict(Instruction::ExecutorProvidedPerLink));
    assert_valid(omitted_input_verdict(Instruction::Fixed(json!("locked"))));
    assert_valid(omitted_input_verdict(Instruction::Query(
        HdiCall::MustGetValidRecord(round_trip_link_hash()),
    )));
}

/// Judge one input rule against the JSON the RAVE records for it under `note`,
/// which is what the script is handed and so what validation has to compare.
fn recorded_input_verdict(
    instruction: Instruction,
    recorded: Value,
) -> ExternResult<ValidateCallbackResult> {
    let agreement = agreement_with("note", instruction);
    let rave = rave_with_raw_inputs(ea_id(), json!({}), json!({ "note": recorded }));
    agreement.validate_input_rules(
        &rave,
        &create_app_action(agent_pub_key_from_seed(20)),
        &mut no_runs(),
    )
}

#[test]
fn an_inputs_map_that_is_not_a_map_is_an_error_rather_than_every_rule_skipped() {
    // A lookup in something that is not a map answers `None` for every name,
    // so without this an `inputs` recording nothing at all passes every rule.
    set_hdk(MockHdkT::new());
    let agreement = agreement_with("note", Instruction::Fixed(json!("x")));
    let rave = rave_with_raw_inputs(ea_id(), json!({}), json!([{ "note": "x" }]));

    let verdict = agreement.validate_input_rules(
        &rave,
        &create_app_action(agent_pub_key_from_seed(20)),
        &mut no_runs(),
    );
    match verdict {
        // Deterministic, so the caller reaches `Invalid` rather than deferring
        // and retrying a fetch that never failed.
        Err(e) => assert!(
            !rave_engine::prelude::is_deferrable_host_error(&e),
            "the refusal must be deterministic, got a deferrable {e:?}"
        ),
        other => panic!("a non-map `inputs` must not let every rule pass: got {other:?}"),
    }
}

/// The only shape the coordinator writes for a derived value: `link_hash` is
/// omitted rather than null, and there is no other key.
fn derived(data: Value) -> Value {
    json!({ "data": data })
}

/// Every shape but [`derived`] that carries the same `data`, so a comparison
/// reading only `data`, or reading a parse of the record rather than the record,
/// would take each of them for the derived value.
///
/// The unparseable and non-string link hashes are the ones a parse drops:
/// `RAVEInputHandler::try_from` turns both into `None`.
fn not_derived(data: &Value) -> Vec<(&'static str, Value)> {
    vec![
        ("a list of one entry", json!([{ "data": data }])),
        (
            "a well formed link hash",
            json!({ "data": data, "link_hash": ActionHashB64::from(round_trip_link_hash()) }),
        ),
        (
            "a link hash that will not parse",
            json!({ "data": data, "link_hash": "junk" }),
        ),
        (
            "a link hash that is not a string",
            json!({ "data": data, "link_hash": 7 }),
        ),
        (
            "a null link hash",
            json!({ "data": data, "link_hash": Value::Null }),
        ),
        (
            "a smuggled key",
            json!({ "data": data, "note_hint": "executor controlled" }),
        ),
    ]
}

#[test]
fn invalid_when_a_fixed_input_is_recorded_in_another_shape() {
    set_hdk(MockHdkT::new());
    let fixed = json!(["a", "b"]);

    assert_valid(recorded_input_verdict(
        Instruction::Fixed(fixed.clone()),
        derived(fixed.clone()),
    ));
    for (shape, recorded) in not_derived(&fixed) {
        let verdict = recorded_input_verdict(Instruction::Fixed(fixed.clone()), recorded);
        assert!(
            matches!(&verdict, Ok(ValidateCallbackResult::Invalid(m)) if m.contains("does not match expected input")),
            "{shape} must not pass as the derived value: {verdict:?}"
        );
    }
}

#[test]
fn invalid_when_a_per_link_input_is_not_a_list_naming_a_link_for_each_value() {
    set_hdk(MockHdkT::new());
    let link = ActionHashB64::from(round_trip_link_hash());
    for recorded in [json!([]), json!([{ "data": "c", "link_hash": link }])] {
        assert_valid(recorded_input_verdict(
            Instruction::ExecutorProvidedPerLink,
            recorded,
        ));
    }
    let entry_hash = EntryHashB64::from(EntryHash::from_raw_32(vec![61; 32]));
    for (shape, recorded) in [
        ("one entry", json!({ "data": "c", "link_hash": link })),
        (
            "an entry naming no link",
            json!([{ "data": "c", "link_hash": link }, { "data": "d" }]),
        ),
        (
            "a link hash that will not parse",
            json!([{ "data": "c", "link_hash": "junk" }]),
        ),
        (
            "a link hash that is not a string",
            json!([{ "data": "c", "link_hash": 7 }]),
        ),
        (
            "a null link hash",
            json!([{ "data": "c", "link_hash": Value::Null }]),
        ),
        (
            "an entry's hash",
            json!([{ "data": "c", "link_hash": entry_hash }]),
        ),
    ] {
        let verdict = recorded_input_verdict(Instruction::ExecutorProvidedPerLink, recorded);
        assert!(
            matches!(&verdict, Ok(ValidateCallbackResult::Invalid(m)) if m.contains("not a list naming a link for each value: note")),
            "{shape} must not pass as a per-link input: {verdict:?}"
        );
    }
}

/// An empty chain, so the derived value is the empty array a list of no entries
/// would otherwise flatten to.
fn empty_activity_query() -> Instruction {
    Instruction::Query(HdiCall::MustGetAgentActivity(
        agent_pub_key_from_seed(21),
        ChainFilter::new(round_trip_link_hash()),
        TransformInput {
            hdk_queries: vec![],
            filter_entry_type: vec![],
            return_type: ReturnType::RegisterAgentActivity,
        },
    ))
}

fn expect_an_empty_chain() {
    let mut mock = MockHdkT::new();
    mock.expect_must_get_action().returning(|_| {
        Ok(SignedActionHashed::new_unchecked(
            create_app_action(agent_pub_key_from_seed(21)),
            Signature([0u8; 64]),
        ))
    });
    expect_must_get_agent_activity_empty(&mut mock);
    set_hdk(mock);
}

#[test]
fn invalid_when_a_query_input_is_recorded_in_another_shape() {
    expect_an_empty_chain();
    assert_valid(recorded_input_verdict(
        empty_activity_query(),
        derived(json!([])),
    ));

    for (shape, recorded) in not_derived(&json!([])) {
        expect_an_empty_chain();
        let verdict = recorded_input_verdict(empty_activity_query(), recorded);
        assert!(
            matches!(&verdict, Ok(ValidateCallbackResult::Invalid(m)) if m.contains("does not match expected input")),
            "{shape} must not pass as the derived value: {verdict:?}"
        );
    }
}

/// The `Fixed` and `Query` arms skip an input the `inputs` map omits, so a value
/// filed only under `consumed_inputs` reaches neither. Rule 5b refuses it, but
/// it runs later and elsewhere, so this pins the refusal rather than the arm.
#[test]
fn invalid_when_a_fixed_input_is_filed_as_consumed() {
    set_hdk(MockHdkT::new());
    let agreement = agreement_with("note", Instruction::Fixed(json!("x")));
    let inputs = input_map("note", single(json!("x"), Some(round_trip_link_hash())));

    assert_invalid_contains(
        bind_consumed(&agreement, &ea_id(), &inputs),
        "has no ProvidedBy rule in the SmartAgreement",
    );
}

/// A `Query` of the author's own chain.
fn own_chain_query() -> InputRules {
    InputRules(vec![DataFetchInstruction {
        name: "own_chain".to_string(),
        instruction: Instruction::Query(HdiCall::MustGetSelfActivity(
            serde_json::from_value(json!({
                "chain_top": null,
                "limit_conditions": "ToGenesis",
                "transformer": {
                    "hdk_queries": [],
                    "filter_entry_type": [],
                    "return_type": "RegisterAgentActivity",
                },
            }))
            .expect("a query of the author's own chain"),
        )),
    }])
}

/// In validation, a `MustGetSelfActivity` query walks the author's own chain
/// through `walk_authors_chain`, so it refuses a walk that holds a close.
#[test]
fn a_query_of_the_authors_own_chain_refuses_what_follows_a_close() {
    let author = agent_pub_key_from_seed(20);
    let mut mock = MockHdkT::new();
    expect_walk_after_close(&mut mock, author.clone());
    set_hdk(mock);

    let refusal = own_chain_query()
        .query_inputs_in_integrity(&create_app_action(author.clone()), |_| true)
        .expect_err("the walk holds a close");
    assert_refused_after_close(Err(refusal));

    let mut mock = MockHdkT::new();
    expect_must_get_agent_activity_at_genesis(&mut mock);
    set_hdk(mock);
    assert!(own_chain_query()
        .query_inputs_in_integrity(&create_app_action(author), |_| true)
        .is_ok());
}

/// An input's name is the agreement author's, or the executor's where no rule
/// claims it, so a refusal that names one holds it to the bound on what a
/// refusal copies.
#[test]
fn a_refusal_names_an_input_of_any_length_within_the_bound() {
    set_hdk(MockHdkT::new());
    let long = "n".repeat(10 * MAX_DETAIL_BYTES);

    let ruled = agreement_with(&long, Instruction::Fixed(json!("x")));
    let recorded = rave_with_raw_inputs(
        ea_id(),
        json!({}),
        json!({ long.clone(): derived(json!("y")) }),
    );
    let rule_verdict = ruled.validate_input_rules(
        &recorded,
        &create_app_action(agent_pub_key_from_seed(20)),
        &mut no_runs(),
    );

    let unclaimed = input_map(&long, single(json!("x"), Some(round_trip_link_hash())));
    let binding_verdict = bind_consumed(
        &agreement_with("note", Instruction::Fixed(json!("x"))),
        &ea_id(),
        &unclaimed,
    );
    let undeclared_verdict = bind_other(
        &agreement_with("note", Instruction::Fixed(json!("x"))),
        &ea_id(),
        &input_map(&long, single(json!("x"), None)),
    );

    for (verdict, says) in [
        (rule_verdict, "does not match expected input"),
        (binding_verdict, "has no ProvidedBy rule"),
        (undeclared_verdict, "has no rule in the SmartAgreement"),
    ] {
        match verdict {
            Ok(ValidateCallbackResult::Invalid(refusal)) => {
                assert!(refusal.contains(says), "refused elsewhere: {refusal}");
                assert!(
                    refusal.len() < 2 * MAX_DETAIL_BYTES,
                    "the refusal copied the whole name: {} bytes",
                    refusal.len()
                );
            }
            other => panic!("expected a refusal saying {says:?}, got {other:?}"),
        }
    }
}

#[test]
fn regression_must_get_global_definition_propagates_host_short_circuit() {
    // The global-definition fetch (first host call in the conservation check)
    // short-circuits; it must surface `Err(HostShortCircuit)`, never `Ok(Invalid)`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let parked = UnitMap::from(vec![(0u32, "5")]);
    let transferred = Some(UnitMap::from(vec![(0u32, "3")]));
    assert_host_short_circuit(validate_rave_conservation(
        &parked,
        &transferred,
        &action_hash_from_seed(50),
        &[],
        &RAVEOutput::default(),
    ));
}

#[test]
fn regression_must_get_unit_definition_propagates_host_short_circuit() {
    // The global definition resolves, but resolving the differing unit's
    // definition short-circuits; the `invalid_or_host_error` wrap must surface
    // `Err(HostShortCircuit)`, never collapse it to `Ok(Invalid)`.
    let gd_hash = action_hash_from_seed(50);
    // B64 fields validate their checksum on deserialize, so this hash (which lands
    // in the GD's `service_units`) must be `from_raw_32`, not a seed factory.
    let unit_def_hash = ActionHash::from_raw_32(vec![51; 32]);
    let mut mock = MockHdkT::new();
    expect_gd_then_unit_definition_short_circuits(
        &mut mock,
        gd_hash.clone(),
        global_definition_with_service_unit("0", unit_def_hash),
    );
    set_hdk(mock);

    let parked = UnitMap::from(vec![(0u32, "5")]);
    let transferred = Some(UnitMap::from(vec![(0u32, "3")]));
    assert_host_short_circuit(validate_rave_conservation(
        &parked,
        &transferred,
        &gd_hash,
        &[],
        &RAVEOutput::default(),
    ));
}

#[test]
fn regression_must_get_parked_link_propagates_host_short_circuit() {
    // Phase 1 regression on the Rule 6 source-resolution site: a named source
    // whose record isn't yet on this node makes `ParkedLink::must_get`
    // short-circuit; `resolve_spend_amounts` must propagate it as `Err(_)` for
    // retry, never collapse it into `Ok(Err(Invalid("...preceding RAVE")))`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let source: ActionHashB64 = action_hash_from_seed(30).into();
    let result = resolve_spend_amounts(&[source], &None, &run_by(link_executor()), &ea_id());
    assert!(
        matches!(&result, Err(e) if rave_engine::prelude::is_deferrable_host_error(e)),
        "ParkedLink::must_get short-circuit must propagate as Err, got {result:?}"
    );
}

#[test]
fn regression_resolve_source_spender_propagates_host_short_circuit() {
    // Phase 1 regression on the receipt validator's spender resolution.
    // `RAVE::resolve_source_spender` (reached via the public `get_all_spenders`)
    // fetches the source record with `must_get_valid_record`. When that record
    // isn't yet on this node the fetch short-circuits; it must propagate as
    // `Err(_)` for retry, never resolve to a spender — a non-deterministic spender
    // would diverge the receipt validator across nodes.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let mut rave = dummy_rave(action_hash_from_seed(13));
    *rave.output = RAVEOutput {
        unyt_allocation: Some(vec![Allocation {
            receiver: agent_pub_key_from_seed(20).into(),
            amounts: UnitMap::new(),
            sources: vec![action_hash_from_seed(30).into()],
        }]),
        ..Default::default()
    };

    let result = rave.get_all_spenders();
    assert!(
        matches!(&result, Err(e) if rave_engine::prelude::is_deferrable_host_error(e)),
        "resolve_source_spender short-circuit must propagate as Err, got {result:?}"
    );
}

#[test]
fn create_rave_invalid_after_the_authors_chain_closed() {
    let author = agent_pub_key_from_seed(20);
    let mut mock = expect_agreement_and_code_template(
        dummy_smart_agreement(rave_code_template()),
        reproducing_code_template(),
    );
    expect_walk_after_close(&mut mock, author.clone());
    set_hdk(mock);

    assert_refused_after_close(validate_create_rave(
        create_app_action(author),
        dummy_rave(ea_id()),
    ));
}

#[test]
fn regression_the_chain_walk_propagates_host_short_circuit() {
    // A walk that short-circuits propagates as `Err(_)` for retry. Read as an
    // empty chain it would skip the replay rules, misplace the lock baseline,
    // and warrant an executor over a credit adjustment it can no longer show.
    let mut mock = expect_agreement_and_code_template(
        dummy_smart_agreement(rave_code_template()),
        reproducing_code_template(),
    );
    expect_must_get_agent_activity_short_circuits(&mut mock);
    set_hdk(mock);

    assert_host_short_circuit(validate_create_rave(
        create_app_action(agent_pub_key_from_seed(20)),
        dummy_rave(ea_id()),
    ));
}

// ---------------------------------------------------------------------------
// Rule 5b: bind each input a role provides to the parked link it names
// (`validate_input_bindings`). Reached directly, for the same reason the
// conservation tests are: the full `validate_create_rave` path is gated behind
// the Rule-1 Rhai reproduction.
// ---------------------------------------------------------------------------

fn bind_consumed(
    smart_agreement: &SmartAgreement,
    ea_id: &ActionHash,
    inputs: &RAVEInputHandler,
) -> ExternResult<ValidateCallbackResult> {
    bind_as(
        smart_agreement,
        ea_id,
        inputs,
        RAVEInputMap::Consumed,
        &link_executor(),
    )
}

fn bind_other(
    smart_agreement: &SmartAgreement,
    ea_id: &ActionHash,
    inputs: &RAVEInputHandler,
) -> ExternResult<ValidateCallbackResult> {
    bind_as(
        smart_agreement,
        ea_id,
        inputs,
        RAVEInputMap::Other,
        &link_executor(),
    )
}

/// `validate_input_bindings` for a RAVE run by `executor`, as a verdict.
fn bind_as(
    smart_agreement: &SmartAgreement,
    ea_id: &ActionHash,
    inputs: &RAVEInputHandler,
    map: RAVEInputMap,
    executor: &AgentPubKey,
) -> ExternResult<ValidateCallbackResult> {
    Ok(validate_input_bindings(
        smart_agreement,
        ea_id,
        inputs,
        map,
        &run_by(executor.clone()),
    )?
    .map_or_else(|invalid| invalid, |_| ValidateCallbackResult::Valid))
}

/// A run by `executor`, later than every link these tests park.
fn run_by(executor: AgentPubKey) -> Action {
    create_app_action_at(executor, Timestamp::from_micros(1_000_000))
}

/// The target of every link these tests park, so the executor they name.
fn link_executor() -> AgentPubKey {
    agent_pub_key_from_seed_32(63)
}

fn link_creator() -> AgentPubKey {
    agent_pub_key_from_seed_32(62)
}

fn ea_id() -> ActionHash {
    action_hash_from_seed(60)
}

fn parked_link_hash() -> ActionHash {
    action_hash_from_seed(61)
}

/// One input rule, so an input named `name` is the only one the agreement
/// claims.
fn agreement_with(name: &str, instruction: Instruction) -> SmartAgreement {
    let mut sa = dummy_smart_agreement(rave_code_template());
    sa.input_rules = InputRules(vec![DataFetchInstruction {
        name: name.to_string(),
        instruction,
    }]);
    sa
}

/// One `ProvidedBy` rule, so an input named `name` is bound to a link carrying
/// `role`.
fn agreement_providing(name: &str, role: &str) -> SmartAgreement {
    let mut sa = agreement_with(name, Instruction::ProvidedBy(ProvidedBy(role.to_string())));
    sa.roles = vec![ea_role(role, RoleQualification::Any)];
    sa
}

fn parked_data_create(
    ea_id: ActionHash,
    role: &str,
    amount: Option<UnitMap>,
    payload: Value,
) -> TypedAction<CreateLinkData> {
    parked_link_create(
        link_creator(),
        Timestamp::from_micros(0),
        LinkTypes::ParkedData,
        ea_id,
        link_executor(),
        parked_data_tag(role, amount, payload),
    )
}

fn parked_data_record(ea_id: ActionHash, role: &str, payload: Value) -> Record {
    parked_link_record(parked_data_create(ea_id, role, None, payload))
}

/// Resolve [`parked_link_hash`] to `record` and nothing else, with the zome info
/// `ParkedLink::try_from` needs to read a link's type off its ordinal.
fn expect_link(record: Record) {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_records_by_hash(&mut mock, vec![(parked_link_hash(), record)]);
    set_hdk(mock);
}

fn input_map(name: &str, payload: RAVEInputStdPayload) -> RAVEInputHandler {
    let mut handler = RAVEInputHandler::new();
    handler.insert(name.to_string(), payload);
    handler
}

/// A data link whose own flag says `consumed`, parked to [`link_executor`].
fn consumed_data_record(payload: Value) -> Record {
    parked_link_record(parked_link_create(
        link_creator(),
        Timestamp::from_micros(0),
        LinkTypes::ParkedData,
        ea_id(),
        link_executor(),
        parked_data_tag_consumed("provider", None, payload, true),
    ))
}

fn another_executor() -> AgentPubKey {
    agent_pub_key_from_seed_32(64)
}

#[test]
fn invalid_when_a_consumed_input_is_parked_to_another_executor() {
    expect_link(consumed_data_record(json!({ "note": "x" })));

    assert_invalid_contains(
        bind_as(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
            RAVEInputMap::Consumed,
            &another_executor(),
        ),
        "consumes a link parked to another executor",
    );
}

/// The link's own flag decides, not the map the executor filed it in.
#[test]
fn invalid_when_a_consumed_link_filed_under_inputs_is_parked_to_another_executor() {
    expect_link(consumed_data_record(json!({ "note": "x" })));

    assert_invalid_contains(
        bind_as(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
            RAVEInputMap::Other,
            &another_executor(),
        ),
        "consumes a link parked to another executor",
    );
}

/// A reusable data link is readable by anyone.
#[test]
fn valid_when_a_reusable_input_is_parked_to_another_executor() {
    expect_link(parked_data_record(
        ea_id(),
        "provider",
        json!({ "note": "x" }),
    ));

    assert_valid(bind_as(
        &agreement_providing("note", "provider"),
        &ea_id(),
        &input_map("note", single(json!("x"), Some(parked_link_hash()))),
        RAVEInputMap::Other,
        &another_executor(),
    ));
}

/// Filed as consumed, a link is consumed whatever its own flag says.
#[test]
fn invalid_when_a_reusable_link_filed_as_consumed_is_parked_to_another_executor() {
    expect_link(parked_data_record(
        ea_id(),
        "provider",
        json!({ "note": "x" }),
    ));

    assert_invalid_contains(
        bind_as(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
            RAVEInputMap::Consumed,
            &another_executor(),
        ),
        "consumes a link parked to another executor",
    );
}

#[test]
fn a_consumed_link_is_handed_on_to_the_replay_check_whichever_map_holds_it() {
    let inputs = input_map("note", single(json!("x"), Some(parked_link_hash())));
    let bound: ActionHashB64 = parked_link_hash().into();
    for map in [RAVEInputMap::Consumed, RAVEInputMap::Other] {
        expect_link(consumed_data_record(json!({ "note": "x" })));
        let consumed = validate_input_bindings(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &inputs,
            map,
            &run_by(link_executor()),
        )
        .expect("no host call fails")
        .expect("the binding holds");
        assert_eq!(named(consumed), vec![(bound.clone(), link_creator())]);
    }

    let reusable_filed_as = |map| {
        expect_link(parked_data_record(
            ea_id(),
            "provider",
            json!({ "note": "x" }),
        ));
        let consumed = validate_input_bindings(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &inputs,
            map,
            &run_by(link_executor()),
        )
        .expect("no host call fails")
        .expect("the binding holds");
        named(consumed)
    };
    assert!(
        reusable_filed_as(RAVEInputMap::Other).is_empty(),
        "a reusable link read as an input is not consumed"
    );
    assert_eq!(
        reusable_filed_as(RAVEInputMap::Consumed),
        vec![(bound, link_creator())],
        "a link filed as consumed is consumed"
    );
}

/// Each spent link as the link and the agent who parked it.
fn named(spent: Vec<Spent>) -> Vec<(ActionHashB64, AgentPubKey)> {
    spent
        .into_iter()
        .map(|spent| (spent.link, spent.creator))
        .collect()
}

/// An earlier RAVE on the agreement holding `link_hash` in `inputs` or
/// `consumed_inputs`.
fn earlier_rave_binding(map: RAVEInputMap, link_hash: ActionHash) -> (ActionHash, RAVE) {
    let handler = input_map("note", single(json!("x"), Some(link_hash)));
    let (consumed_inputs, inputs) = match map {
        RAVEInputMap::Consumed => (handler, RAVEInputHandler::new()),
        RAVEInputMap::Other => (RAVEInputHandler::new(), handler),
    };
    let mut rave = dummy_rave(ea_id());
    rave.required_inputs = Box::new(RAVEInput::new(consumed_inputs, inputs));
    (action_hash_from_seed(65), rave)
}

/// Filing a consumed link under `inputs` does not let its executor use it twice.
/// The hashes are checksummed: an earlier RAVE's maps are read back from JSON.
#[test]
fn a_consumed_link_is_used_again_whichever_map_an_earlier_rave_filed_it_in() {
    let link = ActionHash::from_raw_32(vec![67; 32]);
    let consumed: Vec<ActionHashB64> = vec![link.clone().into()];
    for map in [RAVEInputMap::Consumed, RAVEInputMap::Other] {
        assert!(consumed_again(
            &consumed,
            &[earlier_rave_binding(map, link.clone())]
        ));
    }
    assert!(!consumed_again(
        &consumed,
        &[earlier_rave_binding(
            RAVEInputMap::Other,
            ActionHash::from_raw_32(vec![68; 32])
        )]
    ));
}

/// A parked spend named as an allocation source, parked to [`link_executor`].
fn parked_spend_source() -> (ActionHash, Record) {
    let create = parked_link_create(
        link_creator(),
        Timestamp::from_micros(0),
        LinkTypes::ParkedSpendBalance,
        ea_id(),
        link_executor(),
        parked_spend_tag(
            UnitMap::from(vec![(0u32, "5")]),
            UnitMap::new(),
            rave_engine::types::Ledger::new(vec![(0, "-5")], vec![], vec![], vec![]),
            action_hash_from_seed(50),
        ),
    );
    let hash = hash_action(Action::from(create.clone())).expect("hash action");
    (hash, parked_link_record(create))
}

#[test]
fn invalid_when_an_allocation_source_is_parked_to_another_executor() {
    let (hash, record) = parked_spend_source();
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_records_by_hash(&mut mock, vec![(hash.clone(), record)]);
    set_hdk(mock);

    match resolve_spend_amounts(&[hash.into()], &None, &run_by(another_executor()), &ea_id()) {
        Ok(Err(ValidateCallbackResult::Invalid(message))) => {
            assert!(
                message.contains("parked to another executor"),
                "got: {message}"
            )
        }
        other => panic!("a spend parked to another executor must be refused, got {other:?}"),
    }
}

#[test]
fn invalid_when_an_allocation_source_is_parked_on_another_agreement() {
    let (hash, record) = parked_spend_source();
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_records_by_hash(&mut mock, vec![(hash.clone(), record)]);
    set_hdk(mock);

    match resolve_spend_amounts(
        &[hash.into()],
        &None,
        &run_by(link_executor()),
        &action_hash_from_seed(69),
    ) {
        Ok(Err(ValidateCallbackResult::Invalid(message))) => {
            assert!(
                message.contains("parked on another agreement"),
                "got: {message}"
            )
        }
        other => panic!("a spend parked on another agreement must be refused, got {other:?}"),
    }
}

#[test]
fn valid_when_an_allocation_source_is_parked_to_its_executor() {
    let (hash, record) = parked_spend_source();
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_records_by_hash(&mut mock, vec![(hash.clone(), record)]);
    set_hdk(mock);

    let (amounts, parked_spends) = resolve_spend_amounts(
        &[hash.clone().into()],
        &None,
        &run_by(link_executor()),
        &ea_id(),
    )
    .expect("no host call fails")
    .expect("the source is parked to its executor");
    assert_eq!(amounts, vec![UnitMap::from(vec![(0u32, "5")])]);
    assert_eq!(named(parked_spends), vec![(hash.into(), link_creator())]);
}

#[test]
fn valid_when_a_consumed_input_matches_the_link_it_names() {
    expect_link(parked_data_record(
        ea_id(),
        "provider",
        json!({ "note": "x" }),
    ));

    assert_valid(bind_consumed(
        &agreement_providing("note", "provider"),
        &ea_id(),
        &input_map("note", single(json!("x"), Some(parked_link_hash()))),
    ));
}

/// The shape a `ProvidedBy` role actually fills: the allocation the link derives
/// from its own tag, whose `source` is the link's action hash. The executor
/// writes that hash into the RAVE, and Rule 5b recomputes it from the resolved
/// link rather than taking it.
fn allocation_case(recorded_source: ActionHash) -> ExternResult<ValidateCallbackResult> {
    expect_link(parked_link_record(allocation_create()));

    let provided = json!({
        "amount": UnitMap::from(vec![(0u32, "5")]),
        "source": ActionHashB64::from(recorded_source).to_string(),
    });

    bind_consumed(
        &agreement_providing("provider_allocations_invoice", "provider"),
        &ea_id(),
        &input_map(
            "provider_allocations_invoice",
            single(provided, Some(parked_link_hash())),
        ),
    )
}

fn allocation_create() -> TypedAction<CreateLinkData> {
    parked_data_create(
        ea_id(),
        "provider",
        Some(UnitMap::from(vec![(0u32, "5")])),
        json!({}),
    )
}

fn live_source() -> ActionHash {
    hash_action(Action::from(allocation_create())).expect("hash action")
}

#[test]
fn valid_when_a_consumed_allocation_matches_the_link_it_names() {
    assert_valid(allocation_case(live_source()));
}

#[test]
fn invalid_when_a_consumed_allocation_names_another_source() {
    assert_invalid_contains(
        allocation_case(action_hash_from_seed(65)),
        "does not match what its parked link provides",
    );
}

#[test]
fn invalid_when_a_consumed_input_names_no_link() {
    // Dropping `link_hash` is the cheapest way past a binding that only checks
    // the links it is given, so an input naming none is refused outright.
    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        bind_consumed(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("x"), None)),
        ),
        "names no parked link",
    );
}

#[test]
fn invalid_when_the_named_record_is_not_a_parked_link() {
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_not_parked_link(&mut mock);
    set_hdk(mock);

    assert_invalid_contains(
        bind_consumed(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
        ),
        "is not a parked link",
    );
}

#[test]
fn invalid_when_the_named_link_sits_on_another_agreement() {
    expect_link(parked_data_record(
        action_hash_from_seed(64),
        "provider",
        json!({ "note": "x" }),
    ));

    assert_invalid_contains(
        bind_consumed(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
        ),
        "on another agreement",
    );
}

#[test]
fn invalid_when_the_named_link_carries_another_role() {
    expect_link(parked_data_record(
        ea_id(),
        "onlooker",
        json!({ "note": "x" }),
    ));

    assert_invalid_contains(
        bind_consumed(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
        ),
        "for role onlooker, not provider",
    );
}

#[test]
fn invalid_when_the_recorded_value_is_not_what_the_link_provides() {
    expect_link(parked_data_record(
        ea_id(),
        "provider",
        json!({ "note": "x" }),
    ));

    assert_invalid_contains(
        bind_consumed(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("forged"), Some(parked_link_hash()))),
        ),
        "does not match what its parked link provides",
    );
}

#[test]
fn invalid_when_the_named_link_provides_nothing_for_the_input() {
    expect_link(parked_data_record(
        ea_id(),
        "provider",
        json!({ "other": "x" }),
    ));

    assert_invalid_contains(
        bind_consumed(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
        ),
        "is not a value its parked link provides",
    );
}

/// An `ExecutorProvided` input is one the executor authors, so naming it as
/// consumed is how a self-authored value would be passed off as parked.
#[test]
fn invalid_when_the_rule_named_does_not_provide_the_input_by_role() {
    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        bind_consumed(
            &agreement_with("note", Instruction::ExecutorProvided),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
        ),
        "has no ProvidedBy rule",
    );
}

/// Where the two halves of the fix meet: the input is named `amount`, which the
/// link derives from its tag, and the link's payload forges one. Answering the
/// payload first would have made the forgery the value the binding compared
/// against, so it would have matched.
fn forged_amount_case(recorded: Value) -> ExternResult<ValidateCallbackResult> {
    expect_link(parked_link_record(parked_data_create(
        ea_id(),
        "provider",
        Some(UnitMap::from(vec![(0u32, "5")])),
        json!({ "amount": { "0": "999" } }),
    )));

    bind_consumed(
        &agreement_providing("amount", "provider"),
        &ea_id(),
        &input_map("amount", single(recorded, Some(parked_link_hash()))),
    )
}

#[test]
fn invalid_when_a_consumed_input_records_the_amount_the_payload_forges() {
    assert_invalid_contains(
        forged_amount_case(json!({ "0": "999" })),
        "does not match what its parked link provides",
    );
}

#[test]
fn valid_when_a_consumed_input_records_the_amount_the_tag_carries() {
    assert_valid(forged_amount_case(
        UnitMap::from(vec![(0u32, "5")]).to_value(),
    ));
}

#[test]
fn invalid_when_no_input_rule_claims_the_consumed_input() {
    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        bind_consumed(
            &dummy_smart_agreement(rave_code_template()),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
        ),
        "has no ProvidedBy rule",
    );
}

#[test]
fn valid_when_every_element_of_an_aggregate_input_is_bound() {
    let second_link = action_hash_from_seed(62);
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        [parked_link_hash(), second_link.clone()]
            .into_iter()
            .map(|hash| {
                let link = parked_data_record(ea_id(), "provider", json!({ "note": "x" }));
                (hash, link)
            })
            .collect(),
    );
    set_hdk(mock);

    let bound = |link: ActionHash| RAVEInputStdPayloadInner {
        data: Box::new(json!("x")),
        link_hash: Some(link.into()),
    };

    assert_valid(bind_consumed(
        &agreement_providing("note", "provider"),
        &ea_id(),
        &input_map(
            "note",
            RAVEInputStdPayload::Vec(vec![bound(parked_link_hash()), bound(second_link)]),
        ),
    ));
}

/// An aggregating agreement records one input as a list, so every element has
/// to be bound, not just the first.
#[test]
fn invalid_when_a_later_element_of_an_aggregate_input_is_unbound() {
    expect_link(parked_data_record(
        ea_id(),
        "provider",
        json!({ "note": "x" }),
    ));

    let payload = RAVEInputStdPayload::Vec(vec![
        RAVEInputStdPayloadInner {
            data: Box::new(json!("x")),
            link_hash: Some(parked_link_hash().into()),
        },
        RAVEInputStdPayloadInner {
            data: Box::new(json!("x")),
            link_hash: None,
        },
    ]);

    assert_invalid_contains(
        bind_consumed(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", payload),
        ),
        "names no parked link",
    );
}

#[test]
fn regression_must_get_consumed_input_link_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    assert_host_short_circuit(bind_consumed(
        &agreement_providing("note", "provider"),
        &ea_id(),
        &input_map("note", single(json!("x"), Some(parked_link_hash()))),
    ));
}

// ---------------------------------------------------------------------------
// The same binding over the `inputs` map, which is where a `ProvidedBy` input
// its code template does not mark consumed lands. That map is mixed, so the
// entries no `ProvidedBy` rule claims have to come through untouched. The bare
// mock in those tests is the proof, since binding one would reach a host call
// it has no expectation for.
// ---------------------------------------------------------------------------

#[test]
fn valid_when_a_non_consumed_input_matches_the_link_it_names() {
    expect_link(parked_data_record(
        ea_id(),
        "provider",
        json!({ "note": "x" }),
    ));

    assert_valid(bind_other(
        &agreement_providing("note", "provider"),
        &ea_id(),
        &input_map("note", single(json!("x"), Some(parked_link_hash()))),
    ));
}

#[test]
fn invalid_when_a_non_consumed_input_names_no_link() {
    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        bind_other(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("x"), None)),
        ),
        "RAVE input names no parked link: note",
    );
}

#[test]
fn invalid_when_a_non_consumed_input_is_not_what_the_link_provides() {
    expect_link(parked_data_record(
        ea_id(),
        "provider",
        json!({ "note": "x" }),
    ));

    assert_invalid_contains(
        bind_other(
            &agreement_providing("note", "provider"),
            &ea_id(),
            &input_map("note", single(json!("forged"), Some(parked_link_hash()))),
        ),
        "RAVE input does not match what its parked link provides: note",
    );
}

#[test]
fn valid_when_a_fixed_input_names_no_link() {
    set_hdk(MockHdkT::new());

    assert_valid(bind_other(
        &agreement_with("note", Instruction::Fixed(json!("x"))),
        &ea_id(),
        &input_map("note", single(json!("x"), None)),
    ));
}

#[test]
fn valid_when_an_executor_provided_input_names_no_link() {
    set_hdk(MockHdkT::new());

    assert_valid(bind_other(
        &agreement_with("note", Instruction::ExecutorProvided),
        &ea_id(),
        &input_map("note", single(json!("x"), None)),
    ));
}

/// Rule 5b's verdict on `coupons` read by `instruction`, holding a value beside
/// each of `named`, for a RAVE consuming each of `consumed`.
fn bind_per_link(
    instruction: Instruction,
    named: &[Option<ActionHash>],
    consumed: &[ActionHash],
) -> ExternResult<ValidateCallbackResult> {
    let entries = named
        .iter()
        .map(|link| RAVEInputStdPayloadInner {
            data: Box::new(json!("c")),
            link_hash: link.clone().map(Into::into),
        })
        .collect();
    let consumed: Vec<Spent> = consumed
        .iter()
        .map(|link| Spent {
            link: link.clone().into(),
            creator: link_creator(),
            parked_at: Timestamp::from_micros(0),
        })
        .collect();
    Ok(validate_per_link_bindings(
        &agreement_with("coupons", instruction),
        &input_map("coupons", RAVEInputStdPayload::Vec(entries)),
        &consumed,
    )
    .map_or_else(|invalid| invalid, |()| ValidateCallbackResult::Valid))
}

#[test]
fn valid_when_each_per_link_value_names_a_link_the_rave_consumes() {
    let (a, b, c) = (
        action_hash_from_seed(70),
        action_hash_from_seed(71),
        action_hash_from_seed(72),
    );
    let per_link = Instruction::ExecutorProvidedPerLink;
    assert_valid(bind_per_link(
        per_link.clone(),
        &[Some(b.clone()), Some(a.clone())],
        &[a.clone(), b.clone(), c.clone()],
    ));
    assert_valid(bind_per_link(per_link, &[], std::slice::from_ref(&a)));
    // Rule 5b passes over an `ExecutorProvided` input, whatever links it names.
    assert_valid(bind_per_link(
        Instruction::ExecutorProvided,
        &[Some(c), Some(b.clone()), Some(b), None],
        &[a],
    ));
}

#[test]
fn invalid_when_a_per_link_value_names_a_link_the_rave_does_not_consume_or_one_twice() {
    let (a, b, c) = (
        action_hash_from_seed(70),
        action_hash_from_seed(71),
        action_hash_from_seed(72),
    );
    for (named, refusal) in [
        (
            vec![Some(a.clone()), Some(c)],
            "RAVE input holds a value for a link it does not consume: coupons",
        ),
        (
            vec![Some(a.clone()), Some(b.clone()), Some(a.clone())],
            "RAVE input names one link twice: coupons",
        ),
        (
            vec![Some(a.clone()), None],
            "RAVE input names no parked link: coupons",
        ),
    ] {
        assert_invalid_contains(
            bind_per_link(
                Instruction::ExecutorProvidedPerLink,
                &named,
                &[a.clone(), b.clone()],
            ),
            refusal,
        );
    }
}

#[test]
fn invalid_when_no_input_rule_claims_a_non_consumed_input() {
    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        bind_other(
            &dummy_smart_agreement(rave_code_template()),
            &ea_id(),
            &input_map("note", single(json!("x"), Some(parked_link_hash()))),
        ),
        "RAVE input has no rule in the SmartAgreement: note",
    );
}

// ---------------------------------------------------------------------------
// Rule 5b reached through `validate_create_rave` rather than called directly,
// which is what proves it is wired to the `inputs` map at all. Every rule ahead
// of it has to pass, so the code template reproduces the empty output the RAVE
// carries and its input signature accepts any object.
// ---------------------------------------------------------------------------

/// A `link_hash` is written out as base64 and read back through it, so this
/// hash needs the computed location bytes `from_raw_32` gives and the
/// `from_raw_36` seed factories do not.
fn round_trip_link_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![61; 32])
}

fn reproducing_code_template() -> CodeTemplate {
    let mut ct = dummy_code_template(PermissionSpace::Default);
    ct.execution_code = rmp_serde::to_vec("#{}").expect("encode the script");
    ct.runtime_input_signature = json!({ "type": "object", "properties": {} });
    ct
}

/// The agreement a spend is parked on, and a second one its executor publishes.
fn spending_agreement() -> ActionHash {
    ActionHash::from_raw_32(vec![90; 32])
}

fn another_agreement() -> ActionHash {
    ActionHash::from_raw_32(vec![91; 32])
}

/// A spend of 5 parked to [`link_executor`] on [`spending_agreement`], and a
/// RAVE on `on` whose script pays the executor that 5 from it, with
/// `credit_limit` beside the allocation when there is one.
fn paying_from_a_spend(
    on: ActionHash,
    credit_limit: Option<Value>,
) -> ((ActionHash, Record), CodeTemplate, RAVE) {
    paying_from_a_spend_parked_at(on, credit_limit, Timestamp::from_micros(0))
}

/// [`paying_from_a_spend`] with the spend parked at `parked_at`.
fn paying_from_a_spend_parked_at(
    on: ActionHash,
    credit_limit: Option<Value>,
    parked_at: Timestamp,
) -> ((ActionHash, Record), CodeTemplate, RAVE) {
    let (mut spends, template, rave) = paying_from_spends_parked_at(on, credit_limit, &[parked_at]);
    (spends.remove(0), template, rave)
}

/// [`paying_from_a_spend`] with a spend of 5 parked at each of `parked_at`, all
/// paid out together.
fn paying_from_spends_parked_at(
    on: ActionHash,
    credit_limit: Option<Value>,
    parked_at: &[Timestamp],
) -> (Vec<(ActionHash, Record)>, CodeTemplate, RAVE) {
    let spends: Vec<(ActionHash, Record)> = parked_at
        .iter()
        .map(|at| {
            let create = parked_link_create(
                link_creator(),
                *at,
                LinkTypes::ParkedSpendBalance,
                spending_agreement(),
                link_executor(),
                parked_spend_tag(
                    UnitMap::from(vec![(0u32, "5")]),
                    UnitMap::new(),
                    rave_engine::types::Ledger::new(vec![(0, "-5")], vec![], vec![], vec![]),
                    action_hash_from_seed(50),
                ),
            );
            (
                hash_action(Action::from(create.clone())).expect("hash action"),
                parked_link_record(create),
            )
        })
        .collect();
    let sources: Vec<String> = spends
        .iter()
        .map(|(spend, _)| ActionHashB64::from(spend.clone()).to_string())
        .collect();
    let mut output = json!({
        "unyt_allocation": [{
            "receiver": AgentPubKeyB64::from(link_executor()).to_string(),
            "amounts": { "0": (5 * spends.len()).to_string() },
            "sources": sources,
        }]
    });
    if let Some(credit_limit) = credit_limit {
        output["credit_limit"] = credit_limit;
    }
    // Rhai writes an object map `#{`, and no value here holds a `{`.
    let script = format!(
        r#"#{{ "output": {} }}"#,
        output.to_string().replace('{', "#{")
    );
    let mut template = reproducing_code_template();
    template.execution_code = rmp_serde::to_vec(&script).expect("encode the script");
    let rave = RAVE {
        output: Box::new(serde_json::from_value(output).expect("an allocation output")),
        ..dummy_rave(on)
    };
    (spends, template, rave)
}

/// A RAVE on `on` paying [`link_executor`] 5 from a spend parked to it on
/// [`spending_agreement`], after an earlier RAVE on `earlier_on` spent it.
fn create_rave_paying_from_a_spend(
    on: ActionHash,
    earlier_on: Option<ActionHash>,
) -> ExternResult<ValidateCallbackResult> {
    let (spend, template, rave) = paying_from_a_spend(on.clone(), None);
    let chain = earlier_on
        .map(|agreement| {
            record_with_app_entry_at::<RAVE>(
                link_executor(),
                Timestamp::from_micros(0),
                5,
                Entry::try_from(RAVE {
                    smart_agreement: agreement,
                    ..rave.clone()
                })
                .expect("serialize the earlier RAVE"),
            )
        })
        .into_iter()
        .collect();
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let served = expect_walk_and_records(
        &mut mock,
        link_executor(),
        chain,
        vec![
            (
                on,
                smart_agreement_record_from(dummy_smart_agreement(rave_code_template())),
            ),
            (rave_code_template(), code_template_record(template)),
            spend,
            rave_global_definition_in_effect(),
        ],
    );
    set_hdk(mock);
    validate_create_rave(
        create_app_action_on(&served, Timestamp::from_micros(1)),
        rave,
    )
}

/// `validate_create_rave` by [`link_executor`] over `rave`, serving `records`
/// and an executor's chain holding genesis alone, with every other agent's
/// activity answered by `source`. Hands back each activity read it made.
fn judge_recording_reads(
    records: Vec<(ActionHash, Record)>,
    rave: RAVE,
    source: impl Fn() -> ExternResult<Vec<AgentActivity>> + Send + 'static,
) -> (
    ExternResult<ValidateCallbackResult>,
    Vec<MustGetAgentActivityInput>,
) {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    record_activity_reads(&mut mock, move |input| {
        if input.author == link_executor() {
            Ok(vec![genesis_at(input)])
        } else {
            source()
        }
    });
    expect_records_by_hash(&mut mock, records);
    set_hdk(mock);
    let verdict = validate_create_rave(create_app_action(link_executor()), rave);
    (verdict, take_activity_reads())
}

/// What a RAVE paying from a spend consumes beside it.
enum Consumes {
    Nothing,
    /// The spend itself, as its `spender_allocations` input.
    TheSpend,
    /// A data link at [`round_trip_link_hash`], parked by the spend's creator.
    ANote,
}

/// A RAVE on [`spending_agreement`] paying from a spend and consuming what
/// `consumes` names, judged with every source read answered by `source`.
fn judge_paying_from_a_spend(
    consumes: Consumes,
    credit_limit: Option<Value>,
    source: impl Fn() -> ExternResult<Vec<AgentActivity>> + Send + 'static,
) -> (
    ExternResult<ValidateCallbackResult>,
    Vec<MustGetAgentActivityInput>,
    ActionHash,
) {
    let ((spend, spend_record), template, mut rave) =
        paying_from_a_spend(spending_agreement(), credit_limit);
    let mut records = vec![
        (rave_code_template(), code_template_record(template)),
        (spend.clone(), spend_record),
        rave_global_definition_in_effect(),
    ];
    let (agreement, consumed) = match consumes {
        Consumes::Nothing => (
            dummy_smart_agreement(rave_code_template()),
            RAVEInputHandler::new(),
        ),
        Consumes::TheSpend => {
            let provided = json!({
                "amount": UnitMap::from(vec![(0u32, "5")]),
                "source": ActionHashB64::from(spend.clone()).to_string(),
            });
            (
                agreement_providing("spender_allocations", "spender"),
                input_map("spender_allocations", single(provided, Some(spend.clone()))),
            )
        }
        Consumes::ANote => {
            records.push((
                round_trip_link_hash(),
                parked_link_record(parked_link_create(
                    link_creator(),
                    Timestamp::from_micros(0),
                    LinkTypes::ParkedData,
                    spending_agreement(),
                    link_executor(),
                    parked_data_tag("provider", None, json!({ "note": "x" })),
                )),
            ));
            (
                agreement_providing("note", "provider"),
                input_map("note", single(json!("x"), Some(round_trip_link_hash()))),
            )
        }
    };
    records.push((spending_agreement(), smart_agreement_record_from(agreement)));
    rave.required_inputs = Box::new(RAVEInput::new(consumed, RAVEInputHandler::new()));
    let (verdict, reads) = judge_recording_reads(records, rave, source);
    (verdict, reads, spend)
}

/// The executor's own walk, then one read at its creator of each of `sources`.
fn assert_walk_then_reads_of(reads: &[MustGetAgentActivityInput], sources: Vec<ActionHash>) {
    let Some((walk, read)) = reads.split_first() else {
        panic!("expected the walk, got no read");
    };
    assert_eq!(walk.author, link_executor());
    let mut read = read.to_vec();
    read.sort_by_key(|read| read.chain_filter.chain_top.clone());
    let mut expected: Vec<MustGetAgentActivityInput> = sources
        .into_iter()
        .map(|source| source_read(link_creator(), source))
        .collect();
    expected.sort_by_key(|read| read.chain_filter.chain_top.clone());
    assert_eq!(read, expected);
}

/// Rule 6 alone names the spend.
#[test]
fn create_rave_reads_a_spend_it_pays_from_at_its_creator() {
    let (verdict, reads, spend) =
        judge_paying_from_a_spend(Consumes::Nothing, None, || Ok(Vec::new()));
    assert_valid(verdict);
    assert_walk_then_reads_of(&reads, vec![spend]);
}

/// The verdict of `validate_create_rave` on a RAVE on [`spending_agreement`]
/// that consumes the spend it pays from and files `coupons(spend)` in `map` as
/// its per-link `coupons` input.
fn judge_recorded_coupons(
    map: RAVEInputMap,
    coupons: impl FnOnce(&ActionHash) -> Value,
) -> ExternResult<ValidateCallbackResult> {
    let ((spend, spend_record), template, mut rave) =
        paying_from_a_spend(spending_agreement(), None);
    let mut agreement = agreement_providing("spender_allocations", "spender");
    agreement.input_rules.0.push(DataFetchInstruction {
        name: "coupons".to_string(),
        instruction: Instruction::ExecutorProvidedPerLink,
    });
    let provided = json!({
        "amount": UnitMap::from(vec![(0u32, "5")]),
        "source": ActionHashB64::from(spend.clone()).to_string(),
    });
    let mut consumed = Value::from(input_map(
        "spender_allocations",
        single(provided, Some(spend.clone())),
    ));
    let mut inputs = json!({});
    match map {
        RAVEInputMap::Consumed => consumed["coupons"] = coupons(&spend),
        RAVEInputMap::Other => inputs["coupons"] = coupons(&spend),
    }
    rave.required_inputs = Box::new(
        serde_json::from_value(json!({ "consumed_inputs": consumed, "inputs": inputs }))
            .expect("RAVEInput from raw maps"),
    );
    let records = vec![
        (rave_code_template(), code_template_record(template)),
        (spend, spend_record),
        rave_global_definition_in_effect(),
        (spending_agreement(), smart_agreement_record_from(agreement)),
    ];
    judge_recording_reads(records, rave, || Ok(Vec::new())).0
}

/// `validate_create_rave` applies both the input rules and Rule 5b to a
/// per-link input.
#[test]
fn create_rave_records_a_per_link_value_only_beside_a_link_it_consumes() {
    let beside = |link: &ActionHash| json!([{ "data": "c", "link_hash": ActionHashB64::from(link.clone()) }]);
    assert_valid(judge_recorded_coupons(RAVEInputMap::Other, beside));
    assert_invalid_contains(
        judge_recorded_coupons(RAVEInputMap::Other, |_| beside(&round_trip_link_hash())),
        "RAVE input holds a value for a link it does not consume: coupons",
    );
    assert_invalid_contains(
        judge_recorded_coupons(RAVEInputMap::Consumed, beside),
        "RAVE consumed input is provided per link, so it consumes nothing: coupons",
    );
}

/// Rule 5b and Rule 6 name the one spend.
#[test]
fn create_rave_reads_a_spend_it_consumes_and_pays_from_once() {
    let (verdict, reads, spend) =
        judge_paying_from_a_spend(Consumes::TheSpend, None, || Ok(Vec::new()));
    assert_valid(verdict);
    assert_walk_then_reads_of(&reads, vec![spend]);
}

/// Two sources from one creator are two reads.
#[test]
fn create_rave_reads_each_source_it_consumes() {
    let (verdict, reads, spend) =
        judge_paying_from_a_spend(Consumes::ANote, None, || Ok(Vec::new()));
    assert_valid(verdict);
    assert_walk_then_reads_of(&reads, vec![spend, round_trip_link_hash()]);
}

#[test]
fn create_rave_defers_while_a_source_read_cannot_complete() {
    for missing in [host_short_circuit as fn() -> WasmError, host_error] {
        let (verdict, reads, spend) =
            judge_paying_from_a_spend(Consumes::TheSpend, None, move || Err(missing()));
        assert_defers_as(verdict, missing().error);
        assert_walk_then_reads_of(&reads, vec![spend]);
    }
}

/// Rule 8 is the last rule.
#[test]
fn create_rave_refused_by_its_last_rule_reads_no_source() {
    let (verdict, reads, _) =
        judge_paying_from_a_spend(Consumes::TheSpend, Some(json!({ "0": "1" })), || {
            Ok(Vec::new())
        });
    assert_invalid_contains(verdict, "not a enforced credit check agreement");
    assert_walk_then_reads_of(&reads, vec![]);
}
// ---------------------------------------------------------------------------
// Rule 2 reads each input where the RAVE records it, and Rule 5b takes only the
// inputs the agreement declares.
// ---------------------------------------------------------------------------

/// A RAVE recording `inputs` as written, under an agreement declaring each of
/// `declared` as the executor's to provide, whose code template requires
/// `inputs.amount`.
fn create_rave_recording(declared: &[&str], inputs: Value) -> ExternResult<ValidateCallbackResult> {
    create_rave_recording_against(
        json!({
            "type": "object",
            "properties": {
                "inputs": {
                    "type": "object",
                    "properties": { "amount": { "type": "string" } },
                    "required": ["amount"],
                },
            },
        }),
        declared,
        inputs,
    )
}

/// [`create_rave_recording`] against `signature`.
fn create_rave_recording_against(
    signature: Value,
    declared: &[&str],
    inputs: Value,
) -> ExternResult<ValidateCallbackResult> {
    let mut agreement = dummy_smart_agreement(rave_code_template());
    agreement.input_rules = InputRules(
        declared
            .iter()
            .map(|name| DataFetchInstruction {
                name: name.to_string(),
                instruction: Instruction::ExecutorProvided,
            })
            .collect(),
    );
    let mut template = reproducing_code_template();
    template.runtime_input_signature = signature;
    let mut mock = MockHdkT::new();
    let served = expect_walk_and_records(
        &mut mock,
        link_executor(),
        vec![],
        vec![
            (ea_id(), smart_agreement_record_from(agreement)),
            (rave_code_template(), code_template_record(template)),
            rave_global_definition_in_effect(),
        ],
    );
    set_hdk(mock);
    validate_create_rave(
        create_app_action_on(&served, Timestamp::from_micros(1)),
        rave_with_raw_inputs(ea_id(), json!({}), inputs),
    )
}

/// An entry named `data` carrying the inputs the signature asks for, beside
/// none of them. Both names are declared, so only Rule 2 stands in the way.
#[test]
fn create_rave_invalid_when_a_record_named_data_stands_in_for_the_inputs() {
    let forged = json!({ "data": { "data": 0, "amount": { "data": "1" } } });
    assert_invalid_contains(
        create_rave_recording(&["data", "amount"], forged),
        "RAVE input inputs.amount does not match expected input signature",
    );
    assert_invalid_contains(
        create_rave_recording(&["amount"], json!({})),
        "RAVE input inputs.amount does not match expected input signature",
    );
    assert_valid(create_rave_recording(
        &["amount"],
        json!({ "amount": { "data": "1" } }),
    ));
}

/// An input that runs the check out of steps is refused as that, not as a
/// value that does not match.
#[test]
fn create_rave_invalid_when_an_input_runs_the_schema_check_past_its_budget() {
    let signature = json!({
        "type": "object",
        "properties": {
            "inputs": {
                "type": "object",
                "properties": {
                    "note": { "type": "string", "pattern": "[ab]*a[ab]{2000}[^ab]" },
                },
            },
        },
    });
    assert_invalid_contains(
        create_rave_recording_against(
            signature,
            &["note"],
            json!({ "note": { "data": "ab".repeat(50_000) } }),
        ),
        "RAVE input inputs.note ran the input signature check past its budget",
    );
}

#[test]
fn create_rave_invalid_when_it_records_an_input_no_rule_declares() {
    assert_invalid_contains(
        create_rave_recording(
            &["amount"],
            json!({ "amount": { "data": "1" }, "note": { "data": "x" } }),
        ),
        "RAVE input has no rule in the SmartAgreement: note",
    );
}

/// One deduction, one payout: a spend funds one run of its agreement.
#[test]
fn create_rave_invalid_when_an_earlier_run_spent_its_spend() {
    assert_invalid_contains(
        create_rave_paying_from_a_spend(spending_agreement(), Some(spending_agreement())),
        "spend link that is already used in an older rave",
    );
}

/// Rule 5 walks back to the oldest spend a run names, so a run spending an
/// old spend beside a newer one still finds the earlier run that spent the old
/// one, though that run is older than the newer spend.
#[test]
fn create_rave_invalid_when_an_earlier_run_spent_its_oldest_spend() {
    let at = Timestamp::from_micros;
    let (_, _, earlier) = paying_from_spends_parked_at(spending_agreement(), None, &[at(10)]);
    let (spends, template, rave) =
        paying_from_spends_parked_at(spending_agreement(), None, &[at(10), at(25)]);
    let earlier_run = record_with_app_entry_at::<RAVE>(
        link_executor(),
        at(20),
        5,
        Entry::try_from(RAVE {
            executed_timestamp: at(20),
            ..earlier
        })
        .expect("serialize the earlier run"),
    );
    let mut network = paying_network(spending_agreement(), template, spends[0].clone());
    network.push(spends[1].clone());
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let served = expect_walk_and_records(&mut mock, link_executor(), vec![earlier_run], network);
    set_hdk(mock);
    assert_invalid_contains(
        validate_create_rave(
            create_app_action_on(&served, at(30)),
            RAVE {
                executed_timestamp: at(30),
                ..rave
            },
        ),
        "spend link that is already used in an older rave",
    );
}

/// A one-time agreement runs once per executor.
#[test]
fn create_rave_invalid_when_a_one_time_agreement_already_ran() {
    let run_once = |earlier: Vec<Record>| {
        let mut template = reproducing_code_template();
        template.one_time_run = true;
        let mut mock = MockHdkT::new();
        set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
        let served = expect_walk_and_records(
            &mut mock,
            link_executor(),
            earlier,
            vec![
                (
                    ea_id(),
                    smart_agreement_record_from(dummy_smart_agreement(rave_code_template())),
                ),
                (rave_code_template(), code_template_record(template)),
                rave_global_definition_in_effect(),
            ],
        );
        set_hdk(mock);
        validate_create_rave(
            create_app_action_on(&served, Timestamp::from_micros(1)),
            dummy_rave(ea_id()),
        )
    };
    assert_valid(run_once(vec![]));
    let earlier = record_with_app_entry_at::<RAVE>(
        link_executor(),
        Timestamp::from_micros(0),
        5,
        Entry::try_from(dummy_rave(ea_id())).expect("serialize the earlier run"),
    );
    assert_invalid_contains(run_once(vec![earlier]), "is already executed");
}

/// A run binds a consumed link no later than itself: Rule 5's walk for an
/// earlier run binding it stops at the link's time.
#[test]
fn create_rave_invalid_when_it_binds_a_link_parked_after_it() {
    let bind_parked_at = |at: i64| {
        let link = parked_link_record(parked_link_create(
            link_creator(),
            Timestamp::from_micros(at),
            LinkTypes::ParkedData,
            ea_id(),
            link_executor(),
            parked_data_tag_consumed("provider", None, json!({ "note": "x" }), true),
        ));
        let mut mock = MockHdkT::new();
        set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
        let served = expect_walk_and_records(
            &mut mock,
            link_executor(),
            vec![],
            vec![
                (
                    ea_id(),
                    smart_agreement_record_from(agreement_providing("note", "provider")),
                ),
                (
                    rave_code_template(),
                    code_template_record(reproducing_code_template()),
                ),
                (round_trip_link_hash(), link),
                rave_global_definition_in_effect(),
            ],
        );
        set_hdk(mock);
        let bound: Value =
            input_map("note", single(json!("x"), Some(round_trip_link_hash()))).into();
        validate_create_rave(
            create_app_action_on(&served, Timestamp::from_micros(1)),
            rave_with_raw_inputs(ea_id(), bound, json!({})),
        )
    };
    assert_invalid_contains(bind_parked_at(2), "names a link parked after it");
    assert_valid(bind_parked_at(1));
}

/// One deduction, one payout: a spend funds RAVEs only on its own agreement.
#[test]
fn create_rave_pays_from_a_spend_only_on_its_own_agreement() {
    assert_invalid_contains(
        create_rave_paying_from_a_spend(another_agreement(), None),
        "parked on another agreement",
    );
    assert_invalid_contains(
        create_rave_paying_from_a_spend(another_agreement(), Some(spending_agreement())),
        "parked on another agreement",
    );
    assert_valid(create_rave_paying_from_a_spend(spending_agreement(), None));
}

/// The network a RAVE paying from a spend on `on` resolves.
fn paying_network(
    on: ActionHash,
    template: CodeTemplate,
    spend: (ActionHash, Record),
) -> Vec<(ActionHash, Record)> {
    vec![
        (
            on,
            smart_agreement_record_from(dummy_smart_agreement(rave_code_template())),
        ),
        (rave_code_template(), code_template_record(template)),
        spend,
        rave_global_definition_in_effect(),
    ]
}

/// Rule 5 reads earlier runs back to the oldest link a run spends, and each run
/// is at least as late as what it spends, so a spend parked after its run would
/// let a later run's walk stop above the run that spent it first.
#[test]
fn create_rave_invalid_when_it_spends_a_link_parked_after_it() {
    let (spend, template, rave) =
        paying_from_a_spend_parked_at(spending_agreement(), None, Timestamp::from_micros(5));
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let served = expect_walk_and_records(
        &mut mock,
        link_executor(),
        vec![],
        paying_network(spending_agreement(), template, spend),
    );
    set_hdk(mock);
    assert_invalid_contains(
        validate_create_rave(
            create_app_action_on(&served, Timestamp::from_micros(1)),
            rave,
        ),
        "names a link parked after it",
    );
}

/// The executor ran the agreement since the spend was parked, without spending
/// it. Rule 5 reads that run and stops at the spend's time, so the walk ends in
/// its first batch however long the history.
#[test]
fn create_rave_reads_as_much_however_long_its_executors_history() {
    let reads = assert_reads_do_not_grow_with_history(link_executor(), |mut chain, mock| {
        set_zome_info_with_link_types(mock, 32, LINK_TYPE_COUNT);
        let (spend, template, rave) =
            paying_from_a_spend_parked_at(spending_agreement(), None, Timestamp::from_micros(10));
        chain.push_entry::<RAVE>(
            Timestamp::from_micros(20),
            Entry::try_from(dummy_rave(spending_agreement())).expect("serialize the earlier run"),
        );
        let action = create_app_action_on(&chain, Timestamp::from_micros(30));
        let rave = RAVE {
            executed_timestamp: Timestamp::from_micros(30),
            ..rave
        };
        (
            vec![chain],
            paying_network(spending_agreement(), template, spend),
            Box::new(move || validate_create_rave(action, rave)),
        )
    });
    assert_eq!(
        reads.0, 2,
        "one batch of the executor's chain, one read of the spend's"
    );
}

/// A RAVE by [`link_executor`] binding the link at [`round_trip_link_hash`] in
/// `now`, after an earlier RAVE on the agreement bound it in `earlier`.
fn create_rave_binding_again(
    link: Record,
    earlier: RAVEInputMap,
    now: RAVEInputMap,
) -> ExternResult<ValidateCallbackResult> {
    let (_, earlier_rave) = earlier_rave_binding(earlier, round_trip_link_hash());
    let earlier_record = record_with_app_entry_at::<RAVE>(
        link_executor(),
        Timestamp::from_micros(0),
        4,
        Entry::try_from(earlier_rave).expect("serialize the earlier RAVE"),
    );
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let served = expect_walk_and_records(
        &mut mock,
        link_executor(),
        vec![earlier_record],
        vec![
            (
                ea_id(),
                smart_agreement_record_from(agreement_providing("note", "provider")),
            ),
            (
                rave_code_template(),
                code_template_record(reproducing_code_template()),
            ),
            (round_trip_link_hash(), link),
            rave_global_definition_in_effect(),
        ],
    );
    set_hdk(mock);

    let bound: Value = input_map("note", single(json!("x"), Some(round_trip_link_hash()))).into();
    let (consumed_inputs, inputs) = match now {
        RAVEInputMap::Consumed => (bound, json!({})),
        RAVEInputMap::Other => (json!({}), bound),
    };
    validate_create_rave(
        create_app_action_on(&served, Timestamp::from_micros(1)),
        rave_with_raw_inputs(ea_id(), consumed_inputs, inputs),
    )
}

/// A link flagged consumed, filed under `inputs` by an earlier RAVE, is used.
#[test]
fn create_rave_invalid_when_a_consumed_link_filed_under_inputs_is_used_again() {
    let link = parked_link_record(parked_link_create(
        link_creator(),
        Timestamp::from_micros(0),
        LinkTypes::ParkedData,
        ea_id(),
        link_executor(),
        parked_data_tag_consumed("provider", None, json!({ "note": "x" }), true),
    ));
    assert_invalid_contains(
        create_rave_binding_again(link, RAVEInputMap::Other, RAVEInputMap::Consumed),
        "already used in an older rave",
    );
}

/// A reusable-flagged link filed under a consumed role cannot dodge the replay
/// check.
#[test]
fn create_rave_invalid_when_a_reusable_link_filed_as_consumed_is_used_again() {
    let link = parked_data_record(ea_id(), "provider", json!({ "note": "x" }));
    assert_invalid_contains(
        create_rave_binding_again(link, RAVEInputMap::Consumed, RAVEInputMap::Consumed),
        "already used in an older rave",
    );
}

#[test]
fn create_rave_valid_when_a_reusable_link_is_read_again() {
    let link = parked_data_record(ea_id(), "provider", json!({ "note": "x" }));
    assert_valid(create_rave_binding_again(
        link,
        RAVEInputMap::Other,
        RAVEInputMap::Other,
    ));
}

#[test]
fn create_rave_invalid_when_it_binds_one_consumed_link_twice() {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let served = expect_walk_and_records(
        &mut mock,
        link_executor(),
        vec![],
        vec![
            (
                ea_id(),
                smart_agreement_record_from(agreement_providing("note", "provider")),
            ),
            (
                rave_code_template(),
                code_template_record(reproducing_code_template()),
            ),
            (
                round_trip_link_hash(),
                parked_data_record(ea_id(), "provider", json!({ "note": "x" })),
            ),
            rave_global_definition_in_effect(),
        ],
    );
    set_hdk(mock);

    let inner = RAVEInputStdPayloadInner {
        data: Box::new(json!("x")),
        link_hash: Some(round_trip_link_hash().into()),
    };
    let twice: Value =
        input_map("note", RAVEInputStdPayload::Vec(vec![inner.clone(), inner])).into();
    assert_invalid_contains(
        validate_create_rave(
            create_app_action_on(&served, Timestamp::from_micros(1)),
            rave_with_raw_inputs(ea_id(), twice, json!({})),
        ),
        "consumes one link twice",
    );
}

/// One link may feed several inputs: the bridge's oracle deposit does. Its
/// creator's chain is read once.
#[test]
fn create_rave_valid_when_one_consumed_link_feeds_two_inputs() {
    let mut agreement = agreement_providing("note", "provider");
    agreement.input_rules.0.push(DataFetchInstruction {
        name: "memo".to_string(),
        instruction: Instruction::ProvidedBy(ProvidedBy("provider".to_string())),
    });
    let mut both = input_map("note", single(json!("x"), Some(round_trip_link_hash())));
    both.insert(
        "memo".to_string(),
        single(json!("y"), Some(round_trip_link_hash())),
    );
    let (verdict, reads) = judge_recording_reads(
        vec![
            (ea_id(), smart_agreement_record_from(agreement)),
            (
                rave_code_template(),
                code_template_record(reproducing_code_template()),
            ),
            (
                round_trip_link_hash(),
                parked_data_record(ea_id(), "provider", json!({ "note": "x", "memo": "y" })),
            ),
            rave_global_definition_in_effect(),
        ],
        rave_with_raw_inputs(ea_id(), both.into(), json!({})),
        || Ok(Vec::new()),
    );
    assert_valid(verdict);
    assert_eq!(
        reads[1..],
        [source_read(link_creator(), round_trip_link_hash())]
    );
}

/// A RAVE by [`link_executor`] reading, not consuming, the link at
/// [`round_trip_link_hash`] for its `note` input, recorded as `recorded`.
fn create_rave_with_provided_input(
    recorded: Value,
) -> (
    ExternResult<ValidateCallbackResult>,
    Vec<MustGetAgentActivityInput>,
) {
    let inputs = input_map("note", single(recorded, Some(round_trip_link_hash())));
    judge_recording_reads(
        vec![
            (
                ea_id(),
                smart_agreement_record_from(agreement_providing("note", "provider")),
            ),
            (
                rave_code_template(),
                code_template_record(reproducing_code_template()),
            ),
            (
                round_trip_link_hash(),
                parked_data_record(ea_id(), "provider", json!({ "note": "x" })),
            ),
            rave_global_definition_in_effect(),
        ],
        rave_with_raw_inputs(ea_id(), json!({}), inputs.into()),
        || Ok(Vec::new()),
    )
}

/// A link read but not consumed is not a source, so its creator's chain is not
/// read.
#[test]
fn create_rave_valid_when_a_non_consumed_input_matches_the_link_it_names() {
    let (verdict, reads) = create_rave_with_provided_input(json!("x"));
    assert_valid(verdict);
    assert_eq!(
        reads.iter().map(|read| &read.author).collect::<Vec<_>>(),
        vec![&link_executor()]
    );
}

#[test]
fn create_rave_invalid_when_a_non_consumed_input_is_not_what_the_link_provides() {
    assert_invalid_contains(
        create_rave_with_provided_input(json!("forged")).0,
        "RAVE input does not match what its parked link provides: note",
    );
}

// ---------------------------------------------------------------------------
// Every rule past the two fetches runs the template the RAVE names against the
// agreement it names, and the agreement names a template of its own. A pair
// that disagrees is refused before any of those rules runs.
// ---------------------------------------------------------------------------

/// Resolve `agreement` at [`ea_id`], `code_template` at [`rave_code_template`]
/// and the global definition in effect. Returned rather than installed, so a
/// test that runs past the binding can add the chain walk.
fn expect_agreement_and_code_template(
    agreement: SmartAgreement,
    code_template: CodeTemplate,
) -> MockHdkT {
    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![
            (ea_id(), smart_agreement_record_from(agreement)),
            (rave_code_template(), code_template_record(code_template)),
            rave_global_definition_in_effect(),
        ],
    );
    mock
}

/// A RAVE with no inputs. Under [`reproducing_code_template`] every rule past
/// the binding passes on it, so the verdict is the binding's alone.
fn validate_empty_rave(mock: MockHdkT) -> ExternResult<ValidateCallbackResult> {
    set_hdk(mock);
    validate_create_rave(
        create_app_action(agent_pub_key_from_seed(20)),
        dummy_rave(ea_id()),
    )
}

#[test]
fn create_rave_valid_when_the_agreement_names_the_raves_template() {
    let mut mock = expect_agreement_and_code_template(
        dummy_smart_agreement(rave_code_template()),
        reproducing_code_template(),
    );
    expect_must_get_agent_activity_at_genesis(&mut mock);
    assert_valid(validate_empty_rave(mock));
}

/// A `Global` template whose agreement its global definition does not enforce,
/// and no chain walk mocked, so only the binding check, which runs before both,
/// gives this refusal.
#[test]
fn create_rave_invalid_when_the_agreement_names_another_template() {
    let another_template = action_hash_from_seed(14);
    let verdict = validate_empty_rave(expect_agreement_and_code_template(
        dummy_smart_agreement(another_template.clone()),
        dummy_code_template(PermissionSpace::Global(None)),
    ));
    assert_invalid_contains(
        verdict,
        &format!(
            "RAVE names code template {}, but its smart agreement {} names code template {}",
            rave_code_template(),
            ea_id(),
            another_template
        ),
    );
}

// ---------------------------------------------------------------------------
// Strict input parsing. Both maps used to read as empty when one entry failed
// to parse, which is what made Rule 5b above, the Rule 5 reuse check and
// `validate_input_rules` pass over nothing.
// ---------------------------------------------------------------------------

fn validate_rave_with_raw_inputs(
    consumed_inputs: Value,
    inputs: Value,
) -> ExternResult<ValidateCallbackResult> {
    set_hdk(expect_agreement_and_code_template(
        dummy_smart_agreement(rave_code_template()),
        dummy_code_template(PermissionSpace::Default),
    ));

    validate_create_rave(
        create_app_action(agent_pub_key_from_seed(20)),
        rave_with_raw_inputs(ea_id(), consumed_inputs, inputs),
    )
}

#[test]
fn create_rave_invalid_when_a_consumed_input_entry_carries_no_data() {
    assert_invalid_contains(
        validate_rave_with_raw_inputs(json!({ "note": { "value": "x" } }), json!({})),
        "Data not found",
    );
}

#[test]
fn create_rave_invalid_when_an_input_entry_carries_no_data() {
    assert_invalid_contains(
        validate_rave_with_raw_inputs(json!({}), json!({ "note": { "value": "x" } })),
        "Data not found",
    );
}

/// The shape a real RAVE arrives in: `link_hash` is written as base64 and read
/// back through it. The hash therefore needs computed location bytes, which
/// `from_raw_32` gives and the `from_raw_36` seed factories do not.
#[test]
fn a_well_formed_consumed_input_map_round_trips_with_its_link_hash() {
    let link = ActionHash::from_raw_32(vec![61; 32]);
    let handler = input_map("note", single(json!("x"), Some(link.clone())));
    let rave = rave_with_raw_inputs(action_hash_from_seed(13), handler.into(), json!({}));

    let parsed = rave
        .required_inputs
        .get_consumed_inputs()
        .expect("a well formed map must parse");

    assert_eq!(
        parsed.0.get("note"),
        Some(&single(json!("x"), Some(link.clone())))
    );
    assert_eq!(parsed.get_link_hashes(), vec![ActionHashB64::from(link)]);
}

/// A map that is not a map at all, which no arm of `validate_input_rules`
/// reads: this parse is the only thing between it and Rule 5b taking it for an
/// empty one, which claims no binding for any consumed input declared.
#[test]
fn consumed_inputs_are_invalid_when_they_are_not_a_map() {
    let rave = rave_with_raw_inputs(action_hash_from_seed(13), json!(0), json!({}));

    let error = rave
        .required_inputs
        .get_consumed_inputs()
        .expect_err("a consumed map that is not a map must not parse");

    assert_invalid_contains(
        rave_engine::prelude::invalid_or_host_error(error),
        "expects a JSON object",
    );
}

#[test]
fn consumed_inputs_are_invalid_when_an_entry_carries_no_data() {
    let rave = rave_with_raw_inputs(
        action_hash_from_seed(13),
        json!({ "note": { "value": "x" } }),
        json!({}),
    );

    let error = rave
        .required_inputs
        .get_consumed_inputs()
        .expect_err("a map with a malformed entry must not parse");

    assert_invalid_contains(
        rave_engine::prelude::invalid_or_host_error(error),
        "Data not found",
    );
}

/// The list form has its own parse.
#[test]
fn inputs_are_invalid_when_a_list_entry_carries_no_data() {
    let rave = rave_with_raw_inputs(
        action_hash_from_seed(13),
        json!({}),
        json!({ "notes": [{ "data": "x" }, { "value": "y" }] }),
    );

    let error = rave
        .required_inputs
        .get_inputs()
        .expect_err("a list with a malformed element must not parse");

    assert_invalid_contains(
        rave_engine::prelude::invalid_or_host_error(error),
        "Data not found",
    );
}

// ---------------------------------------------------------------------------
// Rule 1, the Rhai re-execution. A host function inside the script fetches DHT
// records, and the error it gets has to leave `validate_create_rave` as `Err`
// (defer and retry), never as a verdict. Collapsing it warrants an executor who
// did nothing wrong, and a warrant cannot be taken back.
// ---------------------------------------------------------------------------

/// A code template whose Rhai execution code is `script`.
fn code_template_running(script: &str) -> CodeTemplate {
    let mut ct = dummy_code_template(PermissionSpace::Default);
    ct.execution_code = rmp_serde::to_vec(script).expect("encode the rhai script");
    ct
}

/// Drive `validate_create_rave` as far as Rule 1 with `script` as the
/// agreement's execution code. Only the agreement, code template and global
/// definition resolve; anything the script fetches fails with `missing`.
fn validate_rave_running(
    script: &str,
    missing: fn() -> WasmError,
) -> ExternResult<ValidateCallbackResult> {
    validate_rave_running_on(dummy_rave, script, missing)
}

/// The same, on the RAVE `rave` builds from the agreement it runs.
fn validate_rave_running_on(
    rave: impl FnOnce(ActionHash) -> RAVE,
    script: &str,
    missing: fn() -> WasmError,
) -> ExternResult<ValidateCallbackResult> {
    let agreement = action_hash_from_seed(13);
    let mut mock = MockHdkT::new();
    expect_records_by_hash_missing(
        &mut mock,
        vec![
            (
                agreement.clone(),
                smart_agreement_record_from(dummy_smart_agreement(rave_code_template())),
            ),
            (
                rave_code_template(),
                code_template_record(code_template_running(script)),
            ),
            rave_global_definition_in_effect(),
        ],
        missing,
    );
    // Rule 1 is reached only after the validator's one chain walk.
    expect_must_get_agent_activity_at_genesis(&mut mock);
    set_hdk(mock);

    validate_create_rave(
        create_app_action(agent_pub_key_from_seed(20)),
        rave(agreement),
    )
}

/// The hash a Rule 1 script cites, with the computed location bytes
/// `ActionHash::try_from(String)` checks.
fn cited_hash() -> String {
    ActionHash::from_raw_32(vec![81; 32]).to_string()
}

#[test]
fn regression_rhai_host_call_propagates_host_error() {
    // The whole defect: `get_spend_links_author` fetches a parked link the
    // validating node has not integrated, the fetch fails with `Host`, and the
    // RAVE used to be judged Invalid on it.
    assert_host_error(validate_rave_running(
        &format!(r#"get_spend_links_author("{}")"#, cited_hash()),
        host_error,
    ));
}

#[test]
fn regression_rhai_host_call_propagates_host_short_circuit() {
    assert_host_short_circuit(validate_rave_running(
        &format!(r#"get_spend_links_author("{}")"#, cited_hash()),
        host_short_circuit,
    ));
}

#[test]
fn regression_rhai_host_call_caught_by_the_script_still_propagates() {
    // The agreement library's `test_verify_signatures` catches its host-call
    // failures and carries on. The output it then computes is this node's
    // alone, so the deferral still has to win.
    assert_host_error(validate_rave_running(
        &format!(
            r#"
            try {{ get_spend_links_author("{}"); }} catch(error) {{ }}
            #{{ "output": #{{}} }}
            "#,
            cited_hash()
        ),
        host_error,
    ));
}

#[test]
fn invalid_when_the_agreements_script_cannot_run() {
    // The other half: a script that fails for a reason every node agrees on is
    // a verdict, not a retry. Turning these into deferrals would leave a real
    // rejection retrying forever.
    assert_invalid_contains(
        validate_rave_running("this_function_does_not_exist()", host_error),
        "Rhai Engine",
    );
}

#[test]
fn invalid_when_the_agreements_script_cites_an_unparseable_hash() {
    assert_invalid_contains(
        validate_rave_running(r#"get_spend_links_author("not-a-hash")"#, host_error),
        "ActionHash",
    );
}

// ---------------------------------------------------------------------------
// Rule 1's seed. The executor samples the time before the script runs and the
// conductor stamps the action afterwards, so the two never match and a script
// that reads the time reproduces only from the value the RAVE records.
// ---------------------------------------------------------------------------

/// A time a live run would carry, so the script sees the RFC3339 form it would
/// see in production rather than one near the epoch.
fn execution_action_time() -> Timestamp {
    Timestamp::from_micros(1_764_000_000_000_000)
}

fn seconds_before(timestamp: Timestamp, seconds: u64) -> Timestamp {
    (timestamp - std::time::Duration::from_secs(seconds)).expect("a time before the action")
}

/// Validate a RAVE whose script hands its `executed_timestamp` straight back as
/// the output, against an action stamped at [`execution_action_time`].
/// `recorded` is the time the RAVE says its script ran; `reproduces` is the
/// time whose rendering the RAVE's output carries, so the two differ exactly
/// when the output is not what `recorded` produces.
fn validate_rave_recording(
    recorded: Timestamp,
    reproduces: Timestamp,
) -> ExternResult<ValidateCallbackResult> {
    validate_rave_recording_on(recorded, reproduces, execution_action_time(), Vec::new())
}

/// A record on the author's chain at `timestamp`: the predecessor the floor is
/// read from. It carries a RAVE on another agreement, so no rule but the floor
/// reads it.
fn chain_record_at(timestamp: Timestamp) -> Record {
    record_with_app_entry_at::<RAVE>(
        agent_pub_key_from_seed(20),
        timestamp,
        1,
        credit_limit_rave_entry(
            another_agreement(),
            action_hash_from_seed(12),
            UnitMap::new(),
        ),
    )
}

/// [`validate_rave_recording`] against an action stamped at `action_time`, on a
/// chain holding `chain`.
fn validate_rave_recording_on(
    recorded: Timestamp,
    reproduces: Timestamp,
    action_time: Timestamp,
    chain: Vec<Record>,
) -> ExternResult<ValidateCallbackResult> {
    let mut template = reproducing_code_template();
    template.execution_code =
        rmp_serde::to_vec(r#"#{ "output": #{ "computed_values": executed_timestamp } }"#)
            .expect("encode the script");
    validate_rave_reporting(
        template,
        Value::String(reproduces.to_string()),
        recorded,
        action_time,
        chain,
    )
}

/// Validates a RAVE under `template` whose output holds only
/// `computed_values`, recording `recorded` as the time its script ran. It
/// reaches the validator through its entry, as it does in production.
fn validate_rave_reporting(
    template: CodeTemplate,
    computed_values: Value,
    recorded: Timestamp,
    action_time: Timestamp,
    chain: Vec<Record>,
) -> ExternResult<ValidateCallbackResult> {
    let agreement = action_hash_from_seed(13);
    let rave = RAVE {
        output: Box::new(RAVEOutput {
            computed_values: Some(computed_values),
            ..RAVEOutput::default()
        }),
        executed_timestamp: recorded,
        ..dummy_rave(agreement.clone())
    };
    let mut mock = MockHdkT::new();
    let served = expect_walk_and_records(
        &mut mock,
        agent_pub_key_from_seed(20),
        chain,
        vec![
            (
                agreement,
                smart_agreement_record_from(dummy_smart_agreement(rave_code_template())),
            ),
            (rave_code_template(), code_template_record(template)),
            rave_global_definition_in_effect(),
        ],
    );
    set_hdk(mock);

    validate_create_rave(
        create_app_action_on(&served, action_time),
        through_entry(rave),
    )
}

/// Validates a RAVE whose script reports `x` as the Rhai literal `script_x`,
/// which must be `x` in JSON for the replay to match, under a template with
/// `output_signature`.
fn validate_rave_computing(
    output_signature: Value,
    script_x: &str,
    x: Value,
) -> ExternResult<ValidateCallbackResult> {
    let mut template = reproducing_code_template();
    template.execution_code = rmp_serde::to_vec(&format!(
        r#"#{{ "output": #{{ "computed_values": #{{ "x": {script_x} }} }} }}"#
    ))
    .expect("encode the script");
    template.output_signature = output_signature;
    validate_rave_reporting(
        template,
        json!({ "x": x }),
        seconds_before(execution_action_time(), 5),
        execution_action_time(),
        Vec::new(),
    )
}

fn declaring_x_a_string() -> Value {
    json!({
        "type": "object",
        "properties": {
            "computed_values": {
                "type": "object",
                "properties": { "x": { "type": "string" } },
                "required": ["x"],
            },
        },
    })
}

#[test]
fn create_rave_invalid_when_its_computed_values_break_the_output_signature() {
    assert_invalid_contains(
        validate_rave_computing(declaring_x_a_string(), "1", json!(1)),
        "RAVE computed_values do not match the output signature: x: Expected string value",
    );
}

#[test]
fn create_rave_valid_when_its_computed_values_fit_the_output_signature() {
    assert_valid(validate_rave_computing(
        declaring_x_a_string(),
        r#""one""#,
        json!("one"),
    ));
}

/// A template whose output signature lists no `computed_values` under its
/// `properties` has none checked, and a `computed_values` key beside them is
/// no schema.
#[test]
fn create_rave_valid_when_its_template_declares_no_computed_values() {
    let beside_the_properties = json!({
        "type": "object",
        "properties": {},
        "computed_values": declaring_x_a_string()["properties"]["computed_values"],
    });
    for output_signature in [
        json!({ "type": "object", "properties": {} }),
        beside_the_properties,
    ] {
        assert_valid(validate_rave_computing(output_signature, "1", json!(1)));
    }
}

#[test]
fn create_rave_valid_when_its_output_is_what_the_recorded_time_produces() {
    let recorded = seconds_before(execution_action_time(), 5);
    assert_valid(validate_rave_recording(recorded, recorded));
}

#[test]
fn create_rave_invalid_when_its_output_is_what_the_action_timestamp_produces() {
    // The whole defect: the action's timestamp is the seed validation used
    // before, so this output is the one an honest executor never produces.
    assert_invalid_contains(
        validate_rave_recording(
            seconds_before(execution_action_time(), 5),
            execution_action_time(),
        ),
        "output does not match expected output",
    );
}

#[test]
fn create_rave_invalid_when_the_recorded_time_is_later_than_its_action() {
    let recorded = Timestamp::from_micros(execution_action_time().as_micros() + 1);
    assert_invalid_contains(
        validate_rave_recording(recorded, recorded),
        "later than its action timestamp",
    );
}

#[test]
fn create_rave_invalid_when_the_recorded_time_is_older_than_the_tolerance() {
    let recorded =
        Timestamp::from_micros(seconds_before(execution_action_time(), 120).as_micros() - 1);
    assert_invalid_contains(
        validate_rave_recording(recorded, recorded),
        "more than 120s before its action timestamp",
    );
}

#[test]
fn create_rave_invalid_when_the_recorded_time_precedes_the_authors_previous_action() {
    let previous = seconds_before(execution_action_time(), 20);
    assert_invalid_contains(
        validate_rave_recording_on(
            seconds_before(execution_action_time(), 30),
            seconds_before(execution_action_time(), 30),
            execution_action_time(),
            vec![chain_record_at(previous)],
        ),
        "earlier than its author's previous action",
    );
    assert_valid(validate_rave_recording_on(
        previous,
        previous,
        execution_action_time(),
        vec![chain_record_at(previous)],
    ));
}

#[test]
fn create_rave_valid_at_both_edges_of_the_tolerance() {
    for recorded in [
        execution_action_time(),
        seconds_before(execution_action_time(), 120),
    ] {
        assert_valid(validate_rave_recording(recorded, recorded));
    }
}

/// The floor's own fail-closed arm. Only a chain's first action has nothing
/// before it, and a RAVE never is one; a bound that switches itself off when
/// its input is missing is worth refusing for.
#[test]
fn create_rave_invalid_when_the_chain_walk_reaches_no_previous_action() {
    let agreement = action_hash_from_seed(13);
    let mut mock = MockHdkT::new();
    expect_must_get_agent_activity_empty(&mut mock);
    expect_records_by_hash(
        &mut mock,
        vec![
            (
                agreement.clone(),
                smart_agreement_record_from(dummy_smart_agreement(rave_code_template())),
            ),
            (
                rave_code_template(),
                code_template_record(reproducing_code_template()),
            ),
            rave_global_definition_in_effect(),
        ],
    );
    set_hdk(mock);

    let recorded = seconds_before(execution_action_time(), 5);
    let mut first = create_app_action_at(agent_pub_key_from_seed(20), execution_action_time());
    first.header.prev_action = None;
    first.header.action_seq = 0;
    assert_invalid_contains(
        validate_create_rave(
            first,
            RAVE {
                executed_timestamp: recorded,
                ..dummy_rave(agreement)
            },
        ),
        "reached no previous action",
    );
}

#[test]
fn create_rave_invalid_when_the_action_leaves_no_room_for_the_tolerance() {
    // Subtracting the tolerance from an action at the epoch's start is the one
    // way this arithmetic fails, and it must fail closed rather than reach
    // Rule 1 with a seed nobody checked.
    let action_time = Timestamp::from_micros(i64::MIN + 1);
    assert_invalid_contains(
        validate_rave_recording_on(action_time, action_time, action_time, Vec::new()),
        "leaves no room for the execution tolerance",
    );
}

// ---------------------------------------------------------------------------
// The depth guard, reached through `validate_create_rave`. The inputs are built
// into the engine's value once instead of copied for each reader, and the guard
// that value meets is still the engine's own, at the same limit.
// ---------------------------------------------------------------------------

/// A JSON value nested `depth` arrays deep.
fn deep_json(depth: usize) -> Value {
    (0..depth).fold(json!(0), |value, _| json!([value]))
}

/// The deepest an input's own value may nest. The guard counts from each of the
/// two maps the root holds, and the input's name and its `data` key are two
/// levels of their own before the value starts.
const DEEPEST_INPUT: usize = MAX_JSON_DEPTH - 2;

/// A RAVE recording one input nested `depth` arrays deep.
fn rave_nesting(depth: usize) -> impl FnOnce(ActionHash) -> RAVE {
    move |agreement| {
        let mut rave = dummy_rave(agreement);
        *rave.required_inputs = RAVEInput::new(
            RAVEInputHandler::new(),
            input_map("deep", single(deep_json(depth), None)),
        );
        rave
    }
}

/// A script whose host call fails, so reaching it at all is what the verdict
/// reports.
fn fetching_script() -> String {
    format!(r#"get_spend_links_author("{}")"#, cited_hash())
}

#[test]
fn an_input_at_the_deepest_the_guard_allows_reaches_the_script() {
    // The host call decides, so the input got past the guard and into the run.
    // A guard that had refused would answer with the depth instead.
    assert_host_error(validate_rave_running_on(
        rave_nesting(DEEPEST_INPUT),
        &fetching_script(),
        host_error,
    ));
}

#[test]
fn invalid_when_an_input_nests_deeper_than_the_guard_allows() {
    assert_invalid_contains(
        validate_rave_running_on(
            rave_nesting(DEEPEST_INPUT + 1),
            &fetching_script(),
            host_error,
        ),
        "nested deeper than",
    );
}

#[test]
fn the_consumed_inputs_the_rave_records_reach_the_script() {
    // Both maps, not one: a script that could not see the consumed half would
    // answer on the name rather than on the host call it makes with it.
    assert_host_error(validate_rave_running_on(
        |agreement| {
            let mut rave = dummy_rave(agreement);
            *rave.required_inputs = RAVEInput::new(
                input_map("note", single(json!(cited_hash()), None)),
                RAVEInputHandler::new(),
            );
            rave
        },
        "get_spend_links_author(consumed_inputs.note.data)",
        host_error,
    ));
}

// ---------------------------------------------------------------------------
// The deployed credit-check agreement, run for real against the library's own
// script and schemas. Its `credit_adjustment_execution` rule is
// `Custom(GetCreditAdjustment)`, a value the executor derives from its own
// chain and then writes into the RAVE. What validation makes of that value is
// what decides whether an agent can name its own credit limit.
// ---------------------------------------------------------------------------

/// An agent with no credit adjustment of its own. What its coordinator derives
/// is the empty list, and the limit is the agreement's `Fixed` base.
#[test]
fn create_rave_valid_when_the_credit_check_claims_no_adjustment() {
    assert_valid(validate_credit_check_rave(
        agent_pub_key_from_seed(20),
        credit_global_definition(),
        Vec::new(),
        credit_check_rave(json!([]), "10000"),
    ));
}

/// The exploit. The same agent writes an adjustment nothing on its chain
/// produced, and the script folds it onto the base by construction.
#[test]
fn create_rave_invalid_when_the_credit_check_claims_an_adjustment_it_cannot_show() {
    let forged = json!([{ "output": { "credit_limit": { "0": "990000" } } }]);
    let verdict = validate_credit_check_rave(
        agent_pub_key_from_seed(20),
        credit_global_definition(),
        Vec::new(),
        credit_check_rave(forged, "1000000"),
    );
    println!("forged credit-check RAVE verdict: {verdict:?}");
    assert_invalid_contains(verdict, DERIVED_MISMATCH);
}

fn adjustment_agreement_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![71; 32])
}

/// The credit-limit adjustment `author` ran, and the record of it on their
/// chain at `seq`. Two runs of one agreement need distinct seqs: the derivation
/// takes the highest, and `record_with_app_entry` would give them one hash. The
/// seq alone separates them, so both sit at the epoch: a chain record stamped
/// after the action being validated is one sys validation would refuse, and the
/// recorded-execution-time floor reads the newest of them.
fn adjustment_run_at(agreement: ActionHash, amount: &str, seq: u32) -> (RAVE, Record) {
    let rave = credit_limit_rave(
        agreement,
        credit_global_definition_hash(),
        UnitMap::from(vec![(0u32, amount)]),
    );
    let record = record_with_app_entry_at::<RAVE>(
        agent_pub_key_from_seed(200),
        Timestamp::from_micros(0),
        seq,
        Entry::try_from(rave.clone()).expect("serialize the adjustment RAVE"),
    );
    (rave, record)
}

fn adjustment_run(amount: &str) -> (RAVE, Record) {
    adjustment_run_at(adjustment_agreement_hash(), amount, 1)
}

/// A second lane's adjustment agreement, so two lanes can contribute runs that
/// are genuinely different rather than the same one twice.
fn other_adjustment_agreement_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![72; 32])
}

/// A lane bridged by `bridging_agent`, adjusting credit through `agreement`,
/// in effect for the whole of time.
fn lane_bridged_by(bridging_agent: &AgentPubKey, agreement: ActionHash) -> LaneDefinition {
    lane_bridged_by_within(bridging_agent, agreement, 0, i64::MAX)
}

/// [`lane_bridged_by`] with its own validity window. `create_app_action` dates
/// its action at 1 microsecond, so a window is in effect when it starts before
/// that and ends after it.
fn lane_bridged_by_within(
    bridging_agent: &AgentPubKey,
    agreement: ActionHash,
    effective_start_us: i64,
    expiration_us: i64,
) -> LaneDefinition {
    let mut lane = test_lane_definition_with_window(effective_start_us, expiration_us);
    lane.special_agents.bridging_agent.pub_key = bridging_agent.clone().into();
    lane.rave_agreements.credit_limit_adjustment = Some(agreement.into());
    lane
}

fn lane_hash(seed: u8) -> ActionHash {
    ActionHash::from_raw_32(vec![seed; 32])
}

/// The adjustment RAVEs as the coordinator writes them into the input.
fn recorded_adjustments(runs: &[&RAVE]) -> Value {
    Value::Array(
        runs.iter()
            .map(|rave| serde_json::to_value(rave).expect("serialize an adjustment"))
            .collect(),
    )
}

/// A global definition whose lane names `bridging_agent` as its bridge and
/// [`adjustment_agreement_hash`] as the agreement that adjusts its credit.
fn credit_global_definition_bridged_by(bridging_agent: &AgentPubKey) -> GlobalDefinition {
    let mut gd = credit_global_definition();
    gd.lane_def.special_agents.bridging_agent.pub_key = bridging_agent.clone().into();
    gd.lane_def.rave_agreements.credit_limit_adjustment = Some(adjustment_agreement_hash().into());
    gd
}

/// The honest non-empty derivation: the lane's bridging agent has run the
/// adjustment, so validation finds the same RAVE its coordinator did and the
/// elevated limit stands.
#[test]
fn create_rave_valid_when_the_bridging_agent_shows_the_adjustment_it_ran() {
    // The lane names its bridging agent in a B64 field, which validates its
    // checksum on deserialize, so this key needs `from_raw_32`.
    let author = agent_pub_key_from_seed_32(20);
    let (adjustment, record) = adjustment_run("5000");
    let recorded = json!([serde_json::to_value(&adjustment).expect("serialize the adjustment")]);

    assert_valid(validate_credit_check_rave(
        author.clone(),
        credit_global_definition_bridged_by(&author),
        vec![record],
        credit_check_rave(recorded, "15000"),
    ));
}

/// The same chain and the same claim, by an agent the lane does not name as its
/// bridging agent: its coordinator would have derived the empty list.
#[test]
fn create_rave_invalid_when_a_non_bridging_agent_claims_a_lanes_adjustment() {
    let (adjustment, record) = adjustment_run("5000");
    let recorded = json!([serde_json::to_value(&adjustment).expect("serialize the adjustment")]);

    assert_invalid_contains(
        validate_credit_check_rave(
            agent_pub_key_from_seed_32(20),
            credit_global_definition_bridged_by(&agent_pub_key_from_seed_32(21)),
            vec![record],
            credit_check_rave(recorded, "15000"),
        ),
        DERIVED_MISMATCH,
    );
}

// ---------------------------------------------------------------------------
// Who may raise a credit limit (Rule 8)
// ---------------------------------------------------------------------------

/// A global definition whose own lane adjusts credit through the agreement the
/// RAVEs below run, bridged by `bridging_agent`, with `service_units` its lane's.
fn global_lane_adjusting_through_the_rave(
    bridging_agent: &AgentPubKey,
    service_units: &[&str],
) -> GlobalDefinition {
    let mut gd = credit_global_definition();
    gd.system_rave_agreements.compute_credit_limit = other_credit_check_hash().into();
    gd.lane_def.special_agents.bridging_agent.pub_key = bridging_agent.clone().into();
    gd.lane_def.rave_agreements.credit_limit_adjustment =
        Some(credit_check_agreement_hash().into());
    gd.lane_def.service_units = unit_index_map(service_units);
    gd
}

fn unit_index_map(units: &[&str]) -> UnitIndexMap {
    UnitIndexMap(
        units
            .iter()
            .map(|unit| {
                (
                    unit.to_string(),
                    ActionHash::from_raw_32(vec![74; 32]).into(),
                )
            })
            .collect(),
    )
}

fn reserved_by(lane: &mut LaneDefinition, reserver: &AgentPubKey) {
    lane.special_agents.reserver = Some(AddressBook {
        pub_key: reserver.clone().into(),
        address_book_data: Value::Null,
    });
}

/// The global lane's adjustment raises credit only for its bridging agent and
/// its reserver: any other key running it would have its output taken as its
/// credit limit.
#[test]
fn create_rave_invalid_when_an_agent_holding_neither_slot_runs_the_global_lanes_adjustment() {
    let limit = json!({ "0": "10000" });
    let mut gd = global_lane_adjusting_through_the_rave(&agent_pub_key_from_seed_32(21), &[]);
    reserved_by(&mut gd.lane_def, &agent_pub_key_from_seed_32(22));
    assert_invalid_contains(
        validate_credit_rave(
            agent_pub_key_from_seed_32(20),
            gd,
            Vec::new(),
            credit_rave_limited_to(limit.clone(), Vec::new()),
            credit_check_agreement_fixing(limit),
            Vec::new(),
        ),
        "Only the lane's Bridging Agent or Reserver can run the Credit Limit Adjustment EA",
    );
}

#[test]
fn create_rave_valid_when_the_global_reserver_raises_base_unit_credit() {
    let reserver = agent_pub_key_from_seed_32(22);
    let mut gd = global_lane_adjusting_through_the_rave(&agent_pub_key_from_seed_32(21), &[]);
    reserved_by(&mut gd.lane_def, &reserver);
    let limit = json!({ "0": "10000" });
    assert_valid(validate_credit_rave(
        reserver,
        gd,
        Vec::new(),
        credit_rave_limited_to(limit.clone(), Vec::new()),
        credit_check_agreement_fixing(limit),
        Vec::new(),
    ));
}

/// A named lane's reserver is held to the units its bridging agent is: the
/// lane's own, never the base unit, even where the lane lists it, and never
/// a unit the global lane holds.
#[test]
fn create_rave_holds_a_named_lanes_reserver_to_its_lanes_units() {
    let reserver = agent_pub_key_from_seed_32(22);
    let mut cited = lane_bridged_by(
        &agent_pub_key_from_seed_32(20),
        credit_check_agreement_hash(),
    );
    cited.service_units = unit_index_map(&["0", "7"]);
    reserved_by(&mut cited, &reserver);
    let run = |limit: Value| {
        validate_credit_rave(
            reserver.clone(),
            global_lane_adjusting_through_the_rave(&agent_pub_key_from_seed_32(21), &["8"]),
            Vec::new(),
            credit_rave_limited_to(limit.clone(), vec![lane_hash(81)]),
            credit_check_agreement_fixing(limit),
            vec![(lane_hash(81), cited.clone())],
        )
    };

    assert_invalid_contains(
        run(json!({ "0": "10000" })),
        "cannot raise base unit credit",
    );
    assert_invalid_contains(run(json!({ "8": "50" })), "not part of the lane");
    assert_valid(run(json!({ "7": "50" })));
}

#[test]
fn create_rave_valid_when_the_global_bridging_agent_runs_the_global_lanes_adjustment() {
    let bridging_agent = agent_pub_key_from_seed_32(20);
    let limit = json!({ "0": "10000", "7": "50" });
    assert_valid(validate_credit_rave(
        bridging_agent.clone(),
        global_lane_adjusting_through_the_rave(&bridging_agent, &["7"]),
        Vec::new(),
        credit_rave_limited_to(limit.clone(), Vec::new()),
        credit_check_agreement_fixing(limit),
        Vec::new(),
    ));
}

/// Even its own bridging agent raises only the global lane's service units.
#[test]
fn create_rave_invalid_when_the_global_lanes_adjustment_raises_a_unit_outside_the_lane() {
    let bridging_agent = agent_pub_key_from_seed_32(20);
    let limit = json!({ "0": "10000", "8": "50" });
    assert_invalid_contains(
        validate_credit_rave(
            bridging_agent.clone(),
            global_lane_adjusting_through_the_rave(&bridging_agent, &["7"]),
            Vec::new(),
            credit_rave_limited_to(limit.clone(), Vec::new()),
            credit_check_agreement_fixing(limit),
            Vec::new(),
        ),
        "not part of the lane",
    );
}

/// Agents run the credit check for themselves, whoever bridges the lane.
#[test]
fn create_rave_valid_when_a_non_bridging_agent_runs_the_credit_check() {
    assert_valid(validate_credit_check_rave(
        agent_pub_key_from_seed_32(20),
        credit_global_definition_bridged_by(&agent_pub_key_from_seed_32(21)),
        Vec::new(),
        credit_check_rave(json!([]), "10000"),
    ));
}

/// One agreement adjusting both the global lane and a cited lane: a RAVE the
/// global lane refuses still passes as the cited lane's adjustment, run by that
/// lane's bridging agent for that lane's units. The HOT bridge runs this way,
/// raising the one unit its lane's adjustment is fixed to.
#[test]
fn create_rave_valid_when_a_cited_lanes_bridging_agent_runs_a_shared_adjustment() {
    let lane_bridge = agent_pub_key_from_seed_32(20);
    let mut cited = lane_bridged_by(&lane_bridge, credit_check_agreement_hash());
    cited.service_units = unit_index_map(&["7"]);
    let limit = json!({ "7": "50" });
    assert_valid(validate_credit_rave(
        lane_bridge,
        global_lane_adjusting_through_the_rave(&agent_pub_key_from_seed_32(21), &[]),
        Vec::new(),
        credit_rave_limited_to(limit.clone(), vec![lane_hash(81)]),
        credit_check_agreement_fixing(limit),
        vec![(lane_hash(81), cited)],
    ));
}

/// Base-unit credit comes from the global lane, which bridges the network's own
/// unit. A named lane raises only the units it issues, even when it lists the
/// base unit among them.
#[test]
fn create_rave_invalid_when_a_named_lanes_adjustment_raises_base_unit_credit() {
    let lane_bridge = agent_pub_key_from_seed_32(20);
    let mut cited = lane_bridged_by(&lane_bridge, credit_check_agreement_hash());
    cited.service_units = unit_index_map(&["0", "7"]);
    let limit = json!({ "0": "10000" });
    assert_invalid_contains(
        validate_credit_rave(
            lane_bridge,
            global_lane_adjusting_through_the_rave(&agent_pub_key_from_seed_32(21), &[]),
            Vec::new(),
            credit_rave_limited_to(limit.clone(), vec![lane_hash(81)]),
            credit_check_agreement_fixing(limit),
            vec![(lane_hash(81), cited)],
        ),
        "cannot raise base unit credit",
    );
}

#[test]
fn create_rave_valid_when_a_named_lanes_adjustment_raises_its_own_unit() {
    let lane_bridge = agent_pub_key_from_seed_32(20);
    let mut cited = lane_bridged_by(&lane_bridge, credit_check_agreement_hash());
    cited.service_units = unit_index_map(&["7"]);
    let limit = json!({ "7": "50" });
    assert_valid(validate_credit_rave(
        lane_bridge,
        global_lane_adjusting_through_the_rave(&agent_pub_key_from_seed_32(21), &[]),
        Vec::new(),
        credit_rave_limited_to(limit.clone(), vec![lane_hash(81)]),
        credit_check_agreement_fixing(limit),
        vec![(lane_hash(81), cited)],
    ));
}

/// An agreement that adjusts no lane raises no credit, whoever bridges the
/// lanes it names. Anyone may publish one under a `Default` code template,
/// which no earlier rule holds to a definition.
#[test]
fn create_rave_invalid_when_a_bridging_agent_runs_an_agreement_that_adjusts_no_lane() {
    let bridging_agent = agent_pub_key_from_seed_32(20);
    let mut template = credit_check_code_template();
    template.permissions = PermissionSpace::Default;
    let mut gd = global_lane_adjusting_through_the_rave(&bridging_agent, &["7"]);
    gd.lane_def.rave_agreements.credit_limit_adjustment =
        Some(ActionHash::from_raw_32(vec![74; 32]).into());
    let cited = lane_bridged_by(&bridging_agent, ActionHash::from_raw_32(vec![75; 32]));
    let limit = json!({ "0": "10000", "7": "50" });
    assert_invalid_contains(
        validate_credit_rave_under(
            template,
            bridging_agent,
            gd,
            Vec::new(),
            credit_rave_limited_to(limit.clone(), vec![lane_hash(82)]),
            credit_check_agreement_fixing(limit),
            vec![(lane_hash(82), cited)],
        ),
        "not a enforced credit check agreement",
    );
}

/// A lane with no adjustment raises no credit, even for its own bridging agent
/// and its own units, the global lane as much as a cited one. Each passes once
/// it names the agreement.
#[test]
fn create_rave_invalid_when_the_lane_has_no_adjustment() {
    let bridging_agent = agent_pub_key_from_seed_32(20);
    let mut template = credit_check_code_template();
    template.permissions = PermissionSpace::Default;
    let adjustment: Option<ActionHashB64> = Some(credit_check_agreement_hash().into());
    let run = |global: Option<ActionHashB64>, cited: Option<ActionHashB64>, limit: Value| {
        let mut gd = global_lane_adjusting_through_the_rave(&bridging_agent, &[]);
        gd.lane_def.rave_agreements.credit_limit_adjustment = global;
        let mut lane = lane_bridged_by(&bridging_agent, credit_check_agreement_hash());
        lane.service_units = unit_index_map(&["7"]);
        lane.rave_agreements.credit_limit_adjustment = cited;
        validate_credit_rave_under(
            template.clone(),
            bridging_agent.clone(),
            gd,
            Vec::new(),
            credit_rave_limited_to(limit.clone(), vec![lane_hash(82)]),
            credit_check_agreement_fixing(limit),
            vec![(lane_hash(82), lane)],
        )
    };
    let base = json!({ "0": "10000" });
    let lane_unit = json!({ "7": "50" });
    let refused = "not a enforced credit check agreement";

    assert_valid(run(adjustment.clone(), None, base.clone()));
    assert_invalid_contains(run(None, None, base), refused);
    assert_valid(run(None, adjustment, lane_unit.clone()));
    assert_invalid_contains(run(None, None, lane_unit), refused);
}

/// The global lane's authority lasts only while its definition is in effect,
/// as a cited lane's does.
#[test]
fn create_rave_invalid_when_the_global_lanes_definition_is_not_in_effect() {
    let bridging_agent = agent_pub_key_from_seed_32(20);
    let mut template = credit_check_code_template();
    template.permissions = PermissionSpace::Default;
    let run = |gd: GlobalDefinition| {
        let limit = json!({ "0": "10000" });
        validate_credit_rave_under(
            template.clone(),
            bridging_agent.clone(),
            gd,
            Vec::new(),
            credit_rave_limited_to(limit.clone(), Vec::new()),
            credit_check_agreement_fixing(limit),
            Vec::new(),
        )
    };
    let mut not_yet = global_lane_adjusting_through_the_rave(&bridging_agent, &[]);
    not_yet.lane_def.effective_start_date = Timestamp::from_micros(1_000);

    assert_valid(run(global_lane_adjusting_through_the_rave(
        &bridging_agent,
        &[],
    )));
    assert_invalid_contains(run(not_yet), "RAVE names global definition");
}

/// The cited lane holds its bridging agent to its own units as well.
#[test]
fn create_rave_invalid_when_a_shared_adjustment_raises_a_unit_outside_the_cited_lane() {
    let lane_bridge = agent_pub_key_from_seed_32(20);
    let mut cited = lane_bridged_by(&lane_bridge, credit_check_agreement_hash());
    cited.service_units = unit_index_map(&["7"]);
    let limit = json!({ "8": "50" });
    assert_invalid_contains(
        validate_credit_rave(
            lane_bridge,
            global_lane_adjusting_through_the_rave(&agent_pub_key_from_seed_32(21), &["8"]),
            Vec::new(),
            credit_rave_limited_to(limit.clone(), vec![lane_hash(81)]),
            credit_check_agreement_fixing(limit),
            vec![(lane_hash(81), cited)],
        ),
        "not part of the lane",
    );
}

// ---------------------------------------------------------------------------
// The other `Custom` variants, through `validate_input_rules` alone: their
// derivation reads only the chain records handed in, so no script has to
// reproduce an output for the comparison to be the whole subject.
// ---------------------------------------------------------------------------

const CUSTOM_RULE: &str = "previous_execution";

/// Judge one `Custom` rule: `recorded` is what the RAVE carries for it (`None`
/// leaves the input out altogether), `chain` is the author's own history.
fn custom_rule_verdict(
    query: CustomQuery,
    recorded: Option<Value>,
    chain: &[Record],
) -> ExternResult<ValidateCallbackResult> {
    let inputs = match recorded {
        Some(value) => input_map(CUSTOM_RULE, single(value, None)),
        None => RAVEInputHandler::new(),
    };
    custom_rule_verdict_raw(query, RAVEInputHandler::new(), inputs, chain)
}

/// [`custom_rule_verdict`] with both input maps written out, for the shapes the
/// coordinator never produces.
fn custom_rule_verdict_raw(
    query: CustomQuery,
    consumed_inputs: RAVEInputHandler,
    inputs: RAVEInputHandler,
    chain: &[Record],
) -> ExternResult<ValidateCallbackResult> {
    let mut mock = MockHdkT::new();
    expect_log_lines(&mut mock);
    set_hdk(mock);
    let mut agreement = dummy_smart_agreement(rave_code_template());
    agreement.input_rules = InputRules(vec![DataFetchInstruction {
        name: CUSTOM_RULE.to_string(),
        instruction: Instruction::Custom(query),
    }]);

    let mut rave = dummy_rave(ea_id());
    *rave.required_inputs = RAVEInput::new(consumed_inputs, inputs);

    agreement.validate_input_rules(
        &rave,
        &create_app_action(agent_pub_key_from_seed(20)),
        &mut runs_of(run_author(), chain.to_vec()),
    )
}

/// The author of every run these cases put on a chain.
fn run_author() -> AgentPubKey {
    agent_pub_key_from_seed(200)
}

/// A run of the RAVE's own agreement, and the record of it on the author's chain.
fn own_previous_run() -> (Value, Record) {
    own_runs(&["40"]).remove(0)
}

/// Runs of the RAVE's own agreement, one after another on the author's chain,
/// each with the value a template reads for it.
fn own_runs(amounts: &[&str]) -> Vec<(Value, Record)> {
    let mut chain = TestChain::new(run_author());
    amounts
        .iter()
        .enumerate()
        .map(|(at, amount)| {
            let rave = credit_limit_rave(
                ea_id(),
                credit_global_definition_hash(),
                UnitMap::from(vec![(0u32, *amount)]),
            );
            let record = chain.push_entry::<RAVE>(
                Timestamp::from_micros(at as i64 + 1),
                Entry::try_from(rave.clone()).expect("serialize the previous run"),
            );
            let derived = json!({
                "id": ActionHashB64::from(record.action_address().clone()),
                "output": rave.output,
            });
            (derived, record)
        })
        .collect()
}

#[test]
fn a_previous_execution_on_a_fresh_chain_is_null() {
    assert_valid(custom_rule_verdict(
        CustomQuery::GetPreviousExecution,
        Some(Value::Null),
        &[],
    ));
}

#[test]
fn a_previous_execution_no_run_produced_is_refused() {
    assert_invalid_contains(
        custom_rule_verdict(
            CustomQuery::GetPreviousExecution,
            Some(json!({ "output": { "credit_limit": { "0": "999" } } })),
            &[],
        ),
        DERIVED_MISMATCH,
    );
}

#[test]
fn a_previous_execution_the_chain_shows_is_accepted() {
    let (derived, record) = own_previous_run();
    assert_valid(custom_rule_verdict(
        CustomQuery::GetPreviousExecution,
        Some(derived),
        &[record],
    ));
}

/// A run the author had but wrote out of the RAVE: an accumulating agreement
/// would restart its running total. The coordinator writes a value for every
/// `Custom` rule, so the absence allowed for the other instructions is itself a
/// claim here.
#[test]
fn a_previous_execution_left_out_of_the_rave_is_refused() {
    let (_, record) = own_previous_run();
    assert_invalid_contains(
        custom_rule_verdict(CustomQuery::GetPreviousExecution, None, &[record]),
        DERIVED_MISMATCH,
    );
}

/// Both are on the chain, so this says which wins rather than only that the
/// local branch is reachable.
#[test]
fn a_carry_forward_reads_the_authors_own_run_ahead_of_any_migrated_one() {
    let predecessor = action_hash_from_seed(99);
    let (derived, record) = own_previous_run();
    let migrated = opening_summary_record(vec![AgreementCarryForward {
        smart_agreement_hash: predecessor.clone(),
        last_execution_action_hash: action_hash_from_seed(98),
        carryover: json!({ "runs": 3 }),
        locked: None,
        credit_limit: Some(UnitMap::from(vec![(0u32, "60")])),
    }]);

    assert_valid(custom_rule_verdict(
        CustomQuery::GetCarryForward(Some(predecessor)),
        Some(derived),
        &[record, migrated],
    ));
}

/// The newest run is the one carried forward, so a run the author has since
/// superseded cannot be re-presented as their current state.
#[test]
fn a_previous_execution_reads_the_newest_run_on_the_chain() {
    let mut runs = own_runs(&["40", "70"]);
    let (newest, newest_record) = runs.remove(1);
    let (stale, stale_record) = runs.remove(0);
    let chain = vec![stale_record, newest_record];

    assert_valid(custom_rule_verdict(
        CustomQuery::GetPreviousExecution,
        Some(newest),
        &chain,
    ));
    assert_invalid_contains(
        custom_rule_verdict(CustomQuery::GetPreviousExecution, Some(stale), &chain),
        DERIVED_MISMATCH,
    );
}

#[test]
fn a_carry_forward_with_no_predecessor_and_no_run_is_null() {
    assert_valid(custom_rule_verdict(
        CustomQuery::GetCarryForward(None),
        Some(Value::Null),
        &[],
    ));
}

/// The migrated fallback: no local run, so the carry comes from the opening
/// summary this chain was genesised with, for the predecessor the rule names.
#[test]
fn a_carry_forward_reads_the_opening_summarys_entry_for_its_predecessor() {
    let predecessor = action_hash_from_seed(99);
    let carried = AgreementCarryForward {
        smart_agreement_hash: predecessor.clone(),
        last_execution_action_hash: action_hash_from_seed(98),
        carryover: json!({ "runs": 3 }),
        locked: Some(UnitMap::from(vec![(0u32, "7")])),
        credit_limit: Some(UnitMap::from(vec![(0u32, "60")])),
    };
    let record = opening_summary_record(vec![carried.clone()]);
    let derived = json!({
        "output": RAVEOutput {
            unyt_allocation: None,
            credit_limit: carried.credit_limit,
            locked: carried.locked,
            carryover: Some(carried.carryover),
            computed_values: None,
        },
    });

    assert_valid(custom_rule_verdict(
        CustomQuery::GetCarryForward(Some(predecessor)),
        Some(derived),
        std::slice::from_ref(&record),
    ));
    assert_invalid_contains(
        custom_rule_verdict(
            CustomQuery::GetCarryForward(Some(action_hash_from_seed(97))),
            Some(json!({ "output": { "credit_limit": { "0": "60" } } })),
            &[record],
        ),
        DERIVED_MISMATCH,
    );
}

/// A chain record for an `OpeningStateSummary` carrying `section`. Only the
/// carry-forward section is read here, so the rest is placeholders.
fn opening_summary_record(section: Vec<AgreementCarryForward>) -> Record {
    let summary = OpeningStateSummary {
        payload: SummaryStatePayload {
            agent_pubkey: agent_pub_key_from_seed(20),
            source_dna_hash: DnaHash::from_raw_36(vec![7; 36]),
            target_dna_hash: DnaHash::from_raw_36(vec![8; 36]),
            closing_state: SummaryState {
                agreement_carry_forward: section,
                ..empty_summary_state()
            },
            chain_top: action_hash_from_seed(6),
        },
        close_action: action_hash_from_seed(7),
        notary_signatures: Vec::new(),
        global_definition: action_hash_from_seed(5),
    };
    record_with_app_entry::<OpeningStateSummary>(
        Entry::try_from(summary).expect("serialize the opening summary"),
    )
}

/// A `Custom` value is one unlinked entry in `inputs`, which is what the script
/// is handed. A list of the same values, or the same value filed under
/// `consumed_inputs`, is not that, however it compares once flattened.
#[test]
fn a_custom_input_filed_in_another_shape_is_refused() {
    let (derived, record) = own_previous_run();

    let listed = RAVEInputStdPayload::Vec(vec![RAVEInputStdPayloadInner {
        data: Box::new(derived.clone()),
        link_hash: None,
    }]);
    assert_invalid_contains(
        custom_rule_verdict_raw(
            CustomQuery::GetPreviousExecution,
            RAVEInputHandler::new(),
            input_map(CUSTOM_RULE, listed),
            std::slice::from_ref(&record),
        ),
        DERIVED_MISMATCH,
    );

    // Rule 5b refuses this too, but it runs after this one and a hundred lines
    // away, so the `Custom` arm must not be leaning on it.
    assert_invalid_contains(
        custom_rule_verdict_raw(
            CustomQuery::GetPreviousExecution,
            input_map(CUSTOM_RULE, single(derived, None)),
            RAVEInputHandler::new(),
            &[record],
        ),
        DERIVED_MISMATCH,
    );
}

/// The `Custom` arm reads the recorded JSON, not a parse of it, so the shapes a
/// parse would quietly drop are refused rather than taken for the derived value.
#[test]
fn a_custom_input_carrying_anything_beside_its_data_is_refused() {
    let (derived_value, record) = own_previous_run();

    for (shape, recorded) in not_derived(&derived_value) {
        set_hdk(MockHdkT::new());
        let mut agreement = dummy_smart_agreement(rave_code_template());
        agreement.input_rules = InputRules(vec![DataFetchInstruction {
            name: CUSTOM_RULE.to_string(),
            instruction: Instruction::Custom(CustomQuery::GetPreviousExecution),
        }]);
        let mut rave = dummy_rave(ea_id());
        *rave.required_inputs = serde_json::from_value::<RAVEInput>(json!({
            "consumed_inputs": {},
            "inputs": { CUSTOM_RULE: recorded },
        }))
        .expect("RAVEInput from raw maps");
        let verdict = agreement.validate_input_rules(
            &rave,
            &create_app_action(agent_pub_key_from_seed(20)),
            &mut runs_of(run_author(), vec![record.clone()]),
        );
        assert!(
            matches!(&verdict, Ok(ValidateCallbackResult::Invalid(m)) if m.contains(DERIVED_MISMATCH)),
            "{shape} must not pass as the derived value: {verdict:?}"
        );
    }
}

/// A predecessor named on a chain with no opening summary at all carries
/// nothing, which is not the same branch as a summary that names no such
/// predecessor.
#[test]
fn a_carry_forward_with_no_opening_summary_is_null() {
    assert_valid(custom_rule_verdict(
        CustomQuery::GetCarryForward(Some(action_hash_from_seed(99))),
        Some(Value::Null),
        &[],
    ));
}

/// The one exempt variant. It reads `get_links`, which integrity cannot call,
/// so a value nothing derives still stands. It does not need to be derived,
/// because a parked spend only reaches an output through a source Rules 6 and 7
/// resolve for themselves.
#[test]
fn an_executors_parked_spend_is_left_to_conservation() {
    assert_valid(custom_rule_verdict(
        CustomQuery::GetExecutorsParkedSpend,
        Some(json!([{ "anything": "at all" }])),
        &[],
    ));
}

/// Naming one lane twice, or naming the global definition's own lane alongside
/// itself, must not fold a single granted adjustment onto the limit twice.
#[test]
fn create_rave_counts_a_lanes_adjustment_once_however_often_the_lane_is_named() {
    let author = agent_pub_key_from_seed_32(20);
    let (adjustment, run) = adjustment_run("5000");
    let repeated = lane_hash(80);
    let chain = vec![run];
    let named = vec![repeated.clone(), repeated.clone()];

    let mut mock = MockHdkT::new();
    let served = expect_walk_and_records(
        &mut mock,
        author.clone(),
        chain.clone(),
        vec![
            (
                credit_check_agreement_hash(),
                smart_agreement_record_from(credit_check_agreement()),
            ),
            (
                rave_code_template(),
                code_template_record(credit_check_code_template()),
            ),
            (
                credit_global_definition_hash(),
                global_definition_record(credit_global_definition_bridged_by(&author)),
            ),
            (
                repeated,
                lane_definition_record(lane_bridged_by(&author, adjustment_agreement_hash())),
            ),
        ],
    );
    set_hdk(mock);
    let counted_once = validate_create_rave(
        create_app_action_on(&served, Timestamp::from_micros(1)),
        through_entry(credit_check_rave_naming(
            recorded_adjustments(&[&adjustment]),
            "15000",
            named.clone(),
        )),
    );
    println!("one lane named three times: {counted_once:?}");
    assert_valid(counted_once);

    let mut mock = MockHdkT::new();
    let served = expect_walk_and_records(
        &mut mock,
        author.clone(),
        chain,
        vec![
            (
                credit_check_agreement_hash(),
                smart_agreement_record_from(credit_check_agreement()),
            ),
            (
                rave_code_template(),
                code_template_record(credit_check_code_template()),
            ),
            (
                credit_global_definition_hash(),
                global_definition_record(credit_global_definition_bridged_by(&author)),
            ),
            (
                lane_hash(80),
                lane_definition_record(lane_bridged_by(&author, adjustment_agreement_hash())),
            ),
        ],
    );
    set_hdk(mock);
    assert_invalid_contains(
        validate_create_rave(
            create_app_action_on(&served, Timestamp::from_micros(1)),
            through_entry(credit_check_rave_naming(
                recorded_adjustments(&[&adjustment, &adjustment, &adjustment]),
                "25000",
                named,
            )),
        ),
        DERIVED_MISMATCH,
    );
}

/// Two lanes adjusting through different agreements each contribute their own
/// run, in the order the lanes are read: the global definition's own lane
/// first, then the ones the RAVE names. A lane bridged by someone else
/// contributes nothing, and neither does one whose agreement the author has not
/// run, nor one with no adjustment at all.
#[test]
fn create_rave_derives_one_run_per_lane_the_author_bridges_in_lane_order() {
    let author = agent_pub_key_from_seed_32(20);
    let stranger = agent_pub_key_from_seed_32(21);
    let (global_run, global_record) = adjustment_run("5000");
    let (lane_run, lane_record) = adjustment_run_at(other_adjustment_agreement_hash(), "300", 2);
    let dropped = ActionHash::from_raw_32(vec![78; 32]);
    let (_, dropped_record) = adjustment_run_at(dropped.clone(), "700", 3);
    let mut unadjusted = lane_bridged_by(&author, dropped);
    unadjusted.rave_agreements.credit_limit_adjustment = None;

    let lanes = [
        (lane_hash(79), unadjusted),
        (
            lane_hash(80),
            lane_bridged_by(&author, other_adjustment_agreement_hash()),
        ),
        (
            lane_hash(81),
            lane_bridged_by(&stranger, adjustment_agreement_hash()),
        ),
        (lane_hash(82), lane_bridged_by(&author, lane_hash(83))),
    ];

    let verdict = |recorded: Value, limit: &str| {
        let mut mock = MockHdkT::new();
        let mut records = vec![
            (
                credit_check_agreement_hash(),
                smart_agreement_record_from(credit_check_agreement()),
            ),
            (
                rave_code_template(),
                code_template_record(credit_check_code_template()),
            ),
            (
                credit_global_definition_hash(),
                global_definition_record(credit_global_definition_bridged_by(&author)),
            ),
        ];
        records.extend(
            lanes
                .iter()
                .map(|(hash, lane)| (hash.clone(), lane_definition_record(lane.clone()))),
        );
        let served = expect_walk_and_records(
            &mut mock,
            author.clone(),
            vec![
                global_record.clone(),
                lane_record.clone(),
                dropped_record.clone(),
            ],
            records,
        );
        set_hdk(mock);
        validate_create_rave(
            create_app_action_on(&served, Timestamp::from_micros(1)),
            through_entry(credit_check_rave_naming(
                recorded,
                limit,
                lanes.iter().map(|(hash, _)| hash.clone()).collect(),
            )),
        )
    };

    assert_valid(verdict(
        recorded_adjustments(&[&global_run, &lane_run]),
        "15300",
    ));
    // The same two runs the other way round is a different value, and the limit
    // it produces is the same, so only the comparison can refuse it.
    assert_invalid_contains(
        verdict(recorded_adjustments(&[&lane_run, &global_run]), "15300"),
        DERIVED_MISMATCH,
    );
    // The stranger's lane, the un-run one and the unadjusted one contribute nothing.
    assert_invalid_contains(
        verdict(
            recorded_adjustments(&[&global_run, &lane_run, &global_run]),
            "20300",
        ),
        DERIVED_MISMATCH,
    );
}

/// A bridging agent's newest adjustment is the one that counts. An older run
/// selected instead would let a bridging agent hold a limit its lane has since
/// lowered.
#[test]
fn create_rave_derives_the_bridging_agents_newest_adjustment() {
    let author = agent_pub_key_from_seed_32(20);
    let (stale, stale_record) = adjustment_run_at(adjustment_agreement_hash(), "9000", 1);
    let (newest, newest_record) = adjustment_run_at(adjustment_agreement_hash(), "5000", 2);

    let verdict = |recorded: Value, limit: &str| {
        let mut mock = MockHdkT::new();
        let served = expect_walk_and_records(
            &mut mock,
            author.clone(),
            vec![stale_record.clone(), newest_record.clone()],
            vec![
                (
                    credit_check_agreement_hash(),
                    smart_agreement_record_from(credit_check_agreement()),
                ),
                (
                    rave_code_template(),
                    code_template_record(credit_check_code_template()),
                ),
                (
                    credit_global_definition_hash(),
                    global_definition_record(credit_global_definition_bridged_by(&author)),
                ),
            ],
        );
        set_hdk(mock);
        validate_create_rave(
            create_app_action_on(&served, Timestamp::from_micros(1)),
            through_entry(credit_check_rave(recorded, limit)),
        )
    };

    assert_valid(verdict(recorded_adjustments(&[&newest]), "15000"));
    assert_invalid_contains(
        verdict(recorded_adjustments(&[&stale]), "19000"),
        DERIVED_MISMATCH,
    );
}

/// A reserver's newest run counts as a bridging agent's does, and counts once
/// when the global lane and a cited lane share its agreement.
#[test]
fn create_rave_derives_the_reservers_newest_adjustment_once() {
    let author = agent_pub_key_from_seed_32(20);
    let bridge = agent_pub_key_from_seed_32(21);
    let (_, stale_record) = adjustment_run_at(adjustment_agreement_hash(), "9000", 1);
    let (newest, newest_record) = adjustment_run_at(adjustment_agreement_hash(), "5000", 2);
    let global = || {
        let mut gd = credit_global_definition_bridged_by(&bridge);
        reserved_by(&mut gd.lane_def, &author);
        gd
    };
    let mut lane = lane_bridged_by(&bridge, adjustment_agreement_hash());
    reserved_by(&mut lane, &author);

    let verdict = |recorded: Value, limit: &str| {
        let mut mock = MockHdkT::new();
        let served = expect_walk_and_records(
            &mut mock,
            author.clone(),
            vec![stale_record.clone(), newest_record.clone()],
            vec![
                (
                    credit_check_agreement_hash(),
                    smart_agreement_record_from(credit_check_agreement()),
                ),
                (
                    rave_code_template(),
                    code_template_record(credit_check_code_template()),
                ),
                (
                    credit_global_definition_hash(),
                    global_definition_record(global()),
                ),
                (lane_hash(80), lane_definition_record(lane.clone())),
            ],
        );
        set_hdk(mock);
        validate_create_rave(
            create_app_action_on(&served, Timestamp::from_micros(1)),
            through_entry(credit_check_rave_naming(
                recorded,
                limit,
                vec![lane_hash(80)],
            )),
        )
    };

    assert_valid(verdict(recorded_adjustments(&[&newest]), "15000"));
    assert_invalid_contains(
        verdict(recorded_adjustments(&[&newest, &newest]), "20000"),
        DERIVED_MISMATCH,
    );
    assert_invalid_contains(verdict(json!([]), "10000"), DERIVED_MISMATCH);
}

/// The lane fetch the re-derivation added is the only read of that hash on this
/// path, so a lane this node has not integrated yet has to defer for retry
/// rather than warrant the executor.
#[test]
fn regression_the_lane_fetch_inside_a_custom_input_propagates_host_short_circuit() {
    let author = agent_pub_key_from_seed_32(20);
    let mut mock = MockHdkT::new();
    let served = expect_walk_and_records(
        &mut mock,
        author.clone(),
        Vec::new(),
        vec![
            (
                credit_check_agreement_hash(),
                smart_agreement_record_from(credit_check_agreement()),
            ),
            (
                rave_code_template(),
                code_template_record(credit_check_code_template()),
            ),
            (
                credit_global_definition_hash(),
                global_definition_record(credit_global_definition_bridged_by(&author)),
            ),
        ],
    );
    set_hdk(mock);

    assert_host_short_circuit(validate_create_rave(
        create_app_action_on(&served, Timestamp::from_micros(1)),
        through_entry(credit_check_rave_naming(
            json!([]),
            "10000",
            vec![lane_hash(80)],
        )),
    ));
}

/// A lane the RAVE names is authority its author claims, so it has to be in
/// effect when the RAVE is committed. Under a `Global` template nothing else
/// reads the list, so a bridging agent could otherwise keep folding an
/// adjustment through a lane whose window had closed, or one that has not opened
/// yet.
#[test]
fn create_rave_invalid_when_a_named_lane_is_not_in_effect() {
    let author = agent_pub_key_from_seed_32(20);
    let (adjustment, run) = adjustment_run("5000");
    let named = lane_hash(80);

    let verdict = |lane: LaneDefinition| {
        let mut mock = MockHdkT::new();
        let served = expect_walk_and_records(
            &mut mock,
            author.clone(),
            vec![run.clone()],
            vec![
                (
                    credit_check_agreement_hash(),
                    smart_agreement_record_from(credit_check_agreement()),
                ),
                (
                    rave_code_template(),
                    code_template_record(credit_check_code_template()),
                ),
                (
                    credit_global_definition_hash(),
                    global_definition_record(credit_global_definition()),
                ),
                (named.clone(), lane_definition_record(lane)),
            ],
        );
        set_hdk(mock);
        validate_create_rave(
            create_app_action_on(&served, Timestamp::from_micros(1)),
            through_entry(credit_check_rave_naming(
                recorded_adjustments(&[&adjustment]),
                "15000",
                vec![named.clone()],
            )),
        )
    };

    assert_valid(verdict(lane_bridged_by(
        &author,
        adjustment_agreement_hash(),
    )));
    assert_invalid_contains(
        verdict(lane_bridged_by_within(
            &author,
            adjustment_agreement_hash(),
            -2,
            0,
        )),
        "is not in effect",
    );
    assert_invalid_contains(
        verdict(lane_bridged_by_within(
            &author,
            adjustment_agreement_hash(),
            2,
            i64::MAX,
        )),
        "is not in effect",
    );
}

/// An empty RAVE under `code_template`, naming a global definition in effect
/// over `(effective_start_us, expiration_us]`. `create_app_action` stamps its
/// action at 1 microsecond.
fn validate_empty_rave_within(
    code_template: CodeTemplate,
    effective_start_us: i64,
    expiration_us: i64,
) -> ExternResult<ValidateCallbackResult> {
    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![
            (
                ea_id(),
                smart_agreement_record_from(dummy_smart_agreement(rave_code_template())),
            ),
            (rave_code_template(), code_template_record(code_template)),
            (
                rave_global_definition(),
                global_definition_record(test_global_definition_with_window(
                    MigrationConfig::default(),
                    effective_start_us,
                    expiration_us,
                )),
            ),
        ],
    );
    expect_must_get_agent_activity_at_genesis(&mut mock);
    validate_empty_rave(mock)
}

fn not_in_effect() -> String {
    format!(
        "RAVE names global definition {}, which is not in effect",
        rave_global_definition()
    )
}

#[test]
fn create_rave_invalid_when_its_global_definition_is_not_in_effect() {
    let verdict = |start, end| validate_empty_rave_within(reproducing_code_template(), start, end);

    assert_valid(verdict(0, 1));
    assert_invalid_contains(verdict(-2, 0), &not_in_effect());
    assert_invalid_contains(verdict(1, i64::MAX), &not_in_effect());
}

/// The app runs again on this refusal, so an old definition meets it before a
/// `Global` template's own rules, which refuse this agreement too.
#[test]
fn create_rave_refuses_a_definition_out_of_effect_before_the_template_rules() {
    let mut global = reproducing_code_template();
    global.permissions = PermissionSpace::Global(None);

    assert_invalid_contains(
        validate_empty_rave_within(global.clone(), 0, 1),
        "not enforced by the global definition",
    );
    assert_invalid_contains(validate_empty_rave_within(global, -2, 0), &not_in_effect());
}

/// A `Global` template's system rule reads the same definition, and is held to
/// the same window.
#[test]
fn create_rave_invalid_when_a_global_templates_definition_is_not_in_effect() {
    let run = |effective_start_us: i64, expiration_us: i64| {
        let mut gd = credit_global_definition();
        gd.lane_def.effective_start_date = Timestamp::from_micros(effective_start_us);
        gd.lane_def.expiration_date = Timestamp::from_micros(expiration_us);
        validate_credit_check_rave(
            agent_pub_key_from_seed(20),
            gd,
            Vec::new(),
            credit_check_rave(json!([]), "10000"),
        )
    };

    assert_valid(run(0, 1));
    assert_invalid_contains(run(-2, 0), "RAVE names global definition");
    assert_invalid_contains(run(1, i64::MAX), "RAVE names global definition");
}

// ---------------------------------------------------------------------------
// A run's entry encoded other than as its value: a struct also decodes from a
// map keyed by field index, which a reader of one field must read as validation
// does.
// ---------------------------------------------------------------------------

fn encoded<T: serde::Serialize + std::fmt::Debug>(field: &T) -> Vec<u8> {
    holochain_serialized_bytes::encode(field).expect("encode a field")
}

/// `rave` as a map keyed by field index, which decodes as the same `RAVE`.
fn index_keyed(rave: &RAVE) -> Entry {
    let fields = [
        encoded(&rave.code_template),
        encoded(&rave.smart_agreement),
        encoded(&rave.required_inputs),
        encoded(&rave.output),
        encoded(&rave.global_definition),
        encoded(&rave.lane_definitions),
        encoded(&rave.executed_timestamp),
    ];
    let mut bytes = vec![0x87u8];
    for (index, field) in fields.into_iter().enumerate() {
        bytes.push(index as u8);
        bytes.extend(field);
    }
    Entry::App(AppEntryBytes(SerializedBytes::from(UnsafeBytes::from(
        bytes,
    ))))
}

/// A run binding the consumed link at [`round_trip_link_hash`], after an earlier
/// run whose entry is `earlier` bound it.
fn binding_again_after(earlier: Entry) -> ExternResult<ValidateCallbackResult> {
    let earlier =
        record_with_app_entry_at::<RAVE>(link_executor(), Timestamp::from_micros(0), 4, earlier);
    let link = parked_link_record(parked_link_create(
        link_creator(),
        Timestamp::from_micros(0),
        LinkTypes::ParkedData,
        ea_id(),
        link_executor(),
        parked_data_tag_consumed("provider", None, json!({ "note": "x" }), true),
    ));
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let served = expect_walk_and_records(
        &mut mock,
        link_executor(),
        vec![earlier],
        vec![
            (
                ea_id(),
                smart_agreement_record_from(agreement_providing("note", "provider")),
            ),
            (
                rave_code_template(),
                code_template_record(reproducing_code_template()),
            ),
            (round_trip_link_hash(), link),
            rave_global_definition_in_effect(),
        ],
    );
    set_hdk(mock);
    let bound: Value = input_map("note", single(json!("x"), Some(round_trip_link_hash()))).into();
    validate_create_rave(
        create_app_action_on(&served, Timestamp::from_micros(1)),
        rave_with_raw_inputs(ea_id(), bound, json!({})),
    )
}

#[test]
fn create_rave_invalid_when_an_earlier_run_consumed_its_link() {
    let (_, earlier) = earlier_rave_binding(RAVEInputMap::Consumed, round_trip_link_hash());
    assert_invalid_contains(
        binding_again_after(Entry::try_from(earlier).expect("encode the earlier run")),
        "already used in an older rave",
    );
}

/// The same refusal, with the earlier run's entry keyed by field index.
#[test]
fn create_rave_invalid_when_an_index_keyed_earlier_run_consumed_its_link() {
    let (_, earlier) = earlier_rave_binding(RAVEInputMap::Consumed, round_trip_link_hash());
    let crafted = index_keyed(&earlier);
    assert_eq!(
        RAVE::try_from(&crafted).expect("validation's decoder accepts it"),
        earlier,
        "the crafted entry is the same RAVE to every full reader"
    );
    assert_invalid_contains(
        binding_again_after(crafted),
        "already used in an older rave",
    );
}

/// `rave` as an array of its fields, which decodes as the same `RAVE`.
fn as_array(rave: &RAVE) -> Entry {
    let mut bytes = vec![0x97u8];
    for field in [
        encoded(&rave.code_template),
        encoded(&rave.smart_agreement),
        encoded(&rave.required_inputs),
        encoded(&rave.output),
        encoded(&rave.global_definition),
        encoded(&rave.lane_definitions),
        encoded(&rave.executed_timestamp),
    ] {
        bytes.extend(field);
    }
    Entry::App(AppEntryBytes(SerializedBytes::from(UnsafeBytes::from(
        bytes,
    ))))
}

/// The integrity gate's verdict on `entry`, committed by `author` as `rave`
/// on a chain holding nothing yet, with `served` resolved by hash.
fn committed_as(
    author: AgentPubKey,
    served: Vec<(ActionHash, Record)>,
    rave: &RAVE,
    entry: Entry,
) -> ExternResult<ValidateCallbackResult> {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let chain = expect_walk_and_records(&mut mock, author, vec![], served);
    set_hdk(mock);
    let mut action = creation_on(&chain, Timestamp::from_micros(1));
    if let EntryCreationData::Create(create) = &mut action.data {
        create.entry_hash = hash_entry(entry).expect("hash the entry");
    }
    validate_create_entry(EntryTypes::RAVE(rave.clone()), action)
}

/// [`committed_as`] on the network a run binding the link at
/// [`round_trip_link_hash`] is valid on.
fn binding_run_committed_as(rave: &RAVE, entry: Entry) -> ExternResult<ValidateCallbackResult> {
    committed_as(
        link_executor(),
        vec![
            (
                ea_id(),
                smart_agreement_record_from(agreement_providing("note", "provider")),
            ),
            (
                rave_code_template(),
                code_template_record(reproducing_code_template()),
            ),
            (
                round_trip_link_hash(),
                parked_data_record(ea_id(), "provider", json!({ "note": "x" })),
            ),
            rave_global_definition_in_effect(),
        ],
        rave,
        entry,
    )
}

/// The same run committed twice: as the encoding of its value, and keyed by
/// field index. Only the first is a RAVE validation accepts.
#[test]
fn create_rave_invalid_when_its_entry_is_not_the_encoding_of_its_value() {
    let (_, rave) = earlier_rave_binding(RAVEInputMap::Other, round_trip_link_hash());
    assert_valid(binding_run_committed_as(
        &rave,
        Entry::try_from(&rave).expect("encode the run"),
    ));
    assert_invalid_contains(
        binding_run_committed_as(&rave, index_keyed(&rave)),
        "not committed as the encoding of what it decodes to",
    );
}

/// The same refusal, with the run committed as an array of its fields.
#[test]
fn create_rave_invalid_when_its_entry_is_an_array_of_its_fields() {
    let (_, rave) = earlier_rave_binding(RAVEInputMap::Other, round_trip_link_hash());
    let crafted = as_array(&rave);
    assert_eq!(
        RAVE::try_from(&crafted).expect("validation's decoder accepts it"),
        rave,
        "the crafted entry is the same RAVE to every full reader"
    );
    assert_invalid_contains(
        binding_run_committed_as(&rave, crafted),
        "not committed as the encoding of what it decodes to",
    );
}

/// A credit check whose limit holds amounts at every precision from 0 to 6,
/// negative, zero, and at both ends of a `ZFuel`'s range. Each prints and
/// parses back to the same string, so the run is the encoding of its value
/// and the integrity gate passes it.
#[test]
fn create_rave_valid_when_its_zfuel_amounts_round_trip_through_its_entry() {
    let amounts = vec![
        (0, "10000"),
        (1, "1.5"),
        (2, "-0.000001"),
        (3, "0"),
        (4, "-12.34"),
        (5, "9223372036854"),
        (6, "9223372036854.775807"),
        (7, "-9223372036854.775808"),
        (8, "0.125"),
        (9, "-7.0625"),
        (10, "3.14159"),
    ];
    let limit: Value = amounts
        .iter()
        .map(|(unit, amount)| (unit.to_string(), json!(amount)))
        .collect::<serde_json::Map<_, _>>()
        .into();
    let mut rave = credit_rave_limited_to(limit.clone(), Vec::new());
    // Parsed from the strings rather than decoded, so a decoder that rewrites
    // an amount cannot build the committed run the same way and hide.
    rave.output.credit_limit = Some(UnitMap::from(amounts));

    let entry = Entry::try_from(&rave).expect("encode the run");
    let decoded = RAVE::try_from(&entry).expect("decode the run");
    assert_eq!(
        Entry::try_from(&decoded).expect("encode it again"),
        entry,
        "the decoded run encodes to the bytes it was committed as"
    );
    assert_valid(committed_as(
        agent_pub_key_from_seed(20),
        vec![
            (
                credit_check_agreement_hash(),
                smart_agreement_record_from(credit_check_agreement_fixing(limit)),
            ),
            (
                rave_code_template(),
                code_template_record(credit_check_code_template()),
            ),
            (
                credit_global_definition_hash(),
                global_definition_record(credit_global_definition()),
            ),
        ],
        &decoded,
        entry,
    ));
}

/// What a script can put in a run decodes back to the bytes it was committed
/// as, so an honest run passes the encoding check whatever it carries.
#[test]
fn a_run_carrying_any_script_value_is_the_encoding_of_its_value() {
    let (_, mut rave) = earlier_rave_binding(RAVEInputMap::Consumed, round_trip_link_hash());
    let value = json!({
        "zeta": [-1, 0, 1, 255, 256, 65_536, -129, 4_294_967_296_u64, -9_007_199_254_740_993_i64],
        "alpha": { "float": 1.5, "tiny": -0.000_001, "big": 1.0e300, "unicode": "héllo ✓", "empty": {} },
        "flags": [true, false, null, "", []],
    });
    rave.output.computed_values = Some(value.clone());
    rave.output.carryover = Some(value);
    let entry = Entry::try_from(&rave).expect("encode the run");
    let decoded = RAVE::try_from(&entry).expect("decode the run");
    assert_eq!(Entry::try_from(&decoded).expect("encode it again"), entry);
}

/// The earlier run that consumed the link, then a first read's worth of
/// actions dated below the link: Rule 5's walk stops on the first of them, and
/// the walk for the predecessor reads on to the run and the step back above it.
#[test]
fn create_rave_invalid_when_an_earlier_run_sits_past_a_step_back_in_time() {
    let (_, earlier) = earlier_rave_binding(RAVEInputMap::Consumed, round_trip_link_hash());
    let mut chain = TestChain::new(link_executor());
    chain.push_entry::<RAVE>(
        Timestamp::from_micros(20),
        Entry::try_from(earlier).expect("encode the earlier run"),
    );
    chain.fill(64, Timestamp::from_micros(5));
    let link = parked_link_record(parked_link_create(
        link_creator(),
        Timestamp::from_micros(10),
        LinkTypes::ParkedData,
        ea_id(),
        link_executor(),
        parked_data_tag_consumed("provider", None, json!({ "note": "x" }), true),
    ));
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    serve(
        &mut mock,
        vec![chain.clone()],
        vec![
            (
                ea_id(),
                smart_agreement_record_from(agreement_providing("note", "provider")),
            ),
            (
                rave_code_template(),
                code_template_record(reproducing_code_template()),
            ),
            (round_trip_link_hash(), link),
            rave_global_definition_in_effect(),
        ],
    );
    set_hdk(mock);
    let bound: Value = input_map("note", single(json!("x"), Some(round_trip_link_hash()))).into();
    assert_invalid_contains(
        validate_create_rave(
            create_app_action_on(&chain, Timestamp::from_micros(30)),
            RAVE {
                executed_timestamp: Timestamp::from_micros(30),
                ..rave_with_raw_inputs(ea_id(), bound, json!({}))
            },
        )
        .or_else(rave_engine::prelude::invalid_or_host_error),
        "runs back in time",
    );
}
