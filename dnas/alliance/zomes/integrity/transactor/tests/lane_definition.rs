//! Validation tests for `validate_lane_definition` (create + update).
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/lane_definition/{create,update}.rs`.
//!
//! Both validators read the progenitor off `dna_info()`, which
//! `set_progenitor_dna_info` mocks, and the credit limit adjustment the lane
//! names.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::global::lanes::{
    AddressBook, CommonRAVEAgreements, CommonSpecialAgents, LaneDefinition, UnitIssuerMap,
};
use rave_engine::types::{ExecutorRules, RoleQualification, UnitIndexMap};
use transactor_integrity::entries::lane_definition::create::validate_lane_definition as validate_create_lane_definition;
use transactor_integrity::entries::lane_definition::update::validate_lane_definition as validate_update_lane_definition;

fn dummy_lane(start_us: i64, expiry_us: i64) -> LaneDefinition {
    LaneDefinition {
        effective_start_date: Timestamp::from_micros(start_us),
        expiration_date: Timestamp::from_micros(expiry_us),
        special_agents: CommonSpecialAgents {
            bridging_agent: AddressBook {
                pub_key: AgentPubKey::from_raw_36(vec![0; 36]).into(),
                address_book_data: serde_json::Value::Null,
            },
            reserver: None,
            ops_accounts: Vec::new(),
            service_infrastructure_account: None,
            unit_issuers: UnitIssuerMap::new(),
        },
        rave_agreements: CommonRAVEAgreements {
            credit_limit_adjustment: Some(credit_limit_adjustment_hash().into()),
            bridging_agreement: None,
            proof_of_service: ActionHash::from_raw_36(vec![1; 36]).into(),
        },
        additional_special_agents: Vec::new(),
        additional_rave_agreements: Vec::new(),
        service_units: UnitIndexMap::new(),
    }
}

#[test]
fn create_valid_when_well_formed() {
    let author = agent_pub_key_from_seed(110);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_records_by_hash(&mut mock, Vec::new());
    set_hdk(mock);

    let lane = dummy_lane(500, 5_000);
    let action = entry_creation_create(author, Timestamp::from_micros(1_000));

    assert_valid(validate_create_lane_definition(lane, action));
}

#[test]
fn create_invalid_when_its_credit_limit_adjustment_admits_an_unlisted_oracle() {
    for oracle in [RoleQualification::Any, RoleQualification::KYC] {
        let author = agent_pub_key_from_seed(118);
        let mut mock = MockHdkT::new();
        set_progenitor_dna_info(&mut mock, author.clone());
        expect_records_by_hash(
            &mut mock,
            vec![(
                credit_limit_adjustment_hash(),
                credit_limit_adjustment_record(oracle.clone()),
            )],
        );
        set_hdk(mock);

        let action = entry_creation_create(author, Timestamp::from_micros(1_000));

        assert_invalid_contains(
            validate_create_lane_definition(dummy_lane(500, 5_000), action),
            "does not list the agents its oracle role admits",
        );
    }
}

/// A parked link is held to the first role of its name, so every one is checked.
#[test]
fn create_invalid_when_any_oracle_role_of_its_credit_limit_adjustment_is_unlisted() {
    let author = agent_pub_key_from_seed(125);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_records_by_hash(
        &mut mock,
        vec![(
            credit_limit_adjustment_hash(),
            smart_agreement_record_with_roles(
                ExecutorRules::Any,
                vec![
                    ea_role("oracle", RoleQualification::Any),
                    ea_role(
                        "oracle",
                        RoleQualification::Authorized(vec![agent_pub_key_from_seed_32(126).into()]),
                    ),
                ],
            ),
        )],
    );
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));

    assert_invalid_contains(
        validate_create_lane_definition(dummy_lane(500, 5_000), action),
        "does not list the agents its oracle role admits",
    );
}

/// A role listing nobody admits no deposit, so it is no opening.
#[test]
fn create_valid_when_its_credit_limit_adjustment_lists_no_oracle_yet() {
    let author = agent_pub_key_from_seed(119);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_records_by_hash(
        &mut mock,
        vec![(
            credit_limit_adjustment_hash(),
            credit_limit_adjustment_record(RoleQualification::Authorized(Vec::new())),
        )],
    );
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));

    assert_valid(validate_create_lane_definition(
        dummy_lane(500, 5_000),
        action,
    ));
}

#[test]
fn create_valid_when_its_credit_limit_adjustment_has_no_oracle_role() {
    let author = agent_pub_key_from_seed(124);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_records_by_hash(
        &mut mock,
        vec![(
            credit_limit_adjustment_hash(),
            smart_agreement_record_with_roles(
                ExecutorRules::Any,
                vec![ea_role("spender", RoleQualification::Any)],
            ),
        )],
    );
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));

    assert_valid(validate_create_lane_definition(
        dummy_lane(500, 5_000),
        action,
    ));
}

/// No record mock: a lane naming no adjustment reads none.
#[test]
fn create_valid_when_it_names_no_credit_limit_adjustment() {
    let author = agent_pub_key_from_seed(120);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let mut lane = dummy_lane(500, 5_000);
    lane.rave_agreements.credit_limit_adjustment = None;
    let action = entry_creation_create(author, Timestamp::from_micros(1_000));

    assert_valid(validate_create_lane_definition(lane, action));
}

#[test]
fn create_retries_when_its_credit_limit_adjustment_cannot_be_read_yet() {
    let author = agent_pub_key_from_seed(121);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_records_by_hash(&mut mock, Vec::new());
    set_hdk(mock);

    let mut lane = dummy_lane(500, 5_000);
    lane.rave_agreements.credit_limit_adjustment = Some(action_hash_from_seed(122).into());
    let action = entry_creation_create(author, Timestamp::from_micros(1_000));

    assert_host_short_circuit(validate_create_lane_definition(lane, action));
}

#[test]
fn update_invalid_when_its_credit_limit_adjustment_admits_an_unlisted_oracle() {
    let author = agent_pub_key_from_seed(123);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_records_by_hash(
        &mut mock,
        vec![(
            credit_limit_adjustment_hash(),
            credit_limit_adjustment_record(RoleQualification::Any),
        )],
    );
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), Timestamp::from_micros(1_000));
    let original = entry_creation_create(author, Timestamp::from_micros(900));

    assert_invalid_contains(
        validate_update_lane_definition(dummy_lane(500, 5_000), action, original),
        "does not list the agents its oracle role admits",
    );
}

#[test]
fn create_invalid_when_expiry_in_past() {
    let author = agent_pub_key_from_seed(111);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let lane = dummy_lane(100, 500);
    let action = entry_creation_create(author, Timestamp::from_micros(1_000));

    assert_invalid_contains(validate_create_lane_definition(lane, action), "expiry date");
}

#[test]
fn create_invalid_when_effective_start_after_expiry() {
    let author = agent_pub_key_from_seed(112);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    set_hdk(mock);

    let lane = dummy_lane(2_000, 1_000);
    let action = entry_creation_create(author, Timestamp::from_micros(100));

    assert_invalid_contains(
        validate_create_lane_definition(lane, action),
        "effective start date",
    );
}

#[test]
fn create_invalid_when_not_created_by_progenitor() {
    let progenitor = agent_pub_key_from_seed(113);
    let other = agent_pub_key_from_seed(114);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    set_hdk(mock);

    let lane = dummy_lane(500, 5_000);
    let action = entry_creation_create(other, Timestamp::from_micros(1_000));

    assert_invalid_contains(validate_create_lane_definition(lane, action), "progenitor");
}

#[test]
fn update_invalid_when_author_differs_from_original() {
    let progenitor = agent_pub_key_from_seed(115);
    let original = agent_pub_key_from_seed(116);
    let updater = agent_pub_key_from_seed(117);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    set_hdk(mock);

    let lane = dummy_lane(500, 5_000);
    let action = entry_creation_create(updater, Timestamp::from_micros(1_000));
    let original_action = entry_creation_create(original, Timestamp::from_micros(1_000));

    assert_invalid_contains(
        validate_update_lane_definition(lane, action, original_action),
        "same agent",
    );
}
