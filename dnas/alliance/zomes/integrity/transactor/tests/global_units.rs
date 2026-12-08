//! Validation tests for `validate_create_global_units` and friends.
//!
//! Source:
//! `dnas/alliance/zomes/integrity/transactor/src/entries/global_units/{create,update}.rs`.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::UnitDefinition;
use rave_engine::types::GlobalUnits;
use transactor_integrity::entries::global_units::create::{
    validate_create_global_units, validate_create_unit_definition,
};
use transactor_integrity::entries::global_units::update::{
    validate_update_unit_def, validate_update_unit_definition,
};

#[test]
fn valid_when_empty_list() {
    // `validate_create_global_units` with an empty Vec exercises the
    // progenitor + early-exit happy path: no `must_get_*` is reached, and
    // the validator returns `Valid`. Complements the HostShortCircuit
    // regression below that proves the non-empty path propagates host
    // errors.
    let author = agent_pub_key_from_seed(35);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let action = entry_creation_create(author, timestamp_millis(1));
    let global_units = GlobalUnits(Vec::new());

    assert_valid(validate_create_global_units(global_units, action));
}

#[test]
fn invalid_when_not_created_by_progenitor() {
    // Rule 1: a non-progenitor author is refused before anything else is read.
    let progenitor = agent_pub_key_from_seed(36);
    let other = agent_pub_key_from_seed(37);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    set_hdk(mock);

    let action = entry_creation_create(other, timestamp_millis(1));
    let global_units = GlobalUnits(Vec::new());

    assert_invalid_contains(
        validate_create_global_units(global_units, action),
        "progenitor",
    );
}

#[test]
fn regression_must_get_unit_definition_propagates_host_short_circuit() {
    // Phase 1 Pattern C regression: `validate_create_global_units` previously
    // used `if UnitDefinition::must_get(&unyt).is_err() { return Ok(Invalid) }`,
    // silently collapsing `HostShortCircuit` into a permanent `Invalid`.
    // After Phase 1 it uses `?`, so the host error propagates verbatim.
    let progenitor = agent_pub_key_from_seed(21);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor.clone());
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(progenitor, timestamp_millis(1));
    let global_units = GlobalUnits(vec![action_hash_from_seed(14)]);

    assert_host_short_circuit(validate_create_global_units(global_units, action));
}

// -----------------------------------------------------------------------------
// validate_update_unit_def
// -----------------------------------------------------------------------------

#[test]
fn update_unit_def_invalid_when_array_shrinks() {
    // `validate_update_unit_def` Rule 2: cannot shrink the array.
    let author = agent_pub_key_from_seed(38);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let action = entry_creation_create(author, timestamp_millis(1));
    let original = GlobalUnits(vec![action_hash_from_seed(40), action_hash_from_seed(41)]);
    let updated = GlobalUnits(vec![action_hash_from_seed(40)]);

    assert_invalid_contains(
        validate_update_unit_def(updated, action, original),
        "adding to the array",
    );
}

#[test]
fn update_unit_def_invalid_when_existing_entries_reordered() {
    // `validate_update_unit_def` Rule 2: existing entries must keep their
    // index. Reordering the prefix is Invalid even if no entries are dropped.
    let author = agent_pub_key_from_seed(39);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let action = entry_creation_create(author, timestamp_millis(1));
    let original = GlobalUnits(vec![action_hash_from_seed(40), action_hash_from_seed(41)]);
    // Same 2 hashes but swapped order, plus a new one — still Invalid
    // because positions 0/1 don't match the original.
    let updated = GlobalUnits(vec![
        action_hash_from_seed(41),
        action_hash_from_seed(40),
        action_hash_from_seed(42),
    ]);

    assert_invalid_contains(
        validate_update_unit_def(updated, action, original),
        "reorder",
    );
}

// -----------------------------------------------------------------------------
// validate_update_unit_definition
// -----------------------------------------------------------------------------

#[test]
fn update_unit_definition_invalid_when_unit_type_changed() {
    // `validate_update_unit_definition`: changing `unit_type` is Invalid.
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(40);
    let action = entry_creation_create(author, timestamp_millis(1));
    use rave_engine::types::entries::global::unit_definition::{
        MeasurementUnitProperties, UnytType,
    };
    let original = UnitDefinition::default();
    let updated = UnitDefinition {
        unit_type: UnytType::MeasurementUnit(MeasurementUnitProperties {
            precision: zfuel::fuel::Precision::DEFAULT,
        }),
        ..Default::default()
    };

    assert_invalid_contains(
        validate_update_unit_definition(updated, action, original),
        "UnitType",
    );
}

#[test]
fn invalid_when_a_rated_unit_is_summarized_by_average() {
    // The ledger has nowhere to keep the count an average needs, so summarizing
    // one refuses. Refusing it here keeps the rejection with the author who
    // chose the summary; allowing the definition would warrant whoever first
    // receipts the unit, for a variant they did not pick.
    use rave_engine::types::entries::global::unit_definition::{
        RatedUnitProperties, StateSummaryFunction, UnytType,
    };

    let author = agent_pub_key_from_seed(41);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let action = entry_creation_create(author, timestamp_millis(1));
    let averaged = UnitDefinition {
        unit_type: UnytType::RatedUnit(RatedUnitProperties {
            range: None,
            summary_function: StateSummaryFunction::Average,
        }),
        ..Default::default()
    };

    assert_invalid_contains(validate_create_unit_definition(averaged, action), "average");
}
