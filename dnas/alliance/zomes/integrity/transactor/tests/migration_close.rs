//! Validation tests for `validate_migration_close`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/migration/close.rs`.
//!
//! Host-call sites, in validator order:
//! 1. `dna_info()`: the payload-DNA binding.
//! 2. `GlobalDefinition::must_get(...)`: wraps `must_get_valid_record`.
//! 3. `verify_close_on_chain(...)`: walks the chain through
//!    `must_get_agent_activity`, and `must_get_valid_record` for the records
//!    it carries, for the recompute.
//!
//! All must propagate `HostShortCircuit` per Phase 1.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::migration::close::ClosingStateSummary;
use rave_engine::types::entries::migration::open::OpeningStateSummary;
use rave_engine::types::entries::migration::v0_2::{
    AgreementCarryForward, SummaryState, SummaryStatePayload,
};
use rave_engine::types::entries::Reclaim;
use rave_engine::types::{Ledger, MigrationConfig, UnitMap, RAVE};
use transactor_integrity::entries::migration::close::{
    validate_migration_close, verify_close_on_chain,
};
use transactor_integrity::prelude::MAX_CARRY_FORWARD_AGREEMENTS;

fn acf(seed: u8) -> AgreementCarryForward {
    AgreementCarryForward {
        smart_agreement_hash: action_hash_from_seed(seed),
        last_execution_action_hash: action_hash_from_seed(seed.wrapping_add(100)),
        carryover: serde_json::json!({ "n": seed }),
        locked: None,
        credit_limit: None,
    }
}

/// The GD action hash every close fixture references.
fn gd_hash() -> ActionHash {
    action_hash_from_seed(5)
}

/// The successor DNA every close fixture binds to. Distinct from
/// `test_dna_hash()` (the source) and present in the fixture GDs'
/// `upgrade_targets`, so the close validator's approved-target gate passes.
fn close_target() -> DnaHash {
    DnaHash::from_raw_36(vec![7; 36])
}

/// Closing pair with one notary (seed 1), threshold 1: the minimal config for
/// tests whose subject is the recompute.
fn single_notary_config() -> MigrationConfig {
    MigrationConfig {
        closing_notaries: vec![agent_pub_key_from_seed(1)],
        closing_threshold: 1,
        upgrade_targets: vec![close_target()],
        ..Default::default()
    }
}

/// A `ClosingStateSummary` bound to `author`, the mocked DNA, the default
/// fixture chain top (`entry_creation_create`'s `prev_action`), and the
/// fixture GD.
fn close_entry(author: AgentPubKey, state: SummaryState) -> ClosingStateSummary {
    ClosingStateSummary {
        payload: SummaryStatePayload {
            agent_pubkey: author,
            source_dna_hash: test_dna_hash(),
            target_dna_hash: close_target(),
            closing_state: state,
            chain_top: action_hash_from_seed(0),
        },
        global_definition: gd_hash(),
    }
}

/// Mock pack for tests whose subject is the recompute: dna_info + a single-
/// notary GD get the entry past the binding and GD gates.
fn mock_through_gates(mock: &mut MockHdkT) {
    set_test_dna_info(mock);
    expect_must_get_valid_record_returns_global_definition(mock, gd_hash(), single_notary_config());
}

// ---------------------------------------------------------------------------
// valid_
// ---------------------------------------------------------------------------

/// Valid-path exemplar: a fresh/empty chain with an empty carry-forward section
/// recomputes to the same empty set → `Valid`.
#[test]
fn valid_when_carry_forward_matches_empty_chain() {
    let mut mock = MockHdkT::new();
    mock_through_gates(&mut mock);
    expect_must_get_agent_activity_at_genesis(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(152);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_valid(validate_migration_close(
        close_entry(author, empty_summary_state()),
        action,
    ));
}

/// A close carries no signatures and verifies none: notaries attest only once
/// the `CloseChain` follows it.
#[test]
fn valid_without_notary_signatures() {
    let mut mock = MockHdkT::new();
    mock_through_gates(&mut mock);
    expect_must_get_agent_activity_at_genesis(&mut mock);
    mock.expect_verify_signature().never();
    set_hdk(mock);

    let author = agent_pub_key_from_seed(159);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_valid(validate_migration_close(
        close_entry(author, empty_summary_state()),
        action,
    ));
}

/// Full happy path: a populated `summary_tx` whose every referenced action hash
/// (here a `spend_links` entry) really is on the agent's chain, balance/CFU/fees
/// all match, and the carry-forward section recomputes empty → `Valid`. This is
/// the close-side exemplar that drives `validate_summary_tx_refs` all the way
/// through with non-empty input — the empty-summary `valid_when_*` above never
/// enters its inner loop.
#[test]
fn valid_when_summary_tx_refs_all_on_chain() {
    let mut mock = MockHdkT::new();
    let author = agent_pub_key_from_seed(157);
    mock_through_gates(&mut mock);
    // A zero-ledger `Reclaim` is balance/fee-neutral and is not a RAVE, so the
    // recomputed ledger matches the empty close summary and the carry-forward
    // section recomputes empty — only the summary-tx ref check is under test.
    let reclaim = Reclaim {
        rejection: action_hash_from_seed(50),
        payload: rave_engine::types::common::Payload::default(),
        timestamp: Timestamp::from_micros(1),
        ledger: Ledger::new(vec![], vec![], vec![], vec![]),
    };
    let entry = Entry::try_from(reclaim).expect("serialize Reclaim into Entry");
    let on_chain = expect_chain_with_single_app_entry_returning_hash::<Reclaim>(
        &mut mock,
        author.clone(),
        entry,
    );
    set_hdk(mock);

    // Reference the genuine on-chain action hash from the `spend_links` category.
    let mut state = empty_summary_state();
    state.summary_tx.spend_links = vec![on_chain];

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_valid(validate_migration_close(close_entry(author, state), action));
}

// ---------------------------------------------------------------------------
// invalid_
// ---------------------------------------------------------------------------

/// A payload bound to a different agent than the committing author is rejected
/// before any host call beyond the action itself: an attested payload is not
/// bearer-redeemable on the close side either.
#[test]
fn invalid_when_author_not_payload_agent() {
    set_hdk(MockHdkT::new());

    let payload_agent = agent_pub_key_from_seed(160);
    let author = agent_pub_key_from_seed(161);
    assert_ne!(payload_agent, author);
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_invalid_contains(
        validate_migration_close(close_entry(payload_agent, empty_summary_state()), action),
        "does not match the payload's agent",
    );
}

/// A payload naming a different DNA than the one validating it is rejected:
/// a close prepared for one network cannot be committed on another.
#[test]
fn invalid_when_dna_hash_mismatch() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(162);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    let mut entry = close_entry(author, empty_summary_state());
    entry.payload.source_dna_hash = DnaHash::from_raw_36(vec![9; 36]);

    assert_invalid_contains(
        validate_migration_close(entry, action),
        "names a different source DNA",
    );
}

/// The staleness pin: the summary's `prev_action` must equal the prepared
/// `chain_top`. Any chain activity after preparing moves `prev_action` and
/// voids the prepared payload.
#[test]
fn invalid_when_chain_top_stale() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(163);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    let mut entry = close_entry(author, empty_summary_state());
    entry.payload.chain_top = action_hash_from_seed(99);

    assert_invalid_contains(validate_migration_close(entry, action), "Stale close");
}

/// An empty/zero closing pair means the direction is disabled: every close is
/// rejected rather than trivially passing.
#[test]
fn invalid_when_closing_disabled() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        MigrationConfig {
            upgrade_targets: vec![close_target()],
            ..Default::default()
        },
    );
    set_hdk(mock);

    let author = agent_pub_key_from_seed(169);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_migration_close(close_entry(author, empty_summary_state()), action),
        "disabled",
    );
}

/// A close bound to a target absent from the source GD's `upgrade_targets` is
/// rejected — a chain can only close toward a progenitor-approved successor.
#[test]
fn invalid_when_target_not_in_upgrade_targets() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    // GD approves a *different* target than the close binds to.
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        MigrationConfig {
            closing_notaries: vec![agent_pub_key_from_seed(1)],
            closing_threshold: 1,
            upgrade_targets: vec![DnaHash::from_raw_36(vec![8; 36])],
            ..Default::default()
        },
    );
    set_hdk(mock);

    let author = agent_pub_key_from_seed(175);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_migration_close(close_entry(author, empty_summary_state()), action),
        "Close target is not in this DNA's upgrade_targets",
    );
}

/// Empty `upgrade_targets` disables outbound migration entirely — every close is
/// rejected at the approved-target gate (before the threshold check).
#[test]
fn invalid_when_upgrade_targets_empty() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        MigrationConfig {
            closing_notaries: vec![agent_pub_key_from_seed(1)],
            closing_threshold: 1,
            ..Default::default()
        },
    );
    set_hdk(mock);

    let author = agent_pub_key_from_seed(176);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_migration_close(close_entry(author, empty_summary_state()), action),
        "Close target is not in this DNA's upgrade_targets",
    );
}

/// A `spend_links` action hash absent from the agent's chain must fail close
/// validation. Guards the A2 fix: `spend_links` is the 7th `SummaryTx` category
/// and was previously omitted from `validate_summary_tx_refs`, so a forged or
/// foreign spend-link hash silently passed. The other six categories already
/// had this guard; this is the one that regressed.
#[test]
fn invalid_when_summary_tx_spend_link_not_on_chain() {
    let mut mock = MockHdkT::new();
    mock_through_gates(&mut mock);
    expect_must_get_agent_activity_at_genesis(&mut mock);
    set_hdk(mock);

    // Empty chain → no action hashes are reachable, so any spend_links ref is
    // foreign by construction.
    let mut state = empty_summary_state();
    state.summary_tx.spend_links = vec![action_hash_from_seed(99)];

    let author = agent_pub_key_from_seed(158);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_invalid_contains(
        validate_migration_close(close_entry(author, state), action),
        "SummaryTx spend_links contains action hash not found",
    );
}

/// Each summary is pinned to its own chain top, so a second one on a chain not
/// yet closed passes every other check, and leaves no close a notary attests.
/// A chain a migration opened closes again: its opening summary is not one.
#[test]
fn invalid_when_the_chain_already_holds_a_closing_summary() {
    let author = agent_pub_key_from_seed(175);
    let summary = close_entry(author.clone(), empty_summary_state());
    let verdict = |chain: &dyn Fn(&mut MockHdkT)| {
        let mut mock = MockHdkT::new();
        mock_through_gates(&mut mock);
        chain(&mut mock);
        set_hdk(mock);
        let action = entry_creation_create(author.clone(), timestamp_millis(100));
        validate_migration_close(summary.clone(), action)
    };
    let holding = |entry: Entry| {
        let author = author.clone();
        move |mock: &mut MockHdkT| {
            expect_chain_with_single_app_entry::<ClosingStateSummary>(
                mock,
                author.clone(),
                entry.clone(),
            )
        }
    };
    let opened = Entry::try_from(OpeningStateSummary {
        payload: summary.payload.clone(),
        close_action: action_hash_from_seed(176),
        notary_signatures: Vec::new(),
        global_definition: gd_hash(),
    })
    .expect("serialize OpeningStateSummary");
    let opened_by_migration = |mock: &mut MockHdkT| {
        expect_chain_with_single_app_entry::<OpeningStateSummary>(
            mock,
            author.clone(),
            opened.clone(),
        )
    };

    assert_valid(verdict(&expect_must_get_agent_activity_at_genesis));
    assert_valid(verdict(&opened_by_migration));
    let first = Entry::try_from(summary.clone()).expect("serialize ClosingStateSummary");
    assert_invalid_contains(
        verdict(&holding(first)),
        "[MIGERR:MIG_SECOND_CLOSING_SUMMARY] a chain holds one closing summary",
    );
}

fn credit_limit_rave(agreement: ActionHash, amount: &str) -> Entry {
    credit_limit_rave_entry(agreement, gd_hash(), UnitMap::from(vec![(1u32, amount)]))
}

/// The recompute reads `credit_limit`: a section stating exactly what the chain
/// RAVE carried validates. Without this the mismatch test below would pass even
/// if the derivation dropped the field, since a dropped `Some` mismatches too.
#[test]
fn valid_when_carry_forward_states_the_chain_credit_limit() {
    let mut mock = MockHdkT::new();
    let author = agent_pub_key_from_seed(163);
    mock_through_gates(&mut mock);
    let agreement = action_hash_from_seed(61);
    let on_chain = expect_chain_with_single_app_entry_returning_hash::<RAVE>(
        &mut mock,
        author.clone(),
        credit_limit_rave(agreement.clone(), "100"),
    );
    set_hdk(mock);

    let mut state = empty_summary_state();
    state.agreement_carry_forward = vec![AgreementCarryForward {
        smart_agreement_hash: agreement,
        last_execution_action_hash: on_chain,
        carryover: serde_json::Value::Null,
        locked: None,
        credit_limit: Some(UnitMap::from(vec![(1u32, "100")])),
    }];

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_valid(validate_migration_close(close_entry(author, state), action));
}

/// A closer that could overstate its own carried limit would open on the
/// successor able to overdraw by the difference. The recompute is the only thing
/// in the way, so it is asserted directly rather than inferred from the shared
/// derivation.
#[test]
fn invalid_when_carry_forward_inflates_the_credit_limit() {
    let mut mock = MockHdkT::new();
    let author = agent_pub_key_from_seed(164);
    mock_through_gates(&mut mock);
    let agreement = action_hash_from_seed(61);
    let on_chain = expect_chain_with_single_app_entry_returning_hash::<RAVE>(
        &mut mock,
        author.clone(),
        credit_limit_rave(agreement.clone(), "100"),
    );
    set_hdk(mock);

    let mut state = empty_summary_state();
    state.agreement_carry_forward = vec![AgreementCarryForward {
        smart_agreement_hash: agreement,
        last_execution_action_hash: on_chain,
        carryover: serde_json::Value::Null,
        locked: None,
        credit_limit: Some(UnitMap::from(vec![(1u32, "400")])),
    }];

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    let res = validate_migration_close(close_entry(author, state), action);
    assert_invalid_contains(res, "credit-limit");
}

/// The committed section claims carry-forward for an agreement with no backing
/// RAVE on the (empty) chain → recompute mismatch → `Invalid`.
#[test]
fn invalid_when_extra_agreement() {
    let mut mock = MockHdkT::new();
    mock_through_gates(&mut mock);
    expect_must_get_agent_activity_at_genesis(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(153);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    let mut state = empty_summary_state();
    state.agreement_carry_forward = vec![acf(1)];
    let res = validate_migration_close(close_entry(author, state), action);
    assert_invalid_contains(res, "does not match chain");
}

/// Two section entries share a `smart_agreement_hash` → structural check fails
/// (ahead of the recompute) → `Invalid`.
#[test]
fn invalid_when_duplicate_smart_agreement_hash() {
    let mut mock = MockHdkT::new();
    mock_through_gates(&mut mock);
    expect_must_get_agent_activity_at_genesis(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(154);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    let mut state = empty_summary_state();
    state.agreement_carry_forward = vec![acf(1), acf(1)];
    let res = validate_migration_close(close_entry(author, state), action);
    assert_invalid_contains(res, "Duplicate agreement");
}

/// A chain whose recomputed ledger carries non-zero `fees_owed` cannot close to
/// migrate: the close-side enforcement of the fee-drop gate. A hand-crafted
/// `ClosingStateSummary` that bypassed the coordinator's client-side fees check
/// is rejected by every peer, so an agent cannot migrate away from owed fees
/// (`fees_owed` is not carried in `SummaryState`, and the new chain opens fresh).
#[test]
fn invalid_when_fees_owed_nonzero() {
    let mut mock = MockHdkT::new();
    let author = agent_pub_key_from_seed(156);
    mock_through_gates(&mut mock);
    // Latest chain entry carries an embedded ledger owing 5 fuel; balance/CFU
    // still match the (empty) close summary, so the fees check is the branch
    // under test. `Reclaim` is read first by `Ledger::calculate_from` and has no
    // B64 fields, so it round-trips through a synthetic `Entry`.
    let reclaim = Reclaim {
        rejection: action_hash_from_seed(50),
        payload: rave_engine::types::common::Payload::default(),
        timestamp: Timestamp::from_micros(1),
        ledger: Ledger::new(vec![], vec![], vec![(0, "5")], vec![]),
    };
    let entry = Entry::try_from(reclaim).expect("serialize Reclaim into Entry");

    expect_chain_with_single_app_entry::<Reclaim>(&mut mock, author.clone(), entry);
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_invalid_contains(
        validate_migration_close(close_entry(author, empty_summary_state()), action),
        "Fees still owed",
    );
}

/// A section larger than the cap is rejected by the structural bound check.
#[test]
fn invalid_when_carry_forward_exceeds_bound() {
    let mut mock = MockHdkT::new();
    mock_through_gates(&mut mock);
    expect_must_get_agent_activity_at_genesis(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(155);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    let section: Vec<_> = (0..=MAX_CARRY_FORWARD_AGREEMENTS)
        .map(|i| acf(i as u8))
        .collect();
    let mut state = empty_summary_state();
    state.agreement_carry_forward = section;
    let res = validate_migration_close(close_entry(author, state), action);
    assert_invalid_contains(res, "limit is");
}

// ---------------------------------------------------------------------------
// regression_
// ---------------------------------------------------------------------------

#[test]
fn regression_must_get_valid_record_propagates_host_short_circuit() {
    // The GD fetch (`GlobalDefinition::must_get`) is the validator's first
    // `must_get_*` call. `HostShortCircuit` must propagate.
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(170);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_host_short_circuit(validate_migration_close(
        close_entry(author, empty_summary_state()),
        action,
    ));
}

#[test]
fn invalid_after_the_authors_chain_closed() {
    let author = agent_pub_key_from_seed(153);
    let mut mock = MockHdkT::new();
    mock_through_gates(&mut mock);
    expect_walk_after_close(&mut mock, author.clone());
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_refused_after_close(validate_migration_close(
        close_entry(author, empty_summary_state()),
        action,
    ));
}

#[test]
fn regression_the_chain_walk_propagates_host_short_circuit() {
    // `must_get_agent_activity`, the chain walk's read, at the start of the
    // recompute. `HostShortCircuit` must propagate.
    let mut mock = MockHdkT::new();
    mock_through_gates(&mut mock);
    expect_must_get_agent_activity_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(151);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_host_short_circuit(validate_migration_close(
        close_entry(author, empty_summary_state()),
        action,
    ));
}

#[test]
fn regression_chain_record_fetch_propagates_host_short_circuit() {
    // The per-record `must_get_valid_record` inside the recompute's record
    // fetch. The GD expectation is hash-scoped, so the activity's record fetch
    // falls through to the short-circuiting fallback. `HostShortCircuit` must
    // propagate.
    let author = agent_pub_key_from_seed(172);
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        single_notary_config(),
    );
    expect_agent_activity_single_create(&mut mock, author.clone());
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_host_short_circuit(validate_migration_close(
        close_entry(author, empty_summary_state()),
        action,
    ));
}

// ---------------------------------------------------------------------------
// errors_
// ---------------------------------------------------------------------------

#[test]
fn errors_when_update_attempted() {
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(150);
    let entry_type = EntryType::App(AppEntryDef {
        entry_index: 0.into(),
        zome_index: 0.into(),
        visibility: EntryVisibility::Public,
    });
    let action = TypedAction {
        header: ActionHeader {
            author: author.clone(),
            timestamp: Timestamp::from_micros(1),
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
    .into();

    assert_errs_containing(
        validate_migration_close(close_entry(author, empty_summary_state()), action),
        "update is not allowed",
    );
}

// ---------------------------------------------------------------------------
// invalid_ (out-of-window global definition — B104)
// ---------------------------------------------------------------------------

/// A close referencing an expired GD is refused with a terminal
/// `MigrationError`-tagged `Invalid`, not a retryable guest `Err`.
#[test]
fn invalid_when_gd_expired() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    // Action timestamp is 100ms = 100_000µs; the GD expired at 50µs.
    expect_must_get_valid_record_returns_global_definition_with_window(
        &mut mock,
        gd_hash(),
        single_notary_config(),
        0,
        50,
    );
    set_hdk(mock);

    let author = agent_pub_key_from_seed(173);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_migration_close(close_entry(author, empty_summary_state()), action),
        "MIG_GD_OUT_OF_WINDOW",
    );
}

/// A close referencing a GD that is not yet in effect is likewise refused with
/// `Invalid`.
#[test]
fn invalid_when_gd_not_yet_effective() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    // Action timestamp is 100ms = 100_000µs; the GD becomes effective at 200_000µs.
    expect_must_get_valid_record_returns_global_definition_with_window(
        &mut mock,
        gd_hash(),
        single_notary_config(),
        200_000,
        i64::MAX,
    );
    set_hdk(mock);

    let author = agent_pub_key_from_seed(174);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_migration_close(close_entry(author, empty_summary_state()), action),
        "MIG_GD_OUT_OF_WINDOW",
    );
}

#[test]
fn a_close_that_does_not_match_its_chain_is_reported_bounded() {
    let mut carrying = empty_summary_state();
    carrying.closing_carry_forward_units = bulky_carry_forward();
    let mut opening = empty_summary_state();
    opening.opening_balance = bulky_unit_map();
    for (state, refusal_says) in [
        (carrying, "Closing carry forward units mismatch"),
        (opening, "opening balance mismatch"),
    ] {
        let refusal = verify_close_on_chain(&state, &mut no_runs())
            .expect("an empty chain asks the host nothing")
            .expect_err("an empty chain closes on nothing");
        assert!(refusal.contains(refusal_says), "{refusal}");
        assert_bounded(&refusal);
    }
}

/// A unit recovery's answer walk stops early and relies on this refusal.
#[test]
fn invalid_when_the_chain_steps_back_in_time_63_actions_below() {
    let author = agent_pub_key_from_seed(178);
    let mut chain = TestChain::new(author.clone());
    chain.fill(1, timestamp_millis(50));
    chain.fill(64, timestamp_millis(10));
    let mut mock = MockHdkT::new();
    mock_through_gates(&mut mock);
    let action = creation_on(&chain, timestamp_millis(10));
    let mut entry = close_entry(author, empty_summary_state());
    entry.payload.chain_top = chain.top().action_address().clone();
    serve(&mut mock, vec![chain], vec![]);
    set_hdk(mock);

    assert_invalid_contains(
        validate_migration_close(entry, action)
            .or_else(rave_engine::prelude::invalid_or_host_error),
        "runs back in time",
    );
}

#[test]
fn a_close_reads_records_only_for_what_it_carries_however_long_the_chain() {
    let reads = |history: usize| {
        let author = agent_pub_key_from_seed(177);
        let mut chain = TestChain::new(author.clone());
        chain.fill(history, timestamp_millis(1));
        let mut mock = MockHdkT::new();
        mock_through_gates(&mut mock);
        let action = creation_on(&chain, timestamp_millis(100));
        let mut entry = close_entry(author, empty_summary_state());
        entry.payload.chain_top = chain.top().action_address().clone();
        let reads = serve(&mut mock, vec![chain], vec![]);
        set_hdk(mock);
        assert_valid(validate_migration_close(entry, action));
        reads.counts()
    };
    let (short, long) = (reads(10), reads(1_000));
    assert_eq!(short.1, long.1, "records read");
    assert_eq!(
        (short.0, long.0),
        (1, 1),
        "the whole chain in one read, which the host answers in one scan"
    );
}
