//! Validation tests for link deletion: `validate_delete_link`, which holds every
//! link type's rule, and `validate_delete_link_ops`, the record-authority route to it.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/links/delete_link.rs`.
//!
//! The link-authority route is covered by `validation_dispatch.rs`; this one reaches
//! the same rules by fetching the create-link with `must_get_valid_record` and narrowing
//! it itself. That fetch carries the Phase 1 contract: `HostShortCircuit` must propagate
//! as `Err(_)`, never collapse to `Ok(Invalid(_))`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{CodeTemplate, DataBlob, LinkTypes, PermissionSpace, SmartAgreement};
use transactor_integrity::links::delete_link::{validate_delete_link, validate_delete_link_ops};

fn delete_link_action(deleter: AgentPubKey) -> TypedAction<DeleteLinkData> {
    delete_link_action_with_base(deleter, action_hash_from_seed(3).into())
}

/// The delete's own `base_address` is author-chosen and never sys-validated against
/// the create-link's, so it is attacker-controlled input.
fn delete_link_action_with_base(
    deleter: AgentPubKey,
    base_address: AnyLinkableHash,
) -> TypedAction<DeleteLinkData> {
    TypedAction {
        header: ActionHeader {
            author: deleter,
            timestamp: Timestamp::from_micros(1),
            action_seq: 2,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: DeleteLinkData {
            base_address,
            link_add_address: action_hash_from_seed(5),
        },
    }
}

/// What names the agent allowed to delete a link. Exhaustive on purpose: a new `LinkTypes`
/// variant fails to compile here until its rule is stated.
#[derive(Clone, Copy, Debug)]
enum DeleteRule {
    /// The sweep uses `Default`, whose editor is the target's author; `tag_link_permissions.rs`
    /// covers the other spaces.
    ItsTargetsPermittedEditor,
    ItsTarget,
    ItsBase,
    NoOne,
}

fn delete_rule(link_type: LinkTypes) -> DeleteRule {
    match link_type {
        LinkTypes::PathToCT | LinkTypes::PathToEA | LinkTypes::PathToDataBlob => {
            DeleteRule::ItsTargetsPermittedEditor
        }
        LinkTypes::ParkedSpendCredit | LinkTypes::ParkedSpendBalance | LinkTypes::ParkedData => {
            DeleteRule::ItsTarget
        }
        LinkTypes::SendExecutorParkedLinkNotification
        | LinkTypes::SendReceiverDepositNotification
        | LinkTypes::SendSpenderParkedInvoiceNotification
        | LinkTypes::AllMySmartAgreements
        | LinkTypes::ProposalNotification
        | LinkTypes::CommitmentNotification
        | LinkTypes::AcceptNotification
        | LinkTypes::RejectNotification => DeleteRule::ItsBase,
        LinkTypes::PrefixPath
        | LinkTypes::AllCodeTemplates
        | LinkTypes::AllMyCodeTemplates
        | LinkTypes::CodeTemplateToSmartAgreements
        | LinkTypes::PathToDocDef
        | LinkTypes::SmartAgreementToRAVEs
        | LinkTypes::GlobalUnits
        | LinkTypes::LaneDefinition
        | LinkTypes::SystemAnchor
        | LinkTypes::InitAgent
        | LinkTypes::DocDefToDataBlob
        | LinkTypes::NameableUnits
        | LinkTypes::RatedUnitsLinks => DeleteRule::NoOne,
    }
}

/// A create-link shaped so `owner` is the best claim any agent has on it: whichever field its
/// rule reads, and for an undeletable type its author, so refusing `owner` there refuses the one
/// agent a laxer rule would admit. A tag link's own author is a stranger, since the rule reads the
/// entry it targets and never the link.
fn create_link_owned_by(link_type: LinkTypes, owner: AgentPubKey) -> TypedAction<CreateLinkData> {
    let stranger = agent_pub_key_from_seed(1);
    let (author, base_address, target_address) = match delete_rule(link_type) {
        DeleteRule::ItsTargetsPermittedEditor => (
            stranger,
            entry_hash_from_seed(3).into(),
            tagged_target_hash().into(),
        ),
        DeleteRule::ItsTarget => (stranger, action_hash_from_seed(3).into(), owner.into()),
        DeleteRule::ItsBase => (stranger, owner.into(), action_hash_from_seed(4).into()),
        DeleteRule::NoOne => (
            owner,
            entry_hash_from_seed(3).into(),
            action_hash_from_seed(4).into(),
        ),
    };
    TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(0),
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address,
            target_address,
            zome_index: 0.into(),
            link_type: LinkType(link_type_index(link_type)),
            tag: LinkTag(vec![]),
        },
    }
}

fn record_of(create_link: TypedAction<CreateLinkData>) -> Record {
    Record::new(
        SignedActionHashed::new_unchecked(create_link.into(), Signature([0u8; 64])),
        RecordEntry::NA,
    )
}

fn tagged_target_hash() -> ActionHash {
    action_hash_from_seed(40)
}

fn tagged_target_record(link_type: LinkTypes, owner: AgentPubKey) -> Record {
    let ts = Timestamp::from_micros(1);
    match link_type {
        LinkTypes::PathToCT => record_with_app_entry_at::<CodeTemplate>(
            owner,
            ts,
            1,
            Entry::try_from(dummy_code_template(PermissionSpace::Default))
                .expect("serialize CodeTemplate into Entry"),
        ),
        LinkTypes::PathToEA => record_with_app_entry_at::<SmartAgreement>(
            owner,
            ts,
            1,
            Entry::try_from(dummy_smart_agreement(action_hash_from_seed(42)))
                .expect("serialize SmartAgreement into Entry"),
        ),
        LinkTypes::PathToDataBlob => record_with_app_entry_at::<DataBlob>(
            owner,
            ts,
            1,
            Entry::try_from(DataBlob::new(Vec::new(), None, Vec::new()))
                .expect("serialize DataBlob into Entry"),
        ),
        other => panic!("{other:?} targets no permissioned entry"),
    }
}

fn mock_returning_record(record: Record) {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 24, LINK_TYPE_COUNT);
    mock.expect_must_get_valid_record()
        .returning(move |_| Ok(record.clone()));
    set_hdk(mock);
}

fn mock_tagged_target(link_type: LinkTypes, owner: AgentPubKey) {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(99));
    expect_records_by_hash(
        &mut mock,
        vec![(tagged_target_hash(), tagged_target_record(link_type, owner))],
    );
    set_hdk(mock);
}

fn mock_route_to_tagged_entry(link_type: LinkTypes, owner: AgentPubKey) {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 24, LINK_TYPE_COUNT);
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(99));
    expect_records_by_hash(
        &mut mock,
        vec![
            (
                action_hash_from_seed(5),
                record_of(create_link_owned_by(link_type, owner.clone())),
            ),
            (tagged_target_hash(), tagged_target_record(link_type, owner)),
        ],
    );
    set_hdk(mock);
}

#[test]
fn valid_when_parked_link_is_deleted_by_the_assigned_executor() {
    let executor = agent_pub_key_from_seed(7);
    mock_returning_record(record_of(create_link_owned_by(
        LinkTypes::ParkedData,
        executor.clone(),
    )));

    assert!(
        matches!(
            validate_delete_link_ops(action_hash_from_seed(5), delete_link_action(executor)),
            Ok(ValidateCallbackResult::Valid)
        ),
        "the assigned executor must be allowed to delete their parked link"
    );
}

#[test]
fn invalid_when_parked_link_is_deleted_by_a_non_executor() {
    let executor = agent_pub_key_from_seed(7);
    let interloper = agent_pub_key_from_seed(8);
    mock_returning_record(record_of(create_link_owned_by(
        LinkTypes::ParkedData,
        executor,
    )));

    match validate_delete_link_ops(action_hash_from_seed(5), delete_link_action(interloper)) {
        Ok(ValidateCallbackResult::Invalid(msg)) => assert!(
            msg.contains("assigned executor"),
            "expected the executor-only rule to reject, got {msg:?}"
        ),
        other => panic!("expected Invalid, got {other:?}"),
    }
}

#[test]
fn every_link_type_admits_only_the_agent_its_own_rule_names() {
    let owner = agent_pub_key_from_seed(7);
    let interloper = agent_pub_key_from_seed(8);

    for link_type in LinkTypes::iter() {
        // Only the tag-link arm reaches a host call.
        match delete_rule(link_type) {
            DeleteRule::ItsTargetsPermittedEditor => mock_tagged_target(link_type, owner.clone()),
            _ => set_hdk(MockHdkT::new()),
        }
        let create_link = create_link_owned_by(link_type, owner.clone());

        let by_owner = validate_delete_link(
            create_link.clone(),
            link_type,
            delete_link_action(owner.clone()),
        );
        match delete_rule(link_type) {
            DeleteRule::NoOne => assert!(
                matches!(&by_owner, Ok(ValidateCallbackResult::Invalid(_))),
                "{link_type:?}: not even its own author may delete it, got {by_owner:?}"
            ),
            rule => assert!(
                matches!(&by_owner, Ok(ValidateCallbackResult::Valid)),
                "{link_type:?}: {rule:?} must be allowed to delete it, got {by_owner:?}"
            ),
        }

        let by_interloper = validate_delete_link(
            create_link,
            link_type,
            delete_link_action(interloper.clone()),
        );
        assert!(
            matches!(&by_interloper, Ok(ValidateCallbackResult::Invalid(_))),
            "{link_type:?}: no other agent may delete it, got {by_interloper:?}"
        );
    }
}

/// Named directly, not through `delete_rule`: the sweep reads the same oracle a re-split would edit
/// alongside the validator, so only a spelled-out list catches a type moving between arms.
#[test]
fn the_five_links_no_coordinator_deletes_are_undeletable() {
    let author = agent_pub_key_from_seed(7);

    for link_type in [
        LinkTypes::PrefixPath,
        LinkTypes::AllCodeTemplates,
        LinkTypes::AllMyCodeTemplates,
        LinkTypes::CodeTemplateToSmartAgreements,
        LinkTypes::PathToDocDef,
    ] {
        let create_link = create_link_owned_by(link_type, author.clone());

        match validate_delete_link(create_link, link_type, delete_link_action(author.clone())) {
            Ok(ValidateCallbackResult::Invalid(msg)) => assert!(
                msg.contains("cannot be deleted"),
                "{link_type:?}: expected the undeletable rule to reject, got {msg:?}"
            ),
            other => panic!("{link_type:?}: even its own author must be refused, got {other:?}"),
        }
    }
}

#[test]
fn valid_when_an_author_owned_link_is_deleted_by_its_own_author() {
    let author = agent_pub_key_from_seed(7);
    mock_route_to_tagged_entry(LinkTypes::PathToEA, author.clone());

    assert_valid(validate_delete_link_ops(
        action_hash_from_seed(5),
        delete_link_action(author),
    ));
}

#[test]
fn invalid_when_an_author_owned_link_is_deleted_by_another_agent() {
    let author = agent_pub_key_from_seed(7);
    let interloper = agent_pub_key_from_seed(10);
    mock_route_to_tagged_entry(LinkTypes::PathToEA, author);

    assert_invalid_contains(
        validate_delete_link_ops(action_hash_from_seed(5), delete_link_action(interloper)),
        "may not edit the SmartAgreement",
    );
}

#[test]
fn invalid_when_an_author_owned_delete_names_the_deleter_as_its_own_base() {
    let author = agent_pub_key_from_seed(7);
    let interloper = agent_pub_key_from_seed(10);
    mock_route_to_tagged_entry(LinkTypes::PathToEA, author);

    // The shape that wins if the owner is ever sourced from the delete action
    // instead of the create-link it names.
    let action = delete_link_action_with_base(interloper.clone(), interloper.into());
    assert_invalid_contains(
        validate_delete_link_ops(action_hash_from_seed(5), action),
        "may not edit the SmartAgreement",
    );
}

#[test]
fn invalid_when_the_deleted_action_is_not_a_create_link() {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 24, LINK_TYPE_COUNT);
    let record = Record::new(
        SignedActionHashed::new_unchecked(
            create_app_action(agent_pub_key_from_seed(1)),
            Signature([0u8; 64]),
        ),
        RecordEntry::NA,
    );
    mock.expect_must_get_valid_record()
        .returning(move |_| Ok(record.clone()));
    set_hdk(mock);

    match validate_delete_link_ops(
        action_hash_from_seed(5),
        delete_link_action(agent_pub_key_from_seed(7)),
    ) {
        Ok(ValidateCallbackResult::Invalid(msg)) => assert!(
            msg.contains("must be a CreateLink"),
            "expected the not-a-create-link rejection, got {msg:?}"
        ),
        other => panic!("expected Invalid, got {other:?}"),
    }
}

#[test]
fn regression_must_get_valid_record_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    assert_host_short_circuit(validate_delete_link_ops(
        action_hash_from_seed(5),
        delete_link_action(agent_pub_key_from_seed(7)),
    ));
}
