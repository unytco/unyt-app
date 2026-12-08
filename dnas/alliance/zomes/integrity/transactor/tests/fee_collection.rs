mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{
    ExecutorRules, Ledger, LinkTypes, MigrationConfig, Payload, TxStateManager, UnitMap,
};
use transactor_integrity::prelude::TxProcessor;

fn global_definition_hash() -> ActionHash {
    action_hash_from_seed(220)
}

/// Not the fee collection agreement, though its authorized executor is the same agent.
fn other_agreement_hash() -> ActionHash {
    action_hash_from_seed(221)
}

fn spender() -> AgentPubKey {
    agent_pub_key_from_seed(222)
}

fn owed() -> UnitMap {
    UnitMap::from(vec![(0, "10")])
}

/// `unresolved` is left out of what the mock answers for, so fetching it short
/// circuits the way an unresolved dependency does on a live conductor.
fn set_network_without(unresolved: Option<ActionHash>) {
    set_network_with_window(unresolved, 0, i64::MAX);
}

fn set_network_with_window(
    unresolved: Option<ActionHash>,
    effective_start_us: i64,
    expiration_us: i64,
) {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let agreement =
        || smart_agreement_record(ExecutorRules::AuthorizedExecutor(fee_collector().into()));
    let records = vec![
        (
            global_definition_hash(),
            global_definition_record(test_global_definition_with_window(
                MigrationConfig::default(),
                effective_start_us,
                expiration_us,
            )),
        ),
        (fee_collection_agreement_hash(), agreement()),
        (other_agreement_hash(), agreement()),
    ];
    expect_records_by_hash(
        &mut mock,
        records
            .into_iter()
            .filter(|(hash, _)| Some(hash) != unresolved.as_ref())
            .collect(),
    );
    set_hdk(mock);
}

fn set_network() {
    set_network_without(None);
}

fn chain_owing_fees() -> TestChain {
    chain_ending_on(
        spender(),
        Ledger::new(
            vec![(0, "500")],
            vec![(1, vec!["5"])],
            vec![(0, "10")],
            vec![],
        ),
    )
}

fn spend_clearing_the_debt(
    agreement: ActionHash,
    executor: AgentPubKey,
    ledger: Ledger,
) -> TypedAction<CreateLinkData> {
    spend_clearing_the_debt_stating(agreement, executor, ledger, UnitMap::new())
}

fn spend_clearing_the_debt_stating(
    agreement: ActionHash,
    executor: AgentPubKey,
    ledger: Ledger,
    fee: UnitMap,
) -> TypedAction<CreateLinkData> {
    parked_link_create(
        spender(),
        Timestamp::from_micros(2),
        LinkTypes::ParkedSpendCredit,
        agreement,
        executor,
        parked_spend_tag(owed(), fee, ledger, global_definition_hash()),
    )
}

fn cleared_ledger() -> Ledger {
    Ledger::new(vec![(0, "500")], vec![(1, vec!["5"])], vec![], vec![])
}

fn genuine_collection() -> TypedAction<CreateLinkData> {
    spend_clearing_the_debt(
        fee_collection_agreement_hash(),
        fee_collector(),
        cleared_ledger(),
    )
}

fn validate(action: TypedAction<CreateLinkData>) -> ExternResult<()> {
    let processor = TxProcessor::try_from(&action).expect("build a TxProcessor from a parked link");
    processor.validate_ledger(&mut chain_owing_fees().walk(), action.into(), false)
}

#[test]
fn collection_valid_against_the_fee_collection_agreement() {
    set_network();

    let result = validate(genuine_collection());

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

/// The collection is stamped at microsecond 2, so a window closing at 1 has expired.
#[test]
fn collection_invalid_when_the_global_definition_has_expired() {
    set_network_with_window(None, 0, 1);

    assert_errs_containing(
        validate(genuine_collection()),
        "Lane definition has expired",
    );
}

#[test]
fn collection_invalid_against_another_agreement_with_the_same_executor() {
    set_network();

    assert_errs_containing(
        validate(spend_clearing_the_debt(
            other_agreement_hash(),
            fee_collector(),
            cleared_ledger(),
        )),
        "not the fee collection agreement",
    );
}

#[test]
fn collection_invalid_when_the_executor_is_not_the_collector() {
    set_network();

    assert_errs_containing(
        validate(spend_clearing_the_debt(
            fee_collection_agreement_hash(),
            spender(),
            cleared_ledger(),
        )),
        "not the fee collection agreement's authorized executor",
    );
}

#[test]
fn collection_invalid_when_it_states_a_fee() {
    set_network();

    assert_errs_containing(
        validate(spend_clearing_the_debt_stating(
            fee_collection_agreement_hash(),
            fee_collector(),
            cleared_ledger(),
            UnitMap::from(vec![(0, "1")]),
        )),
        "a collection is charged nothing",
    );
}

#[test]
fn collection_invalid_when_it_inflates_the_balance() {
    set_network();

    assert_errs_containing(
        validate(spend_clearing_the_debt(
            fee_collection_agreement_hash(),
            fee_collector(),
            Ledger {
                balance: UnitMap::from(vec![(0, "1000000")]),
                ..cleared_ledger()
            },
        )),
        "changes nothing else",
    );
}

#[test]
fn collection_invalid_when_it_moves_the_proposed_balance() {
    set_network();

    assert_errs_containing(
        validate(spend_clearing_the_debt(
            fee_collection_agreement_hash(),
            fee_collector(),
            Ledger {
                proposed_balance: UnitMap::from(vec![(0, "-40")]),
                ..cleared_ledger()
            },
        )),
        "changes nothing else",
    );
}

#[test]
fn collection_invalid_when_it_changes_carried_forward_units() {
    set_network();

    assert_errs_containing(
        validate(spend_clearing_the_debt(
            fee_collection_agreement_hash(),
            fee_collector(),
            Ledger::new(vec![(0, "500")], vec![(1, vec!["5", "6"])], vec![], vec![]),
        )),
        "changes nothing else",
    );
}

#[test]
fn regression_global_definition_fetch_propagates_host_short_circuit() {
    set_network_without(Some(global_definition_hash()));

    assert_host_short_circuit(validate(genuine_collection()));
}

#[test]
fn regression_fee_agreement_fetch_propagates_host_short_circuit() {
    set_network_without(Some(fee_collection_agreement_hash()));

    assert_host_short_circuit(validate(genuine_collection()));
}

/// The executor field is only ever populated from a parked link's target, so a
/// state carrying one it could not have come by is refused on the state.
#[test]
fn collection_invalid_when_the_state_is_not_a_parked_spend() {
    set_network();

    let processor = TxProcessor {
        state: TxStateManager::InitialProposal(owed()),
        amount: owed(),
        fee: UnitMap::new(),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(2),
        ledger: cleared_ledger(),
        global_definition: global_definition_hash(),
        lane_definitions: Vec::new(),
        executor: Some(fee_collector()),
    };

    assert_errs_containing(
        processor.validate_ledger(
            &mut chain_owing_fees().walk(),
            create_app_action(spender()),
            false,
        ),
        "spend parked against the fee collection agreement",
    );
}
