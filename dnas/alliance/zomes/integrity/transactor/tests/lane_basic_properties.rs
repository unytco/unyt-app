//! Validation tests for `validate_lane_basic_properties` (create + update).
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/lane_basic_properties/{create,update}.rs`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::global::lanes::LaneBasicProperties;
use transactor_integrity::entries::lane_basic_properties::create::validate_lane_basic_properties as validate_create_lane_basic_properties;
use transactor_integrity::entries::lane_basic_properties::update::validate_lane_basic_properties as validate_update_lane_basic_properties;

fn dummy_basic_props(editors: Vec<AgentPubKey>) -> LaneBasicProperties {
    LaneBasicProperties {
        name: "test".to_string(),
        abbreviation: "T".to_string(),
        description: "desc".to_string(),
        url: "https://example.com".to_string(),
        theme: "dark".to_string(),
        lane_editors: editors.into_iter().map(|a| a.into()).collect(),
    }
}

#[test]
fn create_valid_when_progenitor_is_author() {
    let author = agent_pub_key_from_seed(120);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let props = dummy_basic_props(Vec::new());
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_valid(validate_create_lane_basic_properties(props, action));
}

#[test]
fn create_invalid_when_not_created_by_progenitor() {
    let progenitor = agent_pub_key_from_seed(121);
    let other = agent_pub_key_from_seed(122);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    set_hdk(mock);

    let props = dummy_basic_props(Vec::new());
    let action = entry_creation_create(other, timestamp_millis(1));

    assert_invalid_contains(
        validate_create_lane_basic_properties(props, action),
        "progenitor",
    );
}

#[test]
fn update_valid_when_author_is_lane_editor() {
    let progenitor = agent_pub_key_from_seed(123);
    let editor = agent_pub_key_from_seed(124);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    set_hdk(mock);

    let new_props = dummy_basic_props(vec![editor.clone()]);
    let original_props = dummy_basic_props(vec![editor.clone()]);
    let action = entry_creation_create(editor, timestamp_millis(1));

    assert_valid(validate_update_lane_basic_properties(
        new_props,
        action,
        original_props,
    ));
}

/// A lane editor would otherwise pass on the editor list alone, so this is
/// where the update path could fall through on unreadable properties.
#[test]
fn update_invalid_when_the_dna_properties_cannot_be_read_even_for_a_lane_editor() {
    let editor = agent_pub_key_from_seed(128);
    let mut mock = MockHdkT::new();
    set_unreadable_dna_info(&mut mock);
    set_hdk(mock);

    let new_props = dummy_basic_props(vec![editor.clone()]);
    let original_props = dummy_basic_props(vec![editor.clone()]);
    let action = entry_creation_create(editor, timestamp_millis(1));

    assert_invalid_contains(
        validate_update_lane_basic_properties(new_props, action, original_props),
        "DNA properties",
    );
}

#[test]
fn update_regression_dna_info_read_failure_propagates_host_error() {
    let editor = agent_pub_key_from_seed(129);
    let mut mock = MockHdkT::new();
    mock.expect_dna_info().returning(|_| Err(host_error()));
    set_hdk(mock);

    let new_props = dummy_basic_props(vec![editor.clone()]);
    let original_props = dummy_basic_props(vec![editor.clone()]);
    let action = entry_creation_create(editor, timestamp_millis(1));

    assert_host_error(validate_update_lane_basic_properties(
        new_props,
        action,
        original_props,
    ));
}

#[test]
fn update_invalid_when_author_neither_progenitor_nor_editor() {
    let progenitor = agent_pub_key_from_seed(125);
    let editor = agent_pub_key_from_seed(126);
    let other = agent_pub_key_from_seed(127);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    set_hdk(mock);

    let new_props = dummy_basic_props(vec![editor.clone()]);
    let original_props = dummy_basic_props(vec![editor]);
    let action = entry_creation_create(other, timestamp_millis(1));

    assert_invalid_contains(
        validate_update_lane_basic_properties(new_props, action, original_props),
        "lane editor or progenitor",
    );
}
