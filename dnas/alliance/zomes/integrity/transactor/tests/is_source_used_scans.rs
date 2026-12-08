//! What the walks for an earlier answer refuse, and what they must let through.
//!
//! Sources:
//! - `crates/rave_engine/src/types/entries/tx_source.rs`: `answer_on`,
//!   `reverted_before`, `find_interaction`
//! - `dnas/alliance/zomes/integrity/transactor/src/entries/{reject,receipt,reclaim}/mod.rs`
//!
//! Every source is spent once, on whichever leg spends it. A test asserting a
//! refusal is paired here with the honest transaction that differs from it in
//! one thing only, because a walk that refuses a replay by refusing everything
//! would take the network down instead of the attack.
//!
//! One network for the whole file: a single monetary unit at index `0`, no
//! transaction fee, so every ledger below is plain addition and the entry
//! under test is the only thing that moves it.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::{
    answer_on, reverted_before, Accept, AcceptWrapper, Commitment, PaymentSource, Proposal,
    Receipt, Reclaim, Reject, RejectHash, TxSource,
};
use rave_engine::types::{
    CommitmentWrapper, ExecutorRules, GlobalDefinition, Ledger, MigrationConfig, Payload,
    ProposalWrapper, UnitDefinition, UnitMap,
};
use transactor_integrity::entries::accept::validate_accept;
use transactor_integrity::entries::commitment::validate_commitment;
use transactor_integrity::entries::proposal::validate_proposal;
use transactor_integrity::entries::receipt::validate_receipt;
use transactor_integrity::entries::reclaim::validate_reclaim;
use transactor_integrity::entries::reject::validate_reject;

// -----------------------------------------------------------------------------
// The network every test in this file transacts on
// -----------------------------------------------------------------------------

fn global_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![210; 32])
}

fn unit_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![211; 32])
}

/// The agent that commits, and the only one that may reclaim.
fn committer() -> AgentPubKey {
    agent_pub_key_from_seed_32(212)
}

/// The commitment's counterparty: the agent that accepts, then rejects.
fn accepter() -> AgentPubKey {
    agent_pub_key_from_seed_32(213)
}

fn global_definition() -> GlobalDefinition {
    let mut gd = test_global_definition_with_window(MigrationConfig::default(), 0, i64::MAX);
    gd.lane_def
        .service_units
        .0
        .insert("0".to_string(), unit_definition_hash().into());
    gd
}

/// The records every validator here resolves by hash, whatever chain it reads.
fn network() -> Vec<(ActionHash, Record)> {
    vec![
        (
            global_definition_hash(),
            global_definition_record(global_definition()),
        ),
        (
            unit_definition_hash(),
            unit_definition_record(UnitDefinition::default()),
        ),
        (
            fee_collection_agreement_hash(),
            smart_agreement_record(ExecutorRules::AuthorizedExecutor(fee_collector().into())),
        ),
    ]
}

fn with_network(extra: Vec<(ActionHash, Record)>) -> Vec<(ActionHash, Record)> {
    let mut records = network();
    records.extend(extra);
    records
}

fn ledger_of(balance: &str) -> Ledger {
    Ledger::new(vec![(0, balance)], vec![], vec![], vec![])
}

/// Whether `author`'s chain holding `records` answers `source` at or after
/// `since`.
fn answers(author: AgentPubKey, records: Vec<Record>, source: TxSource, since: Timestamp) -> bool {
    answer_on(&mut TestChain::of(author, records).walk(), &source, since)
        .expect("a walk of a chain in memory")
        .is_some()
}

// -----------------------------------------------------------------------------
// Finding 02: a direct commitment, accepted, then rejected by the accepter
// -----------------------------------------------------------------------------

/// The committer spends 100 directly, with no proposal behind it, so
/// `validate_reject`'s proposal-author branch never runs.
fn commitment() -> Commitment {
    Commitment {
        proposal: None,
        committed_amount: UnitMap::from(vec![(0, "-100")]),
        fee: UnitMap::new(),
        counterparty: accepter(),
        payload: Payload::None,
        ledger: ledger_of("900"),
        timestamp: timestamp_millis(10),
        global_definition: global_definition_hash(),
        lane_definitions: Vec::new(),
    }
}

/// The committer's chain, which ends on the commitment that spent the 100.
fn committers_chain() -> TestChain {
    let mut chain = TestChain::new(committer());
    chain.push_entry::<Commitment>(
        timestamp_millis(10),
        Entry::try_from(commitment()).expect("serialize the commitment"),
    );
    chain
}

fn commitment_record() -> Record {
    committers_chain().top().clone()
}

fn commitment_hash() -> ActionHash {
    commitment_record().action_address().clone()
}

/// A second commitment for the same 100, so a chain can carry a genuine
/// interaction that spends something other than the source under test.
fn other_commitment_record() -> Record {
    record_with_app_entry_at::<Commitment>(
        committer(),
        timestamp_millis(11),
        2,
        Entry::try_from(Commitment {
            timestamp: timestamp_millis(11),
            ..commitment()
        })
        .expect("serialize the other commitment"),
    )
}

fn other_commitment_hash() -> ActionHash {
    other_commitment_record().action_address().clone()
}

/// The accepter takes the 100, leaving it on a balance of 100.
fn accept_of_the_commitment() -> Accept {
    Accept {
        commitment: commitment_hash(),
        accepted_amount: UnitMap::from(vec![(0, "100")]),
        fee: UnitMap::new(),
        counterparty: committer(),
        payload: Payload::None,
        ledger: ledger_of("100"),
        timestamp: timestamp_millis(20),
        global_definition: global_definition_hash(),
        lane_definitions: Vec::new(),
    }
}

fn accept_record() -> Record {
    record_with_app_entry_at::<Accept>(
        accepter(),
        timestamp_millis(20),
        3,
        Entry::try_from(accept_of_the_commitment()).expect("serialize the accept"),
    )
}

/// The same accept aimed at the other commitment: the accepter has spent 100 of
/// somebody's commitment, but not the one under test.
fn accept_of_the_other_commitment_record() -> Record {
    record_with_app_entry_at::<Accept>(
        accepter(),
        timestamp_millis(20),
        3,
        Entry::try_from(Accept {
            commitment: other_commitment_hash(),
            ..accept_of_the_commitment()
        })
        .expect("serialize the other accept"),
    )
}

/// Rejecting a direct commitment moves nothing on the rejecter's own ledger, so
/// it states the balance the accept left behind.
fn reject_of_the_commitment() -> Reject {
    Reject {
        hash: RejectHash::Commitment(commitment_hash()),
        payload: Payload::None,
        timestamp: timestamp_millis(30),
        ledger: ledger_of("100"),
    }
}

fn reject_record_at(ms: i64) -> Record {
    record_with_app_entry_at::<Reject>(
        accepter(),
        timestamp_millis(ms),
        4,
        Entry::try_from(Reject {
            timestamp: timestamp_millis(ms),
            ..reject_of_the_commitment()
        })
        .expect("serialize the reject"),
    )
}

fn reject_record() -> Record {
    reject_record_at(30)
}

fn reject_hash() -> ActionHash {
    reject_record().action_address().clone()
}

/// The accepter's chain holding `chain`, served beside both commitments, and
/// the entry creation at `timestamp` on top of it.
fn on_the_accepters_chain(
    mock: &mut MockHdkT,
    chain: Vec<Record>,
    timestamp: Timestamp,
) -> TypedAction<EntryCreationData> {
    expect_chain_and_records(
        mock,
        accepter(),
        chain,
        with_network(vec![
            (commitment_hash(), commitment_record()),
            (other_commitment_hash(), other_commitment_record()),
        ]),
        timestamp,
    )
}

#[test]
fn reject_of_a_commitment_the_author_already_accepted_is_invalid() {
    // The accepter took the 100. Rejecting the same commitment afterwards is
    // what funds the committer's reclaim, so the pair would end up holding more
    // than they started with.
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(&mut mock, vec![accept_record()], timestamp_millis(30));
    set_hdk(mock);

    assert_invalid_contains(
        validate_reject(reject_of_the_commitment(), action),
        "is already used",
    );
}

#[test]
fn the_reject_walk_and_the_commitment_scan_agree_on_the_accept() {
    // The record is not a Reject, so the walk finds it by what it did to
    // the commitment rather than by the type it deserializes as. The scan a
    // status read makes over the same record is the reading it matches.
    let accept = accept_record();
    assert!(Reject::try_from(&accept).is_err());

    assert!(answers(
        accepter(),
        vec![accept.clone()],
        TxSource::from(&reject_of_the_commitment().hash),
        timestamp_millis(10),
    ));
    assert!(
        CommitmentWrapper::try_from(&commitment_record())
            .expect("the commitment record converts")
            .is_interacted_with(std::slice::from_ref(&accept))
            .is_some(),
        "the commitment's own scan sees the same accept"
    );
}

#[test]
fn reject_of_a_commitment_the_author_already_rejected_is_invalid() {
    // The same walk over a prior Reject refuses too: the accept case is this
    // rule reaching one leg further.
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(&mut mock, vec![reject_record()], timestamp_millis(40));
    set_hdk(mock);

    let mut second = reject_of_the_commitment();
    second.timestamp = timestamp_millis(40);
    assert_invalid_contains(validate_reject(second, action), "is already used");
}

#[test]
fn reject_of_a_commitment_beside_an_accept_of_another_commitment_is_valid() {
    // The honest counterpart of the two refusals above, differing in one thing:
    // the interaction on the chain names a different source.
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(
        &mut mock,
        vec![accept_of_the_other_commitment_record()],
        timestamp_millis(30),
    );
    set_hdk(mock);

    assert_valid(validate_reject(reject_of_the_commitment(), action));
}

#[test]
fn reject_of_a_commitment_the_author_has_not_touched_is_valid() {
    // Nothing on the chain at all: the first thing an agent ever does with a
    // commitment must still be allowed to be a rejection.
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(&mut mock, vec![], timestamp_millis(30));
    set_hdk(mock);

    let mut untouched = reject_of_the_commitment();
    untouched.ledger = Ledger::empty();
    assert_valid(validate_reject(untouched, action));
}

#[test]
fn reject_older_than_the_commitment_it_rejects_is_invalid() {
    // An answer dated below its source is refused before any chain is read, so
    // no later answer has to walk past the source's time to find it.
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(&mut mock, vec![], timestamp_millis(5));
    set_hdk(mock);

    let mut early = reject_of_the_commitment();
    early.ledger = Ledger::empty();
    early.timestamp = timestamp_millis(5);
    assert_invalid_contains(
        validate_reject(early, action),
        "is older than the source it answers",
    );
}

#[test]
fn reject_on_a_chain_whose_time_runs_backwards_is_invalid() {
    let mut mock = MockHdkT::new();
    let mut chain = TestChain::new(accepter());
    chain.push_entry::<Accept>(
        timestamp_millis(40),
        accept_of_the_other_commitment_record()
            .entry()
            .as_option()
            .cloned()
            .expect("the accept's entry"),
    );
    chain.fill(1, timestamp_millis(20));
    let action = creation_on(&chain, timestamp_millis(45));
    serve(
        &mut mock,
        vec![chain],
        with_network(vec![
            (commitment_hash(), commitment_record()),
            (other_commitment_hash(), other_commitment_record()),
        ]),
    );
    set_hdk(mock);

    let mut later = reject_of_the_commitment();
    later.timestamp = timestamp_millis(45);
    assert_invalid_contains(
        validate_reject(later, action).or_else(rave_engine::prelude::invalid_or_host_error),
        "runs back in time",
    );
}

// -----------------------------------------------------------------------------
// The same rule on the proposal leg, where a commitment is what spends the
// source and no Reject exists to find
// -----------------------------------------------------------------------------

fn proposal() -> Proposal {
    Proposal {
        proposed_amount: UnitMap::from(vec![(0, "-100")]),
        counterparty: accepter(),
        payload: Payload::None,
        timestamp: timestamp_millis(10),
        previous_proposal_hash: None,
        ledger: ledger_of("900"),
        fee: UnitMap::new(),
        global_definition: global_definition_hash(),
        lane_definitions: Vec::new(),
    }
}

fn proposal_record_at(ms: i64) -> Record {
    record_with_app_entry_at::<Proposal>(
        committer(),
        timestamp_millis(ms),
        2,
        Entry::try_from(Proposal {
            timestamp: timestamp_millis(ms),
            ..proposal()
        })
        .expect("serialize the proposal"),
    )
}

fn proposal_hash() -> ActionHash {
    proposal_record_at(10).action_address().clone()
}

fn other_proposal_hash() -> ActionHash {
    proposal_record_at(11).action_address().clone()
}

/// The accepter's commitment to a proposal: the leg that spends a proposal
/// without ever writing a Reject.
fn commitment_to(proposal_hash: ActionHash) -> Record {
    record_with_app_entry_at::<Commitment>(
        accepter(),
        timestamp_millis(20),
        3,
        Entry::try_from(Commitment {
            proposal: Some(proposal_hash),
            counterparty: committer(),
            ..commitment()
        })
        .expect("serialize the commitment to the proposal"),
    )
}

fn reject_of_the_proposal() -> Reject {
    Reject {
        hash: RejectHash::Proposal(proposal_hash()),
        ..reject_of_the_commitment()
    }
}

/// The accepter's counter-proposal over a proposal: the leg that spends a
/// proposal by superseding it.
fn counter_proposal_over(previous: ActionHash) -> Record {
    record_with_app_entry_at::<Proposal>(
        accepter(),
        timestamp_millis(20),
        3,
        Entry::try_from(Proposal {
            previous_proposal_hash: Some(previous),
            counterparty: committer(),
            proposed_amount: UnitMap::from(vec![(0, "100")]),
            timestamp: timestamp_millis(20),
            ledger: Ledger::empty(),
            ..proposal()
        })
        .expect("serialize the counter-proposal"),
    )
}

/// A rejection of the proposal, at `ms`.
fn reject_of_at(proposal_hash: ActionHash, ms: i64) -> Record {
    record_with_app_entry_at::<Reject>(
        accepter(),
        timestamp_millis(ms),
        1,
        Entry::try_from(Reject {
            hash: RejectHash::Proposal(proposal_hash),
            ledger: Ledger::empty(),
            timestamp: timestamp_millis(ms),
            ..reject_of_the_commitment()
        })
        .expect("serialize the reject of the proposal"),
    )
}

/// A rejection of the proposal the accepter dates below the proposal itself.
fn early_reject_of(proposal_hash: ActionHash) -> Record {
    reject_of_at(proposal_hash, 5)
}

#[test]
fn the_reject_walk_finds_a_commitment_to_the_proposal() {
    assert!(answers(
        accepter(),
        vec![commitment_to(proposal_hash())],
        TxSource::Proposal(proposal_hash()),
        timestamp_millis(10),
    ));
}

#[test]
fn the_reject_walk_ignores_a_commitment_to_another_proposal() {
    assert!(!answers(
        accepter(),
        vec![commitment_to(other_proposal_hash())],
        TxSource::Proposal(proposal_hash()),
        timestamp_millis(10),
    ));
}

#[test]
fn the_reject_walk_finds_a_counter_proposal_over_the_proposal() {
    // Countering spends the proposal as finally as committing to it does.
    assert!(answers(
        accepter(),
        vec![counter_proposal_over(proposal_hash())],
        TxSource::Proposal(proposal_hash()),
        timestamp_millis(10),
    ));
}

#[test]
fn the_reject_walk_ignores_a_counter_proposal_over_another_proposal() {
    assert!(!answers(
        accepter(),
        vec![counter_proposal_over(other_proposal_hash())],
        TxSource::Proposal(proposal_hash()),
        timestamp_millis(10),
    ));
}

#[test]
fn the_walk_stops_at_the_sources_time() {
    // The answer sits below the time the walk stops at, so it is not read: an
    // answer that low is refused itself, by the floor every answer meets.
    assert!(!answers(
        accepter(),
        vec![commitment_to(proposal_hash())],
        TxSource::Proposal(proposal_hash()),
        timestamp_millis(21),
    ));
}

#[test]
fn the_proposal_scan_finds_a_reject_dated_below_the_proposals_own_date() {
    // `ProposalWrapper::is_interacted_with` is the status read's scan of a
    // counterparty's records, which takes no cutoff at all.
    let proposal =
        ProposalWrapper::try_from(&proposal_record_at(10)).expect("the proposal record converts");
    assert!(proposal
        .is_interacted_with(std::slice::from_ref(&early_reject_of(proposal_hash())))
        .is_some());
}

#[test]
fn the_proposal_scan_ignores_a_reject_of_another_proposal() {
    let proposal =
        ProposalWrapper::try_from(&proposal_record_at(10)).expect("the proposal record converts");
    assert!(proposal
        .is_interacted_with(std::slice::from_ref(
            &early_reject_of(other_proposal_hash())
        ))
        .is_none());
}

// -----------------------------------------------------------------------------
// The proposal leg through the callbacks that ship
// -----------------------------------------------------------------------------

/// The accepter's chain, against a network that resolves both proposals.
fn on_the_accepters_chain_over_proposals(
    mock: &mut MockHdkT,
    chain: Vec<Record>,
    timestamp: Timestamp,
) -> TypedAction<EntryCreationData> {
    expect_chain_and_records(
        mock,
        accepter(),
        chain,
        with_network(vec![
            (proposal_hash(), proposal_record_at(10)),
            (other_proposal_hash(), proposal_record_at(11)),
            (commitment_hash(), commitment_record()),
        ]),
        timestamp,
    )
}

/// What the accepter commits when it takes the proposal: the inverse amount.
/// Committing to receive moves nothing yet, so the ledger it states is the one
/// its chain already held.
fn commitment_to_the_proposal() -> Commitment {
    Commitment {
        proposal: Some(proposal_hash()),
        counterparty: committer(),
        committed_amount: UnitMap::from(vec![(0, "100")]),
        timestamp: timestamp_millis(20),
        ledger: Ledger::empty(),
        ..commitment()
    }
}

#[test]
fn commitment_to_a_proposal_the_author_rejected_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain_over_proposals(
        &mut mock,
        vec![reject_of_at(proposal_hash(), 15)],
        timestamp_millis(21),
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_commitment(commitment_to_the_proposal(), action),
        "is already used elsewhere",
    );
}

#[test]
fn commitment_to_a_proposal_beside_a_reject_of_another_proposal_is_valid() {
    // The honest counterpart on the main transaction path: an agent that has
    // rejected somebody else's proposal must still be able to take this one.
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain_over_proposals(
        &mut mock,
        vec![reject_of_at(other_proposal_hash(), 15)],
        timestamp_millis(21),
    );
    set_hdk(mock);

    assert_valid(validate_commitment(commitment_to_the_proposal(), action));
}

#[test]
fn commitment_older_than_the_proposal_it_takes_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain_over_proposals(&mut mock, vec![], timestamp_millis(5));
    set_hdk(mock);

    let mut early = commitment_to_the_proposal();
    early.timestamp = timestamp_millis(5);
    assert_invalid_contains(
        validate_commitment(early, action),
        "is older than the source it answers",
    );
}

/// The counter-proposal entry the accepter authors over the proposal.
fn counter_proposal() -> Proposal {
    Proposal {
        previous_proposal_hash: Some(proposal_hash()),
        counterparty: committer(),
        proposed_amount: UnitMap::from(vec![(0, "100")]),
        timestamp: timestamp_millis(20),
        ledger: Ledger::empty(),
        ..proposal()
    }
}

#[test]
fn counter_proposal_over_a_proposal_the_author_rejected_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain_over_proposals(
        &mut mock,
        vec![reject_of_at(proposal_hash(), 15)],
        timestamp_millis(21),
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_proposal(counter_proposal(), action),
        "is already used elsewhere",
    );
}

#[test]
fn counter_proposal_older_than_the_proposal_it_counters_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain_over_proposals(&mut mock, vec![], timestamp_millis(5));
    set_hdk(mock);

    let mut early = counter_proposal();
    early.timestamp = timestamp_millis(5);
    assert_invalid_contains(
        validate_proposal(early, action),
        "is older than the source it answers",
    );
}

#[test]
fn reject_of_a_proposal_the_author_already_committed_to_is_invalid() {
    // The proposal arm of `validate_reject`, which the commitment arm above
    // does not exercise: the author committed to the proposal, so rejecting it
    // afterwards would spend it twice.
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain_over_proposals(
        &mut mock,
        vec![commitment_to(proposal_hash())],
        timestamp_millis(30),
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_reject(reject_of_the_proposal(), action),
        "is already used",
    );
}

#[test]
fn reject_of_a_proposal_beside_a_commitment_to_another_proposal_is_valid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain_over_proposals(
        &mut mock,
        vec![commitment_to(other_proposal_hash())],
        timestamp_millis(30),
    );
    set_hdk(mock);

    // Rejecting a proposal moves nothing, so it restates the balance the
    // commitment on the chain left behind.
    let reject = Reject {
        ledger: ledger_of("900"),
        ..reject_of_the_proposal()
    };
    assert_valid(validate_reject(reject, action));
}

// -----------------------------------------------------------------------------
// The reclaim the reject would have funded
// -----------------------------------------------------------------------------

/// The committer's `chain`, served beside both of the accepter's rejections,
/// and the entry creation at `timestamp` on top of it.
fn on_the_committers_chain(
    mock: &mut MockHdkT,
    chain: TestChain,
    timestamp: Timestamp,
) -> TypedAction<EntryCreationData> {
    let creation = creation_on(&chain, timestamp);
    let forked = forked_reject_record();
    serve(
        mock,
        vec![chain],
        with_network(vec![
            (reject_hash(), reject_record()),
            (forked.action_address().clone(), forked),
        ]),
    );
    creation
}

fn reclaim(timestamp: Timestamp, balance: &str) -> Reclaim {
    Reclaim {
        rejection: reject_hash(),
        payload: Payload::None,
        timestamp,
        ledger: ledger_of(balance),
    }
}

#[test]
fn reclaim_of_a_reject_puts_the_committed_amount_back() {
    // Restoring the 100 is what a rejected commitment is for. What stops the
    // pair ending on 1100 is that the rejection this reclaim names cannot be
    // authored by an agent that already accepted, which `validate_reclaim`
    // never has to know.
    let mut mock = MockHdkT::new();
    let action = on_the_committers_chain(&mut mock, committers_chain(), timestamp_millis(50));
    set_hdk(mock);

    assert_valid(validate_reclaim(
        reclaim(timestamp_millis(50), "1000"),
        action,
    ));
}

#[test]
fn a_reclaim_that_leaves_the_balance_spent_is_refused() {
    // Pins what the previous test proves: 1000 is the balance the validator
    // computes, not one of several a reclaim could state.
    let mut mock = MockHdkT::new();
    let action = on_the_committers_chain(&mut mock, committers_chain(), timestamp_millis(50));
    set_hdk(mock);

    assert_invalid_contains(
        validate_reclaim(reclaim(timestamp_millis(50), "900"), action),
        "does not match the ledger",
    );
}

#[test]
fn reclaim_older_than_the_reject_it_reclaims_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_committers_chain(&mut mock, committers_chain(), timestamp_millis(25));
    set_hdk(mock);

    assert_invalid_contains(
        validate_reclaim(reclaim(timestamp_millis(25), "1000"), action),
        "is older than the source it answers",
    );
}

/// The accepter's second Reject of the same commitment, written on a fork of
/// its chain. Each branch holds one Reject, so each is valid where it stands.
fn forked_reject_record() -> Record {
    reject_record_at(31)
}

/// The committer's chain once it reclaimed the commitment through the first
/// Reject.
fn committers_chain_reclaimed() -> TestChain {
    let mut chain = committers_chain();
    chain.push_entry::<Reclaim>(
        timestamp_millis(50),
        Entry::try_from(reclaim(timestamp_millis(50), "1000")).expect("serialize the reclaim"),
    );
    chain
}

#[test]
fn a_second_reclaim_of_one_commitment_through_a_forked_reject_is_invalid() {
    // The committer reclaimed the 100 once, through the first Reject. The
    // second Reject names the same commitment, so reclaiming it refunds the
    // same debit again.
    let mut mock = MockHdkT::new();
    let action = on_the_committers_chain(
        &mut mock,
        committers_chain_reclaimed(),
        timestamp_millis(60),
    );
    set_hdk(mock);

    let second = Reclaim {
        rejection: forked_reject_record().action_address().clone(),
        ..reclaim(timestamp_millis(60), "1100")
    };
    assert_invalid_contains(validate_reclaim(second, action), "already reverted");
}

#[test]
fn a_reclaim_through_the_forked_reject_alone_is_valid() {
    // The counterpart: either Reject funds one reclaim.
    let mut mock = MockHdkT::new();
    let action = on_the_committers_chain(&mut mock, committers_chain(), timestamp_millis(60));
    set_hdk(mock);

    let only = Reclaim {
        rejection: forked_reject_record().action_address().clone(),
        ..reclaim(timestamp_millis(60), "1000")
    };
    assert_valid(validate_reclaim(only, action));
}

// -----------------------------------------------------------------------------
// The accept leg
// -----------------------------------------------------------------------------

#[test]
fn accept_of_a_commitment_the_author_rejected_is_invalid() {
    let mut mock = MockHdkT::new();
    let action =
        on_the_accepters_chain(&mut mock, vec![reject_record_at(15)], timestamp_millis(21));
    set_hdk(mock);

    assert_invalid_contains(
        validate_accept(accept_of_the_commitment(), action),
        "is already used",
    );
}

#[test]
fn accept_of_a_commitment_the_author_has_not_touched_is_valid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(&mut mock, vec![], timestamp_millis(21));
    set_hdk(mock);

    assert_valid(validate_accept(accept_of_the_commitment(), action));
}

#[test]
fn accept_of_a_commitment_beside_a_reject_of_another_commitment_is_valid() {
    // The discriminating counterpart to the refusal above: the chain holds a
    // Reject dated just as low, naming a different commitment.
    let reject_of_the_other = record_with_app_entry_at::<Reject>(
        accepter(),
        timestamp_millis(15),
        1,
        Entry::try_from(Reject {
            hash: RejectHash::Commitment(other_commitment_hash()),
            ledger: Ledger::empty(),
            ..reject_of_the_commitment()
        })
        .expect("serialize the reject of the other commitment"),
    );

    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(&mut mock, vec![reject_of_the_other], timestamp_millis(21));
    set_hdk(mock);

    assert_valid(validate_accept(accept_of_the_commitment(), action));
}

#[test]
fn a_chain_of_records_that_name_no_source_is_no_interaction() {
    // Records of every other entry type must read as no interaction, or the
    // walk refuses everything.
    let unrelated = vec![
        global_definition_record(global_definition()),
        unit_definition_record(UnitDefinition::default()),
        smart_agreement_record(ExecutorRules::AuthorizedExecutor(fee_collector().into())),
    ];
    assert!(!answers(
        accepter(),
        unrelated,
        TxSource::Commitment(commitment_hash()),
        Timestamp::from_micros(0),
    ));
}

// -----------------------------------------------------------------------------
// Finding 03: the receipt dedup cutoff was the receipt's own timestamp
// -----------------------------------------------------------------------------

/// The accepter spends 100 to the committer, who is the one that receipts it.
fn accept_paying_the_receipter() -> Accept {
    Accept {
        commitment: commitment_hash(),
        accepted_amount: UnitMap::from(vec![(0, "-100")]),
        fee: UnitMap::new(),
        counterparty: committer(),
        payload: Payload::None,
        ledger: ledger_of("0"),
        timestamp: timestamp_millis(20),
        global_definition: global_definition_hash(),
        lane_definitions: Vec::new(),
    }
}

fn paying_accept_record() -> Record {
    record_with_app_entry_at::<Accept>(
        accepter(),
        timestamp_millis(20),
        3,
        Entry::try_from(accept_paying_the_receipter()).expect("serialize the paying accept"),
    )
}

fn paying_accept_hash() -> ActionHash {
    paying_accept_record().action_address().clone()
}

/// A second payment of the same shape, so the receipter's chain can hold a
/// filing that credits something other than the accept under test.
fn other_paying_accept_record() -> Record {
    record_with_app_entry_at::<Accept>(
        accepter(),
        timestamp_millis(21),
        3,
        Entry::try_from(Accept {
            commitment: other_commitment_hash(),
            ..accept_paying_the_receipter()
        })
        .expect("serialize the other paying accept"),
    )
}

fn other_paying_accept_hash() -> ActionHash {
    other_paying_accept_record().action_address().clone()
}

fn receipt_of(source: ActionHash, timestamp: Timestamp, balance: &str) -> Receipt {
    Receipt {
        source: PaymentSource::Accept(source.into()),
        receipt_amount: UnitMap::from(vec![(0, "100")]),
        counterparty: vec![accepter()],
        payload: Payload::None,
        ledger: ledger_of(balance),
        timestamp,
    }
}

fn receipt(timestamp: Timestamp, balance: &str) -> Receipt {
    receipt_of(paying_accept_hash(), timestamp, balance)
}

/// The first filing: credited 100, leaving the receipter on 100.
fn first_receipt_record() -> Record {
    record_with_app_entry_at::<Receipt>(
        committer(),
        timestamp_millis(30),
        4,
        Entry::try_from(receipt(timestamp_millis(30), "100")).expect("serialize the receipt"),
    )
}

/// The same first filing against the other payment.
fn receipt_of_the_other_accept_record() -> Record {
    record_with_app_entry_at::<Receipt>(
        committer(),
        timestamp_millis(30),
        4,
        Entry::try_from(receipt_of(
            other_paying_accept_hash(),
            timestamp_millis(30),
            "100",
        ))
        .expect("serialize the other receipt"),
    )
}

fn on_the_receipters_chain(
    mock: &mut MockHdkT,
    chain: Vec<Record>,
    timestamp: Timestamp,
) -> TypedAction<EntryCreationData> {
    expect_chain_and_records(
        mock,
        committer(),
        chain,
        with_network(vec![
            (paying_accept_hash(), paying_accept_record()),
            (other_paying_accept_hash(), other_paying_accept_record()),
            (commitment_hash(), commitment_record()),
            (other_commitment_hash(), other_commitment_record()),
        ]),
        timestamp,
    )
}

#[test]
fn second_receipt_of_one_accept_is_invalid_when_it_dates_itself_at_the_action() {
    // The walk takes no cutoff from this field, so dating the entry at the
    // action does not lift the walk over the first filing.
    let mut mock = MockHdkT::new();
    let action = on_the_receipters_chain(
        &mut mock,
        vec![first_receipt_record()],
        timestamp_millis(40),
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_receipt(receipt(timestamp_millis(40), "200"), action),
        "is already used",
    );
}

#[test]
fn second_receipt_of_one_accept_is_invalid_when_it_dates_itself_below_the_first() {
    // The same second filing, differing only in the timestamp it states. Both
    // verdicts being the refusal is the point: the entry's timestamp does not
    // decide.
    let mut mock = MockHdkT::new();
    let action = on_the_receipters_chain(
        &mut mock,
        vec![first_receipt_record()],
        timestamp_millis(40),
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_receipt(receipt(timestamp_millis(30), "200"), action),
        "is already used",
    );
}

#[test]
fn first_receipt_of_an_accept_beside_a_receipt_of_another_accept_is_valid() {
    // The honest counterpart: an agent collecting a second payment has a prior
    // receipt on its chain, and that must not read as this accept being spent.
    let mut mock = MockHdkT::new();
    let action = on_the_receipters_chain(
        &mut mock,
        vec![receipt_of_the_other_accept_record()],
        timestamp_millis(40),
    );
    set_hdk(mock);

    assert_valid(validate_receipt(
        receipt(timestamp_millis(40), "200"),
        action,
    ));
}

#[test]
fn receipt_older_than_the_accept_it_collects_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_receipters_chain(&mut mock, vec![], timestamp_millis(15));
    set_hdk(mock);

    assert_invalid_contains(
        validate_receipt(receipt(timestamp_millis(15), "100"), action),
        "is older than the source it answers",
    );
}

/// A receipt filed before the accept it collects was dated.
fn early_receipt_record() -> Record {
    record_with_app_entry_at::<Receipt>(
        committer(),
        timestamp_millis(5),
        1,
        Entry::try_from(receipt(timestamp_millis(5), "100")).expect("serialize the early receipt"),
    )
}

#[test]
fn the_accept_scan_finds_its_receipt_however_the_accept_is_dated() {
    // `AcceptWrapper::is_interacted_with` is the status read's scan, which
    // takes no cutoff at all.
    let accept =
        AcceptWrapper::try_from(&paying_accept_record()).expect("the accept record converts");
    assert!(accept
        .is_interacted_with(std::slice::from_ref(&early_receipt_record()))
        .is_some());
}

#[test]
fn the_accept_scan_ignores_a_receipt_of_another_accept() {
    let accept =
        AcceptWrapper::try_from(&paying_accept_record()).expect("the accept record converts");
    assert!(accept
        .is_interacted_with(std::slice::from_ref(&receipt_of_the_other_accept_record()))
        .is_none());
}

// -----------------------------------------------------------------------------
// The same rule on the RAVE leg, where a receipt mints with no accept behind it
// -----------------------------------------------------------------------------

fn execution_instance_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![214; 32])
}

fn other_execution_instance_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![215; 32])
}

fn receipt_of_instance(instance: ActionHash, timestamp: Timestamp, balance: &str) -> Record {
    record_with_app_entry_at::<Receipt>(
        committer(),
        timestamp,
        4,
        Entry::try_from(Receipt {
            source: PaymentSource::ExecutionInstance(instance.into()),
            ..receipt(timestamp, balance)
        })
        .expect("serialize the execution-instance receipt"),
    )
}

fn the_instance() -> TxSource {
    TxSource::from(&PaymentSource::ExecutionInstance(
        execution_instance_hash().into(),
    ))
}

#[test]
fn the_receipt_walk_finds_an_earlier_receipt_of_the_same_execution_instance() {
    let first = receipt_of_instance(execution_instance_hash(), timestamp_millis(30), "100");
    assert!(answers(
        committer(),
        vec![first],
        the_instance(),
        timestamp_millis(10)
    ));
}

#[test]
fn the_receipt_walk_ignores_a_receipt_of_another_execution_instance() {
    let other = receipt_of_instance(other_execution_instance_hash(), timestamp_millis(30), "100");
    assert!(!answers(
        committer(),
        vec![other],
        the_instance(),
        timestamp_millis(10)
    ));
}

/// A `PaymentSource` names what was paid as well as its hash, so a receipt of an
/// accept spends no execution instance, whatever hash it carries.
#[test]
fn the_receipt_walk_ignores_a_receipt_of_the_accept_whose_hash_matches() {
    let of_the_accept = record_with_app_entry_at::<Receipt>(
        committer(),
        timestamp_millis(30),
        4,
        Entry::try_from(receipt_of(
            execution_instance_hash(),
            timestamp_millis(30),
            "100",
        ))
        .expect("serialize the receipt of the accept"),
    );

    assert!(!answers(
        committer(),
        vec![of_the_accept],
        the_instance(),
        timestamp_millis(10)
    ));
}

// -----------------------------------------------------------------------------
// The reclaim walk
// -----------------------------------------------------------------------------

fn existing_reclaim_record() -> Record {
    record_with_app_entry_at::<Reclaim>(
        committer(),
        timestamp_millis(50),
        5,
        Entry::try_from(reclaim(timestamp_millis(50), "1000"))
            .expect("serialize the existing reclaim"),
    )
}

fn the_rejection() -> TxSource {
    TxSource::Reject(reject_hash())
}

#[test]
fn the_reclaim_walk_finds_an_existing_reclaim_of_the_rejection() {
    assert!(answers(
        committer(),
        vec![existing_reclaim_record()],
        the_rejection(),
        timestamp_millis(30)
    ));
}

/// The accepter's rejection of the other commitment: a second rejection that
/// could genuinely stand beside the first on a valid pair of chains.
fn other_reject_record() -> Record {
    record_with_app_entry_at::<Reject>(
        accepter(),
        timestamp_millis(31),
        4,
        Entry::try_from(Reject {
            hash: RejectHash::Commitment(other_commitment_hash()),
            ..reject_of_the_commitment()
        })
        .expect("serialize the other reject"),
    )
}

/// The kind half of the same rule: a reject carrying the rejection's own hash
/// rejects a commitment, so it reclaims nothing and the honest reclaim stands.
#[test]
fn the_reclaim_walk_ignores_a_reject_naming_the_rejections_hash() {
    let naming_the_rejection = record_with_app_entry_at::<Reject>(
        accepter(),
        timestamp_millis(31),
        4,
        Entry::try_from(Reject {
            hash: RejectHash::Commitment(reject_hash()),
            ..reject_of_the_commitment()
        })
        .expect("serialize the reject naming the rejection"),
    );

    assert!(!answers(
        committer(),
        vec![naming_the_rejection],
        the_rejection(),
        timestamp_millis(30)
    ));
}

#[test]
fn the_reclaim_walk_ignores_a_reclaim_of_another_rejection() {
    // The honest counterpart: an agent that has reclaimed before must still be
    // able to reclaim a different rejection.
    let existing = record_with_app_entry_at::<Reclaim>(
        committer(),
        timestamp_millis(50),
        5,
        Entry::try_from(Reclaim {
            rejection: other_reject_record().action_address().clone(),
            ..reclaim(timestamp_millis(50), "1000")
        })
        .expect("serialize the unrelated reclaim"),
    );

    assert!(!answers(
        committer(),
        vec![existing],
        the_rejection(),
        timestamp_millis(30)
    ));
}

// -----------------------------------------------------------------------------
// Each leg's honest case above, on a chain holding its author's `CloseChain`
// -----------------------------------------------------------------------------

#[test]
fn reject_after_the_authors_chain_closed_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(
        &mut mock,
        vec![close_chain_record(accepter(), 2)],
        timestamp_millis(30),
    );
    set_hdk(mock);

    let mut untouched = reject_of_the_commitment();
    untouched.ledger = Ledger::empty();
    assert_refused_after_close(validate_reject(untouched, action));
}

#[test]
fn commitment_after_the_authors_chain_closed_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain_over_proposals(
        &mut mock,
        vec![close_chain_record(accepter(), 2)],
        timestamp_millis(21),
    );
    set_hdk(mock);

    assert_refused_after_close(validate_commitment(commitment_to_the_proposal(), action));
}

#[test]
fn reclaim_after_the_authors_chain_closed_is_invalid() {
    let mut chain = committers_chain();
    chain.push(
        timestamp_millis(40),
        ActionData::CloseChain(CloseChainData { new_target: None }),
        RecordEntry::NA,
    );
    let mut mock = MockHdkT::new();
    let action = on_the_committers_chain(&mut mock, chain, timestamp_millis(50));
    set_hdk(mock);

    assert_refused_after_close(validate_reclaim(
        reclaim(timestamp_millis(50), "1000"),
        action,
    ));
}

#[test]
fn accept_after_the_authors_chain_closed_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(
        &mut mock,
        vec![close_chain_record(accepter(), 2)],
        timestamp_millis(21),
    );
    set_hdk(mock);

    assert_refused_after_close(validate_accept(accept_of_the_commitment(), action));
}

#[test]
fn receipt_after_the_authors_chain_closed_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_receipters_chain(
        &mut mock,
        vec![
            receipt_of_the_other_accept_record(),
            close_chain_record(committer(), 2),
        ],
        timestamp_millis(40),
    );
    set_hdk(mock);

    assert_refused_after_close(validate_receipt(
        receipt(timestamp_millis(40), "200"),
        action,
    ));
}

// -----------------------------------------------------------------------------
// What each validation reads, after a short history and a long one
// -----------------------------------------------------------------------------

fn entry_of(record: Record) -> Entry {
    record
        .entry()
        .as_option()
        .cloned()
        .expect("the record carries an entry")
}

fn the_accepters_network() -> Vec<(ActionHash, Record)> {
    with_network(vec![
        (commitment_hash(), commitment_record()),
        (other_commitment_hash(), other_commitment_record()),
        (proposal_hash(), proposal_record_at(10)),
        (other_proposal_hash(), proposal_record_at(11)),
    ])
}

#[test]
fn a_reject_reads_as_much_however_long_its_authors_history() {
    assert_reads_do_not_grow_with_history(accepter(), |mut chain, _| {
        chain.push_entry::<Accept>(
            timestamp_millis(20),
            entry_of(accept_of_the_other_commitment_record()),
        );
        let action = creation_on(&chain, timestamp_millis(30));
        (
            vec![chain],
            the_accepters_network(),
            Box::new(move || validate_reject(reject_of_the_commitment(), action)),
        )
    });
}

#[test]
fn an_accept_reads_as_much_however_long_its_authors_history() {
    assert_reads_do_not_grow_with_history(accepter(), |mut chain, _| {
        chain.push_entry::<Reject>(
            timestamp_millis(15),
            Entry::try_from(Reject {
                hash: RejectHash::Commitment(other_commitment_hash()),
                ledger: Ledger::empty(),
                timestamp: timestamp_millis(15),
                ..reject_of_the_commitment()
            })
            .expect("serialize the reject of the other commitment"),
        );
        let action = creation_on(&chain, timestamp_millis(21));
        (
            vec![chain],
            the_accepters_network(),
            Box::new(move || validate_accept(accept_of_the_commitment(), action)),
        )
    });
}

#[test]
fn a_commitment_to_a_proposal_reads_as_much_however_long_its_authors_history() {
    assert_reads_do_not_grow_with_history(accepter(), |mut chain, _| {
        chain.push_entry::<Reject>(
            timestamp_millis(15),
            entry_of(reject_of_at(other_proposal_hash(), 15)),
        );
        let action = creation_on(&chain, timestamp_millis(21));
        (
            vec![chain],
            the_accepters_network(),
            Box::new(move || validate_commitment(commitment_to_the_proposal(), action)),
        )
    });
}

#[test]
fn a_counter_proposal_reads_as_much_however_long_its_authors_history() {
    assert_reads_do_not_grow_with_history(accepter(), |mut chain, _| {
        chain.push_entry::<Reject>(
            timestamp_millis(15),
            entry_of(reject_of_at(other_proposal_hash(), 15)),
        );
        let action = creation_on(&chain, timestamp_millis(21));
        (
            vec![chain],
            the_accepters_network(),
            Box::new(move || validate_proposal(counter_proposal(), action)),
        )
    });
}

#[test]
fn a_receipt_reads_as_much_however_long_its_authors_history() {
    assert_reads_do_not_grow_with_history(committer(), |mut chain, _| {
        chain.push_entry::<Receipt>(
            timestamp_millis(30),
            entry_of(receipt_of_the_other_accept_record()),
        );
        let action = creation_on(&chain, timestamp_millis(40));
        (
            vec![chain],
            with_network(vec![
                (paying_accept_hash(), paying_accept_record()),
                (other_paying_accept_hash(), other_paying_accept_record()),
                (commitment_hash(), commitment_record()),
                (other_commitment_hash(), other_commitment_record()),
            ]),
            Box::new(move || validate_receipt(receipt(timestamp_millis(40), "200"), action)),
        )
    });
}

#[test]
fn a_reclaim_reads_as_much_however_long_its_authors_history() {
    // The reclaim walks to its own commitment, which sits after the history,
    // to find whether anything since gave it back.
    assert_reads_do_not_grow_with_history(committer(), |mut chain, _| {
        let commitment = chain.push_entry::<Commitment>(
            timestamp_millis(10),
            Entry::try_from(commitment()).expect("serialize the commitment"),
        );
        let reject = record_with_app_entry_at::<Reject>(
            accepter(),
            timestamp_millis(30),
            4,
            Entry::try_from(Reject {
                hash: RejectHash::Commitment(commitment.action_address().clone()),
                ..reject_of_the_commitment()
            })
            .expect("serialize the reject"),
        );
        let reclaiming = Reclaim {
            rejection: reject.action_address().clone(),
            ..reclaim(timestamp_millis(50), "1000")
        };
        let action = creation_on(&chain, timestamp_millis(50));
        (
            vec![chain],
            with_network(vec![(reject.action_address().clone(), reject)]),
            Box::new(move || validate_reclaim(reclaiming, action)),
        )
    });
}

#[test]
fn a_reclaim_reads_no_record_of_the_proposals_since_its_commitment() {
    // Only a reclaim gives a commitment back, so the walk down to it fetches
    // no other record, however many of its author's proposals sit between.
    let records_read = |proposals: usize| {
        let mut chain = committers_chain();
        for at in 0..proposals {
            chain.push_entry::<Proposal>(
                timestamp_millis(40 + at as i64),
                entry_of(proposal_record_at(40 + at as i64)),
            );
        }
        let mut mock = MockHdkT::new();
        let action = creation_on(&chain, timestamp_millis(100));
        let reads = serve(
            &mut mock,
            vec![chain],
            with_network(vec![(reject_hash(), reject_record())]),
        );
        set_hdk(mock);
        assert_valid(validate_reclaim(
            reclaim(timestamp_millis(100), "1000"),
            action,
        ));
        reads.counts().1
    };
    assert_eq!(records_read(3), records_read(30));
}

// -----------------------------------------------------------------------------
// An answer at its source's own time
// -----------------------------------------------------------------------------

#[test]
fn accept_older_than_the_commitment_it_takes_is_invalid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(&mut mock, vec![], timestamp_millis(9));
    set_hdk(mock);

    let early = Accept {
        timestamp: timestamp_millis(8),
        ..accept_of_the_commitment()
    };
    assert_invalid_contains(
        validate_accept(early, action),
        "while timestamp of the commitment",
    );
}

#[test]
fn an_answer_at_its_sources_own_time_is_valid() {
    let mut mock = MockHdkT::new();
    let action = on_the_accepters_chain(&mut mock, vec![], timestamp_millis(10));
    set_hdk(mock);

    let at_once = Accept {
        timestamp: timestamp_millis(9),
        ..accept_of_the_commitment()
    };
    assert_valid(validate_accept(at_once, action));
}

#[test]
fn an_answer_at_its_sources_own_time_is_found_by_the_next() {
    // The floor admits an answer at exactly its source's time, so the walk
    // for a later answer reads down to that time inclusive.
    let mut mock = MockHdkT::new();
    let action =
        on_the_accepters_chain(&mut mock, vec![reject_record_at(10)], timestamp_millis(21));
    set_hdk(mock);

    assert_invalid_contains(
        validate_accept(accept_of_the_commitment(), action),
        "is already used",
    );
}

// -----------------------------------------------------------------------------
// A proposal given back through two commitments to it
// -----------------------------------------------------------------------------

/// The accepter's commitment, at `ms`, to `proposal` on the committer's chain.
fn commitment_to_at(proposal: &Record, ms: i64) -> Record {
    record_with_app_entry_at::<Commitment>(
        accepter(),
        timestamp_millis(ms),
        3,
        Entry::try_from(Commitment {
            proposal: Some(proposal.action_address().clone()),
            counterparty: committer(),
            timestamp: timestamp_millis(ms),
            ..commitment()
        })
        .expect("serialize the commitment"),
    )
}

/// The committer's accept, at `ms`, of `commitment`.
fn accept_by_the_proposer(commitment: &Record, ms: i64) -> Accept {
    Accept {
        commitment: commitment.action_address().clone(),
        counterparty: accepter(),
        timestamp: timestamp_millis(ms),
        ..accept_of_the_commitment()
    }
}

/// The committer's chain holding its proposals at 10 and 11, then an accept at
/// 30 of a commitment at 20 to the proposal at `accepted`, with the host
/// serving that commitment and one at 21 to the proposal at 10.
fn proposers_chain(accepted: usize, mock: &mut MockHdkT) -> (TestChain, Record, Record) {
    let mut chain = TestChain::new(committer());
    let proposals = [10, 11].map(|ms| {
        chain.push_entry::<Proposal>(timestamp_millis(ms), entry_of(proposal_record_at(ms)))
    });
    let first = commitment_to_at(&proposals[accepted], 20);
    let second = commitment_to_at(&proposals[0], 21);
    chain.push_entry::<Accept>(
        timestamp_millis(30),
        Entry::try_from(accept_by_the_proposer(&first, 29)).expect("serialize the accept"),
    );
    serve(
        mock,
        vec![chain.clone()],
        with_network(vec![
            (first.action_address().clone(), first.clone()),
            (second.action_address().clone(), second.clone()),
        ]),
    );
    (chain, proposals[0].clone(), second)
}

#[test]
fn accept_of_a_second_commitment_to_a_proposal_already_given_back_is_invalid() {
    // A forked counterparty's two commitments to one proposal: accepting each
    // would give the proposal's hold back twice.
    let mut mock = MockHdkT::new();
    let (chain, _, second) = proposers_chain(0, &mut mock);
    set_hdk(mock);

    assert_invalid_contains(
        validate_accept(
            accept_by_the_proposer(&second, 39),
            creation_on(&chain, timestamp_millis(40)),
        ),
        "is already reverted",
    );
}

#[test]
fn a_proposal_given_back_for_another_proposal_is_not_given_back() {
    let mut mock = MockHdkT::new();
    let (chain, proposal, _) = proposers_chain(1, &mut mock);
    set_hdk(mock);

    assert_eq!(
        reverted_before(&mut chain.walk(), proposal.action_address())
            .expect("a walk of a chain in memory"),
        None
    );
}

// -----------------------------------------------------------------------------
// A proposal given back twice through each other answer that gives one back
// -----------------------------------------------------------------------------

/// A ledger of `balance` with `held` on hold for proposals.
fn holding(balance: &str, held: &str) -> Ledger {
    Ledger::new(vec![(0, balance)], vec![], vec![], vec![(0, held)])
}

/// The committer's chain, ending on its proposal at 10 to pay the accepter
/// 100, which it holds on its ledger.
fn proposers_own_chain() -> TestChain {
    let mut chain = TestChain::new(committer());
    chain.push_entry::<Proposal>(
        timestamp_millis(10),
        Entry::try_from(Proposal {
            ledger: holding("1000", "-100"),
            ..proposal()
        })
        .expect("serialize the proposal"),
    );
    chain
}

/// The accepter's counter, at `ms`, to `own`, the committer's proposal.
fn counter_by_the_accepter(own: &Record, ms: i64) -> Record {
    record_with_app_entry_at::<Proposal>(
        accepter(),
        timestamp_millis(ms),
        3,
        Entry::try_from(Proposal {
            previous_proposal_hash: Some(own.action_address().clone()),
            counterparty: committer(),
            proposed_amount: UnitMap::from(vec![(0, "100")]),
            timestamp: timestamp_millis(ms),
            ledger: Ledger::empty(),
            ..proposal()
        })
        .expect("serialize the counter"),
    )
}

/// The accepter's commitment, at `ms`, to `own`, the committer's proposal.
fn commitment_by_the_accepter(own: &Record, ms: i64) -> Record {
    record_with_app_entry_at::<Commitment>(
        accepter(),
        timestamp_millis(ms),
        3,
        Entry::try_from(Commitment {
            proposal: Some(own.action_address().clone()),
            counterparty: committer(),
            committed_amount: UnitMap::from(vec![(0, "100")]),
            timestamp: timestamp_millis(ms),
            ledger: Ledger::empty(),
            ..commitment()
        })
        .expect("serialize the commitment"),
    )
}

/// The committer's chain ending on its proposal, and a forked accepter's two
/// `answer`s to that proposal, at 20 and 21. Answering either gives the
/// proposal's hold back to the committer.
fn proposal_answered_twice(answer: fn(&Record, i64) -> Record) -> (TestChain, [Record; 2]) {
    let chain = proposers_own_chain();
    let own = chain.top().clone();
    (chain, [answer(&own, 20), answer(&own, 21)])
}

/// `chain` served with both `forked` answers, and the entry creation at 40 on
/// top of it.
fn on_the_proposers_chain(
    mock: &mut MockHdkT,
    chain: TestChain,
    forked: &[Record; 2],
) -> TypedAction<EntryCreationData> {
    let creation = creation_on(&chain, timestamp_millis(40));
    serve(
        mock,
        vec![chain],
        with_network(
            forked
                .iter()
                .map(|answer| (answer.action_address().clone(), answer.clone()))
                .collect(),
        ),
    );
    creation
}

/// The committer's commitment, at `ms`, to `counter`.
fn committers_commitment_to(counter: &Record, ms: i64, ledger: Ledger) -> Commitment {
    Commitment {
        proposal: Some(counter.action_address().clone()),
        timestamp: timestamp_millis(ms),
        ledger,
        ..commitment()
    }
}

/// The committer's counter, at `ms`, to `counter`, paying 100 again.
fn committers_counter_to(counter: &Record, ms: i64, ledger: Ledger) -> Proposal {
    Proposal {
        previous_proposal_hash: Some(counter.action_address().clone()),
        timestamp: timestamp_millis(ms),
        ledger,
        ..proposal()
    }
}

/// The committer's rejection, at `ms`, of `hash`.
fn committers_reject_of(hash: RejectHash, ms: i64, ledger: Ledger) -> Reject {
    Reject {
        hash,
        payload: Payload::None,
        timestamp: timestamp_millis(ms),
        ledger,
    }
}

#[test]
fn a_second_commitment_giving_back_one_proposal_is_invalid() {
    // Committing to the first counter released the 100 on hold. The second
    // states the ledger releasing it again, a hold of +100 nothing backs.
    let (mut chain, forked) = proposal_answered_twice(counter_by_the_accepter);
    chain.push_entry::<Commitment>(
        timestamp_millis(30),
        Entry::try_from(committers_commitment_to(&forked[0], 30, ledger_of("900")))
            .expect("serialize the first commitment"),
    );
    let mut mock = MockHdkT::new();
    let action = on_the_proposers_chain(&mut mock, chain, &forked);
    set_hdk(mock);

    let second = committers_commitment_to(&forked[1], 40, holding("800", "100"));
    assert_invalid_contains(validate_commitment(second, action), "is already reverted");
}

#[test]
fn a_commitment_giving_back_the_proposal_once_is_valid() {
    let (chain, forked) = proposal_answered_twice(counter_by_the_accepter);
    let mut mock = MockHdkT::new();
    let action = on_the_proposers_chain(&mut mock, chain, &forked);
    set_hdk(mock);

    assert_valid(validate_commitment(
        committers_commitment_to(&forked[1], 40, ledger_of("900")),
        action,
    ));
}

#[test]
fn a_second_counter_giving_back_one_proposal_is_invalid() {
    // Each counter releases the proposal's 100 and holds its own 100, so the
    // second states the hold of one where the chain holds two.
    let (mut chain, forked) = proposal_answered_twice(counter_by_the_accepter);
    chain.push_entry::<Proposal>(
        timestamp_millis(30),
        Entry::try_from(committers_counter_to(
            &forked[0],
            30,
            holding("1000", "-100"),
        ))
        .expect("serialize the first counter"),
    );
    let mut mock = MockHdkT::new();
    let action = on_the_proposers_chain(&mut mock, chain, &forked);
    set_hdk(mock);

    assert_invalid_contains(
        validate_proposal(
            committers_counter_to(&forked[1], 40, holding("1000", "-100")),
            action,
        ),
        "is already reverted",
    );
}

#[test]
fn a_counter_giving_back_the_proposal_once_is_valid() {
    let (chain, forked) = proposal_answered_twice(counter_by_the_accepter);
    let mut mock = MockHdkT::new();
    let action = on_the_proposers_chain(&mut mock, chain, &forked);
    set_hdk(mock);

    assert_valid(validate_proposal(
        committers_counter_to(&forked[1], 40, holding("1000", "-100")),
        action,
    ));
}

#[test]
fn a_second_reject_of_a_counter_giving_back_one_proposal_is_invalid() {
    // The second states the ledger releasing the 100 on hold again.
    let (mut chain, forked) = proposal_answered_twice(counter_by_the_accepter);
    chain.push_entry::<Reject>(
        timestamp_millis(30),
        Entry::try_from(committers_reject_of(
            RejectHash::Proposal(forked[0].action_address().clone()),
            30,
            ledger_of("1000"),
        ))
        .expect("serialize the first reject"),
    );
    let mut mock = MockHdkT::new();
    let action = on_the_proposers_chain(&mut mock, chain, &forked);
    set_hdk(mock);

    let second = committers_reject_of(
        RejectHash::Proposal(forked[1].action_address().clone()),
        40,
        holding("1000", "100"),
    );
    assert_invalid_contains(validate_reject(second, action), "is already reverted");
}

#[test]
fn a_reject_of_a_counter_giving_back_the_proposal_once_is_valid() {
    let (chain, forked) = proposal_answered_twice(counter_by_the_accepter);
    let mut mock = MockHdkT::new();
    let action = on_the_proposers_chain(&mut mock, chain, &forked);
    set_hdk(mock);

    assert_valid(validate_reject(
        committers_reject_of(
            RejectHash::Proposal(forked[1].action_address().clone()),
            40,
            ledger_of("1000"),
        ),
        action,
    ));
}

#[test]
fn a_second_reject_of_a_commitment_giving_back_one_proposal_is_invalid() {
    // The second states the ledger releasing the 100 on hold again.
    let (mut chain, forked) = proposal_answered_twice(commitment_by_the_accepter);
    chain.push_entry::<Reject>(
        timestamp_millis(30),
        Entry::try_from(committers_reject_of(
            RejectHash::Commitment(forked[0].action_address().clone()),
            30,
            ledger_of("1000"),
        ))
        .expect("serialize the first reject"),
    );
    let mut mock = MockHdkT::new();
    let action = on_the_proposers_chain(&mut mock, chain, &forked);
    set_hdk(mock);

    let second = committers_reject_of(
        RejectHash::Commitment(forked[1].action_address().clone()),
        40,
        holding("1000", "100"),
    );
    assert_invalid_contains(validate_reject(second, action), "is already reverted");
}

#[test]
fn a_reject_of_a_commitment_giving_back_the_proposal_once_is_valid() {
    let (chain, forked) = proposal_answered_twice(commitment_by_the_accepter);
    let mut mock = MockHdkT::new();
    let action = on_the_proposers_chain(&mut mock, chain, &forked);
    set_hdk(mock);

    assert_valid(validate_reject(
        committers_reject_of(
            RejectHash::Commitment(forked[1].action_address().clone()),
            40,
            ledger_of("1000"),
        ),
        action,
    ));
}

// -----------------------------------------------------------------------------
// A close further down than the first read
// -----------------------------------------------------------------------------

#[test]
fn accept_after_the_authors_chain_closed_below_a_batch_of_other_actions_is_invalid() {
    // The answer walk stops at the commitment's time above the close; the
    // ledger walk passes the actions that carry no ledger and reaches it.
    let mut chain = TestChain::new(accepter());
    chain.push(
        timestamp_millis(1),
        ActionData::CloseChain(CloseChainData { new_target: None }),
        RecordEntry::NA,
    );
    chain.fill(70, timestamp_millis(2));
    let action = creation_on(&chain, timestamp_millis(21));
    let mut mock = MockHdkT::new();
    serve(
        &mut mock,
        vec![chain],
        with_network(vec![(commitment_hash(), commitment_record())]),
    );
    set_hdk(mock);

    assert_refused_after_close(validate_accept(accept_of_the_commitment(), action));
}

// -----------------------------------------------------------------------------
// An earlier answer below a step back in time
// -----------------------------------------------------------------------------

#[test]
fn a_second_reject_past_a_step_back_in_time_is_refused_by_the_ledger_walk() {
    // The first reject, then a first read's worth of actions dated below the
    // commitment: the walk for an earlier answer stops on the first of them,
    // and the ledger walk reads on to the reject and the step back above it.
    let mut chain = TestChain::new(accepter());
    chain.push_entry::<Reject>(timestamp_millis(30), entry_of(reject_record_at(30)));
    chain.fill(64, timestamp_millis(5));
    let action = creation_on(&chain, timestamp_millis(40));
    let mut mock = MockHdkT::new();
    serve(
        &mut mock,
        vec![chain],
        with_network(vec![
            (commitment_hash(), commitment_record()),
            (other_commitment_hash(), other_commitment_record()),
        ]),
    );
    set_hdk(mock);

    let mut second = reject_of_the_commitment();
    second.timestamp = timestamp_millis(40);
    assert_invalid_contains(
        validate_reject(second, action).or_else(rave_engine::prelude::invalid_or_host_error),
        "runs back in time",
    );
}

#[test]
fn a_reclaim_reads_down_to_its_commitment_in_one_read() {
    // Five thousand actions since the commitment, all older than the reject:
    // the walk for an earlier reclaim stops on the first of them, and the walk
    // to the commitment reads the rest in one read the host bounds by it.
    let mut chain = committers_chain();
    chain.fill(5_000, timestamp_millis(20));
    let action = creation_on(&chain, timestamp_millis(50));
    let mut mock = MockHdkT::new();
    let reads = serve(
        &mut mock,
        vec![chain],
        with_network(vec![(reject_hash(), reject_record())]),
    );
    set_hdk(mock);

    assert_valid(validate_reclaim(
        reclaim(timestamp_millis(50), "1000"),
        action,
    ));
    assert_eq!(
        reads.counts().0,
        3,
        "the reject at its author, a first read, and one down to the commitment"
    );
}

#[test]
fn a_second_reject_past_an_action_naming_none_before_it_is_refused() {
    // The first reject, then an action above it that names no action before
    // it. Read as the chain's start, it would hide the first reject from the
    // walk for an earlier answer and the previous ledger from the ledger walk.
    let mut chain = TestChain::new(accepter());
    let first = chain.push_entry::<Reject>(timestamp_millis(30), entry_of(reject_record_at(30)));
    let orphan = SignedActionHashed::new_unchecked(
        Action {
            header: ActionHeader {
                author: accepter(),
                timestamp: timestamp_millis(35),
                action_seq: 2,
                prev_action: None,
            },
            data: ActionData::Create(CreateData {
                entry_type: EntryType::AgentPubKey,
                entry_hash: EntryHash::from_raw_36(vec![0xf2; 36]),
            }),
        },
        Signature([0u8; 64]),
    );
    let mut activity = vec![orphan.clone()];
    activity.extend(
        chain
            .records()
            .iter()
            .rev()
            .map(|record| record.signed_action().clone()),
    );
    let action: TypedAction<EntryCreationData> = TypedAction {
        header: ActionHeader {
            author: accepter(),
            timestamp: timestamp_millis(40),
            action_seq: 3,
            prev_action: Some(orphan.action_address().clone()),
        },
        data: CreateData {
            entry_type: EntryType::App(AppEntryDef {
                entry_index: 0.into(),
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![9; 36]),
        },
    }
    .into();
    let committers = committers_chain();
    let mut mock = MockHdkT::new();
    mock.expect_must_get_agent_activity()
        .returning(move |input: MustGetAgentActivityInput| {
            if input.author == accepter() {
                return Ok(activity
                    .iter()
                    .map(|action| AgentActivity {
                        action: action.clone(),
                        cached_entry: None,
                    })
                    .collect());
            }
            committers
                .answer(&input.chain_filter)
                .ok_or_else(host_short_circuit)
        });
    expect_records_by_hash(
        &mut mock,
        with_network(vec![
            (commitment_hash(), commitment_record()),
            (first.action_address().clone(), first),
        ]),
    );
    set_hdk(mock);

    let second = Reject {
        timestamp: timestamp_millis(40),
        ledger: Ledger::empty(),
        ..reject_of_the_commitment()
    };
    assert_invalid_contains(
        validate_reject(second, action).or_else(rave_engine::prelude::invalid_or_host_error),
        "names no action before it",
    );
}
