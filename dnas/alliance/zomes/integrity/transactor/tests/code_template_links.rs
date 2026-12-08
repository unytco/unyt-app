//! Validation tests for the `code_template` link validators.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/links/code_template_links.rs`.
//!
//! Both validators fetch the target through `get_attached_record(...)`, which
//! wraps `must_get_valid_record`. The Phase 1 contract is that
//! `HostShortCircuit` from those calls propagates as `Err(_)` rather than
//! collapsing to `Ok(Invalid(_))`.
//!
//! `CodeTemplateToSmartAgreements` binds the base to the template the target
//! agreement names. Both consumers of that link take element zero of an
//! unordered `get_links`, so a link from a template the agreement does not name
//! decides which code the app runs.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use transactor_integrity::links::code_template_links::{
    validate_create_link_all_code_templates, validate_create_link_code_template_to_smart_agreements,
};
use transactor_integrity::prelude::CODE_TEMPLATE_LIB_PATH;

fn dummy_create_link(author: AgentPubKey) -> TypedAction<CreateLinkData> {
    TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(0),
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: action_hash_from_seed(1).into(),
            target_address: action_hash_from_seed(2).into(),
            zome_index: 0.into(),
            link_type: 0.into(),
            tag: ().into(),
        },
    }
}

/// The anchor `handle_create_code_template` writes `AllCodeTemplates` at.
fn code_template_lib_base() -> AnyLinkableHash {
    CODE_TEMPLATE_LIB_PATH
        .path_entry_hash()
        .expect("hash the code template lib path")
        .into()
}

#[test]
fn ct_to_sa_regression_get_attached_record_propagates_host_short_circuit() {
    // `get_attached_record(target_address)` is the only host-call site
    // in `validate_create_link_code_template_to_smart_agreements`. Any
    // `HostShortCircuit` from `must_get_valid_record` must propagate.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let action = dummy_create_link(agent_pub_key_from_seed(50));

    assert_host_short_circuit(validate_create_link_code_template_to_smart_agreements(
        action,
        action_hash_from_seed(1).into(),
        action_hash_from_seed(2).into(),
    ));
}

#[test]
fn all_ct_regression_get_attached_record_propagates_host_short_circuit() {
    // Same regression contract for `validate_create_link_all_code_templates`,
    // which calls `get_attached_record(target_address)`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let action = dummy_create_link(agent_pub_key_from_seed(51));

    assert_host_short_circuit(validate_create_link_all_code_templates(
        action,
        code_template_lib_base(),
        action_hash_from_seed(2).into(),
        &[code_template_lib_base()],
    ));
}

/// The base the coordinator writes: `create_link(smart_agreement.code_template_id,
/// smart_agreement_hash, ...)` in `handle_create_smart_agreement`.
#[test]
fn ct_to_sa_accepts_the_template_the_agreement_names() {
    let author = agent_pub_key_from_seed(50);
    let code_template = action_hash_from_seed(21);
    let agreement_hash = action_hash_from_seed(22);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            agreement_hash.clone(),
            smart_agreement_record_by(author.clone(), code_template.clone()),
        )],
    );
    set_hdk(mock);

    assert_valid(validate_create_link_code_template_to_smart_agreements(
        dummy_create_link(author),
        code_template.into(),
        agreement_hash.into(),
    ));
}

/// The top-ranked finding of the audit: both consumers take element zero of an
/// unordered `get_links`, so an attacker linking their own template to their own
/// agreement decides which code that agreement runs.
#[test]
fn ct_to_sa_refuses_a_template_the_agreement_does_not_name() {
    let author = agent_pub_key_from_seed(50);
    let agreement_hash = action_hash_from_seed(22);
    let attacker_template = action_hash_from_seed(98);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            agreement_hash.clone(),
            smart_agreement_record_by(author.clone(), action_hash_from_seed(21)),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_create_link_code_template_to_smart_agreements(
            dummy_create_link(author),
            attacker_template.into(),
            agreement_hash.into(),
        ),
        "is not the base the SmartAgreement names",
    );
}

/// `AllCodeTemplates` is written at one fixed anchor, so any other base is a
/// place its producer never writes.
#[test]
fn all_ct_accepts_the_code_template_lib_anchor() {
    let author = agent_pub_key_from_seed(51);
    let template_hash = action_hash_from_seed(23);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            template_hash.clone(),
            code_template_record_by(author.clone()),
        )],
    );
    set_hdk(mock);

    assert_valid(validate_create_link_all_code_templates(
        dummy_create_link(author),
        code_template_lib_base(),
        template_hash.into(),
        &[code_template_lib_base()],
    ));
}

#[test]
fn all_ct_refuses_a_base_that_is_not_the_anchor() {
    let author = agent_pub_key_from_seed(51);
    let template_hash = action_hash_from_seed(23);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            template_hash.clone(),
            code_template_record_by(author.clone()),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_create_link_all_code_templates(
            dummy_create_link(author.clone()),
            author.into(),
            template_hash.into(),
            &[code_template_lib_base()],
        ),
        "is not a base this link type is written at",
    );
}

/// `AllMyCodeTemplates` shares the validator but is written at the author's own
/// key, so the permitted set is what separates the two types.
#[test]
fn all_my_ct_accepts_the_authors_own_key() {
    let author = agent_pub_key_from_seed(51);
    let template_hash = action_hash_from_seed(23);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            template_hash.clone(),
            code_template_record_by(author.clone()),
        )],
    );
    set_hdk(mock);

    assert_valid(validate_create_link_all_code_templates(
        dummy_create_link(author.clone()),
        author.clone().into(),
        template_hash.into(),
        &[author.into()],
    ));
}

#[test]
fn all_my_ct_refuses_another_agents_key() {
    let author = agent_pub_key_from_seed(51);
    let victim = agent_pub_key_from_seed(52);
    let template_hash = action_hash_from_seed(23);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            template_hash.clone(),
            code_template_record_by(author.clone()),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_create_link_all_code_templates(
            dummy_create_link(author.clone()),
            victim.into(),
            template_hash.into(),
            &[author.into()],
        ),
        "is not a base this link type is written at",
    );
}
