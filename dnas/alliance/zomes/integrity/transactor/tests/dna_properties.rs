//! `AllianceDnaProps::new()` reads the DNA properties the progenitor gate and
//! the membrane check turn on.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/properties.rs`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::prelude::is_deferrable_host_error;
use transactor_integrity::prelude::AllianceDnaProps;

fn progenitor() -> AgentPubKey {
    agent_pub_key_from_seed_32(140)
}

fn read_with(setup: impl FnOnce(&mut MockHdkT)) -> ExternResult<AllianceDnaProps> {
    let mut mock = MockHdkT::new();
    setup(&mut mock);
    set_hdk(mock);
    AllianceDnaProps::new()
}

/// The create dialog and the test env both write the key as its base64 string.
#[test]
fn reads_the_progenitor_a_deployment_writes_as_a_base64_string() {
    let props = read_with(|mock| {
        set_dna_properties(
            mock,
            msgpack_properties(
                serde_json::json!({ "progenitor_pubkey": progenitor().to_string() }),
            ),
        )
    })
    .expect("well-formed properties decode");

    assert_eq!(props.progenitor_pubkey, Some(progenitor()));
    assert_eq!(props.joining_server_signer, None);
}

#[test]
fn reads_the_progenitor_the_fixtures_write_as_bytes() {
    let props = read_with(|mock| set_progenitor_dna_info(mock, progenitor()))
        .expect("well-formed properties decode");

    assert_eq!(props.progenitor_pubkey, Some(progenitor()));
}

/// The shapes an installation, or a hand written manifest, produces for "no
/// properties": no bytes, msgpack nil (`properties: ~`), an empty map, and a map
/// whose keys are present but null. A key the struct does not name reads as unset
/// too, because a deployment passes keys of its own through.
#[test]
fn properties_never_set_read_as_no_progenitor() {
    let absent = [
        SerializedBytes::from(UnsafeBytes::from(Vec::new())),
        SerializedBytes::default(),
        msgpack_properties(serde_json::json!({})),
        msgpack_properties(serde_json::json!({ "progenitor_pubkey": null })),
        msgpack_properties(serde_json::json!({ "joining_server_signer": null })),
        msgpack_properties(serde_json::json!({
            "progenitor_pubkey": null,
            "joining_server_signer": null,
        })),
        msgpack_properties(serde_json::json!({ "a_key_this_struct_does_not_name": 5 })),
    ];
    for properties in absent {
        let props = read_with(|mock| set_dna_properties(mock, properties.clone()))
            .unwrap_or_else(|e| panic!("{properties:?} should read as unset, got {e:?}"));
        assert_eq!(props.progenitor_pubkey, None);
        assert_eq!(props.joining_server_signer, None);
    }
}

#[test]
fn properties_that_do_not_decode_are_refused_deterministically() {
    let err = read_with(set_unreadable_dna_info).expect_err("unreadable properties are refused");

    assert!(
        !is_deferrable_host_error(&err),
        "a decode failure must be a verdict, not a retry: {err:?}"
    );
    assert!(
        err.to_string().contains("DNA properties"),
        "the refusal names the properties: {err}"
    );
}

#[test]
fn a_dna_info_read_this_node_could_not_complete_is_deferred() {
    let err = read_with(|mock| {
        mock.expect_dna_info().returning(|_| Err(host_error()));
    })
    .expect_err("a failed host call propagates");

    assert!(is_deferrable_host_error(&err), "got {err:?}");
}

/// A blob that decodes as something other than the properties map is refused
/// rather than read as unset: a lone `0` byte is the number zero, not an empty
/// map, and nothing produces it for "no properties".
#[test]
fn properties_that_are_not_a_map_are_refused() {
    let err = read_with(|mock| {
        set_dna_properties(mock, SerializedBytes::from(UnsafeBytes::from(vec![0u8])))
    })
    .expect_err("a blob that is not the properties map is refused");

    assert!(
        !is_deferrable_host_error(&err),
        "a decode failure must be a verdict, not a retry: {err:?}"
    );
}
