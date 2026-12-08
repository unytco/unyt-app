//! Validation tests for who may tag and untag an entry.
//!
//! Source: `src/permission_space.rs`, reached from `links/create_link.rs` and `links/delete_link.rs`.
//!
//! Both sides run here because a grant one side refuses is worse than none: an editor who can add a
//! tag but not remove it leaves the entry permanently mistagged. The space is read off the target
//! entry, never the link tag, which the link's author writes and an attacker therefore controls.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{
    CodeTemplate, DataBlob, LinkTypes, MigrationConfig, PermissionSpace, SmartAgreement, Tags,
};
use transactor_integrity::links::create_link::validate_create_link;
use transactor_integrity::links::delete_link::validate_delete_link;

const TAG_LINKS: [LinkTypes; 3] = [
    LinkTypes::PathToCT,
    LinkTypes::PathToEA,
    LinkTypes::PathToDataBlob,
];

/// The tag these links are filed under, and the prefix its first three
/// characters spell.
const TAG: &str = "invoicing";
const TAG_PREFIX: &str = "inv";

fn target_hash() -> ActionHash {
    action_hash_from_seed(40)
}

/// The prefix path `Tags::create_tag` files this link at. The base is bound to
/// the tag it carries, so a fixture only reaches the permission check when its
/// base is the one its tag spells.
fn tag_base(link_type: LinkTypes) -> AnyLinkableHash {
    let root = match link_type {
        LinkTypes::PathToCT => <CodeTemplate as Tags>::root_prefix(),
        LinkTypes::PathToEA => <SmartAgreement as Tags>::root_prefix(),
        LinkTypes::PathToDataBlob => <DataBlob as Tags>::root_prefix(),
        other => panic!("{other:?} is not a tag link"),
    };
    Path::from(format!("{root}.public.{TAG_PREFIX}"))
        .path_entry_hash()
        .expect("hash the prefix path")
        .into()
}

fn gd_hash() -> ActionHash {
    action_hash_from_seed(41)
}

fn tagged_record(link_type: LinkTypes, owner: AgentPubKey, permissions: PermissionSpace) -> Record {
    let at = |entry| record_with_app_entry_at_slot(link_type, owner.clone(), entry);
    match link_type {
        LinkTypes::PathToCT => at(Entry::try_from(dummy_code_template(permissions))
            .expect("serialize CodeTemplate into Entry")),
        LinkTypes::PathToEA => {
            let mut sa = dummy_smart_agreement(action_hash_from_seed(42));
            sa.permissions = permissions;
            at(Entry::try_from(sa).expect("serialize SmartAgreement into Entry"))
        }
        LinkTypes::PathToDataBlob => {
            let mut blob = DataBlob::new(Vec::new(), None, Vec::new());
            blob.permissions = permissions;
            at(Entry::try_from(blob).expect("serialize DataBlob into Entry"))
        }
        other => panic!("{other:?} carries no permission space"),
    }
}

fn record_with_app_entry_at_slot(link_type: LinkTypes, owner: AgentPubKey, entry: Entry) -> Record {
    let ts = Timestamp::from_micros(1);
    match link_type {
        LinkTypes::PathToCT => record_with_app_entry_at::<CodeTemplate>(owner, ts, 1, entry),
        LinkTypes::PathToEA => record_with_app_entry_at::<SmartAgreement>(owner, ts, 1, entry),
        LinkTypes::PathToDataBlob => record_with_app_entry_at::<DataBlob>(owner, ts, 1, entry),
        other => panic!("{other:?} carries no permission space"),
    }
}

/// Resolve the tagged entry, and the global definition a `Global` space names. Both go through one
/// expectation because `expect_records_by_hash` matches every fetch.
fn mock_resolving(record: Record, progenitor: AgentPubKey) {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    expect_records_by_hash(
        &mut mock,
        vec![
            (target_hash(), record),
            (
                gd_hash(),
                global_definition_record(test_global_definition_with_window(
                    MigrationConfig::default(),
                    0,
                    i64::MAX,
                )),
            ),
        ],
    );
    set_hdk(mock);
}

fn create_link_action(author: AgentPubKey, link_type: LinkTypes) -> TypedAction<CreateLinkData> {
    TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(100),
            action_seq: 2,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: tag_base(link_type),
            target_address: target_hash().into(),
            zome_index: 0.into(),
            link_type: LinkType(link_type_index(link_type)),
            tag: LinkTag::new(TAG.as_bytes().to_vec()),
        },
    }
}

fn delete_link_action(author: AgentPubKey) -> TypedAction<DeleteLinkData> {
    TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(101),
            action_seq: 3,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: DeleteLinkData {
            base_address: entry_hash_from_seed(3).into(),
            link_add_address: action_hash_from_seed(5),
        },
    }
}

fn tagging(link_type: LinkTypes, author: AgentPubKey) -> ExternResult<ValidateCallbackResult> {
    let action = create_link_action(author, link_type);
    validate_create_link(
        action.base_address.clone(),
        action.target_address.clone(),
        action.tag.clone(),
        link_type,
        action,
    )
}

fn untagging(link_type: LinkTypes, author: AgentPubKey) -> ExternResult<ValidateCallbackResult> {
    validate_delete_link(
        create_link_action(agent_pub_key_from_seed(9), link_type),
        link_type,
        delete_link_action(author),
    )
}

#[test]
fn a_default_space_entry_is_tagged_and_untagged_by_its_own_author() {
    let owner = agent_pub_key_from_seed(7);

    for link_type in TAG_LINKS {
        mock_resolving(
            tagged_record(link_type, owner.clone(), PermissionSpace::Default),
            agent_pub_key_from_seed(8),
        );

        assert_valid(tagging(link_type, owner.clone()));
        assert_valid(untagging(link_type, owner.clone()));
    }
}

#[test]
fn a_default_space_entry_refuses_another_agent_on_both_sides() {
    let owner = agent_pub_key_from_seed(7);
    let interloper = agent_pub_key_from_seed(10);

    for link_type in TAG_LINKS {
        mock_resolving(
            tagged_record(link_type, owner.clone(), PermissionSpace::Default),
            agent_pub_key_from_seed(8),
        );

        assert_invalid_contains(tagging(link_type, interloper.clone()), "may not edit the");
        assert_invalid_contains(untagging(link_type, interloper.clone()), "may not edit the");
    }
}

#[test]
fn a_global_space_entry_admits_the_editor_it_names_on_both_sides() {
    let owner = agent_pub_key_from_seed(7);
    let editor = global_special_agent();

    for link_type in TAG_LINKS {
        mock_resolving(
            tagged_record(
                link_type,
                owner.clone(),
                PermissionSpace::Global(Some(gd_hash())),
            ),
            agent_pub_key_from_seed(8),
        );

        assert_valid(tagging(link_type, editor.clone()));
        assert_valid(untagging(link_type, editor.clone()));
    }
}

#[test]
fn a_global_space_entry_still_refuses_an_agent_it_does_not_name() {
    let owner = agent_pub_key_from_seed(7);
    let interloper = agent_pub_key_from_seed(10);

    for link_type in TAG_LINKS {
        mock_resolving(
            tagged_record(
                link_type,
                owner.clone(),
                PermissionSpace::Global(Some(gd_hash())),
            ),
            agent_pub_key_from_seed(8),
        );

        assert_invalid_contains(tagging(link_type, interloper.clone()), "may not edit the");
        assert_invalid_contains(untagging(link_type, interloper.clone()), "may not edit the");
    }
}

#[test]
fn the_progenitor_may_tag_and_untag_anything() {
    let owner = agent_pub_key_from_seed(7);
    let progenitor = agent_pub_key_from_seed(11);

    for link_type in TAG_LINKS {
        mock_resolving(
            tagged_record(link_type, owner.clone(), PermissionSpace::Default),
            progenitor.clone(),
        );

        assert_valid(tagging(link_type, progenitor.clone()));
        assert_valid(untagging(link_type, progenitor.clone()));
    }
}

#[test]
fn a_tag_link_targeting_a_different_entry_type_is_refused() {
    let owner = agent_pub_key_from_seed(7);
    mock_resolving(
        tagged_record(LinkTypes::PathToEA, owner.clone(), PermissionSpace::Default),
        agent_pub_key_from_seed(8),
    );

    assert_invalid_contains(
        tagging(LinkTypes::PathToCT, owner.clone()),
        "entry def index",
    );
    assert_invalid_contains(untagging(LinkTypes::PathToCT, owner), "entry def index");
}

#[test]
fn regression_an_unresolved_target_propagates_host_short_circuit() {
    // The blast radius of getting this wrong: a peer who has simply not gossiped the entry yet
    // would be judged unauthorised, permanently, instead of the fetch being retried.
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(8));
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let owner = agent_pub_key_from_seed(7);
    assert_host_short_circuit(tagging(LinkTypes::PathToCT, owner.clone()));
    assert_host_short_circuit(untagging(LinkTypes::PathToCT, owner));
}

#[test]
fn regression_an_unresolved_global_definition_propagates_host_short_circuit() {
    let owner = agent_pub_key_from_seed(7);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(8));
    expect_records_by_hash(
        &mut mock,
        vec![(
            target_hash(),
            tagged_record(
                LinkTypes::PathToCT,
                owner.clone(),
                PermissionSpace::Global(Some(gd_hash())),
            ),
        )],
    );
    set_hdk(mock);

    assert_host_short_circuit(tagging(LinkTypes::PathToCT, owner.clone()));
    assert_host_short_circuit(untagging(LinkTypes::PathToCT, owner));
}
