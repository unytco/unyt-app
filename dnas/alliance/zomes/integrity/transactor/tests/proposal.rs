//! Validation tests for `validate_proposal`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/proposal/mod.rs`.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::Proposal;
use rave_engine::types::{Ledger, UnitMap};
use transactor_integrity::entries::proposal::validate_proposal;

fn dummy_proposal(counterparty: AgentPubKey, previous: Option<ActionHash>) -> Proposal {
    Proposal {
        proposed_amount: UnitMap::new(),
        counterparty,
        payload: rave_engine::types::common::Payload::default(),
        timestamp: Timestamp::from_micros(1),
        previous_proposal_hash: previous,
        ledger: Ledger::empty(),
        fee: UnitMap::new(),
        global_definition: action_hash_from_seed(40),
        lane_definitions: Vec::new(),
    }
}

#[test]
fn invalid_when_counterparty_equals_author() {
    // `validate_proposal` rejects proposals where the counterparty is the
    // same agent as the author — a deterministic check that runs before
    // any `must_get_*` call, so no host setup is required.
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(32);
    let proposal = dummy_proposal(author.clone(), None);
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_invalid_contains(validate_proposal(proposal, action), "counterparty");
}

#[test]
fn invalid_when_proposal_timestamp_after_action_timestamp() {
    // Rule 4: proposal.timestamp > action.timestamp is Invalid. Runs
    // before any host calls.
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(33);
    let mut proposal = dummy_proposal(agent_pub_key_from_seed(34), None);
    proposal.timestamp = Timestamp::from_micros(10_000); // far in the future
    let action = entry_creation_create(author, Timestamp::from_micros(100));

    assert_invalid_contains(validate_proposal(proposal, action), "invalid attached time");
}

#[test]
fn invalid_when_update_attempted() {
    // Updates of Proposal are not allowed; the validator emits
    // `Ok(Invalid(...))` (not `Err`).
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(35);
    let proposal = dummy_proposal(agent_pub_key_from_seed(36), None);
    let entry_type = EntryType::App(AppEntryDef {
        entry_index: 0.into(),
        zome_index: 0.into(),
        visibility: EntryVisibility::Public,
    });
    let action = TypedAction {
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
    .into();

    assert_invalid_contains(validate_proposal(proposal, action), "update is not allowed");
}

#[test]
fn regression_must_get_previous_proposal_propagates_host_short_circuit() {
    // Rule 5: when `previous_proposal_hash` is Some, validator calls
    // `ProposalWrapper::must_get(prev_proposal_hash)?`. Phase 1 contract
    // requires `HostShortCircuit` to propagate as `Err(_)`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(37);
    let proposal = dummy_proposal(agent_pub_key_from_seed(38), Some(action_hash_from_seed(50)));
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_proposal(proposal, action));
}

#[test]
fn invalid_after_the_authors_chain_closed() {
    let author = agent_pub_key_from_seed(39);
    let mut mock = MockHdkT::new();
    expect_walk_after_close(&mut mock, author.clone());
    set_hdk(mock);

    let proposal = dummy_proposal(agent_pub_key_from_seed(40), None);
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_refused_after_close(validate_proposal(proposal, action));
}

#[test]
fn regression_the_chain_walk_propagates_host_short_circuit() {
    // When `previous_proposal_hash` is None, the FIRST host call is
    // `must_get_agent_activity`, the chain walk's read.
    // Phase 1 contract requires `HostShortCircuit` to propagate.
    let mut mock = MockHdkT::new();
    expect_must_get_agent_activity_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(39);
    let proposal = dummy_proposal(agent_pub_key_from_seed(40), None);
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_proposal(proposal, action));
}

#[test]
fn a_counter_reads_the_proposal_it_counters_at_its_proposer_before_its_own_chain() {
    let author = agent_pub_key_from_seed_32(43);
    let proposer = agent_pub_key_from_seed_32(44);
    let countered = proposal_record_by(proposer.clone(), author.clone());
    let counter = dummy_proposal(proposer.clone(), Some(countered.action_address().clone()));

    assert_reads_its_source_first(
        || serving_priced(&[&countered]),
        || {
            validate_proposal(
                counter.clone(),
                entry_creation_create(author.clone(), timestamp_millis(100)),
            )
        },
        proposer.clone(),
        countered.action_address().clone(),
        author.clone(),
    );
}

/// Refused by its last rule on data in hand.
#[test]
fn a_counter_offered_to_someone_but_the_proposer_is_refused_without_a_read() {
    let author = agent_pub_key_from_seed_32(45);
    let countered = proposal_record_by(agent_pub_key_from_seed_32(46), author.clone());

    assert_refused_without_a_read(
        serving_priced(&[&countered]),
        || {
            validate_proposal(
                dummy_proposal(
                    agent_pub_key_from_seed_32(47),
                    Some(countered.action_address().clone()),
                ),
                entry_creation_create(author, timestamp_millis(100)),
            )
        },
        "can only be the author of the previous proposal",
    );
}

/// A counter reverts the proposal its author made before, which the walk holds.
#[test]
fn a_counter_reverts_only_a_proposal_on_its_authors_chain() {
    let author = agent_pub_key_from_seed_32(41);
    let counterparty = agent_pub_key_from_seed_32(42);
    let own = proposal_record_by(author.clone(), counterparty.clone());
    let countered = counter_proposal_record_by(counterparty.clone(), author.clone(), &own);
    let mut counter = dummy_proposal(counterparty, Some(countered.action_address().clone()));
    counter.global_definition = one_service_unit_global_definition();
    counter.ledger = proposal_reverted();

    assert_credits_back_only_a_walked_debit(
        || serving_priced(&[&own, &countered]),
        |action| validate_proposal(counter.clone(), action),
        author.clone(),
        &own,
    );
}
