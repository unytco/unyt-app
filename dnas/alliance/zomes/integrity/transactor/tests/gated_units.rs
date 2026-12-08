//! Who puts a gated Rated or Nameable unit into circulation: its issuers, by
//! parking it, and nobody through a RAVE allocation no parked source funds.
//!
//! Sources: `crates/rave_engine/src/types/units.rs` (`unit_issuers`),
//! `dnas/alliance/zomes/integrity/transactor/src/states/tx_processor.rs` and
//! `dnas/alliance/zomes/integrity/transactor/src/entries/rave/create.rs`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{
    Allocation, CodeTemplate, GlobalDefinition, GlobalDefinitionExt, LaneDefinition, Ledger,
    LinkTypes, MeasurementUnitProperties, MigrationConfig, NameableUnitProperties, Payload,
    PermissionSpace, RAVEInput, RAVEInputHandler, RAVEOutput, RatedUnitProperties,
    StateSummaryFunction, TxStateManager, UnitDefinition, UnitMap, UnytType, RAVE,
};
use serde_json::json;
use std::collections::BTreeMap;
use transactor_integrity::entries::rave::validate_gated_allocations;
use transactor_integrity::prelude::{validate_create_rave, TxProcessor};

fn global_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![150; 32])
}

fn lane_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![151; 32])
}

fn other_lane_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![157; 32])
}

fn rated_unit_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![152; 32])
}

fn nameable_unit_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![153; 32])
}

fn measurement_unit_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![154; 32])
}

fn agreement_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![155; 32])
}

fn code_template_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![156; 32])
}

fn issuer() -> AgentPubKey {
    agent_pub_key_from_seed_32(160)
}

fn lane_issuer() -> AgentPubKey {
    agent_pub_key_from_seed_32(161)
}

fn stranger() -> AgentPubKey {
    agent_pub_key_from_seed_32(162)
}

fn unit_of(unit_type: UnytType) -> UnitDefinition {
    UnitDefinition {
        unit_type,
        ..Default::default()
    }
}

fn rated() -> UnitDefinition {
    unit_of(UnytType::RatedUnit(RatedUnitProperties {
        range: None,
        summary_function: StateSummaryFunction::List,
    }))
}

fn nameable() -> UnitDefinition {
    unit_of(UnytType::NameableUnit(NameableUnitProperties {
        dictionary: BTreeMap::new(),
        carry_forward: true,
        expiration_duration: None,
    }))
}

fn measurement() -> UnitDefinition {
    unit_of(UnytType::MeasurementUnit(MeasurementUnitProperties {
        precision: zfuel::fuel::Precision::DEFAULT,
    }))
}

/// Unit 1 rated and 2 nameable, both gated to [`issuer`]; 3 rated and listed
/// nowhere; 5 a measurement, listed; 6, which only the lane defines, listed.
fn global_definition() -> GlobalDefinition {
    let mut gd = test_global_definition_with_window(MigrationConfig::default(), 0, i64::MAX);
    for (index, unit) in [
        ("1", rated_unit_hash()),
        ("2", nameable_unit_hash()),
        ("3", rated_unit_hash()),
        ("5", measurement_unit_hash()),
    ] {
        gd.lane_def
            .service_units
            .0
            .insert(index.to_string(), unit.into());
    }
    gd.lane_def.special_agents.unit_issuers = ["1", "2", "5", "6"]
        .into_iter()
        .map(|index| (index.to_string(), vec![issuer().into()]))
        .collect();
    gd
}

/// Units 4 and 6, rated, gated to [`lane_issuer`], who it also lists for
/// units 1 and 3, which the global definition defines.
fn lane() -> LaneDefinition {
    let mut lane = test_lane_definition_with_window(0, i64::MAX);
    for index in ["4", "6"] {
        lane.service_units
            .0
            .insert(index.to_string(), rated_unit_hash().into());
    }
    lane.special_agents.unit_issuers = ["1", "3", "4", "6"]
        .into_iter()
        .map(|index| (index.to_string(), vec![lane_issuer().into()]))
        .collect();
    lane
}

/// A second lane gating unit 4, to [`stranger`].
fn other_lane() -> LaneDefinition {
    let mut lane = test_lane_definition_with_window(0, i64::MAX);
    lane.special_agents.unit_issuers = BTreeMap::from([("4".to_string(), vec![stranger().into()])]);
    lane
}

/// Installs the definitions and `extra`, over a chain at genesis.
fn serve_network(extra: Vec<(ActionHash, Record)>) {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_must_get_agent_activity_at_genesis(&mut mock);
    let mut records = vec![
        (
            global_definition_hash(),
            global_definition_record(global_definition()),
        ),
        (lane_hash(), lane_definition_record(lane())),
        (other_lane_hash(), lane_definition_record(other_lane())),
        (rated_unit_hash(), unit_definition_record(rated())),
        (nameable_unit_hash(), unit_definition_record(nameable())),
        (
            measurement_unit_hash(),
            unit_definition_record(measurement()),
        ),
    ];
    records.extend(extra);
    expect_records_by_hash(&mut mock, records);
    set_hdk(mock);
}

// ---------------------------------------------------------------------------
// Parking: the global list decides a unit it names, and a unit only lanes
// name is parked by the issuers they list.
// ---------------------------------------------------------------------------

/// `author` parks one of `index` to [`agreement_hash`], citing `lanes`, with the
/// ledger and fee that parking leaves, so issuance is all that can refuse it.
fn parking(author: AgentPubKey, index: u32, lanes: Vec<ActionHash>) -> ExternResult<()> {
    serve_network(Vec::new());
    let amount = UnitMap::from(vec![(index, "1")]);
    let state = TxStateManager::ParkedLink {
        amount: amount.clone(),
        agreement: agreement_hash(),
    };
    let left = state.update_ledger(
        author.clone(),
        &Ledger::empty(),
        &lanes,
        &GlobalDefinitionExt::must_get(&global_definition_hash())?,
    )?;
    TxProcessor {
        state,
        amount,
        fee: left.fee,
        payload: Payload::None,
        timestamp: Timestamp::from_micros(1),
        ledger: left.ledger,
        global_definition: global_definition_hash(),
        lane_definitions: lanes,
        executor: None,
    }
    .validate_ledger(
        &mut TestChain::new(author.clone()).walk(),
        create_app_action(author),
        false,
    )
}

fn not_an_issuer_of(index: u32) -> String {
    format!("is not allowed to issue unit index {index}")
}

#[test]
fn a_lane_cannot_widen_who_parks_a_globally_gated_unit() {
    for index in [1, 6] {
        assert_eq!(parking(issuer(), index, vec![lane_hash()]), Ok(()));
        assert_errs_containing(
            parking(lane_issuer(), index, vec![lane_hash()]),
            &not_an_issuer_of(index),
        );
    }
}

#[test]
fn a_unit_only_a_named_lane_gates_is_parked_by_its_issuers() {
    assert_eq!(parking(lane_issuer(), 4, vec![lane_hash()]), Ok(()));
    assert_errs_containing(
        parking(stranger(), 4, vec![lane_hash()]),
        &not_an_issuer_of(4),
    );
    assert_errs_containing(
        parking(issuer(), 4, vec![lane_hash()]),
        &not_an_issuer_of(4),
    );
    // Its definition is the lane's, so leaving the lane out does not open it.
    assert_errs_containing(
        parking(stranger(), 4, Vec::new()),
        "unable to find the service unit definition for the index: 4",
    );
}

#[test]
fn a_unit_several_named_lanes_gate_is_parked_by_the_issuers_of_each() {
    for lanes in [
        vec![lane_hash(), other_lane_hash()],
        vec![other_lane_hash(), lane_hash()],
    ] {
        assert_eq!(parking(lane_issuer(), 4, lanes.clone()), Ok(()));
        assert_eq!(parking(stranger(), 4, lanes.clone()), Ok(()));
        assert_errs_containing(parking(issuer(), 4, lanes), &not_an_issuer_of(4));
    }
}

/// Leaving the lane out would open it again, so the lane's list for it is
/// not read.
#[test]
fn a_unit_the_global_definition_leaves_open_is_parked_by_anyone() {
    assert_eq!(parking(stranger(), 3, vec![lane_hash()]), Ok(()));
    assert_eq!(parking(stranger(), 3, Vec::new()), Ok(()));
}

// ---------------------------------------------------------------------------
// Allocating: each gated value is one parked source's value of that unit.
// ---------------------------------------------------------------------------

/// An output paying each of `allocations` to the receiver beside it.
fn paying(allocations: &[(AgentPubKey, &[(u32, &str)])]) -> RAVEOutput {
    RAVEOutput {
        unyt_allocation: Some(
            allocations
                .iter()
                .map(|(receiver, amounts)| Allocation {
                    receiver: receiver.clone().into(),
                    amounts: UnitMap::from(amounts.to_vec()),
                    sources: Vec::new(),
                })
                .collect(),
        ),
        ..Default::default()
    }
}

/// A receiver of its own for each allocation.
fn receiver(allocation: usize) -> AgentPubKey {
    agent_pub_key_from_seed_32(170 + allocation as u8)
}

fn parked(sources: &[&[(u32, &str)]]) -> Vec<UnitMap> {
    sources
        .iter()
        .map(|amount| UnitMap::from(amount.to_vec()))
        .collect()
}

fn allocating(
    sources: &[&[(u32, &str)]],
    allocations: &[&[(u32, &str)]],
    lanes: Vec<ActionHash>,
) -> ExternResult<ValidateCallbackResult> {
    let each_to_its_own: Vec<_> = allocations
        .iter()
        .enumerate()
        .map(|(allocation, amounts)| (receiver(allocation), *amounts))
        .collect();
    allocating_to(sources, &each_to_its_own, lanes)
}

fn allocating_to(
    sources: &[&[(u32, &str)]],
    allocations: &[(AgentPubKey, &[(u32, &str)])],
    lanes: Vec<ActionHash>,
) -> ExternResult<ValidateCallbackResult> {
    validate_gated_allocations(
        &parked(sources),
        &global_definition_hash(),
        &lanes,
        &paying(allocations),
    )
}

fn unfunded(index: u32) -> String {
    format!("of gated unit {index} without a parked source of exactly that value")
}

#[test]
fn a_gated_value_no_parked_source_carries_is_refused() {
    serve_network(Vec::new());
    for index in [1, 2] {
        assert_invalid_contains(
            allocating(&[], &[&[(index, "1")]], Vec::new()),
            &unfunded(index),
        );
        assert_invalid_contains(
            allocating(&[&[(index, "2")]], &[&[(index, "1")]], Vec::new()),
            &unfunded(index),
        );
    }
}

/// Matched whole, so no definition is read: the mock serves nothing.
#[test]
fn a_gated_value_one_parked_source_carries_is_allocated() {
    set_hdk(MockHdkT::new());
    assert_valid(allocating(
        &[&[(0, "7"), (1, "3")], &[(2, "1")]],
        &[&[(2, "1")], &[(0, "7"), (1, "3")]],
        vec![lane_hash()],
    ));
}

#[test]
fn a_gated_value_is_not_funded_by_another_units_equal_value() {
    serve_network(Vec::new());
    for other in [0, 2, 3] {
        assert_invalid_contains(
            allocating(&[&[(other, "1")]], &[&[(1, "1")]], Vec::new()),
            &unfunded(1),
        );
    }
}

#[test]
fn a_gated_value_summed_split_or_paid_twice_is_refused() {
    serve_network(Vec::new());
    let summed = allocating(&[&[(1, "1")], &[(1, "2")]], &[&[(1, "3")]], Vec::new());
    let split = allocating(&[&[(1, "3")]], &[&[(1, "1")], &[(1, "2")]], Vec::new());
    let twice = allocating(&[&[(1, "3")]], &[&[(1, "3")], &[(1, "3")]], Vec::new());
    for verdict in [summed, split, twice] {
        assert_invalid_contains(verdict, &unfunded(1));
    }
}

/// A receipt collects the sum of its receiver's allocations, so two values
/// paid to one receiver are one value, and a negative one beside a funded one
/// masks nothing.
#[test]
fn a_receivers_gated_values_are_matched_as_its_receipt_sums_them() {
    serve_network(Vec::new());
    let one = receiver(0);
    let summed = allocating_to(
        &[&[(1, "1")], &[(1, "1")]],
        &[
            (one.clone(), &[(1, "1")][..]),
            (one.clone(), &[(1, "1")][..]),
        ],
        Vec::new(),
    );
    let masked = allocating_to(
        &[&[(1, "5")]],
        &[
            (one.clone(), &[(1, "5")][..]),
            (one.clone(), &[(1, "-4")][..]),
        ],
        Vec::new(),
    );
    for verdict in [summed, masked] {
        assert_invalid_contains(verdict, &unfunded(1));
    }
    assert_valid(allocating_to(
        &[&[(1, "3")]],
        &[(one.clone(), &[(1, "1")][..]), (one, &[(1, "2")][..])],
        Vec::new(),
    ));
}

/// A rated unit the global definition defines and leaves open, even under a
/// lane listing issuers for it, a listed unit that is not Rated or Nameable, a
/// gated value that is not positive, and a lane's unit when the RAVE does not
/// name the lane.
#[test]
fn an_ungated_value_is_allocated_from_nothing() {
    serve_network(Vec::new());
    assert_valid(allocating(
        &[],
        &[&[(3, "1"), (5, "4")], &[(1, "-1"), (2, "0")]],
        vec![lane_hash()],
    ));
    assert_valid(allocating(&[], &[&[(4, "1")]], Vec::new()));
}

#[test]
fn a_unit_a_named_lane_gates_needs_a_parked_source() {
    serve_network(Vec::new());
    assert_invalid_contains(
        allocating(&[], &[&[(4, "1")]], vec![lane_hash()]),
        &unfunded(4),
    );
    assert_valid(allocating(
        &[&[(4, "1")]],
        &[&[(4, "1")]],
        vec![lane_hash()],
    ));
}

/// Rule 6b reached through `validate_create_rave`, with the amounts Rule 6
/// resolved from the sources the allocation names: one of `index`, under
/// `lanes`.
fn create_rave_allocating_a_gated_unit(
    index: u32,
    lanes: Vec<ActionHash>,
    sourced: bool,
) -> ExternResult<ValidateCallbackResult> {
    let executor = agent_pub_key_from_seed_32(163);
    let spend = parked_link_create(
        issuer(),
        Timestamp::from_micros(0),
        LinkTypes::ParkedSpendBalance,
        agreement_hash(),
        executor.clone(),
        parked_spend_tag(
            UnitMap::from(vec![(index, "1")]),
            UnitMap::new(),
            Ledger::empty(),
            global_definition_hash(),
        ),
    );
    let spend_hash = hash_action(Action::from(spend.clone())).expect("hash the spend");
    let sources: Vec<String> = sourced
        .then(|| ActionHashB64::from(spend_hash.clone()).to_string())
        .into_iter()
        .collect();
    let receiver = AgentPubKeyB64::from(stranger()).to_string();
    let output = json!({
        "unyt_allocation": [{ "receiver": receiver, "amounts": { index.to_string(): "1" }, "sources": sources }]
    });
    let script = format!(
        r#"#{{ "output": #{{ "unyt_allocation": [ #{{ "receiver": "{receiver}", "amounts": #{{ "{index}": "1" }}, "sources": {} }} ] }} }}"#,
        serde_json::to_string(&sources).expect("sources as a list")
    );
    let mut template: CodeTemplate = dummy_code_template(PermissionSpace::Default);
    template.execution_code = rmp_serde::to_vec(&script).expect("encode the script");
    template.runtime_input_signature = json!({ "type": "object", "properties": {} });
    serve_network(vec![
        (
            agreement_hash(),
            smart_agreement_record_from(dummy_smart_agreement(code_template_hash())),
        ),
        (code_template_hash(), code_template_record(template)),
        (spend_hash, parked_link_record(spend)),
    ]);

    validate_create_rave(
        create_app_action(executor),
        RAVE {
            code_template: code_template_hash(),
            smart_agreement: agreement_hash(),
            required_inputs: Box::new(RAVEInput::new(
                RAVEInputHandler::new(),
                RAVEInputHandler::new(),
            )),
            output: Box::new(serde_json::from_value(output).expect("an allocation output")),
            global_definition: global_definition_hash(),
            lane_definitions: lanes,
            executed_timestamp: Timestamp::from_micros(1),
        },
    )
}

#[test]
fn create_rave_allocates_a_gated_unit_only_from_its_parked_source() {
    for (index, lanes) in [(1, Vec::new()), (4, vec![lane_hash()])] {
        assert_valid(create_rave_allocating_a_gated_unit(
            index,
            lanes.clone(),
            true,
        ));
        assert_invalid_contains(
            create_rave_allocating_a_gated_unit(index, lanes, false),
            &unfunded(index),
        );
    }
}
