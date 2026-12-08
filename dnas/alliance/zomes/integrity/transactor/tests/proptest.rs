//! Property-based fuzzing for the link-validator dispatch.
//!
//! Source: `src/links/create_link.rs`, `src/links/delete_link.rs`.
//!
//! The per-validator tests (`*_links.rs`, `parked_link.rs`, …) pin specific
//! branches with hand-built inputs. This file complements them with random
//! inputs — every `LinkTypes` variant crossed with random base/target hashes,
//! tag bytes, and action fields — run through the create/delete dispatch
//! against a universal host mock.
//!
//! It asserts the two invariants that hold for **every** validator regardless
//! of branch:
//!   1. `validate_*` never panics (a panic on any generated input fails the
//!      proptest and shrinks to the minimal trigger).
//!   2. Every `Ok(ValidateCallbackResult::Invalid(msg))` carries a non-empty
//!      message — a rejection must always say why.
//!
//! It deliberately does NOT assert "every `Err` is `HostShortCircuit`": some
//! validators legitimately surface guest errors (e.g. the GD timestamp-window
//! and update-not-allowed guards — see `assert_errs_containing` in `common`),
//! so that is not a universal invariant.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use proptest::prelude::*;
use rave_engine::types::LinkTypes;
use transactor_integrity::links::create_link::validate_create_link;
use transactor_integrity::links::delete_link::validate_delete_link;
use transactor_integrity::prelude::{AlliancePaths, CODE_TEMPLATE_LIB_PATH, INIT_AGENT_PATH};

/// Every `LinkTypes` variant the dispatch matches on. Indexed by a fuzzed
/// integer so a single strategy exercises every link validator.
const LINK_TYPES: &[LinkTypes] = &[
    LinkTypes::InitAgent,
    LinkTypes::ProposalNotification,
    LinkTypes::CommitmentNotification,
    LinkTypes::AcceptNotification,
    LinkTypes::RejectNotification,
    LinkTypes::CodeTemplateToSmartAgreements,
    LinkTypes::SmartAgreementToRAVEs,
    LinkTypes::AllCodeTemplates,
    LinkTypes::AllMyCodeTemplates,
    LinkTypes::AllMySmartAgreements,
    LinkTypes::ParkedData,
    LinkTypes::ParkedSpendCredit,
    LinkTypes::ParkedSpendBalance,
    LinkTypes::NameableUnits,
    LinkTypes::RatedUnitsLinks,
    LinkTypes::SendExecutorParkedLinkNotification,
    LinkTypes::SendSpenderParkedInvoiceNotification,
    LinkTypes::SendReceiverDepositNotification,
    LinkTypes::SystemAnchor,
    LinkTypes::LaneDefinition,
    LinkTypes::GlobalUnits,
    LinkTypes::PrefixPath,
    LinkTypes::PathToEA,
    LinkTypes::PathToCT,
    LinkTypes::PathToDataBlob,
    LinkTypes::PathToDocDef,
    LinkTypes::DocDefToDataBlob,
];

/// A mock where every host call short-circuits (`HostShortCircuit`) and the
/// metadata calls (`dna_info`, `zome_info`) return deterministic test data.
/// So a validator either reaches a host call (returns `Err(HostShortCircuit)`)
/// or returns `Ok(_)` from its pre-host structural checks — and `mockall`
/// never panics on an unconfigured call.
fn universal_short_circuit_mock() -> MockHdkT {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    set_zome_info_with_link_types(&mut mock, 40, 40);
    expect_must_get_valid_record_short_circuits(&mut mock);
    expect_must_get_action_short_circuits(&mut mock);
    expect_must_get_agent_activity_short_circuits(&mut mock);
    expect_verify_signature_short_circuits(&mut mock);
    mock
}

/// The invariants every validator result must satisfy (see module docs).
fn assert_validator_invariants(result: ExternResult<ValidateCallbackResult>) {
    if let Ok(ValidateCallbackResult::Invalid(msg)) = &result {
        assert!(
            !msg.trim().is_empty(),
            "Invalid result must carry a non-empty message"
        );
    }
}

/// The hash kinds a base or target can carry. A validator that expects one kind
/// must reach a verdict for the others rather than panic.
const HASH_KINDS: usize = 4;

/// [`HASH_KINDS`] plus the fixed bases the bound types permit, so the fuzz gets
/// past `require_base` often enough to reach what follows it.
const BASE_CHOICES: usize = HASH_KINDS + 7;

fn fuzzed_hash(choice: usize, seed: u8) -> AnyLinkableHash {
    match choice % HASH_KINDS {
        0 => action_hash_from_seed(seed).into(),
        1 => agent_pub_key_from_seed(seed).into(),
        2 => entry_hash_from_seed(seed).into(),
        _ => ExternalHash::from_raw_36(vec![seed; 36]).into(),
    }
}

fn fuzzed_base(choice: usize, seed: u8, author_seed: u8) -> AnyLinkableHash {
    if choice < HASH_KINDS {
        return fuzzed_hash(choice, seed);
    }
    let paths = AlliancePaths::new();
    let path = match choice - HASH_KINDS {
        0 => paths.lanes,
        1 => paths.conversion_sheets,
        2 => paths.global_rave_agreements,
        3 => paths.global_units,
        4 => INIT_AGENT_PATH.clone(),
        5 => CODE_TEMPLATE_LIB_PATH.clone(),
        // The author's own key, which every predicate 1 type is written at.
        _ => return agent_pub_key_from_seed(author_seed).into(),
    };
    path.path_entry_hash().expect("hash a path").into()
}

fn create_link_action(
    author_seed: u8,
    seq: u32,
    lt_idx: u8,
    base: AnyLinkableHash,
    target: AnyLinkableHash,
    tag: LinkTag,
) -> TypedAction<CreateLinkData> {
    TypedAction {
        header: ActionHeader {
            author: agent_pub_key_from_seed(author_seed),
            timestamp: Timestamp::from_micros(0),
            action_seq: seq,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: base,
            target_address: target,
            zome_index: 0.into(),
            link_type: lt_idx.into(),
            tag,
        },
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// Fuzz the create-link dispatch over every link type.
    #[test]
    fn create_link_dispatch_never_panics_and_invalid_has_message(
        lt_idx in 0usize..LINK_TYPES.len(),
        tag_bytes in prop::collection::vec(any::<u8>(), 0..40),
        base_seed in any::<u8>(),
        base_choice in 0usize..BASE_CHOICES,
        target_seed in any::<u8>(),
        target_choice in 0usize..HASH_KINDS,
        author_seed in any::<u8>(),
        seq in any::<u32>(),
    ) {
        set_hdk(universal_short_circuit_mock());

        // Every base a bound type permits, alongside hashes of each kind. A base
        // drawn only from action hashes would be refused by `require_base` on
        // every bound type, so the fuzz would stop before the branches below it.
        let base = fuzzed_base(base_choice, base_seed, author_seed);
        let target = fuzzed_hash(target_choice, target_seed);
        let tag = LinkTag(tag_bytes);
        let action = create_link_action(author_seed, seq, lt_idx as u8, base.clone(), target.clone(), tag.clone());

        assert_validator_invariants(validate_create_link(
            base,
            target,
            tag,
            LINK_TYPES[lt_idx],
            action,
        ));
    }

    /// Fuzz the delete-link dispatch over every link type.
    #[test]
    fn delete_link_dispatch_never_panics_and_invalid_has_message(
        lt_idx in 0usize..LINK_TYPES.len(),
        tag_bytes in prop::collection::vec(any::<u8>(), 0..40),
        base_seed in any::<u8>(),
        target_seed in any::<u8>(),
        author_seed in any::<u8>(),
        seq in any::<u32>(),
    ) {
        set_hdk(universal_short_circuit_mock());

        let base: AnyLinkableHash = action_hash_from_seed(base_seed).into();
        let target: AnyLinkableHash = action_hash_from_seed(target_seed).into();
        let tag = LinkTag(tag_bytes);
        let original = create_link_action(author_seed, seq, lt_idx as u8, base.clone(), target.clone(), tag.clone());
        let delete = TypedAction {
            header: ActionHeader {
                author: agent_pub_key_from_seed(author_seed),
                timestamp: Timestamp::from_micros(0),
                action_seq: seq,
                prev_action: Some(action_hash_from_seed(0)),
            },
            data: DeleteLinkData {
                base_address: base.clone(),
                link_add_address: action_hash_from_seed(base_seed),
            },
        };

        assert_validator_invariants(validate_delete_link(original, LINK_TYPES[lt_idx], delete));
    }
}
