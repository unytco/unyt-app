//! Validation tests for `validate_reclaim`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/reclaim/mod.rs`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::{Commitment, Reclaim, Reject, RejectHash};
use rave_engine::types::{ExecutorRules, Ledger, Payload, UnitDefinition, UnitFee, UnitMap};
use std::str::FromStr;
use transactor_integrity::entries::reclaim::validate_reclaim;
use zfuel::fraction::Fraction;
use zfuel::fuel::ZFuel;

fn dummy_reclaim(rejection: ActionHash) -> Reclaim {
    Reclaim {
        rejection,
        payload: rave_engine::types::common::Payload::default(),
        timestamp: Timestamp::from_micros(1),
        ledger: Ledger::empty(),
    }
}

#[test]
fn regression_must_get_rejection_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(70);
    let reclaim = dummy_reclaim(action_hash_from_seed(80));
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_reclaim(reclaim, action));
}

/// `proposer`'s proposal, and `rejecter`'s reject of it.
fn rejected_proposal(proposer: AgentPubKey, rejecter: AgentPubKey) -> (Record, Record) {
    let proposal = proposal_record_by(proposer, rejecter.clone());
    let reject = record_with_app_entry_at::<Reject>(
        rejecter,
        timestamp_millis(20),
        3,
        Entry::try_from(Reject {
            hash: RejectHash::Proposal(proposal.action_address().clone()),
            payload: rave_engine::types::common::Payload::default(),
            timestamp: timestamp_millis(20),
            ledger: Ledger::empty(),
        })
        .expect("serialize the reject"),
    );
    (proposal, reject)
}

fn serving_both(proposal: &Record, reject: &Record) -> MockHdkT {
    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        [proposal, reject]
            .map(|record| (record.action_address().clone(), record.clone()))
            .to_vec(),
    );
    mock
}

#[test]
fn a_reclaim_reads_its_reject_at_the_rejecter_before_its_own_chain() {
    let proposer = agent_pub_key_from_seed_32(71);
    let rejecter = agent_pub_key_from_seed_32(72);
    let (proposal, reject) = rejected_proposal(proposer.clone(), rejecter.clone());

    assert_reads_its_source_first(
        || serving_both(&proposal, &reject),
        || {
            validate_reclaim(
                dummy_reclaim(reject.action_address().clone()),
                entry_creation_create(proposer.clone(), timestamp_millis(100)),
            )
        },
        rejecter.clone(),
        reject.action_address().clone(),
        proposer.clone(),
    );
}

/// Refused by its last rule on data in hand.
#[test]
fn a_reclaim_written_as_an_update_is_refused_without_a_read() {
    let proposer = agent_pub_key_from_seed_32(73);
    let (proposal, reject) = rejected_proposal(proposer.clone(), agent_pub_key_from_seed_32(74));

    assert_refused_without_a_read(
        serving_both(&proposal, &reject),
        || {
            validate_reclaim(
                dummy_reclaim(reject.action_address().clone()),
                entry_creation_update(
                    proposer,
                    timestamp_millis(100),
                    3,
                    reject.action_address().clone(),
                ),
            )
        },
        "Reclaim update is not allowed",
    );
}

#[test]
fn a_reclaim_credits_back_only_a_proposal_on_the_proposers_chain() {
    let proposer = agent_pub_key_from_seed_32(75);
    let (proposal, reject) = rejected_proposal(proposer.clone(), agent_pub_key_from_seed_32(76));

    assert_credits_back_only_a_walked_debit(
        || serving_priced(&[&proposal, &reject]),
        |action| {
            validate_reclaim(
                Reclaim {
                    ledger: proposal_reverted(),
                    ..dummy_reclaim(reject.action_address().clone())
                },
                action,
            )
        },
        proposer.clone(),
        &proposal,
    );
}

fn charging_definition() -> ActionHash {
    ActionHash::from_raw_32(vec![77; 32])
}

/// Serves `records`, and at [`charging_definition`] a definition whose one unit,
/// `"0"`, charges its spender 1%.
fn serving_charged(records: &[&Record]) -> MockHdkT {
    let unit = ActionHash::from_raw_32(vec![78; 32]);
    let mut definition = global_definition_with_service_unit("0", unit.clone());
    definition
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees = vec![UnitFee {
        unit_definition: unit.clone().into(),
        unit_index: 0,
        spender_pay_percent: Fraction::new(1, 100).expect("a percent"),
        fee_cap: None,
        fee_trigger: ZFuel::from_str("1000").expect("a trigger"),
        exempt_agents: vec![],
    }];
    let mut served = vec![
        (charging_definition(), global_definition_record(definition)),
        (unit, unit_definition_record(UnitDefinition::default())),
        (
            fee_collection_agreement_hash(),
            smart_agreement_record(ExecutorRules::AuthorizedExecutor(fee_collector().into())),
        ),
    ];
    served.extend(
        records
            .iter()
            .map(|record| (record.action_address().clone(), (*record).clone())),
    );
    let mut mock = MockHdkT::new();
    expect_records_by_hash(&mut mock, served);
    mock
}

/// `committer`'s commitment of 100 to `rejecter` from a balance of 1000, charged
/// its 1% fee, and `rejecter`'s reject of it.
fn rejected_commitment(committer: AgentPubKey, rejecter: AgentPubKey) -> (Record, Record) {
    let commitment = record_with_app_entry_at::<Commitment>(
        committer,
        timestamp_millis(10),
        2,
        Entry::try_from(Commitment {
            proposal: None,
            committed_amount: UnitMap::from(vec![(0, "-100")]),
            counterparty: rejecter.clone(),
            payload: Payload::None,
            ledger: Ledger::new(vec![(0, "899")], vec![], vec![(0, "1")], vec![]),
            fee: UnitMap::from(vec![(0, "1")]),
            timestamp: timestamp_millis(10),
            global_definition: charging_definition(),
            lane_definitions: Vec::new(),
        })
        .expect("serialize the commitment"),
    );
    let reject = record_with_app_entry_at::<Reject>(
        rejecter,
        timestamp_millis(20),
        3,
        Entry::try_from(Reject {
            hash: RejectHash::Commitment(commitment.action_address().clone()),
            payload: Payload::None,
            timestamp: timestamp_millis(20),
            ledger: Ledger::empty(),
        })
        .expect("serialize the reject"),
    );
    (commitment, reject)
}

#[test]
fn a_reclaim_of_a_rejected_commitment_credits_back_only_a_commitment_on_the_committers_chain() {
    let committer = agent_pub_key_from_seed_32(79);
    let (commitment, reject) =
        rejected_commitment(committer.clone(), agent_pub_key_from_seed_32(80));

    assert_credits_back_only_a_walked_debit(
        || serving_charged(&[&commitment, &reject]),
        |action| {
            validate_reclaim(
                Reclaim {
                    ledger: Ledger::new(vec![(0, "999")], vec![], vec![(0, "1")], vec![]),
                    ..dummy_reclaim(reject.action_address().clone())
                },
                action,
            )
        },
        committer.clone(),
        &commitment,
    );
}
