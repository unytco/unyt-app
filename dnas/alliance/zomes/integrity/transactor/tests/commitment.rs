//! Validation tests for `validate_commitment`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/commitment/mod.rs`.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::Commitment;
use rave_engine::types::{Ledger, UnitMap};
use transactor_integrity::entries::commitment::validate_commitment;

fn dummy_commitment(counterparty: AgentPubKey, proposal: Option<ActionHash>) -> Commitment {
    Commitment {
        proposal,
        committed_amount: UnitMap::new(),
        counterparty,
        payload: rave_engine::types::common::Payload::default(),
        ledger: Ledger::empty(),
        fee: UnitMap::new(),
        timestamp: Timestamp::from_micros(1),
        global_definition: action_hash_from_seed(40),
        lane_definitions: Vec::new(),
    }
}

#[test]
fn invalid_when_timestamp_after_action_timestamp() {
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(40);
    let mut commitment = dummy_commitment(agent_pub_key_from_seed(41), None);
    commitment.timestamp = Timestamp::from_micros(10_000);
    let action = entry_creation_create(author, Timestamp::from_micros(100));

    assert_invalid_contains(
        validate_commitment(commitment, action),
        "invalid attached time",
    );
}

#[test]
fn invalid_when_counterparty_equals_author() {
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(42);
    let commitment = dummy_commitment(author.clone(), None);
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_invalid_contains(validate_commitment(commitment, action), "counterparty");
}

#[test]
fn regression_must_get_proposal_propagates_host_short_circuit() {
    // When `commitment.proposal` is Some, the first host call is
    // `ProposalWrapper::must_get(proposal)?` which goes through
    // `must_get_valid_record`. `HostShortCircuit` must propagate.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(43);
    let commitment = dummy_commitment(agent_pub_key_from_seed(44), Some(action_hash_from_seed(50)));
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_commitment(commitment, action));
}

#[test]
fn invalid_after_the_authors_chain_closed() {
    let author = agent_pub_key_from_seed(45);
    let mut mock = MockHdkT::new();
    expect_walk_after_close(&mut mock, author.clone());
    set_hdk(mock);

    let commitment = dummy_commitment(agent_pub_key_from_seed(46), None);
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_refused_after_close(validate_commitment(commitment, action));
}

#[test]
fn regression_the_chain_walk_propagates_host_short_circuit() {
    // When `commitment.proposal` is None, the first host call is
    // `must_get_agent_activity`, the chain walk's read.
    // `HostShortCircuit` must propagate.
    let mut mock = MockHdkT::new();
    expect_must_get_agent_activity_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(45);
    let commitment = dummy_commitment(agent_pub_key_from_seed(46), None);
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_commitment(commitment, action));
}

#[test]
fn a_commitment_that_does_not_invert_its_proposal_is_refused_bounded() {
    let proposer = agent_pub_key_from_seed_32(54);
    let committer = agent_pub_key_from_seed_32(55);
    let proposal_record = proposal_record_by(proposer.clone(), committer.clone());
    set_hdk(serving_one_service_unit(
        &proposal_record,
        one_service_unit_global_definition(),
    ));
    let mut commitment = dummy_commitment(proposer, Some(proposal_record.action_address().clone()));
    commitment.committed_amount = bulky_unit_map();

    assert_invalid_bounded(
        validate_commitment(
            commitment,
            entry_creation_create(committer, timestamp_millis(100)),
        ),
        "must be the inverse of the proposal amount",
    );
}

/// A commitment to `proposal` that passes every rule before the chain reads.
fn commitment_to(proposer: AgentPubKey, proposal: &Record) -> Commitment {
    let mut commitment = dummy_commitment(proposer, Some(proposal.action_address().clone()));
    commitment.committed_amount = UnitMap::from(vec![(0, "100")]);
    commitment
}

#[test]
fn a_commitment_reads_its_proposal_at_the_proposer_before_its_own_chain() {
    let proposer = agent_pub_key_from_seed_32(56);
    let committer = agent_pub_key_from_seed_32(57);
    let proposal = proposal_record_by(proposer.clone(), committer.clone());
    let commitment = commitment_to(proposer.clone(), &proposal);

    assert_reads_its_source_first(
        || serving_one_service_unit(&proposal, one_service_unit_global_definition()),
        || {
            validate_commitment(
                commitment.clone(),
                entry_creation_create(committer.clone(), timestamp_millis(100)),
            )
        },
        proposer.clone(),
        proposal.action_address().clone(),
        committer.clone(),
    );
}

/// Refused by its last rule on data in hand.
#[test]
fn a_commitment_written_as_an_update_is_refused_without_a_read() {
    let proposer = agent_pub_key_from_seed_32(58);
    let committer = agent_pub_key_from_seed_32(59);
    let proposal = proposal_record_by(proposer.clone(), committer.clone());

    assert_refused_without_a_read(
        serving_one_service_unit(&proposal, one_service_unit_global_definition()),
        || {
            validate_commitment(
                commitment_to(proposer, &proposal),
                entry_creation_update(
                    committer,
                    timestamp_millis(100),
                    3,
                    proposal.action_address().clone(),
                ),
            )
        },
        "Commitment update is not allowed",
    );
}

#[test]
fn a_commitment_by_a_stranger_to_its_proposal_is_refused_without_a_read() {
    let proposer = agent_pub_key_from_seed_32(65);
    let committer = agent_pub_key_from_seed_32(66);
    let stranger = agent_pub_key_from_seed_32(67);
    let proposal = proposal_record_by(proposer.clone(), committer);

    assert_refused_without_a_read(
        serving_one_service_unit(&proposal, one_service_unit_global_definition()),
        || {
            validate_commitment(
                commitment_to(proposer, &proposal),
                entry_creation_create(stranger, timestamp_millis(100)),
            )
        },
        "Commitment must be created by the counterparty",
    );
}

/// A commitment that answers no proposal consumes nothing.
#[test]
fn a_commitment_naming_no_proposal_reads_only_its_own_chain() {
    let committer = agent_pub_key_from_seed_32(61);
    let mut commitment = dummy_commitment(agent_pub_key_from_seed_32(62), None);
    commitment.committed_amount = UnitMap::from(vec![(0, "-100")]);
    commitment.global_definition = one_service_unit_global_definition();
    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        one_service_unit(one_service_unit_global_definition()),
    );

    assert_reads_only_its_own_chain(
        mock,
        || {
            validate_commitment(
                commitment,
                entry_creation_create(committer.clone(), timestamp_millis(100)),
            )
        },
        &committer,
    );
}

/// A commitment to a counter reverts the proposal its author made before.
#[test]
fn a_commitment_to_a_counter_reverts_only_a_proposal_on_its_authors_chain() {
    let committer = agent_pub_key_from_seed_32(63);
    let proposer = agent_pub_key_from_seed_32(64);
    let own = proposal_record_by(committer.clone(), proposer.clone());
    let counter = counter_proposal_record_by(proposer.clone(), committer.clone(), &own);
    let mut commitment = commitment_to(proposer, &counter);
    commitment.global_definition = one_service_unit_global_definition();
    commitment.ledger = proposal_reverted();

    assert_credits_back_only_a_walked_debit(
        || serving_priced(&[&own, &counter]),
        |action| validate_commitment(commitment.clone(), action),
        committer.clone(),
        &own,
    );
}
