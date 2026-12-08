//! Validation tests for `validate_reject`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/reject/mod.rs`.
//!
//! `validate_reject` matches on `RejectHash::{Proposal, Commitment}`. Each
//! arm starts with a `must_get_valid_record` call, so the validator's
//! first-host-call site depends on which variant is supplied — both are
//! exercised below.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::{Reject, RejectHash};
use rave_engine::types::Ledger;
use transactor_integrity::entries::reject::validate_reject;

fn dummy_reject(hash: RejectHash) -> Reject {
    Reject {
        hash,
        payload: rave_engine::types::common::Payload::default(),
        timestamp: Timestamp::from_micros(1),
        ledger: Ledger::empty(),
    }
}

#[test]
fn regression_must_get_proposal_propagates_host_short_circuit() {
    // `RejectHash::Proposal` arm: `ProposalWrapper::must_get(ph)?` is the
    // first host call. `HostShortCircuit` must propagate as `Err(_)`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(60);
    let reject = dummy_reject(RejectHash::Proposal(action_hash_from_seed(70)));
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_reject(reject, action));
}

#[test]
fn regression_must_get_commitment_propagates_host_short_circuit() {
    // `RejectHash::Commitment` arm: `CommitmentWrapper::must_get(...)?` is
    // the first host call. `HostShortCircuit` must propagate as `Err(_)`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(61);
    let reject = dummy_reject(RejectHash::Commitment(action_hash_from_seed(71)));
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_reject(reject, action));
}

fn rejecting(source: RejectHash, rejecter: &AgentPubKey) -> ExternResult<ValidateCallbackResult> {
    rejecting_onto(
        source,
        Ledger::empty(),
        entry_creation_create(rejecter.clone(), timestamp_millis(100)),
    )
}

fn rejecting_onto(
    source: RejectHash,
    ledger: Ledger,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    validate_reject(
        Reject {
            ledger,
            ..dummy_reject(source)
        },
        action,
    )
}

#[test]
fn a_reject_reads_its_proposal_at_the_proposer_before_its_own_chain() {
    let proposer = agent_pub_key_from_seed_32(63);
    let rejecter = agent_pub_key_from_seed_32(62);
    let proposal = proposal_record_by(proposer.clone(), rejecter.clone());

    assert_reads_its_source_first(
        || serving_priced(&[&proposal]),
        || {
            rejecting(
                RejectHash::Proposal(proposal.action_address().clone()),
                &rejecter,
            )
        },
        proposer.clone(),
        proposal.action_address().clone(),
        rejecter.clone(),
    );
}

#[test]
fn a_reject_reads_its_commitment_at_the_committer_before_its_own_chain() {
    let committer = agent_pub_key_from_seed_32(64);
    let rejecter = agent_pub_key_from_seed_32(65);
    let commitment = commitment_record_by(committer.clone(), rejecter.clone(), None);

    assert_reads_its_source_first(
        || serving_priced(&[&commitment]),
        || {
            rejecting(
                RejectHash::Commitment(commitment.action_address().clone()),
                &rejecter,
            )
        },
        committer.clone(),
        commitment.action_address().clone(),
        rejecter.clone(),
    );
}

/// Refused by its last rule on data in hand.
#[test]
fn a_reject_written_as_an_update_is_refused_without_a_read() {
    let rejecter = agent_pub_key_from_seed_32(66);
    let proposal = proposal_record_by(agent_pub_key_from_seed_32(67), rejecter.clone());

    assert_refused_without_a_read(
        serving_priced(&[&proposal]),
        || {
            validate_reject(
                dummy_reject(RejectHash::Proposal(proposal.action_address().clone())),
                entry_creation_update(
                    rejecter,
                    timestamp_millis(100),
                    3,
                    proposal.action_address().clone(),
                ),
            )
        },
        "Reject update is not allowed",
    );
}

/// Rejecting a counter reverts the proposal it countered, the rejecter's own.
#[test]
fn a_reject_of_a_counter_reverts_only_a_proposal_on_the_rejecters_chain() {
    let rejecter = agent_pub_key_from_seed_32(68);
    let counterer = agent_pub_key_from_seed_32(69);
    let own = proposal_record_by(rejecter.clone(), counterer.clone());
    let counter = counter_proposal_record_by(counterer, rejecter.clone(), &own);

    assert_credits_back_only_a_walked_debit(
        || serving_priced(&[&own, &counter]),
        |action| {
            rejecting_onto(
                RejectHash::Proposal(counter.action_address().clone()),
                proposal_reverted(),
                action,
            )
        },
        rejecter.clone(),
        &own,
    );
}

/// Rejecting a commitment reverts the proposal it answered, the rejecter's own.
#[test]
fn a_reject_of_a_commitment_reverts_only_a_proposal_on_the_rejecters_chain() {
    let rejecter = agent_pub_key_from_seed_32(70);
    let committer = agent_pub_key_from_seed_32(71);
    let own = proposal_record_by(rejecter.clone(), committer.clone());
    let commitment = commitment_record_by(
        committer,
        rejecter.clone(),
        Some(own.action_address().clone()),
    );

    assert_credits_back_only_a_walked_debit(
        || serving_priced(&[&own, &commitment]),
        |action| {
            rejecting_onto(
                RejectHash::Commitment(commitment.action_address().clone()),
                proposal_reverted(),
                action,
            )
        },
        rejecter.clone(),
        &own,
    );
}
