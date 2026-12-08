//! Byte-level freeze of the `v0_2` migration wire. `WHY` carries the whole reason,
//! and is what a failure prints.

use super::v0_2::{
    AgreementCarryForward, AttestCloseResponse, CloseAttestation, CloseCheckRequest,
    CloseCheckResponse, CommittedClose, MigrationInitRequest, NotarySignature,
    OpenedAgreementState, PrepareCloseResponse, SummaryState, SummaryStatePayload, SummaryTx,
};
use crate::types::{CarryForwardUnits, UnitMap};
use hdi::prelude::*;
use hdk::prelude::{
    ChainIntegrityWarrant, ChainOpType, ExternIO, Sign, SignedWarrant, VerifySignature, Warrant,
    WarrantProof,
};
use serde::de::DeserializeOwned;
use std::collections::{BTreeMap, BTreeSet};

const FROZEN: &str = include_str!("v0_2.frozen");

const WHY: &str = "\
THE MIGRATION WIRE IS FROZEN.

These are what a notary and a conductor exchange over a zome call, what a notary
signs, what a migrating agent carries as `init_properties`, and what a notary serves
the migrator over HTTP.
A notary daemon is pinned to one published `rave_engine`, so it speaks exactly one
version of these types: move the encoding and a notary on the older pin can no
longer decode what a newer conductor sends, part-way through a live migration.

Editing `v0_2.rs` or this fixture to make this pass is the WRONG FIX.

The change that moved these bytes may not be in `v0_2.rs` at all. The encoding
covers everything `v0_2` reaches, so reshaping `UnitMap`, `CarryForwardUnits` or
the `ZFuel` held inside them moves it just the same.

A genuine change to the migration wire is a NEW version module, `versions/v0_3.rs`,
with its own frozen fixture.";

fn wire<T: Serialize + std::fmt::Debug>(value: &T) -> String {
    hex::encode(holochain_serialized_bytes::encode(value).expect("encode wire type"))
}

/// The JSON leg: the notary serves the close package over HTTP and the headless
/// migrator parses it straight back, two independently pinned binaries. `holo_hash`
/// serializes through `serialize_bytes` with no human-readable branch, so JSON
/// carries a number array read by `visit_seq` where messagepack carries a `bin`
/// read by `visit_bytes`. Freezing one does not freeze the other.
fn json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("encode wire type as JSON")
}

fn msgpack_round_trip<T>(frozen: &str) -> Result<String, String>
where
    T: DeserializeOwned + Serialize + std::fmt::Debug,
{
    let bytes = hex::decode(frozen).map_err(|e| e.to_string())?;
    let value: T = holochain_serialized_bytes::decode(&bytes).map_err(|e| e.to_string())?;
    Ok(wire(&value))
}

fn json_round_trip<T>(frozen: &str) -> Result<String, String>
where
    T: DeserializeOwned + Serialize,
{
    let value: T = serde_json::from_str(frozen).map_err(|e| e.to_string())?;
    Ok(json(&value))
}

struct Case {
    name: &'static str,
    encoded: String,
    round_trip: fn(&str) -> Result<String, String>,
}

impl Case {
    fn new<T>(name: &'static str, value: T) -> Self
    where
        T: DeserializeOwned + Serialize + std::fmt::Debug,
    {
        Self {
            name,
            encoded: wire(&value),
            round_trip: msgpack_round_trip::<T>,
        }
    }

    fn json<T>(name: &'static str, value: T) -> Self
    where
        T: DeserializeOwned + Serialize,
    {
        Self {
            name,
            encoded: json(&value),
            round_trip: json_round_trip::<T>,
        }
    }
}

fn hash(byte: u8) -> ActionHash {
    ActionHash::from_raw_36(vec![byte; 36])
}

fn agent(byte: u8) -> AgentPubKey {
    AgentPubKey::from_raw_36(vec![byte; 36])
}

fn summary_state() -> SummaryState {
    SummaryState {
        // `ZFuel` goes on the wire as its `Display`, which trims trailing zeros and
        // drops an emptied fraction, so "1.50" and "3.000" pin those two branches
        // and "-42" pins the negative whole.
        opening_balance: UnitMap::from(vec![
            (0u32, "1234567890.123456"),
            (3u32, "-0.000001"),
            (4u32, "1.50"),
            (5u32, "3.000"),
            (6u32, "-42"),
        ]),
        opening_carry_forward_units: CarryForwardUnits::from(vec![
            (0u32, vec!["2.25", "1.5"]),
            (7u32, vec!["999999.999999"]),
        ]),
        closing_balance: UnitMap::from(vec![(0u32, "42"), (3u32, "0"), (255u32, "7.5")]),
        closing_carry_forward_units: CarryForwardUnits::from(vec![
            (255u32, vec!["0.25", "0.1"]),
            (9u32, vec!["8"]),
        ]),
        // No field is empty, no hash repeats, and nothing is in ascending order, so
        // reordering two fields, changing what one holds, or sorting a list on the
        // way out all move the bytes.
        summary_tx: SummaryTx {
            proposals: vec![hash(0x12), hash(0x11)],
            commitments: vec![hash(0x13)],
            accepts: vec![hash(0x1c), hash(0x1a), hash(0x1b)],
            receipts: vec![hash(0x15), hash(0x14)],
            rejects: vec![hash(0x17)],
            reclaims: vec![hash(0x20), hash(0x1d), hash(0x1f), hash(0x1e)],
            spend_links: vec![hash(0x19), hash(0x18)],
        },
        agreement_carry_forward: vec![
            carry_forward_locked(),
            carry_forward_scalar_carryover(),
            carry_forward_unlocked(),
            carry_forward_credit_limit(),
        ],
    }
}

/// `holochain_serialized_bytes` turns on `serde_json`'s `preserve_order`, so a
/// carryover goes on the wire in insertion order and a notary signs those bytes.
/// The keys here are deliberately unsorted: sorted ones would encode the same
/// either way and so could not tell that guarantee had been lost. The escapes keep
/// the bytes a property of the source text, not of the file's Unicode
/// normalisation.
fn carry_forward_locked() -> AgreementCarryForward {
    AgreementCarryForward {
        smart_agreement_hash: hash(0x21),
        last_execution_action_hash: hash(0x22),
        carryover: serde_json::json!({
            "ratio": 2.5,
            "balance": "1234.5",
            "nested": { "unicode": "\u{fc}\u{f1}\u{ff}t \u{26a1}", "list": [1, -2, 3] },
            "count": 65535,
            "none": null,
            "flag": true,
        }),
        locked: Some(UnitMap::from(vec![(1u32, "12.75"), (2u32, "0.000003")])),
        credit_limit: None,
    }
}

/// A Rhai agreement can carry forward any JSON, not just an object.
fn carry_forward_scalar_carryover() -> AgreementCarryForward {
    AgreementCarryForward {
        smart_agreement_hash: hash(0x25),
        last_execution_action_hash: hash(0x26),
        carryover: serde_json::json!([1, "two", 3.5, null, true]),
        locked: None,
        credit_limit: None,
    }
}

fn carry_forward_unlocked() -> AgreementCarryForward {
    AgreementCarryForward {
        smart_agreement_hash: hash(0x23),
        last_execution_action_hash: hash(0x24),
        carryover: serde_json::Value::Null,
        locked: None,
        credit_limit: None,
    }
}

/// `locked` is `None` beside a `Some` limit, so the bytes pin the two fields'
/// order.
fn carry_forward_credit_limit() -> AgreementCarryForward {
    AgreementCarryForward {
        smart_agreement_hash: hash(0x27),
        last_execution_action_hash: hash(0x28),
        carryover: serde_json::Value::Null,
        locked: None,
        credit_limit: Some(UnitMap::from(vec![(1u32, "200"), (4u32, "0.75")])),
    }
}

fn payload() -> SummaryStatePayload {
    SummaryStatePayload {
        agent_pubkey: agent(0xa1),
        source_dna_hash: DnaHash::from_raw_36(vec![0xb2; 36]),
        target_dna_hash: DnaHash::from_raw_36(vec![0xc3; 36]),
        closing_state: summary_state(),
        chain_top: hash(0xd4),
    }
}

fn notary_signatures() -> Vec<NotarySignature> {
    vec![
        NotarySignature {
            notary: agent(0x33),
            signature: Signature([0x34; 64]),
        },
        NotarySignature {
            notary: agent(0x31),
            signature: Signature([0x32; 64]),
        },
    ]
}

fn migration_package() -> MigrationInitRequest {
    MigrationInitRequest {
        payload: payload(),
        notary_signatures: notary_signatures(),
        close_action: hash(0x91),
    }
}

/// `SignedWarrant` is Holochain's, not ours, but it rides both notary response
/// enums, so an hdk bump that reshapes it moves this wire just the same.
fn signed_warrants() -> Vec<SignedWarrant> {
    vec![
        warrant(WarrantProof::ChainIntegrity(
            ChainIntegrityWarrant::ChainFork {
                chain_author: agent(0x81),
                action_pair: (
                    (hash(0x82), Signature([0x83; 64])),
                    (hash(0x84), Signature([0x85; 64])),
                ),
                seq: 4242,
            },
        )),
        warrant(WarrantProof::ChainIntegrity(
            ChainIntegrityWarrant::InvalidChainOp {
                action_author: agent(0x89),
                action: (hash(0x8a), Signature([0x8b; 64])),
                chain_op_type: ChainOpType::AgentActivity,
                reason: "chain top moved under the notary".to_string(),
            },
        )),
    ]
}

fn warrant(proof: WarrantProof) -> SignedWarrant {
    SignedWarrant::new(
        Warrant::new(
            proof,
            agent(0x86),
            Timestamp::from_micros(1_700_000_000_000_000),
            agent(0x87),
        ),
        Signature([0x88; 64]),
    )
}

/// Naming the variant through an exhaustive match, rather than by hand, is what
/// makes a variant added to a notary response enum a compile error here. Left to
/// the freeze alone it would be invisible: every existing encoding still matches.
fn attest_close_case(response: AttestCloseResponse) -> Case {
    let name = match &response {
        AttestCloseResponse::Attested { .. } => "AttestCloseResponse::Attested",
        AttestCloseResponse::Warranted(_) => "AttestCloseResponse::Warranted",
        AttestCloseResponse::NoCloseFound => "AttestCloseResponse::NoCloseFound",
        AttestCloseResponse::UnableToVerify => "AttestCloseResponse::UnableToVerify",
        AttestCloseResponse::NotAClosingNotary => "AttestCloseResponse::NotAClosingNotary",
    };
    Case::new(name, response)
}

fn close_check_case(response: CloseCheckResponse) -> Case {
    let name = match &response {
        CloseCheckResponse::Approved => "CloseCheckResponse::Approved",
        CloseCheckResponse::Warranted(_) => "CloseCheckResponse::Warranted",
        CloseCheckResponse::StateMismatch => "CloseCheckResponse::StateMismatch",
        CloseCheckResponse::UnableToVerify => "CloseCheckResponse::UnableToVerify",
        CloseCheckResponse::NotAClosingNotary => "CloseCheckResponse::NotAClosingNotary",
        CloseCheckResponse::TargetNotApproved => "CloseCheckResponse::TargetNotApproved",
    };
    Case::new(name, response)
}

/// The roots of the `v0_2` wire: every other type the module defines rides inside
/// one of these and is frozen with them. A new top-level type has to be added here
/// by hand; the completeness check only catches a frozen line with no case, and a
/// case with no frozen line.
fn cases() -> Vec<Case> {
    vec![
        Case::new("SummaryStatePayload", payload()),
        Case::new(
            "CloseAttestation",
            CloseAttestation {
                payload: payload(),
                close_action: hash(0x91),
            },
        ),
        Case::new(
            "PrepareCloseResponse",
            PrepareCloseResponse {
                payload: payload(),
                closing_notaries: vec![agent(0x43), agent(0x41), agent(0x42)],
                closing_threshold: 2,
            },
        ),
        Case::new(
            "CloseCheckRequest",
            CloseCheckRequest {
                notary: agent(0x51),
                payload: payload(),
            },
        ),
        close_check_case(CloseCheckResponse::Approved),
        close_check_case(CloseCheckResponse::Warranted(signed_warrants())),
        close_check_case(CloseCheckResponse::StateMismatch),
        close_check_case(CloseCheckResponse::UnableToVerify),
        close_check_case(CloseCheckResponse::NotAClosingNotary),
        close_check_case(CloseCheckResponse::TargetNotApproved),
        Case::new(
            "CommittedClose",
            CommittedClose {
                payload: payload(),
                close_action: hash(0x91),
            },
        ),
        attest_close_case(AttestCloseResponse::Attested {
            payload: payload(),
            close_action: hash(0x91),
            notary_signature: NotarySignature {
                notary: agent(0x33),
                signature: Signature([0x34; 64]),
            },
        }),
        attest_close_case(AttestCloseResponse::Warranted(signed_warrants())),
        attest_close_case(AttestCloseResponse::NoCloseFound),
        attest_close_case(AttestCloseResponse::UnableToVerify),
        attest_close_case(AttestCloseResponse::NotAClosingNotary),
        Case::new("MigrationInitRequest", migration_package()),
        // The two shapes that leave the notary over HTTP rather than over a zome call.
        Case::json("MigrationInitRequest.json", migration_package()),
        Case::json("SignedWarrants.json", signed_warrants()),
        Case::new(
            "OpenedAgreementState",
            OpenedAgreementState {
                agent_pubkey: agent(0xa1),
                source_dna_hash: DnaHash::from_raw_36(vec![0xb2; 36]),
                target_dna_hash: DnaHash::from_raw_36(vec![0xc3; 36]),
                agreement_hashes: vec![hash(0x21), hash(0x23)],
            },
        ),
    ]
}

fn frozen() -> BTreeMap<&'static str, &'static str> {
    let mut entries = BTreeMap::new();
    for line in FROZEN
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
    {
        let (name, encoded) = line
            .split_once(" = ")
            .unwrap_or_else(|| panic!("malformed line in v0_2.frozen: {line}"));
        assert!(
            entries.insert(name, encoded).is_none(),
            "v0_2.frozen lists {name} twice"
        );
    }
    entries
}

#[test]
fn migration_v0_2_wire_encoding_is_frozen() {
    let frozen = frozen();
    let cases = cases();
    let mut problems = Vec::new();

    for case in &cases {
        let name = case.name;
        match frozen.get(name) {
            Some(expected) if *expected == case.encoded => {}
            Some(expected) => problems.push(format!(
                "{name}: the encoding moved.\n    frozen: {expected}\n    now:    {}",
                case.encoded
            )),
            None => problems.push(format!(
                "{name}: nothing frozen for it. A wire type added to v0_2 needs its own line:\n    {name} = {}",
                case.encoded
            )),
        }
    }

    let built: BTreeSet<&str> = cases.iter().map(|case| case.name).collect();
    for name in frozen.keys() {
        if !built.contains(name) {
            problems.push(format!(
                "{name}: frozen, but nothing builds it. A v0_2 wire type was removed or renamed."
            ));
        }
    }

    assert!(problems.is_empty(), "{WHY}\n\n{}", problems.join("\n"));
}

/// The other half of the wire: what an older peer already produced still has to
/// decode here, and to the same value. A `Deserialize` that starts rejecting a
/// field, renaming one or dropping one is invisible to the encoding freeze.
#[test]
fn frozen_bytes_still_decode_to_themselves() {
    let frozen = frozen();
    let mut problems = Vec::new();

    for case in cases() {
        let name = case.name;
        let Some(expected) = frozen.get(name) else {
            continue;
        };
        match (case.round_trip)(expected) {
            Ok(re_encoded) if re_encoded == *expected => {}
            Ok(re_encoded) => problems.push(format!(
                "{name}: decoded, but not to the same value.\n    frozen: {expected}\n    now:    {re_encoded}"
            )),
            Err(e) => problems.push(format!("{name}: the frozen form no longer decodes: {e}")),
        }
    }

    assert!(problems.is_empty(), "{WHY}\n\n{}", problems.join("\n"));
}

/// A field added as skipped when absent would move no bytes and pair no frozen
/// line, so it would ship unfrozen with the whole freeze green. The exhaustive
/// destructure stops a new `AgreementCarryForward` field compiling until it has
/// a case.
#[test]
fn a_field_added_to_agreement_carry_forward_must_be_given_a_case() {
    let AgreementCarryForward {
        smart_agreement_hash,
        last_execution_action_hash,
        carryover,
        locked,
        credit_limit,
    } = carry_forward_credit_limit();
    assert_eq!(smart_agreement_hash, hash(0x27));
    assert_eq!(last_execution_action_hash, hash(0x28));
    assert_eq!(carryover, serde_json::Value::Null);
    assert_eq!(locked, None);
    assert!(
        credit_limit.is_some(),
        "the case exists to freeze this field"
    );
}

/// What the freeze is worth depends on `wire` being the encoding that actually
/// crosses the boundary: `ExternIO` for a zome call between the notary and a
/// conductor, the bytes `sign` and `verify_signature` put under a notary's
/// signature, and the `SerializedBytes` derive for the `init_properties` a
/// migrating agent installs with.
#[test]
fn frozen_bytes_are_the_bytes_on_the_wire() {
    let payload = payload();
    let zome_call = holochain_serialized_bytes::encode(&payload).expect("encode payload");
    assert_eq!(
        ExternIO::encode(&payload)
            .expect("ExternIO encode")
            .as_bytes(),
        zome_call,
        "the frozen bytes must be the zome-call bytes"
    );

    let attestation = CloseAttestation {
        payload: payload.clone(),
        close_action: hash(0x91),
    };
    let attested = holochain_serialized_bytes::encode(&attestation).expect("encode attestation");
    assert_eq!(
        Sign::new(agent(0x33), attestation.clone())
            .expect("Sign encode")
            .data
            .to_vec(),
        attested,
        "the frozen bytes must be the bytes a notary signs"
    );
    assert_eq!(
        VerifySignature::new(agent(0x33), Signature([0x34; 64]), attestation)
            .expect("VerifySignature encode")
            .data,
        attested,
        "the frozen bytes must be the bytes a validator verifies"
    );

    let package = migration_package();
    let installed = holochain_serialized_bytes::encode(&package).expect("encode package");
    assert_eq!(
        SerializedBytes::try_from(package)
            .expect("SerializedBytes encode")
            .bytes(),
        &installed,
        "the frozen bytes must be the init_properties bytes"
    );
}
