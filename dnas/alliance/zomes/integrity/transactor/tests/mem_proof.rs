//! Validation tests for `check_membrane_proof` and its three call sites.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/mem_proof.rs`,
//! `dnas/alliance/zomes/integrity/transactor/src/validation.rs`,
//! `crates/rave_engine/src/types/membrane_proof.rs`.

mod common;

use common::*;
use ed25519_dalek::{Signature as DalekSignature, Verifier, VerifyingKey};
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{MembraneProofData, MembraneProofEnvelope};
use transactor_integrity::mem_proof::genesis_self_check;
use transactor_integrity::prelude::AllianceDnaProps;
use transactor_integrity::validation::validate;

// -----------------------------------------------------------------------------
// Fixture identities
// -----------------------------------------------------------------------------

fn signer_agent() -> AgentPubKey {
    agent_pub_key_from_seed(50)
}

fn joining_agent() -> AgentPubKey {
    agent_pub_key_from_seed(60)
}

fn other_agent() -> AgentPubKey {
    agent_pub_key_from_seed(61)
}

fn wrong_dna_hash() -> DnaHash {
    DnaHash::from_raw_36(vec![9; 36])
}

// A fixed instant and its RFC 3339 rendering, used as the proof's signed
// `timestamp` so freshness passes by construction unless a test moves the
// action timestamp itself.
const T0_MICROS: i64 = 1_700_000_000_000_000;
const T0_RFC3339: &str = "2023-11-14T22:13:20Z";
const WINDOW_SECONDS: i64 = 72 * 60 * 60;

fn t0() -> Timestamp {
    Timestamp::from_micros(T0_MICROS)
}

fn seconds(offset: i64) -> Timestamp {
    Timestamp::from_micros(T0_MICROS + offset * 1_000_000)
}

// -----------------------------------------------------------------------------
// Envelope / op builders
// -----------------------------------------------------------------------------

fn proof_data(for_agent: AgentPubKey, dna_hash: DnaHash, timestamp: &str) -> MembraneProofData {
    MembraneProofData {
        for_agent,
        dna_hash,
        timestamp: timestamp.to_string(),
        nonce: "test-nonce".to_string(),
        email_hash: None,
    }
}

fn to_membrane_proof(envelope: MembraneProofEnvelope) -> MembraneProof {
    let sb: SerializedBytes = envelope.try_into().expect("serialize envelope");
    std::sync::Arc::new(sb)
}

/// An envelope carrying a signature of all zeroes, good enough for every check
/// that returns before check 8 runs. Scenarios that need check 8 to actually run
/// build their own signature.
fn unsigned_envelope(signer: AgentPubKey, data: MembraneProofData) -> MembraneProofEnvelope {
    MembraneProofEnvelope {
        signature: Signature([0u8; 64]),
        data,
        signer,
    }
}

fn mock_with_signer(signer: Option<AgentPubKey>) -> MockHdkT {
    let mut mock = MockHdkT::new();
    set_joining_server_signer_dna_info_or_none(&mut mock, signer);
    mock
}

fn set_joining_server_signer_dna_info_or_none(mock: &mut MockHdkT, signer: Option<AgentPubKey>) {
    match signer {
        Some(signer) => set_joining_server_signer_dna_info(mock, signer),
        None => set_test_dna_info(mock),
    }
}

/// Run the same scenario through all three call shapes, reconfiguring a fresh
/// mock (via `mock_setup`) for each so `mockall`'s call-count bookkeeping never
/// bleeds between shapes. `checked_agent` is `GenesisSelfCheckData.agent_key`
/// for the self-check shape and `action.author()` for both `validate()` shapes.
fn run_three_shapes(
    mock_setup: impl Fn() -> MockHdkT,
    checked_agent: AgentPubKey,
    action_timestamp: Timestamp,
    membrane_proof: Option<MembraneProof>,
) -> [ExternResult<ValidateCallbackResult>; 3] {
    set_hdk(mock_setup());
    let genesis = genesis_self_check(GenesisSelfCheckData {
        membrane_proof: membrane_proof.clone(),
        agent_key: checked_agent.clone(),
    });

    set_hdk(mock_setup());
    let create_record = validate(create_record_op_with_proof(
        checked_agent.clone(),
        action_timestamp,
        membrane_proof.clone(),
    ));

    set_hdk(mock_setup());
    let agent_activity = validate(agent_activity_op_with_proof(
        checked_agent,
        action_timestamp,
        membrane_proof,
    ));

    [genesis, create_record, agent_activity]
}

fn agent_validation_pkg_action(
    author: AgentPubKey,
    timestamp: Timestamp,
    membrane_proof: Option<MembraneProof>,
) -> Action {
    Action {
        header: ActionHeader {
            author,
            timestamp,
            action_seq: 2,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: ActionData::AgentValidationPkg(AgentValidationPkgData { membrane_proof }),
    }
}

fn create_record_op_with_proof(
    author: AgentPubKey,
    timestamp: Timestamp,
    membrane_proof: Option<MembraneProof>,
) -> Op {
    let signed = SignedActionHashed::new_unchecked(
        agent_validation_pkg_action(author, timestamp, membrane_proof),
        Signature([0u8; 64]),
    );
    Op::CreateRecord(CreateRecord {
        record: Record::new(signed, RecordEntry::NA),
    })
}

fn agent_activity_op_with_proof(
    author: AgentPubKey,
    timestamp: Timestamp,
    membrane_proof: Option<MembraneProof>,
) -> Op {
    let signed = SignedActionHashed::new_unchecked(
        agent_validation_pkg_action(author, timestamp, membrane_proof),
        Signature([0u8; 64]),
    );
    Op::AgentActivity(AgentActivity {
        action: signed,
        cached_entry: None,
    })
}

fn assert_all_valid(results: [ExternResult<ValidateCallbackResult>; 3]) {
    for result in results {
        assert_valid(result);
    }
}

fn assert_all_invalid_containing(
    results: [ExternResult<ValidateCallbackResult>; 3],
    substring: &str,
) {
    for result in results {
        assert_invalid_contains(result, substring);
    }
}

fn assert_all_err(results: [ExternResult<ValidateCallbackResult>; 3]) {
    for result in results {
        assert!(result.is_err(), "expected Err (host error), got {result:?}");
    }
}

// -----------------------------------------------------------------------------
// email_hash acceptance
// -----------------------------------------------------------------------------

#[test]
fn valid_proof_with_email_hash_is_valid() {
    let data = MembraneProofData {
        email_hash: Some("deadbeef".to_string()),
        ..proof_data(joining_agent(), test_dna_hash(), T0_RFC3339)
    };
    let proof = to_membrane_proof(unsigned_envelope(signer_agent(), data));

    let mock_setup = || {
        let mut mock = mock_with_signer(Some(signer_agent()));
        mock.expect_verify_signature().returning(|_| Ok(true));
        mock
    };
    let results = run_three_shapes(mock_setup, joining_agent(), t0(), Some(proof));
    assert_all_valid(results);
}

// -----------------------------------------------------------------------------
// Checks 1-6, 8, shared across all three call shapes
// -----------------------------------------------------------------------------

#[test]
fn no_signer_configured_is_valid_with_no_proof_required() {
    let results = run_three_shapes(|| mock_with_signer(None), joining_agent(), t0(), None);
    assert_all_valid(results);
}

/// Properties that cannot be read are refused before the signer is looked up, so
/// a mistyped deployment closes the membrane rather than opening it.
#[test]
fn unreadable_dna_properties_are_invalid_on_every_shape() {
    let results = run_three_shapes(
        || {
            let mut mock = MockHdkT::new();
            set_unreadable_dna_info(&mut mock);
            mock
        },
        joining_agent(),
        t0(),
        None,
    );
    assert_all_invalid_containing(results, "DNA properties");
}

#[test]
fn a_dna_info_read_this_node_could_not_complete_is_deferred_on_every_shape() {
    let results = run_three_shapes(
        || {
            let mut mock = MockHdkT::new();
            mock.expect_dna_info().returning(|_| Err(host_error()));
            mock
        },
        joining_agent(),
        t0(),
        None,
    );
    for result in results {
        assert_host_error(result);
    }
}

#[test]
fn signer_configured_and_proof_absent_is_invalid() {
    let results = run_three_shapes(
        || mock_with_signer(Some(signer_agent())),
        joining_agent(),
        t0(),
        None,
    );
    assert_all_invalid_containing(results, "required");
}

#[test]
fn malformed_envelope_surfaces_as_a_host_error_not_invalid() {
    // A validly-typed but wrong-shaped `SerializedBytes` (an `AllianceDnaProps`,
    // whose fields don't overlap `MembraneProofEnvelope`'s) fails to deserialize.
    let bad_bytes: SerializedBytes = AllianceDnaProps::for_test(None)
        .try_into()
        .expect("serialize AllianceDnaProps");
    let bad_proof = Some(std::sync::Arc::new(bad_bytes));

    let results = run_three_shapes(
        || mock_with_signer(Some(signer_agent())),
        joining_agent(),
        t0(),
        bad_proof,
    );
    assert_all_err(results);
}

#[test]
fn wrong_signer_is_invalid() {
    let data = proof_data(joining_agent(), test_dna_hash(), T0_RFC3339);
    let proof = to_membrane_proof(unsigned_envelope(other_agent(), data));

    let results = run_three_shapes(
        || mock_with_signer(Some(signer_agent())),
        joining_agent(),
        t0(),
        Some(proof),
    );
    assert_all_invalid_containing(results, "Signer");
}

#[test]
fn wrong_agent_is_invalid() {
    // Proof is for `other_agent`, but the checked identity (self-check's
    // `agent_key`, or `action.author()` on the peer arms) is `joining_agent`.
    let data = proof_data(other_agent(), test_dna_hash(), T0_RFC3339);
    let proof = to_membrane_proof(unsigned_envelope(signer_agent(), data));

    let results = run_three_shapes(
        || mock_with_signer(Some(signer_agent())),
        joining_agent(),
        t0(),
        Some(proof),
    );
    assert_all_invalid_containing(results, "agent");
}

#[test]
fn wrong_dna_hash_is_invalid() {
    let data = proof_data(joining_agent(), wrong_dna_hash(), T0_RFC3339);
    let proof = to_membrane_proof(unsigned_envelope(signer_agent(), data));

    let results = run_three_shapes(
        || mock_with_signer(Some(signer_agent())),
        joining_agent(),
        t0(),
        Some(proof),
    );
    assert_all_invalid_containing(results, "DNA");
}

#[test]
fn invalid_signature_is_invalid() {
    let mock_setup = || {
        let mut mock = mock_with_signer(Some(signer_agent()));
        mock.expect_verify_signature().returning(|_| Ok(false));
        mock
    };
    let data = proof_data(joining_agent(), test_dna_hash(), T0_RFC3339);
    let proof = to_membrane_proof(unsigned_envelope(signer_agent(), data));

    let results = run_three_shapes(mock_setup, joining_agent(), t0(), Some(proof));
    assert_all_invalid_containing(results, "signature");
}

#[test]
fn valid_proof_is_valid() {
    let mock_setup = || {
        let mut mock = mock_with_signer(Some(signer_agent()));
        mock.expect_verify_signature().returning(|_| Ok(true));
        mock
    };
    let data = proof_data(joining_agent(), test_dna_hash(), T0_RFC3339);
    let proof = to_membrane_proof(unsigned_envelope(signer_agent(), data));

    let results = run_three_shapes(mock_setup, joining_agent(), t0(), Some(proof));
    assert_all_valid(results);
}

// -----------------------------------------------------------------------------
// Freshness: peer-only, symmetric 72h window
// -----------------------------------------------------------------------------

#[test]
fn genesis_self_check_ignores_timestamp_entirely() {
    // A timestamp string that doesn't even parse: self-check must not care,
    // since it never reaches the freshness step at all.
    let data = proof_data(joining_agent(), test_dna_hash(), "not-a-timestamp");
    let proof = to_membrane_proof(unsigned_envelope(signer_agent(), data));

    let mut mock = mock_with_signer(Some(signer_agent()));
    mock.expect_verify_signature().returning(|_| Ok(true));
    set_hdk(mock);

    assert_valid(genesis_self_check(GenesisSelfCheckData {
        membrane_proof: Some(proof),
        agent_key: joining_agent(),
    }));
}

/// Both `validate()` arms carry their own call to `check_membrane_proof`, so a
/// regression isolated to one (e.g. the freshness parameter silently dropped on
/// `OpActivity` alone) would not be caught by testing only `OpRecord`. Every
/// freshness case below runs both.
fn freshness_case(action_timestamp: Timestamp) -> [ExternResult<ValidateCallbackResult>; 2] {
    freshness_case_with_timestamp(action_timestamp, T0_RFC3339)
}

fn freshness_case_with_timestamp(
    action_timestamp: Timestamp,
    proof_timestamp: &str,
) -> [ExternResult<ValidateCallbackResult>; 2] {
    let data = proof_data(joining_agent(), test_dna_hash(), proof_timestamp);
    let proof = to_membrane_proof(unsigned_envelope(signer_agent(), data));

    let mock_setup = || {
        let mut mock = mock_with_signer(Some(signer_agent()));
        mock.expect_verify_signature().returning(|_| Ok(true));
        mock
    };

    set_hdk(mock_setup());
    let create_record = validate(create_record_op_with_proof(
        joining_agent(),
        action_timestamp,
        Some(proof.clone()),
    ));

    set_hdk(mock_setup());
    let agent_activity = validate(agent_activity_op_with_proof(
        joining_agent(),
        action_timestamp,
        Some(proof),
    ));

    [create_record, agent_activity]
}

fn assert_freshness_valid(action_timestamp: Timestamp) {
    for result in freshness_case(action_timestamp) {
        assert_valid(result);
    }
}

fn assert_freshness_invalid(action_timestamp: Timestamp) {
    for result in freshness_case(action_timestamp) {
        assert_invalid_contains(result, "freshness");
    }
}

#[test]
fn freshness_at_the_proof_timestamp_is_valid() {
    assert_freshness_valid(t0());
}

#[test]
fn freshness_exactly_at_the_positive_boundary_is_valid() {
    assert_freshness_valid(seconds(WINDOW_SECONDS));
}

#[test]
fn freshness_one_second_past_the_positive_boundary_is_invalid() {
    assert_freshness_invalid(seconds(WINDOW_SECONDS + 1));
}

#[test]
fn freshness_exactly_at_the_negative_boundary_is_valid() {
    assert_freshness_valid(seconds(-WINDOW_SECONDS));
}

#[test]
fn freshness_one_second_past_the_negative_boundary_is_invalid() {
    assert_freshness_invalid(seconds(-WINDOW_SECONDS - 1));
}

#[test]
fn freshness_rejects_an_unparseable_proof_timestamp_on_the_peer_path() {
    // Unlike `genesis_self_check_ignores_timestamp_entirely`, freshness is live
    // here, so an unparseable timestamp must reject rather than pass through.
    for result in freshness_case_with_timestamp(t0(), "not-a-timestamp") {
        assert_invalid_contains(result, "freshness");
    }
}

// -----------------------------------------------------------------------------
// Cross-language round trip: a proof signed by the real joining-service.
//
// Minted once by running `joining-service`'s `LairProofGenerator` (branch
// `chore/rebase-onto-upstream-worker-kv-parity`, suite green at 521 tests) against
// a fixed seed and fixed agent/DNA hash cores, so this is byte-for-byte what the
// service produces: the only test here that exercises the actual rmp_serde wire
// compatibility rather than a same-language mock. `verify_signature` is mocked to
// perform real ed25519 verification (not a stubbed `true`), so a field-order or
// type mismatch in `MembraneProofData` would fail here as an invalid signature.
// -----------------------------------------------------------------------------

const CROSS_LANGUAGE_PROOF_HEX: &str = "83a97369676e6174757265c440ead60146aede5a62eaeecf664ba98491d8b854704f0a4f36b1708571a868a7645e7747000cf83cca99ce6dcb62212f05f72b9ddcc8e171db9de1d489bd227e0aa46461746184a9666f725f6167656e74c4278420240b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a7dc46719a8646e615f68617368c427842d24292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f404142434445464748b530871da974696d657374616d70b8323032362d30382d31385431393a34373a30382e3334345aa56e6f6e6365d9206661616538636433343539643837376564623332643139643262343432663838a67369676e6572c427842024e4030998cfd5ad1723c169f956aa0b9eb8619b5992bd612c2af428ebc79f8df085ebf7ab";
const CROSS_LANGUAGE_AGENT_KEY_HEX: &str =
    "8420240b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a7dc46719";
const CROSS_LANGUAGE_DNA_HASH_HEX: &str =
    "842d24292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f404142434445464748b530871d";
const CROSS_LANGUAGE_SIGNER_HEX: &str =
    "842024e4030998cfd5ad1723c169f956aa0b9eb8619b5992bd612c2af428ebc79f8df085ebf7ab";

fn hex_decode(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("valid hex"))
        .collect()
}

fn real_ed25519_verify(input: &VerifySignature) -> ExternResult<bool> {
    let key_bytes: [u8; 32] = input
        .key
        .get_raw_32()
        .try_into()
        .expect("agent key has a 32-byte core");
    let verifying_key =
        VerifyingKey::from_bytes(&key_bytes).map_err(|e| wasm_error!(e.to_string()))?;
    let signature = DalekSignature::from_bytes(&input.signature.0);
    Ok(verifying_key.verify(&input.data, &signature).is_ok())
}

#[test]
fn cross_language_proof_from_the_joining_service_validates() {
    let proof_bytes = hex_decode(CROSS_LANGUAGE_PROOF_HEX);
    let sb = SerializedBytes::from(UnsafeBytes::from(proof_bytes));
    let proof: MembraneProof = std::sync::Arc::new(sb);

    let agent = AgentPubKey::try_from_raw_39(hex_decode(CROSS_LANGUAGE_AGENT_KEY_HEX))
        .expect("valid AgentPubKey");
    let dna_hash =
        DnaHash::try_from_raw_39(hex_decode(CROSS_LANGUAGE_DNA_HASH_HEX)).expect("valid DnaHash");
    let signer = AgentPubKey::try_from_raw_39(hex_decode(CROSS_LANGUAGE_SIGNER_HEX))
        .expect("valid signer AgentPubKey");

    // `set_joining_server_signer_dna_info` fixes `dna_info().hash` to `test_dna_hash()`,
    // which isn't this fixture's DNA hash, so the mock is built directly here instead.
    let props = AllianceDnaProps {
        joining_server_signer: Some(signer),
        progenitor_pubkey: None,
    };
    let serialized: SerializedBytes = props.try_into().expect("serialize AllianceDnaProps");
    let mut mock = MockHdkT::new();
    mock.expect_dna_info().returning(move |_| {
        Ok(DnaInfo {
            name: "test-dna".to_string(),
            hash: dna_hash.clone(),
            modifiers: DnaModifiers {
                network_seed: "test-seed".to_string(),
                properties: serialized.clone(),
            },
            zome_names: Vec::new(),
        })
    });
    mock.expect_verify_signature()
        .returning(|input| real_ed25519_verify(&input));
    set_hdk(mock);

    // genesis_self_check: no action to compare freshness against, and the
    // real proof's timestamp is whenever the fixture was minted, not "now".
    assert_valid(genesis_self_check(GenesisSelfCheckData {
        membrane_proof: Some(proof),
        agent_key: agent,
    }));
}
