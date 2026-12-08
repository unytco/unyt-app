//! Validation tests for `validate_create_link_smart_agreement_to_raves`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/links/ea_to_rave_links.rs`.
//!
//! The validator calls `get_attached_record(...)` on the target; the Phase 1
//! contract is that any `HostShortCircuit` from `must_get_valid_record`
//! propagates as `Err(_)`. The base is bound to the field the target RAVE
//! names, so it costs no fetch of its own.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use transactor_integrity::links::ea_to_rave_links::validate_create_link_smart_agreement_to_raves;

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

#[test]
fn regression_get_attached_record_propagates_host_short_circuit() {
    // The only host-call site in `validate_create_link_smart_agreement_to_raves`
    // is `get_attached_record(target_address)`. `HostShortCircuit` must
    // propagate, not collapse to `Invalid`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let action = dummy_create_link(agent_pub_key_from_seed(60));

    assert_host_short_circuit(validate_create_link_smart_agreement_to_raves(
        action,
        action_hash_from_seed(1).into(),
        action_hash_from_seed(2).into(),
    ));
}

/// The base the coordinator writes: `create_link(e.ea_id, rave_hash, ...)` in
/// `handle_execute`, where the committed RAVE sets `smart_agreement: data.ea_id`
/// from that same value.
#[test]
fn sa_to_rave_accepts_the_agreement_the_rave_names() {
    let author = agent_pub_key_from_seed(60);
    let agreement = action_hash_from_seed(11);
    let rave_hash = action_hash_from_seed(12);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            rave_hash.clone(),
            rave_record_by(author.clone(), agreement.clone()),
        )],
    );
    set_hdk(mock);

    assert_valid(validate_create_link_smart_agreement_to_raves(
        dummy_create_link(author),
        agreement.into(),
        rave_hash.into(),
    ));
}

/// Without this the link marks an agreement run that the RAVE never names, and
/// `SmartAgreementToRAVEs` cannot be deleted, so a one-time-run agreement stays
/// fulfilled with no recovery.
#[test]
fn sa_to_rave_refuses_an_agreement_the_rave_does_not_name() {
    let author = agent_pub_key_from_seed(60);
    let rave_hash = action_hash_from_seed(12);
    let victim_agreement = action_hash_from_seed(99);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            rave_hash.clone(),
            rave_record_by(author.clone(), action_hash_from_seed(11)),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_create_link_smart_agreement_to_raves(
            dummy_create_link(author),
            victim_agreement.into(),
            rave_hash.into(),
        ),
        "is not the base the RAVE names",
    );
}

/// A target that is not an action hash is attacker-chosen input, so it settles as
/// a verdict rather than a host failure the conductor would retry.
#[test]
fn sa_to_rave_refuses_a_target_that_is_not_an_action_hash() {
    let author = agent_pub_key_from_seed(60);

    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    assert_invalid_contains(
        validate_create_link_smart_agreement_to_raves(
            dummy_create_link(author.clone()),
            action_hash_from_seed(11).into(),
            author.into(),
        ),
        "must be an action hash naming a RAVE",
    );
}
