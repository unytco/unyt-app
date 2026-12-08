//! Validation tests for `validate_create_data_blob` and `validate_update_data_blob`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/data_blob/`.
//!
//! Two host-call sites on the create path:
//! 1. `data_blob.validate_doc_def()` (when `doc_def_hash` is Some) wraps
//!    `must_get_valid_record` and is wrapped in `invalid_or_host_error`.
//! 2. `permissions.check_create(...)` (when permissions != Default and
//!    author is not the progenitor) calls `must_get_valid_record`, and its
//!    result is turned into a verdict by `verdict_from`.
//!
//! Both must propagate `HostShortCircuit` per Phase 1.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{
    entries::{DataBlob, DocDef},
    MigrationConfig, PermissionSpace,
};
use transactor_integrity::entries::data_blob::create::validate_create_data_blob;
use transactor_integrity::entries::data_blob::update::validate_update_data_blob;

fn dummy_data_blob(doc_def_hash: Option<ActionHash>, permissions: PermissionSpace) -> DataBlob {
    DataBlob {
        version: semver::Version::parse("0.0.0").unwrap(),
        data: Vec::new(),
        doc_def_hash,
        tags: Vec::new(),
        permissions,
    }
}

#[test]
fn valid_when_no_doc_def_and_default_permissions() {
    // No `doc_def_hash` -> `validate_doc_def` is a no-op.
    // `PermissionSpace::Default` + progenitor short-circuits permissions
    // check. No `must_get_*` is reached.
    let author = agent_pub_key_from_seed(100);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let data_blob = dummy_data_blob(None, PermissionSpace::Default);
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_valid(validate_create_data_blob(data_blob, action));
}

#[test]
fn regression_must_get_doc_def_propagates_host_short_circuit() {
    // `validate_doc_def` calls `DocDef::must_get(doc_def_hash)?` which
    // wraps `must_get_valid_record`. The validator wraps the call with
    // `invalid_or_host_error`, so a failed fetch must propagate.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(101);
    let data_blob = dummy_data_blob(Some(action_hash_from_seed(102)), PermissionSpace::Default);
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_host_short_circuit(validate_create_data_blob(data_blob, action));
}

/// A blob of `data` checked against a document definition requiring a number
/// under `a`.
fn checked_against_its_doc_def(data: serde_json::Value) -> ExternResult<ValidateCallbackResult> {
    let author = agent_pub_key_from_seed(100);
    let doc_def = action_hash_from_seed(102);
    let schema = serde_json::json!({
        "type": "object",
        "properties": { "a": { "type": "number" } },
        "required": ["a"],
    });
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_records_by_hash(
        &mut mock,
        vec![(
            doc_def.clone(),
            record_with_app_entry_at::<DocDef>(
                author.clone(),
                Timestamp::from_micros(1),
                1,
                Entry::try_from(DocDef {
                    content_schema: rmp_serde::to_vec(&schema).expect("encode the schema"),
                    ui_schema: Vec::new(),
                    tags: Vec::new(),
                })
                .expect("serialize DocDef into Entry"),
            ),
        )],
    );
    set_hdk(mock);

    let mut blob = dummy_data_blob(Some(doc_def), PermissionSpace::Default);
    blob.data = rmp_serde::to_vec(&data).expect("encode the data");
    validate_create_data_blob(blob, entry_creation_create(author, timestamp_millis(1)))
}

/// A blob's data is its document, so a `data` key in it is a field like any
/// other and never what the definition checks in its place.
#[test]
fn a_data_blob_is_checked_as_it_is_written() {
    assert_valid(checked_against_its_doc_def(serde_json::json!({ "a": 1 })));
    assert_invalid_contains(
        checked_against_its_doc_def(serde_json::json!({ "data": { "a": 1 } })),
        "Missing required field",
    );
    assert_invalid_contains(
        checked_against_its_doc_def(serde_json::json!({ "a": { "data": 1 } })),
        "Expected number value",
    );
}

fn update_action(author: AgentPubKey) -> TypedAction<UpdateData> {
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
            entry_type: EntryType::App(AppEntryDef {
                entry_index: 0.into(),
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![9; 36]),
        },
    }
}

fn gd_hash() -> ActionHash {
    action_hash_from_seed(111)
}

fn resolving(owner: AgentPubKey, permissions: PermissionSpace) {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(112));
    expect_records_by_hash(&mut mock, existing_blob_and_definition(owner, permissions));
    set_hdk(mock);
}

/// The blob that exists, at the address `update_action` names as its original,
/// and the global definition its space may name.
fn existing_blob_and_definition(
    owner: AgentPubKey,
    permissions: PermissionSpace,
) -> Vec<(ActionHash, Record)> {
    vec![
        (
            action_hash_from_seed(1),
            record_with_app_entry_at::<DataBlob>(
                owner,
                Timestamp::from_micros(1),
                1,
                Entry::try_from(dummy_data_blob(None, permissions))
                    .expect("serialize DataBlob into Entry"),
            ),
        ),
        (
            gd_hash(),
            global_definition_record(test_global_definition_with_window(
                MigrationConfig::default(),
                0,
                i64::MAX,
            )),
        ),
    ]
}

/// The author would pass on authorship alone, so this is where the update path
/// could fall through on unreadable properties.
#[test]
fn update_invalid_when_the_dna_properties_cannot_be_read_even_for_the_author() {
    let author = agent_pub_key_from_seed(106);
    let mut mock = MockHdkT::new();
    set_unreadable_dna_info(&mut mock);
    expect_records_by_hash(
        &mut mock,
        existing_blob_and_definition(author.clone(), PermissionSpace::Default),
    );
    set_hdk(mock);

    let data_blob = dummy_data_blob(None, PermissionSpace::Default);

    assert_invalid_contains(
        validate_update_data_blob(update_action(author), data_blob),
        "DNA properties",
    );
}

#[test]
fn update_regression_dna_info_read_failure_propagates_host_error() {
    let author = agent_pub_key_from_seed(106);
    let mut mock = MockHdkT::new();
    mock.expect_dna_info().returning(|_| Err(host_error()));
    expect_records_by_hash(
        &mut mock,
        existing_blob_and_definition(author.clone(), PermissionSpace::Default),
    );
    set_hdk(mock);

    let data_blob = dummy_data_blob(None, PermissionSpace::Default);

    assert_host_error(validate_update_data_blob(update_action(author), data_blob));
}

#[test]
fn valid_when_a_data_blob_is_updated_by_its_own_author() {
    let author = agent_pub_key_from_seed(106);
    resolving(author.clone(), PermissionSpace::Default);

    let data_blob = dummy_data_blob(None, PermissionSpace::Default);

    assert_valid(validate_update_data_blob(update_action(author), data_blob));
}

#[test]
fn invalid_when_a_default_space_blob_is_updated_by_another_agent() {
    resolving(agent_pub_key_from_seed(107), PermissionSpace::Default);

    let data_blob = dummy_data_blob(None, PermissionSpace::Default);
    let action = update_action(agent_pub_key_from_seed(108));

    assert_invalid_contains(
        validate_update_data_blob(action, data_blob),
        "may not edit the DataBlob",
    );
}

#[test]
fn valid_when_a_global_space_blob_is_updated_by_its_named_editor() {
    resolving(
        agent_pub_key_from_seed(109),
        PermissionSpace::Global(Some(gd_hash())),
    );

    let data_blob = dummy_data_blob(None, PermissionSpace::Global(Some(gd_hash())));

    assert_valid(validate_update_data_blob(
        update_action(global_special_agent()),
        data_blob,
    ));
}

/// Authorising from the submitted replacement would let any agent name a space they run and be
/// handed the entry.
#[test]
fn invalid_when_a_non_owner_declares_a_space_it_controls() {
    resolving(agent_pub_key_from_seed(109), PermissionSpace::Default);

    let data_blob = dummy_data_blob(None, PermissionSpace::Global(Some(gd_hash())));
    let action = update_action(global_special_agent());

    assert_invalid_contains(
        validate_update_data_blob(action, data_blob),
        "may not edit the DataBlob",
    );
}

#[test]
fn regression_check_global_permissions_propagates_host_short_circuit() {
    // No doc_def_hash, but permissions = Global(Some(_)) and author !=
    // progenitor. `permissions.check_create` -> `check_global` ->
    // `must_get_valid_record(hash)?`. `HostShortCircuit` must propagate.
    let progenitor = agent_pub_key_from_seed(103);
    let author = agent_pub_key_from_seed(104);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let data_blob = dummy_data_blob(
        None,
        PermissionSpace::Global(Some(action_hash_from_seed(105))),
    );
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_host_short_circuit(validate_create_data_blob(data_blob, action));
}
