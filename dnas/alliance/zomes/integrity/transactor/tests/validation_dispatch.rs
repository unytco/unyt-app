//! Tests for the `validate` callback's own op-dispatch wiring.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/validation.rs`.
//!
//! Every other test file calls a leaf validator directly with hand-built arguments,
//! so which part of an op feeds which parameter is covered nowhere else. For a
//! delete the two halves disagree — the delete action carries its own
//! `base_address`, while `target_address` exists only on the create-link being
//! deleted — and both are `AnyLinkableHash`, so reading the wrong one compiles.
//! Only the assigned executor (the original link's `target_address`) may delete a
//! parked link, so that mis-read breaks a real rule.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{LinkTypes, SmartAgreement};
use transactor_integrity::validation::validate;

fn role_tag() -> LinkTag {
    LinkTag(parked_data_tag("role", None, serde_json::Value::Null))
}

/// The create-link being deleted: base is the agreement, target is the executor.
fn original_create_link(agreement: ActionHash, executor: AgentPubKey) -> Action {
    TypedAction {
        header: ActionHeader {
            author: agent_pub_key_from_seed(1),
            timestamp: Timestamp::from_micros(0),
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: agreement.into(),
            target_address: executor.into(),
            zome_index: 0.into(),
            link_type: LinkType(link_type_index(LinkTypes::ParkedData)),
            tag: role_tag(),
        },
    }
    .into()
}

/// A tag link, whose delete rule reads the permission space of the entry it targets. The parked
/// cases stop at `target_address`, so nothing else here proves the op's `original_action` reaches
/// a rule that fetches through it.
fn tag_create_link() -> Action {
    TypedAction {
        header: ActionHeader {
            author: agent_pub_key_from_seed(1),
            timestamp: Timestamp::from_micros(0),
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: entry_hash_from_seed(3).into(),
            target_address: tagged_target_hash().into(),
            zome_index: 0.into(),
            link_type: LinkType(link_type_index(LinkTypes::PathToEA)),
            tag: LinkTag(vec![]),
        },
    }
    .into()
}

fn delete_link_op(create_link: Action, deleter: AgentPubKey) -> Op {
    // Mirrors the create-link's own base, deliberately not the agent its rule names.
    let base_address = create_link
        .clone()
        .try_into()
        .map(|c: TypedAction<CreateLinkData>| c.base_address.clone())
        .expect("create link");
    delete_link_op_with_base(create_link, deleter, base_address)
}

/// A delete whose own `base_address` is chosen by its author. Holochain does not
/// sys-validate it against the create-link's, so it is attacker-controlled input.
fn delete_link_op_with_base(
    create_link: Action,
    deleter: AgentPubKey,
    base_address: AnyLinkableHash,
) -> Op {
    let delete: Action = TypedAction {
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
    .into();
    Op::DeleteLink(hdi::prelude::DeleteLink {
        delete_link: SignedActionHashed::new_unchecked(delete, Signature([0u8; 64])),
        create_link,
    })
}

fn mock_with_zome_info() {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 24, LINK_TYPE_COUNT);
    set_hdk(mock);
}

fn tagged_target_hash() -> ActionHash {
    action_hash_from_seed(40)
}

fn mock_resolving_tagged_target(owner: AgentPubKey) {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 24, LINK_TYPE_COUNT);
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(99));
    expect_records_by_hash(
        &mut mock,
        vec![(
            tagged_target_hash(),
            record_with_app_entry_at::<SmartAgreement>(
                owner,
                Timestamp::from_micros(1),
                1,
                Entry::try_from(dummy_smart_agreement(action_hash_from_seed(42)))
                    .expect("serialize SmartAgreement into Entry"),
            ),
        )],
    );
    set_hdk(mock);
}

#[test]
fn valid_when_parked_link_is_deleted_by_the_assigned_executor() {
    mock_with_zome_info();
    let executor = agent_pub_key_from_seed(7);
    let create_link = original_create_link(action_hash_from_seed(3), executor.clone());

    assert!(
        matches!(
            validate(delete_link_op(create_link, executor)),
            Ok(ValidateCallbackResult::Valid)
        ),
        "the assigned executor must be allowed to delete their parked link"
    );
}

#[test]
fn invalid_when_parked_link_is_deleted_by_a_non_executor() {
    mock_with_zome_info();
    let executor = agent_pub_key_from_seed(7);
    let interloper = agent_pub_key_from_seed(8);
    let create_link = original_create_link(action_hash_from_seed(3), executor);

    match validate(delete_link_op(create_link, interloper)) {
        Ok(ValidateCallbackResult::Invalid(msg)) => {
            assert!(
                msg.contains("assigned executor"),
                "expected the executor-only rule to reject, got {msg:?}"
            );
        }
        other => panic!("expected Invalid, got {other:?}"),
    }
}

#[test]
fn valid_when_a_tag_link_is_deleted_by_its_targets_permitted_editor() {
    let owner = agent_pub_key_from_seed(7);
    mock_resolving_tagged_target(owner.clone());

    assert!(
        matches!(
            validate(delete_link_op(tag_create_link(), owner)),
            Ok(ValidateCallbackResult::Valid)
        ),
        "the agent its target's permission space admits must be allowed to untag it"
    );
}

#[test]
fn invalid_when_a_tag_link_is_deleted_by_an_agent_its_target_does_not_admit() {
    mock_resolving_tagged_target(agent_pub_key_from_seed(7));

    match validate(delete_link_op(
        tag_create_link(),
        agent_pub_key_from_seed(8),
    )) {
        Ok(ValidateCallbackResult::Invalid(msg)) => assert!(
            msg.contains("may not edit the SmartAgreement"),
            "expected the permission rule to reject, got {msg:?}"
        ),
        other => panic!("expected Invalid, got {other:?}"),
    }
}

#[test]
fn invalid_when_the_deletes_own_base_address_names_the_deleter() {
    mock_with_zome_info();
    let executor = agent_pub_key_from_seed(7);
    let interloper = agent_pub_key_from_seed(8);
    let create_link = original_create_link(action_hash_from_seed(3), executor);

    // The interloper points the delete's own base_address at themselves — the shape that
    // wins if the executor is ever sourced from the delete instead of the create-link.
    let op = delete_link_op_with_base(create_link, interloper.clone(), interloper.into());

    match validate(op) {
        Ok(ValidateCallbackResult::Invalid(msg)) => {
            assert!(
                msg.contains("assigned executor"),
                "expected the executor-only rule to reject, got {msg:?}"
            );
        }
        other => panic!("expected Invalid, got {other:?}"),
    }
}

/// 2048 properties named by 40-byte keys, 0.45 of the decode budget: two fit
/// one entry, three do not.
fn heavy_schema() -> serde_json::Value {
    let properties: serde_json::Map<String, serde_json::Value> = (0..2048)
        .map(|at| {
            (
                format!("{at:0>40}"),
                serde_json::json!({ "type": "string" }),
            )
        })
        .collect();
    serde_json::json!({ "type": "object", "properties": properties })
}

fn create_code_template_op(heavy_values: usize) -> Op {
    let mut template = dummy_code_template(rave_engine::types::PermissionSpace::Default);
    let mut values = [
        &mut template.agreement_definition_input.0,
        &mut template.runtime_input_signature,
        &mut template.output_signature,
    ];
    for value in values.iter_mut().take(heavy_values) {
        **value = heavy_schema();
    }
    let entry = Entry::try_from(template).expect("serialize CodeTemplate into Entry");
    Op::CreateRecord(CreateRecord {
        record: record_with_app_entry::<rave_engine::types::CodeTemplate>(entry),
    })
}

#[test]
fn invalid_when_an_entrys_values_together_compare_past_the_decode_budget() {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 24, LINK_TYPE_COUNT);
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(200));
    set_hdk(mock);
    assert_valid(validate(create_code_template_op(2)));

    let refused = validate(create_code_template_op(3)).expect_err("refused at decode");
    match rave_engine::utils::invalid_or_host_error(refused) {
        Ok(ValidateCallbackResult::Invalid(msg)) => assert!(
            msg.contains("bytes of object keys"),
            "expected the decode budget to refuse, got {msg:?}"
        ),
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert_valid(validate(create_code_template_op(2)));
}
