//! Validation tests for `validate_accept`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/accept/mod.rs`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::Accept;
use rave_engine::types::{Ledger, UnitMap};
use transactor_integrity::entries::accept::validate_accept;

fn dummy_accept(counterparty: AgentPubKey, commitment: ActionHash) -> Accept {
    Accept {
        commitment,
        accepted_amount: UnitMap::new(),
        counterparty,
        payload: rave_engine::types::common::Payload::default(),
        ledger: Ledger::empty(),
        fee: UnitMap::new(),
        timestamp: Timestamp::from_micros(1),
        global_definition: action_hash_from_seed(40),
        lane_definitions: Vec::new(),
    }
}

/// An accept of `commitment` that passes every rule before the chain reads.
fn accept_of(committer: AgentPubKey, commitment: &Record) -> Accept {
    let mut accept = dummy_accept(committer, commitment.action_address().clone());
    accept.accepted_amount = UnitMap::from(vec![(0, "100")]);
    accept
}

#[test]
fn regression_must_get_commitment_propagates_host_short_circuit() {
    // `validate_accept` line 1 is `CommitmentWrapper::must_get(...)?`
    // which goes through `must_get_valid_record`. Phase 1 contract:
    // `HostShortCircuit` must propagate as `Err(_)`, never collapse to
    // `Ok(Invalid(_))`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(50);
    let accept = dummy_accept(agent_pub_key_from_seed(51), action_hash_from_seed(60));
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_accept(accept, action));
}

#[test]
fn an_accept_that_does_not_invert_its_commitment_is_refused_bounded() {
    let committer = agent_pub_key_from_seed_32(52);
    let accepter = agent_pub_key_from_seed_32(53);
    let commitment_record = commitment_record_by(committer.clone(), accepter.clone(), None);
    set_hdk(serving_one_service_unit(
        &commitment_record,
        one_service_unit_global_definition(),
    ));
    let mut accept = dummy_accept(committer, commitment_record.action_address().clone());
    accept.accepted_amount = bulky_unit_map();

    assert_invalid_bounded(
        validate_accept(
            accept,
            entry_creation_create(accepter, timestamp_millis(100)),
        ),
        "must match the inverted commitment amount",
    );
}

#[test]
fn an_accept_reads_its_commitment_at_the_committer_before_its_own_chain() {
    let committer = agent_pub_key_from_seed_32(54);
    let accepter = agent_pub_key_from_seed_32(55);
    let commitment = commitment_record_by(committer.clone(), accepter.clone(), None);
    let accept = accept_of(committer.clone(), &commitment);

    assert_reads_its_source_first(
        || serving_one_service_unit(&commitment, one_service_unit_global_definition()),
        || {
            validate_accept(
                accept.clone(),
                entry_creation_create(accepter.clone(), timestamp_millis(100)),
            )
        },
        committer.clone(),
        commitment.action_address().clone(),
        accepter.clone(),
    );
}

/// Refused by its last rule on data in hand.
#[test]
fn an_accept_written_as_an_update_is_refused_without_a_read() {
    let committer = agent_pub_key_from_seed_32(56);
    let accepter = agent_pub_key_from_seed_32(57);
    let commitment = commitment_record_by(committer.clone(), accepter.clone(), None);

    assert_refused_without_a_read(
        serving_one_service_unit(&commitment, one_service_unit_global_definition()),
        || {
            validate_accept(
                accept_of(committer, &commitment),
                entry_creation_update(
                    accepter,
                    timestamp_millis(100),
                    3,
                    commitment.action_address().clone(),
                ),
            )
        },
        "Accept update is not allowed",
    );
}

#[test]
fn an_accept_by_a_stranger_to_its_commitment_is_refused_without_a_read() {
    let committer = agent_pub_key_from_seed_32(60);
    let accepter = agent_pub_key_from_seed_32(61);
    let stranger = agent_pub_key_from_seed_32(62);
    let commitment = commitment_record_by(committer.clone(), accepter, None);

    assert_refused_without_a_read(
        serving_one_service_unit(&commitment, one_service_unit_global_definition()),
        || {
            validate_accept(
                accept_of(committer, &commitment),
                entry_creation_create(stranger, timestamp_millis(100)),
            )
        },
        "Accept must be created by the counterparty",
    );
}

/// Accepting a commitment reverts the proposal it answered, the accepter's own.
#[test]
fn an_accept_reverts_only_a_proposal_on_the_accepters_chain() {
    let accepter = agent_pub_key_from_seed_32(58);
    let committer = agent_pub_key_from_seed_32(59);
    let own = proposal_record_by(accepter.clone(), committer.clone());
    let commitment = commitment_record_by(
        committer.clone(),
        accepter.clone(),
        Some(own.action_address().clone()),
    );
    let mut accept = accept_of(committer, &commitment);
    accept.global_definition = one_service_unit_global_definition();
    accept.ledger = Ledger::new(vec![(0, "100")], vec![], vec![], vec![(0, "100")]);

    assert_credits_back_only_a_walked_debit(
        || serving_priced(&[&own, &commitment]),
        |action| validate_accept(accept.clone(), action),
        accepter.clone(),
        &own,
    );
}
