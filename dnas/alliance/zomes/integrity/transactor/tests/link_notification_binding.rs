//! Notification links, bound to the agent the thing they point at names.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/links/notification_links.rs`
//! and the tx notification arm of `links/create_link.rs`.
//!
//! Every one of these puts an item into the base agent's incoming list. Unbound,
//! any agent can drop a payment or a job they were never party to into anyone's
//! list. The recipient is named by what the link targets, so each case here
//! drives the real dispatch and checks both directions.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{Accept, Commitment, Ledger, LinkTypes, Payload, Proposal, Reject};
use rave_engine::types::{RejectHash, UnitMap};
use transactor_integrity::links::create_link::validate_create_link;

fn create_link_action(
    author: AgentPubKey,
    link_type: LinkTypes,
    base: AnyLinkableHash,
    target: AnyLinkableHash,
) -> TypedAction<CreateLinkData> {
    TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(0),
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: base,
            target_address: target,
            zome_index: 0.into(),
            link_type: LinkType(link_type_index(link_type)),
            tag: ().into(),
        },
    }
}

fn validate(
    author: AgentPubKey,
    link_type: LinkTypes,
    base: AnyLinkableHash,
    target: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    let action = create_link_action(author, link_type, base.clone(), target.clone());
    validate_create_link(base, target, ().into(), link_type, action)
}

// -----------------------------------------------------------------------------
// SendReceiverDepositNotification: base is a receiver the RAVE pays
// -----------------------------------------------------------------------------

#[test]
fn receiver_deposit_accepts_a_receiver_the_rave_pays() {
    let executor = agent_pub_key_from_seed_32(80);
    let receiver = agent_pub_key_from_seed_32(81);
    let rave = action_hash_from_seed(40);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            rave.clone(),
            rave_record_paying(executor.clone(), vec![receiver.clone()]),
        )],
    );
    set_hdk(mock);

    assert_valid(validate(
        executor,
        LinkTypes::SendReceiverDepositNotification,
        receiver.into(),
        rave.into(),
    ));
}

/// Unbound, an executor can notify any agent of a deposit the RAVE never pays
/// them, and the notification is what the incoming list is built from.
#[test]
fn receiver_deposit_refuses_an_agent_the_rave_does_not_pay() {
    let executor = agent_pub_key_from_seed_32(80);
    let receiver = agent_pub_key_from_seed_32(81);
    let stranger = agent_pub_key_from_seed_32(82);
    let rave = action_hash_from_seed(40);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            rave.clone(),
            rave_record_paying(executor.clone(), vec![receiver]),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            executor,
            LinkTypes::SendReceiverDepositNotification,
            stranger.into(),
            rave.into(),
        ),
        "is not a base this link type is written at",
    );
}

#[test]
fn receiver_deposit_refuses_an_author_who_did_not_execute_the_rave() {
    let executor = agent_pub_key_from_seed_32(80);
    let receiver = agent_pub_key_from_seed_32(81);
    let stranger = agent_pub_key_from_seed_32(82);
    let rave = action_hash_from_seed(40);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            rave.clone(),
            rave_record_paying(executor, vec![receiver.clone()]),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            stranger,
            LinkTypes::SendReceiverDepositNotification,
            receiver.into(),
            rave.into(),
        ),
        "must be the author of the RAVE",
    );
}

#[test]
fn receiver_deposit_regression_propagates_host_short_circuit() {
    let executor = agent_pub_key_from_seed_32(80);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    assert_host_short_circuit(validate(
        executor.clone(),
        LinkTypes::SendReceiverDepositNotification,
        executor.into(),
        action_hash_from_seed(40).into(),
    ));
}

// -----------------------------------------------------------------------------
// SendExecutorParkedLinkNotification: base is the parked link's own target
// -----------------------------------------------------------------------------

#[test]
fn executor_parked_link_accepts_the_executor_the_parked_link_targets() {
    let spender = agent_pub_key_from_seed_32(83);
    let executor = agent_pub_key_from_seed_32(84);
    let parked_link = action_hash_from_seed(41);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            parked_link.clone(),
            parked_link_record_by(
                spender.clone(),
                action_hash_from_seed(42).into(),
                executor.clone(),
                LinkTypes::ParkedSpendBalance,
            ),
        )],
    );
    set_hdk(mock);

    assert_valid(validate(
        spender,
        LinkTypes::SendExecutorParkedLinkNotification,
        executor.into(),
        parked_link.into(),
    ));
}

/// Unbound, a spender can queue work against an agent the parked link never
/// named as its executor.
#[test]
fn executor_parked_link_refuses_an_agent_the_parked_link_does_not_target() {
    let spender = agent_pub_key_from_seed_32(83);
    let executor = agent_pub_key_from_seed_32(84);
    let stranger = agent_pub_key_from_seed_32(85);
    let parked_link = action_hash_from_seed(41);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            parked_link.clone(),
            parked_link_record_by(
                spender.clone(),
                action_hash_from_seed(42).into(),
                executor,
                LinkTypes::ParkedSpendBalance,
            ),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            spender,
            LinkTypes::SendExecutorParkedLinkNotification,
            stranger.into(),
            parked_link.into(),
        ),
        "is not a base this link type is written at",
    );
}

/// The producer always points these at a create link, never at an entry.
#[test]
fn executor_parked_link_refuses_a_target_that_is_not_a_create_link() {
    let spender = agent_pub_key_from_seed_32(83);
    let executor = agent_pub_key_from_seed_32(84);
    let not_a_link = action_hash_from_seed(43);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(not_a_link.clone(), code_template_record_by(spender.clone()))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            spender,
            LinkTypes::SendExecutorParkedLinkNotification,
            executor.into(),
            not_a_link.into(),
        ),
        "must target a parked link",
    );
}

/// Proving the target is a create link is not enough. A same-author create link
/// of some other type whose base and target happen to fit the recipient shape
/// would otherwise land in the executor's queue.
#[test]
fn executor_parked_link_refuses_a_same_author_create_link_that_is_not_parked() {
    let spender = agent_pub_key_from_seed_32(83);
    let executor = agent_pub_key_from_seed_32(84);
    let not_parked = action_hash_from_seed(46);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            not_parked.clone(),
            // A create link the same agent wrote, based on the agreement and
            // targeting the executor, but of a type no parked link uses.
            parked_link_record_by(
                spender.clone(),
                action_hash_from_seed(42).into(),
                executor.clone(),
                LinkTypes::AllMySmartAgreements,
            ),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            spender,
            LinkTypes::SendExecutorParkedLinkNotification,
            executor.into(),
            not_parked.into(),
        ),
        "must target a parked link",
    );
}

/// Only a parked spend reaches an executor. A parked data link is a real parked
/// link, so this is the variant check and not the parked check.
#[test]
fn executor_parked_link_refuses_a_parked_data_link() {
    let spender = agent_pub_key_from_seed_32(83);
    let executor = agent_pub_key_from_seed_32(84);
    let parked_data = action_hash_from_seed(47);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            parked_data.clone(),
            parked_link_record_by(
                spender.clone(),
                action_hash_from_seed(42).into(),
                executor.clone(),
                LinkTypes::ParkedData,
            ),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            spender,
            LinkTypes::SendExecutorParkedLinkNotification,
            executor.into(),
            parked_data.into(),
        ),
        "must target a parked spend link",
    );
}

#[test]
fn executor_parked_link_accepts_a_parked_spend_credit_link() {
    let spender = agent_pub_key_from_seed_32(83);
    let executor = agent_pub_key_from_seed_32(84);
    let parked_link = action_hash_from_seed(41);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            parked_link.clone(),
            parked_link_record_by(
                spender.clone(),
                action_hash_from_seed(42).into(),
                executor.clone(),
                LinkTypes::ParkedSpendCredit,
            ),
        )],
    );
    set_hdk(mock);

    assert_valid(validate(
        spender,
        LinkTypes::SendExecutorParkedLinkNotification,
        executor.into(),
        parked_link.into(),
    ));
}

#[test]
fn executor_parked_link_regression_propagates_host_short_circuit() {
    let spender = agent_pub_key_from_seed_32(83);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    assert_host_short_circuit(validate(
        spender.clone(),
        LinkTypes::SendExecutorParkedLinkNotification,
        spender.into(),
        action_hash_from_seed(41).into(),
    ));
}

// -----------------------------------------------------------------------------
// SendSpenderParkedInvoiceNotification: base is a spender the agreement authorises
// -----------------------------------------------------------------------------

#[test]
fn spender_parked_invoice_accepts_a_spender_the_agreement_authorises() {
    let parker = agent_pub_key_from_seed_32(86);
    let spender = agent_pub_key_from_seed_32(87);
    let agreement = action_hash_from_seed(44);
    let parked_link = action_hash_from_seed(45);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![
            (
                parked_link.clone(),
                parked_link_record_by(
                    parker.clone(),
                    agreement.clone().into(),
                    agent_pub_key_from_seed_32(88),
                    LinkTypes::ParkedData,
                ),
            ),
            (
                agreement,
                smart_agreement_record_with_spenders(parker.clone(), vec![spender.clone()]),
            ),
        ],
    );
    set_hdk(mock);

    assert_valid(validate(
        parker,
        LinkTypes::SendSpenderParkedInvoiceNotification,
        spender.into(),
        parked_link.into(),
    ));
}

/// Unbound, an invoice can be pushed at any agent, not only those the agreement
/// authorises to spend against it.
#[test]
fn spender_parked_invoice_refuses_an_agent_the_agreement_does_not_authorise() {
    let parker = agent_pub_key_from_seed_32(86);
    let spender = agent_pub_key_from_seed_32(87);
    let stranger = agent_pub_key_from_seed_32(89);
    let agreement = action_hash_from_seed(44);
    let parked_link = action_hash_from_seed(45);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![
            (
                parked_link.clone(),
                parked_link_record_by(
                    parker.clone(),
                    agreement.clone().into(),
                    agent_pub_key_from_seed_32(88),
                    LinkTypes::ParkedData,
                ),
            ),
            (
                agreement,
                smart_agreement_record_with_spenders(parker.clone(), vec![spender]),
            ),
        ],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            parker,
            LinkTypes::SendSpenderParkedInvoiceNotification,
            stranger.into(),
            parked_link.into(),
        ),
        "is not a base this link type is written at",
    );
}

/// Narrowing the target reads the zome's link types, which is a second call that
/// can defer. A node that cannot answer it has not learned the link is invalid,
/// so this must retry rather than warrant the author.
#[test]
fn executor_parked_link_regression_propagates_host_short_circuit_from_zome_info() {
    let spender = agent_pub_key_from_seed_32(83);
    let executor = agent_pub_key_from_seed_32(84);
    let parked_link = action_hash_from_seed(41);

    let mut mock = MockHdkT::new();
    // The parked link resolves; reading the zome's link types does not.
    expect_zome_info_short_circuits(&mut mock);
    expect_records_by_hash(
        &mut mock,
        vec![(
            parked_link.clone(),
            parked_link_record_by(
                spender.clone(),
                action_hash_from_seed(42).into(),
                executor.clone(),
                LinkTypes::ParkedSpendBalance,
            ),
        )],
    );
    set_hdk(mock);

    assert_host_short_circuit(validate(
        spender,
        LinkTypes::SendExecutorParkedLinkNotification,
        executor.into(),
        parked_link.into(),
    ));
}

/// The same gap on the spender side: a create link of another type, written by
/// the same agent, must not reach the invoice queue.
#[test]
fn spender_parked_invoice_refuses_a_same_author_create_link_that_is_not_parked() {
    let parker = agent_pub_key_from_seed_32(86);
    let spender = agent_pub_key_from_seed_32(87);
    let agreement = action_hash_from_seed(44);
    let not_parked = action_hash_from_seed(48);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![
            (
                not_parked.clone(),
                parked_link_record_by(
                    parker.clone(),
                    agreement.clone().into(),
                    agent_pub_key_from_seed_32(88),
                    LinkTypes::AllMySmartAgreements,
                ),
            ),
            (
                agreement,
                smart_agreement_record_with_spenders(parker.clone(), vec![spender.clone()]),
            ),
        ],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            parker,
            LinkTypes::SendSpenderParkedInvoiceNotification,
            spender.into(),
            not_parked.into(),
        ),
        "must target a parked link",
    );
}

/// Only a parked data link raises an invoice. A parked spend is a real parked
/// link, so this is the variant check and not the parked check.
#[test]
fn spender_parked_invoice_refuses_a_parked_spend_link() {
    let parker = agent_pub_key_from_seed_32(86);
    let spender = agent_pub_key_from_seed_32(87);
    let agreement = action_hash_from_seed(44);
    let parked_spend = action_hash_from_seed(49);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![
            (
                parked_spend.clone(),
                parked_link_record_by(
                    parker.clone(),
                    agreement.clone().into(),
                    agent_pub_key_from_seed_32(88),
                    LinkTypes::ParkedSpendBalance,
                ),
            ),
            (
                agreement,
                smart_agreement_record_with_spenders(parker.clone(), vec![spender.clone()]),
            ),
        ],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            parker,
            LinkTypes::SendSpenderParkedInvoiceNotification,
            spender.into(),
            parked_spend.into(),
        ),
        "must target a parked data link",
    );
}

/// Only the spender role names who gets notified. An agent authorised in some
/// other role of the same agreement is not a base this link is written at.
#[test]
fn spender_parked_invoice_refuses_an_agent_authorised_in_another_role() {
    let parker = agent_pub_key_from_seed_32(86);
    let spender = agent_pub_key_from_seed_32(87);
    let executor = agent_pub_key_from_seed_32(88);
    let agreement = action_hash_from_seed(44);
    let parked_link = action_hash_from_seed(45);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![
            (
                parked_link.clone(),
                parked_link_record_by(
                    parker.clone(),
                    agreement.clone().into(),
                    executor.clone(),
                    LinkTypes::ParkedData,
                ),
            ),
            (
                agreement,
                smart_agreement_record_with_roles_by(
                    parker.clone(),
                    vec![
                        authorized_role("spender", vec![spender]),
                        authorized_role("executor", vec![executor.clone()]),
                    ],
                ),
            ),
        ],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            parker,
            LinkTypes::SendSpenderParkedInvoiceNotification,
            executor.into(),
            parked_link.into(),
        ),
        "is not a base this link type is written at",
    );
}

/// The agreement is reached through the parked link's own base, so a second
/// fetch can defer. It must retry rather than warrant.
#[test]
fn spender_parked_invoice_regression_propagates_host_short_circuit_from_the_agreement() {
    let parker = agent_pub_key_from_seed_32(86);
    let spender = agent_pub_key_from_seed_32(87);
    let agreement = action_hash_from_seed(44);
    let parked_link = action_hash_from_seed(45);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    // Only the parked link resolves; the agreement behind it short circuits.
    expect_records_by_hash(
        &mut mock,
        vec![(
            parked_link.clone(),
            parked_link_record_by(
                parker.clone(),
                agreement.into(),
                agent_pub_key_from_seed_32(88),
                LinkTypes::ParkedData,
            ),
        )],
    );
    set_hdk(mock);

    assert_host_short_circuit(validate(
        parker,
        LinkTypes::SendSpenderParkedInvoiceNotification,
        spender.into(),
        parked_link.into(),
    ));
}

// -----------------------------------------------------------------------------
// Tx notifications: author is the entry's author, base is its counterparty
// -----------------------------------------------------------------------------

fn proposal_record_by(author: AgentPubKey, counterparty: AgentPubKey) -> Record {
    record_with_app_entry_at::<Proposal>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(Proposal {
            proposed_amount: UnitMap::new(),
            counterparty,
            payload: Payload::default(),
            timestamp: Timestamp::from_micros(1),
            previous_proposal_hash: None,
            ledger: Ledger::empty(),
            fee: UnitMap::new(),
            global_definition: action_hash_from_seed(40),
            lane_definitions: Vec::new(),
        })
        .expect("serialize Proposal into Entry"),
    )
}

fn commitment_record_by(author: AgentPubKey, counterparty: AgentPubKey) -> Record {
    record_with_app_entry_at::<Commitment>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(Commitment {
            proposal: None,
            committed_amount: UnitMap::new(),
            fee: UnitMap::new(),
            counterparty,
            payload: Payload::default(),
            ledger: Ledger::empty(),
            timestamp: Timestamp::from_micros(1),
            global_definition: action_hash_from_seed(40),
            lane_definitions: Vec::new(),
        })
        .expect("serialize Commitment into Entry"),
    )
}

fn accept_record_by(author: AgentPubKey, counterparty: AgentPubKey) -> Record {
    record_with_app_entry_at::<Accept>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(Accept {
            commitment: action_hash_from_seed(46),
            accepted_amount: UnitMap::new(),
            fee: UnitMap::new(),
            counterparty,
            payload: Payload::default(),
            ledger: Ledger::empty(),
            timestamp: Timestamp::from_micros(1),
            global_definition: action_hash_from_seed(40),
            lane_definitions: Vec::new(),
        })
        .expect("serialize Accept into Entry"),
    )
}

fn reject_record_by(author: AgentPubKey, proposal: ActionHash) -> Record {
    record_with_app_entry_at::<Reject>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(Reject {
            hash: RejectHash::Proposal(proposal),
            payload: Payload::default(),
            timestamp: Timestamp::from_micros(1),
            ledger: Ledger::empty(),
        })
        .expect("serialize Reject into Entry"),
    )
}

#[test]
fn tx_notification_accepts_the_proposals_own_author() {
    let author = agent_pub_key_from_seed_32(76);
    let counterparty = agent_pub_key_from_seed_32(77);
    let proposal = action_hash_from_seed(35);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            proposal.clone(),
            proposal_record_by(author.clone(), counterparty.clone()),
        )],
    );
    set_hdk(mock);

    assert_valid(validate(
        author,
        LinkTypes::ProposalNotification,
        counterparty.into(),
        proposal.into(),
    ));
}

/// The base check alone lets any agent drop a notification of someone else's
/// proposal into the counterparty's inbox. The check existed, commented out, and
/// was never turned back on.
#[test]
fn tx_notification_refuses_an_author_who_did_not_write_the_proposal() {
    let proposer = agent_pub_key_from_seed_32(76);
    let counterparty = agent_pub_key_from_seed_32(77);
    let stranger = agent_pub_key_from_seed_32(78);
    let proposal = action_hash_from_seed(35);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            proposal.clone(),
            proposal_record_by(proposer, counterparty.clone()),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            stranger,
            LinkTypes::ProposalNotification,
            counterparty.into(),
            proposal.into(),
        ),
        "must be the author of the entry it notifies about",
    );
}

/// The check the function is named for. Without it a proposer sprays their own
/// proposal into every inbox on the network.
#[test]
fn tx_notification_refuses_a_base_that_is_not_the_counterparty() {
    let author = agent_pub_key_from_seed_32(76);
    let counterparty = agent_pub_key_from_seed_32(77);
    let stranger = agent_pub_key_from_seed_32(78);
    let proposal = action_hash_from_seed(35);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            proposal.clone(),
            proposal_record_by(author.clone(), counterparty),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::ProposalNotification,
            stranger.into(),
            proposal.into(),
        ),
        "does not match base",
    );
}

/// Each notification arm names its own entry type. A mis-wired type parameter
/// fails to resolve the record at all, so one accepting case per type pins it.
#[test]
fn tx_notification_accepts_each_notification_type() {
    let author = agent_pub_key_from_seed_32(76);
    let counterparty = agent_pub_key_from_seed_32(77);
    let target = action_hash_from_seed(35);

    for (link_type, record) in [
        (
            LinkTypes::ProposalNotification,
            proposal_record_by(author.clone(), counterparty.clone()),
        ),
        (
            LinkTypes::CommitmentNotification,
            commitment_record_by(author.clone(), counterparty.clone()),
        ),
        (
            LinkTypes::AcceptNotification,
            accept_record_by(author.clone(), counterparty.clone()),
        ),
    ] {
        let mut mock = MockHdkT::new();
        expect_records_by_hash(&mut mock, vec![(target.clone(), record)]);
        set_hdk(mock);

        assert_valid(validate(
            author.clone(),
            link_type,
            counterparty.clone().into(),
            target.clone().into(),
        ));
    }
}

/// `Reject::counterparty` is the only one of the four that makes a host call: it
/// resolves the proposal being rejected. That second fetch must retry, not
/// warrant.
#[test]
fn reject_notification_regression_propagates_host_short_circuit_from_the_proposal() {
    let author = agent_pub_key_from_seed_32(76);
    let counterparty = agent_pub_key_from_seed_32(77);
    let reject = action_hash_from_seed(35);
    let proposal = action_hash_from_seed(36);

    let mut mock = MockHdkT::new();
    // Only the reject resolves; the proposal it names short circuits.
    expect_records_by_hash(
        &mut mock,
        vec![(reject.clone(), reject_record_by(author.clone(), proposal))],
    );
    set_hdk(mock);

    assert_host_short_circuit(validate(
        author,
        LinkTypes::RejectNotification,
        counterparty.into(),
        reject.into(),
    ));
}

/// A malformed target is attacker-chosen and locally decidable, so it settles as
/// a verdict rather than an error the conductor retries forever.
#[test]
fn tx_notification_refuses_a_target_that_is_not_an_action_hash() {
    let author = agent_pub_key_from_seed_32(76);
    let counterparty = agent_pub_key_from_seed_32(77);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author.clone(),
            LinkTypes::ProposalNotification,
            counterparty.into(),
            author.into(),
        ),
        "target must be an action hash",
    );
}

#[test]
fn tx_notification_refuses_a_base_that_is_not_an_agent_key() {
    let author = agent_pub_key_from_seed_32(76);
    let counterparty = agent_pub_key_from_seed_32(77);
    let proposal = action_hash_from_seed(35);

    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, LINK_TYPE_COUNT, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            proposal.clone(),
            proposal_record_by(author.clone(), counterparty),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::ProposalNotification,
            action_hash_from_seed(95).into(),
            proposal.into(),
        ),
        "base must be an agent pub key",
    );
}
