//! Validation tests for `validate_create_conversion_table`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/conversion_table/create.rs`.
//!
//! The validator's first line is `GlobalDefinition::must_get(...)?` which
//! wraps `must_get_valid_record`. Phase 1 contract: `HostShortCircuit`
//! must propagate as `Err(_)`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::conversion_table::ReferenceUnit;
use rave_engine::types::{ConversionTable, MigrationConfig};
use std::collections::HashMap;
use transactor_integrity::entries::conversion_table::create::validate_create_conversion_table;

fn dummy_conversion_table(global_definition: ActionHash) -> ConversionTable {
    ConversionTable {
        reference_unit: ReferenceUnit {
            symbol: "USD".to_string(),
            name: "US Dollar".to_string(),
        },
        data: HashMap::new(),
        forex_rates: Vec::new(),
        additional_data: None,
        global_definition,
    }
}

#[test]
fn regression_must_get_global_definition_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(130);
    let table = dummy_conversion_table(action_hash_from_seed(131));
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_create_conversion_table(table, action));
}

fn oracle() -> AgentPubKey {
    agent_pub_key_from_seed_32(132)
}

/// A table `oracle()` writes at 100ms, citing a definition that names it and
/// runs from `start_us` to `expiry_us`.
fn validate_citing_window(start_us: i64, expiry_us: i64) -> ExternResult<ValidateCallbackResult> {
    validate_by(oracle(), start_us, expiry_us)
}

fn validate_by(
    author: AgentPubKey,
    start_us: i64,
    expiry_us: i64,
) -> ExternResult<ValidateCallbackResult> {
    let cited = action_hash_from_seed(133);
    let mut definition =
        test_global_definition_with_window(MigrationConfig::default(), start_us, expiry_us);
    definition.oracles.pricing_oracle = Some(oracle());
    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(cited.clone(), global_definition_record(definition))],
    );
    set_hdk(mock);

    validate_create_conversion_table(
        dummy_conversion_table(cited),
        entry_creation_create(author, timestamp_millis(100)),
    )
}

#[test]
fn valid_from_the_oracle_of_a_definition_in_effect() {
    assert_valid(validate_citing_window(0, 200_000));
}

/// A window includes the instant it expires and not the one it starts at, so
/// at a boundary the definition ending there is the one in effect.
#[test]
fn valid_at_the_instant_its_definition_expires() {
    assert_valid(validate_citing_window(0, 100_000));
}

#[test]
fn invalid_at_the_instant_its_definition_starts() {
    assert_invalid_contains(
        validate_citing_window(100_000, 200_000),
        "Lane definition is not effective yet",
    );
}

/// An oracle rotated out keeps the definition that named it, and that
/// definition has ended.
#[test]
fn invalid_citing_a_definition_that_has_ended() {
    assert_invalid_contains(
        validate_citing_window(0, 50_000),
        "Lane definition has expired",
    );
}

/// An oracle named only by the pending definition cannot write before that
/// definition takes over.
#[test]
fn invalid_citing_a_definition_not_yet_in_effect() {
    assert_invalid_contains(
        validate_citing_window(150_000, 300_000),
        "Lane definition is not effective yet",
    );
}

#[test]
fn invalid_from_anyone_but_the_oracle_of_the_cited_definition() {
    assert_invalid_contains(
        validate_by(agent_pub_key_from_seed_32(134), 0, 200_000),
        "Only the pricing oracle",
    );
}
