//! Validation tests for `validate_create_doc_def`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/doc_def/create.rs`.
//!
//! `DocDef` create has zero host calls, so there are no
//! `regression_*_propagates_host_short_circuit` tests to write here.

mod common;

use common::*;
use hdk::hdk::set_hdk;
use hdk::prelude::*;
use rave_engine::types::entries::DocDef;
use serde_json::json;
use transactor_integrity::entries::doc_def::create::validate_create_doc_def;

fn validate_with_content_schema(content_schema: Vec<u8>) -> ExternResult<ValidateCallbackResult> {
    set_hdk(MockHdkT::new());
    let action = entry_creation_create(agent_pub_key_from_seed(30), timestamp_millis(100));
    let doc_def = DocDef {
        content_schema,
        ui_schema: Vec::new(),
        tags: Vec::new(),
    };
    validate_create_doc_def(doc_def, action)
}

fn encoded(schema: serde_json::Value) -> Vec<u8> {
    rmp_serde::to_vec(&schema).expect("encode the schema")
}

#[test]
fn valid_when_a_data_blob_can_be_checked_against_its_schema() {
    assert_valid(validate_with_content_schema(encoded(json!({
        "type": "object",
        "properties": {
            "name": { "type": "string" },
            "tags": { "type": "array", "items": { "type": ["string", "null"] } }
        }
    }))));
}

#[test]
fn invalid_when_a_nested_node_names_a_type_the_check_does_not_know() {
    assert_invalid_contains(
        validate_with_content_schema(encoded(json!({
            "type": "object",
            "properties": {
                "address": {
                    "type": "object",
                    "properties": { "zip": { "type": "postcode" } }
                }
            }
        }))),
        "DocDef content schema is not a valid JSON Schema: Unsupported schema type: postcode",
    );
}

#[test]
fn invalid_when_its_schema_holds_what_the_check_does_not_read() {
    for (schema, reason) in [
        (
            json!({ "type": "object", "properties": {}, "$schema": "https://json-schema.org/draft/2020-12/schema" }),
            "The check reads no schema keyword '$schema', at #",
        ),
        (
            json!({
                "type": "object",
                "properties": { "tags": { "type": "object", "additionalProperties": "text" } }
            }),
            "Schema keyword 'additionalProperties' must be a schema or a boolean, at #/properties/tags",
        ),
    ] {
        assert_invalid_contains(
            validate_with_content_schema(encoded(schema)),
            &format!("DocDef content schema is not a valid JSON Schema: {reason}"),
        );
    }
}

#[test]
fn invalid_when_its_schema_does_not_decode() {
    for content_schema in [Vec::new(), vec![0xc1]] {
        assert_invalid_contains(
            validate_with_content_schema(content_schema),
            "Failed to decode content schema",
        );
    }
}
