//! `validate_ledger` holds the carried-forward units a transaction states to the
//! ones its author's chain ends on, with what a receipt carries forward appended.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/states/tx_processor.rs`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{
    Allocation, DictionaryData, ExecutionInstanceHistory, Ledger, MigrationConfig,
    NameableUnitProperties, Payload, RAVEInput, RAVEInputHandler, RAVEOutput, RAVEWrapper,
    RatedUnitProperties, StateSummaryFunction, TxStateManager, UnitDefinition, UnitMap, UnytType,
    RAVE,
};
use std::collections::BTreeMap;
use std::str::FromStr;
use transactor_integrity::prelude::TxProcessor;
use zfuel::fuel::ZFuel;

const MONETARY: u32 = 0;
const RATED_LIST: u32 = 1;
const NAMEABLE: u32 = 2;

fn global_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![180; 32])
}

fn unit_definition_hash(index: u32) -> ActionHash {
    ActionHash::from_raw_32(vec![181 + index as u8; 32])
}

fn author() -> AgentPubKey {
    agent_pub_key_from_seed_32(185)
}

fn unit_definition(index: u32) -> UnitDefinition {
    let unit_type = match index {
        RATED_LIST => UnytType::RatedUnit(RatedUnitProperties {
            range: None,
            summary_function: StateSummaryFunction::List,
        }),
        NAMEABLE => UnytType::NameableUnit(NameableUnitProperties {
            dictionary: BTreeMap::from([(
                ZFuel::from_str("1").expect("valid name"),
                DictionaryData {
                    name: "Badge".to_string(),
                    badge: None,
                },
            )]),
            carry_forward: true,
            expiration_duration: None,
        }),
        _ => return UnitDefinition::default(),
    };
    UnitDefinition {
        unit_type,
        ..Default::default()
    }
}

fn set_network() {
    let mut global_definition =
        test_global_definition_with_window(MigrationConfig::default(), 0, i64::MAX);
    let mut records = vec![];
    for index in [MONETARY, RATED_LIST, NAMEABLE] {
        global_definition
            .lane_def
            .service_units
            .0
            .insert(index.to_string(), unit_definition_hash(index).into());
        records.push((
            unit_definition_hash(index),
            unit_definition_record(unit_definition(index)),
        ));
    }
    records.push((
        global_definition_hash(),
        global_definition_record(global_definition),
    ));
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_records_by_hash(&mut mock, records);
    set_hdk(mock);
}

fn carrying(units: Vec<(u32, Vec<&str>)>) -> Ledger {
    Ledger::new(vec![], units, vec![], vec![])
}

/// `author()`'s receipt of what another agent's RAVE allocated it, stating `ledger`.
fn receipt_of(amount: UnitMap, ledger: Ledger) -> TxProcessor {
    let rave = RAVE {
        code_template: action_hash_from_seed(186),
        smart_agreement: action_hash_from_seed(187),
        required_inputs: Box::new(RAVEInput::new(
            RAVEInputHandler::default(),
            RAVEInputHandler::default(),
        )),
        output: Box::new(RAVEOutput {
            unyt_allocation: Some(vec![Allocation {
                receiver: author().into(),
                amounts: amount.clone(),
                sources: vec![],
            }]),
            ..Default::default()
        }),
        global_definition: global_definition_hash(),
        lane_definitions: vec![],
        executed_timestamp: Timestamp::from_micros(1),
    };
    TxProcessor {
        state: TxStateManager::RAVEReceipt(ExecutionInstanceHistory {
            rave: RAVEWrapper {
                id: action_hash_from_seed(188),
                author: agent_pub_key_from_seed_32(189),
                timestamp: Timestamp::from_micros(1),
                data: rave,
            },
        }),
        amount,
        fee: UnitMap::new(),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(2),
        ledger,
        global_definition: global_definition_hash(),
        lane_definitions: vec![],
        executor: None,
    }
}

/// A proposal spending 100 from [`holding_1000_carrying`], stating `units`.
fn spend_carrying(units: Vec<(u32, Vec<&str>)>) -> TxProcessor {
    let amount = UnitMap::from(vec![(MONETARY, "-100")]);
    TxProcessor {
        state: TxStateManager::InitialProposal(amount.clone()),
        amount,
        fee: UnitMap::new(),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(2),
        ledger: Ledger::new(
            vec![(MONETARY, "1000")],
            units,
            vec![],
            vec![(MONETARY, "-100")],
        ),
        global_definition: global_definition_hash(),
        lane_definitions: vec![],
        executor: None,
    }
}

fn validate_after(previous: Ledger, processor: TxProcessor) -> ExternResult<()> {
    set_network();
    processor.validate_ledger(
        &mut chain_ending_on(author(), previous).walk(),
        create_app_action(author()),
        false,
    )
}

fn holding_1000_carrying(units: Vec<(u32, Vec<&str>)>) -> Ledger {
    Ledger::new(vec![(MONETARY, "1000")], units, vec![], vec![])
}

const REFUSED: &str = "does not match the ledger its history leads to";

#[test]
fn valid_when_a_receipt_appends_only_the_rated_list_value_it_brings() {
    let result = validate_after(
        carrying(vec![(RATED_LIST, vec!["3"])]),
        receipt_of(
            UnitMap::from(vec![(MONETARY, "100"), (RATED_LIST, "4")]),
            Ledger::new(
                vec![(MONETARY, "100")],
                vec![(RATED_LIST, vec!["3", "4"])],
                vec![],
                vec![],
            ),
        ),
    );

    assert!(result.is_ok(), "expected Ok, got {result:?}");
}

#[test]
fn valid_when_a_receipt_starts_the_history_of_the_nameable_unit_it_brings() {
    let result = validate_after(
        carrying(vec![(RATED_LIST, vec!["3"])]),
        receipt_of(
            UnitMap::from(vec![(NAMEABLE, "1")]),
            carrying(vec![(RATED_LIST, vec!["3"]), (NAMEABLE, vec!["1"])]),
        ),
    );

    assert!(result.is_ok(), "expected Ok, got {result:?}");
}

#[test]
fn invalid_when_a_receipt_carries_forward_a_value_it_did_not_bring() {
    assert_errs_containing(
        validate_after(
            carrying(vec![(RATED_LIST, vec!["3"])]),
            receipt_of(
                UnitMap::from(vec![(RATED_LIST, "4")]),
                carrying(vec![(RATED_LIST, vec!["3", "4", "5"])]),
            ),
        ),
        REFUSED,
    );
}

#[test]
fn invalid_when_a_receipt_drops_a_value_its_history_holds() {
    assert_errs_containing(
        validate_after(
            carrying(vec![(RATED_LIST, vec!["3"])]),
            receipt_of(
                UnitMap::from(vec![(RATED_LIST, "4")]),
                carrying(vec![(RATED_LIST, vec!["4"])]),
            ),
        ),
        REFUSED,
    );
}

#[test]
fn invalid_when_a_receipt_alters_a_value_its_history_holds() {
    assert_errs_containing(
        validate_after(
            carrying(vec![(RATED_LIST, vec!["3"])]),
            receipt_of(
                UnitMap::from(vec![(RATED_LIST, "4")]),
                carrying(vec![(RATED_LIST, vec!["9", "4"])]),
            ),
        ),
        REFUSED,
    );
}

#[test]
fn valid_when_a_spend_leaves_the_carried_forward_units_as_they_were() {
    let history = vec![(RATED_LIST, vec!["3", "4"]), (NAMEABLE, vec!["1"])];

    let result = validate_after(
        holding_1000_carrying(history.clone()),
        spend_carrying(history),
    );

    assert!(result.is_ok(), "expected Ok, got {result:?}");
}

#[test]
fn invalid_when_a_spend_writes_carried_forward_units() {
    assert_errs_containing(
        validate_after(
            holding_1000_carrying(vec![]),
            spend_carrying(vec![(RATED_LIST, vec!["5"])]),
        ),
        REFUSED,
    );
}

#[test]
fn invalid_when_a_spend_drops_carried_forward_units() {
    assert_errs_containing(
        validate_after(
            holding_1000_carrying(vec![(NAMEABLE, vec!["1"])]),
            spend_carrying(vec![]),
        ),
        REFUSED,
    );
}
