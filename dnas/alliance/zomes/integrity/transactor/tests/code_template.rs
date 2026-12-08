//! Validation tests for `validate_create_code_template` and
//! `validate_update_code_template`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/code_template/{create,update}.rs`.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{CodeTemplate, MigrationConfig, PermissionSpace};
use transactor_integrity::entries::code_template::{
    validate_create_code_template, validate_update_code_template,
};

#[test]
fn invalid_when_input_signature_is_not_valid_schema() {
    // Rule 1: invalid JSON Schema → Invalid (no host calls).
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(90);
    let mut ct = dummy_code_template(PermissionSpace::Default);
    // 42 is not a valid JSON Schema — `is_valid_schema` will reject it.
    ct.runtime_input_signature = serde_json::json!(42);
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_invalid_contains(validate_create_code_template(action, ct), "Input signature");
}

#[test]
fn invalid_when_output_signature_is_not_valid_schema() {
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(91);
    let mut ct = dummy_code_template(PermissionSpace::Default);
    ct.output_signature = serde_json::json!(42);
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_invalid_contains(
        validate_create_code_template(action, ct),
        "Output signature",
    );
}

/// A node deep inside the signature that no value could be checked against
/// refuses the template when it is written and says why, rather than every
/// RAVE later.
#[test]
fn invalid_when_a_nested_node_cannot_be_checked_against() {
    for (note, reason) in [
        (
            serde_json::json!({ "type": "string", "pattern": "(" }),
            "Invalid regex pattern",
        ),
        (
            serde_json::json!({ "type": "strnig" }),
            "Unsupported schema type: strnig",
        ),
        (
            serde_json::json!({ "properties": { "a": { "type": "string" } }, "required": ["a"] }),
            "A schema node with 'properties' must contain a 'type'",
        ),
        (
            serde_json::json!({ "type": "string", "format": "email" }),
            "The check reads no schema keyword 'format', at #/properties/inputs/properties/note",
        ),
        (
            serde_json::json!(true),
            "A schema node must be an object, at #/properties/inputs/properties/note",
        ),
    ] {
        set_hdk(MockHdkT::new());
        let mut ct = dummy_code_template(PermissionSpace::Default);
        ct.runtime_input_signature = serde_json::json!({
            "type": "object",
            "properties": {
                "inputs": { "type": "object", "properties": { "note": note } },
            },
        });
        let action = entry_creation_create(agent_pub_key_from_seed(90), timestamp_millis(1));

        assert_invalid_contains(
            validate_create_code_template(action, ct),
            &format!("Input signature is not a valid JSON Schema: {reason}"),
        );
    }
}

/// Each `computed_values` node passes as a node under `properties` and fails
/// only as a root.
#[test]
fn invalid_when_the_computed_values_schema_cannot_be_checked_against() {
    for (computed_values, reason) in [
        (
            serde_json::json!({ "type": "object", "required": ["x"] }),
            "Object schema must contain 'properties'",
        ),
        (serde_json::json!({}), "Schema must contain a 'type'"),
    ] {
        set_hdk(MockHdkT::new());
        let mut ct = dummy_code_template(PermissionSpace::Default);
        ct.output_signature = serde_json::json!({
            "type": "object",
            "properties": { "computed_values": computed_values },
        });
        let action = entry_creation_create(agent_pub_key_from_seed(90), timestamp_millis(1));

        assert_invalid_contains(
            validate_create_code_template(action, ct),
            &format!("Output signature's computed_values is not a valid JSON Schema: {reason}"),
        );
    }
}

#[test]
fn create_valid_when_the_computed_values_schema_can_be_checked_against() {
    let author = agent_pub_key_from_seed(92);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);
    let mut ct = dummy_code_template(PermissionSpace::Default);
    ct.output_signature = serde_json::json!({
        "type": "object",
        "properties": {
            "computed_values": { "type": "object", "properties": { "x": { "type": "integer" } } },
        },
    });
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_valid(validate_create_code_template(action, ct));
}

#[test]
fn create_valid_when_default_permissions_and_progenitor_author() {
    // Default permissions + progenitor as author short-circuits permissions
    // check; no `must_get_*` is reached. Validator returns Valid.
    let author = agent_pub_key_from_seed(92);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let ct = dummy_code_template(PermissionSpace::Default);
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_valid(validate_create_code_template(action, ct));
}

/// The default space admits anyone, so it is where unreadable properties would
/// slip through if the progenitor check merely fell through on error.
#[test]
fn create_invalid_when_the_dna_properties_cannot_be_read_even_in_the_default_space() {
    let mut mock = MockHdkT::new();
    set_unreadable_dna_info(&mut mock);
    set_hdk(mock);

    let ct = dummy_code_template(PermissionSpace::Default);
    let action = entry_creation_create(agent_pub_key_from_seed(92), timestamp_millis(1));

    assert_invalid_contains(validate_create_code_template(action, ct), "DNA properties");
}

#[test]
fn create_regression_dna_info_read_failure_propagates_host_error_in_the_default_space() {
    let mut mock = MockHdkT::new();
    mock.expect_dna_info().returning(|_| Err(host_error()));
    set_hdk(mock);

    let ct = dummy_code_template(PermissionSpace::Default);
    let action = entry_creation_create(agent_pub_key_from_seed(92), timestamp_millis(1));

    assert_host_error(validate_create_code_template(action, ct));
}

#[test]
fn create_regression_check_global_permissions_propagates_host_short_circuit() {
    // Phase 1 contract for `permissions.check_create` -> `check_global` ->
    // `GlobalDefinition::must_get(...)?` (line 55 of permission_space.rs).
    // When the author is NOT the progenitor and PermissionSpace::Global
    // points at a hash, that `must_get_valid_record` fires.
    // `HostShortCircuit` must propagate.
    let progenitor = agent_pub_key_from_seed(93);
    let author = agent_pub_key_from_seed(94);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let ct = dummy_code_template(PermissionSpace::Global(Some(action_hash_from_seed(60))));
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_host_short_circuit(validate_create_code_template(action, ct));
}

// -----------------------------------------------------------------------------
// validate_update_code_template
// -----------------------------------------------------------------------------

fn update_action(author: AgentPubKey) -> TypedAction<UpdateData> {
    let entry_type = EntryType::App(AppEntryDef {
        entry_index: 0.into(),
        zome_index: 0.into(),
        visibility: EntryVisibility::Public,
    });
    TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(100),
            action_seq: 2,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: UpdateData {
            original_action_address: action_hash_from_seed(1),
            original_entry_address: EntryHash::from_raw_36(vec![8; 36]),
            entry_type,
            entry_hash: EntryHash::from_raw_36(vec![9; 36]),
        },
    }
}

/// The template that exists, at the address `update_action` names as its original.
fn original_template(owner: AgentPubKey, permissions: PermissionSpace) -> (ActionHash, Record) {
    (
        action_hash_from_seed(1),
        record_with_app_entry_at::<CodeTemplate>(
            owner,
            Timestamp::from_micros(1),
            1,
            Entry::try_from(dummy_code_template(permissions))
                .expect("serialize CodeTemplate into Entry"),
        ),
    )
}

fn gd_hash() -> ActionHash {
    action_hash_from_seed(90)
}

fn resolving(records: Vec<(ActionHash, Record)>) {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(94));
    let mut all = records;
    all.push((
        gd_hash(),
        global_definition_record(test_global_definition_with_window(
            MigrationConfig::default(),
            0,
            i64::MAX,
        )),
    ));
    expect_records_by_hash(&mut mock, all);
    set_hdk(mock);
}

#[test]
fn update_invalid_when_a_default_space_template_is_updated_by_another_agent() {
    resolving(vec![original_template(
        agent_pub_key_from_seed(96),
        PermissionSpace::Default,
    )]);

    let action = update_action(agent_pub_key_from_seed(95));
    let ct = dummy_code_template(PermissionSpace::Default);

    assert_invalid_contains(
        validate_update_code_template(action, ct),
        "may not edit the CodeTemplate",
    );
}

#[test]
fn update_valid_when_a_global_space_editor_updates_another_agents_template() {
    resolving(vec![original_template(
        agent_pub_key_from_seed(92),
        PermissionSpace::Global(Some(gd_hash())),
    )]);

    let ct = dummy_code_template(PermissionSpace::Global(Some(gd_hash())));
    let action = update_action(global_special_agent());

    assert_valid(validate_update_code_template(action, ct));
}

#[test]
fn update_invalid_when_an_unrelated_agent_updates_a_global_space_template() {
    resolving(vec![original_template(
        agent_pub_key_from_seed(92),
        PermissionSpace::Global(Some(gd_hash())),
    )]);

    let ct = dummy_code_template(PermissionSpace::Global(Some(gd_hash())));
    let action = update_action(agent_pub_key_from_seed(93));

    assert_invalid_contains(
        validate_update_code_template(action, ct),
        "may not edit the CodeTemplate",
    );
}

/// Authorising from the submitted replacement would let any agent name a space they run and be
/// handed the entry. The global definition resolves here, so a validator that asked the
/// replacement would reach `Valid` rather than failing on an unresolved fetch.
#[test]
fn update_invalid_when_a_non_owner_declares_a_space_it_controls() {
    resolving(vec![original_template(
        agent_pub_key_from_seed(92),
        PermissionSpace::Default,
    )]);

    let ct = dummy_code_template(PermissionSpace::Global(Some(gd_hash())));
    let action = update_action(global_special_agent());

    assert_invalid_contains(
        validate_update_code_template(action, ct),
        "may not edit the CodeTemplate",
    );
}

#[test]
fn update_regression_unresolved_original_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(97));
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let action = update_action(agent_pub_key_from_seed(98));
    let ct = dummy_code_template(PermissionSpace::Global(Some(action_hash_from_seed(60))));

    assert_host_short_circuit(validate_update_code_template(action, ct));
}

/// `validate_update_entry` resolves the original action through
/// `get_original_action`, which calls `must_get_valid_record` — so the Phase 1
/// contract is pinned on it: an unresolved dependency must surface as `Err(_)` for
/// Holochain to retry, never collapse into `Ok(Invalid(_))` and warrant an honest
/// author.
#[test]
fn regression_get_original_action_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let result = transactor_integrity::entries::update::validate_update_entry(
        transactor_integrity::entries::EntryTypes::CodeTemplate(dummy_code_template(
            PermissionSpace::default(),
        )),
        update_action(agent_pub_key_from_seed(1)),
    );
    assert_host_short_circuit(result);
}
