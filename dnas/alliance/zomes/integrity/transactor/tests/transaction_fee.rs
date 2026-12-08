//! `validate_ledger` recomputes the fee a transaction states and refuses a
//! mismatch, the way it already refuses a mismatched amount, and reads the
//! credit limit it enforces from the newest RAVE on the author's own chain when
//! that RAVE ran the credit limit agreement under the definition and lanes the
//! transaction cites.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/states/tx_processor.rs`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::helper_fn::AuthorsChain;
use rave_engine::types::{
    Commitment, CommitmentHistory, CommitmentWrapper, DocDef, ExecutorRules, GlobalDefinition,
    LaneDefinition, Ledger, LinkTypes, MigrationConfig, MonetaryUnitProperties, NegHistory,
    Payload, PermissionSpace, Proposal, ProposalHistory, ProposalWrapper, Reclaim,
    RoleQualification, TxStateManager, UnitDefinition, UnitFee, UnitMap, UnytType, CH, RAVE,
};
use std::str::FromStr;
use transactor_integrity::links::parked_link::validate_parked_spend_balance;
use transactor_integrity::prelude::TxProcessor;
use zfuel::fraction::Fraction;
use zfuel::fuel::ZFuel;

fn global_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![230; 32])
}

fn unit_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![231; 32])
}

fn lane_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![237; 32])
}

fn bridged_unit_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![239; 32])
}

fn adjustment_agreement_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![240; 32])
}

fn other_global_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![241; 32])
}

fn other_credit_limit_agreement_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![242; 32])
}

fn spender() -> AgentPubKey {
    agent_pub_key_from_seed_32(232)
}

fn monetary_unit() -> UnitDefinition {
    UnitDefinition {
        unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties::default()),
        unit_symbol: "ZF".to_string(),
        ..Default::default()
    }
}

/// Ten percent of the base unit, uncapped, exempting nobody.
fn charging_ten_percent() -> UnitFee {
    UnitFee {
        unit_definition: unit_definition_hash().into(),
        unit_index: 0,
        spender_pay_percent: Fraction::new(10, 100).expect("valid percent"),
        fee_cap: None,
        fee_trigger: ZFuel::from_str("1000").expect("valid trigger"),
        exempt_agents: vec![],
    }
}

fn global_definition(unit_fees: Vec<UnitFee>) -> GlobalDefinition {
    global_definition_with_window(unit_fees, 0, i64::MAX)
}

fn global_definition_with_window(
    unit_fees: Vec<UnitFee>,
    effective_start_us: i64,
    expiration_us: i64,
) -> GlobalDefinition {
    let mut gd = test_global_definition_with_window(
        MigrationConfig::default(),
        effective_start_us,
        expiration_us,
    );
    gd.lane_def
        .service_units
        .0
        .insert("0".to_string(), unit_definition_hash().into());
    gd.system_rave_agreements.compute_transaction_fee.unit_fees = unit_fees;
    gd
}

fn set_network(unit_fees: Vec<UnitFee>) {
    set_network_with(global_definition(unit_fees), None);
}

fn set_network_with(gd: GlobalDefinition, lane: Option<LaneDefinition>) {
    let lane = lane.map(|lane| (lane_definition_hash(), lane_definition_record(lane)));
    set_network_holding(gd, lane.into_iter().collect());
}

fn set_network_holding(gd: GlobalDefinition, extra: Vec<(ActionHash, Record)>) {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_log_lines(&mut mock);
    expect_records_by_hash(&mut mock, network_holding(gd, extra));
    set_hdk(mock);
}

fn network_holding(
    gd: GlobalDefinition,
    extra: Vec<(ActionHash, Record)>,
) -> Vec<(ActionHash, Record)> {
    let mut records = vec![
        (global_definition_hash(), global_definition_record(gd)),
        (
            unit_definition_hash(),
            unit_definition_record(monetary_unit()),
        ),
        (
            fee_collection_agreement_hash(),
            smart_agreement_record(ExecutorRules::AuthorizedExecutor(fee_collector().into())),
        ),
    ];
    records.extend(extra);
    records
}

/// A balance the proposal can be priced against without the credit check running:
/// the net stays positive, so validation reaches the ledger comparison.
fn chain_holding(balance: &str) -> TestChain {
    chain_ending_on(
        spender(),
        Ledger::new(vec![(0, balance)], vec![], vec![], vec![]),
    )
}

/// A proposal spending 100 from a balance of 1000, whose ledger is the one a
/// correctly charged 10% leaves behind.
fn proposal_spending_100(stated_fee: UnitMap) -> TxProcessor {
    proposal_spending_100_from("1000", stated_fee)
}

/// [`proposal_spending_100`] against a stated starting balance. Below the spend
/// it takes the transaction into credit, which is what runs the credit check.
fn proposal_spending_100_from(balance: &str, stated_fee: UnitMap) -> TxProcessor {
    let amount = UnitMap::from(vec![(0, "-100")]);
    TxProcessor {
        state: TxStateManager::InitialProposal(amount.clone()),
        amount,
        fee: stated_fee,
        payload: Payload::None,
        timestamp: Timestamp::from_micros(2),
        ledger: Ledger::new(vec![(0, balance)], vec![], vec![], vec![(0, "-110")]),
        global_definition: global_definition_hash(),
        lane_definitions: Vec::new(),
        executor: None,
    }
}

/// [`proposal_spending_100`] naming a lane it does not draw a unit from, so the
/// lane matters only for its window.
fn proposal_naming_the_lane() -> TxProcessor {
    let mut processor = proposal_spending_100(charged_ten());
    processor.lane_definitions = vec![lane_definition_hash()];
    processor
}

/// A reject of a proposal that moved nothing: not charged, so the definitions it
/// names are not windowed, and its ledger is the one it started from.
fn rejecting_nothing() -> TxProcessor {
    let proposal = ProposalWrapper {
        id: ActionHash::from_raw_32(vec![238; 32]).into(),
        author: spender().into(),
        timestamp: Timestamp::from_micros(0),
        data: Proposal {
            proposed_amount: UnitMap::new(),
            counterparty: fee_collector(),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            previous_proposal_hash: None,
            ledger: Ledger::empty(),
            fee: UnitMap::new(),
            global_definition: global_definition_hash(),
            lane_definitions: Vec::new(),
        },
    };
    TxProcessor {
        state: TxStateManager::Reject(NegHistory::Proposal(Box::new(ProposalHistory {
            current_proposal: proposal,
            previous_proposal: None,
        }))),
        amount: UnitMap::new(),
        fee: UnitMap::new(),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(2),
        ledger: Ledger::new(vec![(0, "1000")], vec![], vec![], vec![]),
        global_definition: global_definition_hash(),
        lane_definitions: Vec::new(),
        executor: None,
    }
}

/// The action is stamped at microsecond 1, so a window closing at 0 has expired
/// and one opening at 5 is not yet effective.
fn validate(processor: TxProcessor) -> ExternResult<()> {
    processor.validate_ledger(
        &mut chain_holding("1000").walk(),
        create_app_action(spender()),
        false,
    )
}

fn charged_ten() -> UnitMap {
    UnitMap::from(vec![(0, "10")])
}

#[test]
fn invalid_when_the_global_definition_has_expired() {
    set_network_with(
        global_definition_with_window(vec![charging_ten_percent()], 0, 0),
        None,
    );

    assert_errs_containing(
        validate(proposal_spending_100(charged_ten())),
        "Lane definition has expired",
    );
}

#[test]
fn invalid_when_the_global_definition_is_not_yet_effective() {
    set_network_with(
        global_definition_with_window(vec![charging_ten_percent()], 5, 10),
        None,
    );

    assert_errs_containing(
        validate(proposal_spending_100(charged_ten())),
        "Lane definition is not effective yet",
    );
}

/// A definition that expired under a negotiation must not strand what it holds.
#[test]
fn valid_when_a_reject_lands_after_the_global_definition_expired() {
    set_network_with(
        global_definition_with_window(vec![charging_ten_percent()], 0, 0),
        None,
    );

    let result = validate(rejecting_nothing());

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

#[test]
fn invalid_when_a_named_lane_has_expired() {
    set_network_with(
        global_definition(vec![charging_ten_percent()]),
        Some(test_lane_definition_with_window(0, 0)),
    );

    assert_errs_containing(
        validate(proposal_naming_the_lane()),
        "Lane definition has expired",
    );
}

fn replaced_lane_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![243; 32])
}

fn replacement_lane_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![244; 32])
}

/// A lane whose definition ended at microsecond 0 and was replaced by one
/// starting there, so the action at microsecond 1 falls in the replacement.
fn set_network_with_a_replaced_lane() {
    set_network_holding(
        global_definition(vec![charging_ten_percent()]),
        vec![
            (
                replaced_lane_hash(),
                lane_definition_record(test_lane_definition_with_window(-10, 0)),
            ),
            (
                replacement_lane_hash(),
                lane_definition_record(test_lane_definition_with_window(0, i64::MAX)),
            ),
        ],
    );
}

/// The spender's commitment to a proposal that asked it for 100 under the
/// replaced lane, citing `lanes`, with the ledger a 10% charge leaves.
fn commitment_to_a_proposal_under_the_replaced_lane(lanes: Vec<ActionHash>) -> TxProcessor {
    let proposal = ProposalWrapper {
        id: ActionHash::from_raw_32(vec![245; 32]).into(),
        author: fee_collector().into(),
        timestamp: Timestamp::from_micros(-5),
        data: Proposal {
            proposed_amount: UnitMap::from(vec![(0, "100")]),
            counterparty: spender(),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(-5),
            previous_proposal_hash: None,
            ledger: Ledger::empty(),
            fee: UnitMap::new(),
            global_definition: global_definition_hash(),
            lane_definitions: vec![replaced_lane_hash()],
        },
    };
    TxProcessor {
        state: TxStateManager::Commitment(CH::CommitmentToProposal(ProposalHistory {
            current_proposal: proposal,
            previous_proposal: None,
        })),
        amount: UnitMap::from(vec![(0, "-100")]),
        fee: charged_ten(),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(1),
        ledger: Ledger::new(vec![(0, "890")], vec![], vec![(0, "10")], vec![]),
        global_definition: global_definition_hash(),
        lane_definitions: lanes,
        executor: None,
    }
}

/// Integrity asks of a later leg's lanes only that they are in window, not that
/// they are its earlier leg's, so the version the coordinator carries a lane
/// forward to is accepted.
#[test]
fn valid_when_a_later_leg_cites_a_lane_in_window_other_than_its_earlier_legs() {
    set_network_with_a_replaced_lane();

    let result = validate(commitment_to_a_proposal_under_the_replaced_lane(vec![
        replacement_lane_hash(),
    ]));

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

#[test]
fn invalid_when_a_later_leg_cites_its_earlier_legs_lane_after_it_ended() {
    set_network_with_a_replaced_lane();

    assert_errs_containing(
        validate(commitment_to_a_proposal_under_the_replaced_lane(vec![
            replaced_lane_hash(),
        ])),
        "Lane definition has expired",
    );
}

#[test]
fn regression_named_lane_fetch_propagates_host_short_circuit() {
    set_network_with(global_definition(vec![charging_ten_percent()]), None);

    assert_host_short_circuit(validate(proposal_naming_the_lane()));
}

#[test]
fn valid_when_a_named_lane_is_in_window() {
    set_network_with(
        global_definition(vec![charging_ten_percent()]),
        Some(test_lane_definition_with_window(0, i64::MAX)),
    );

    let result = validate(proposal_naming_the_lane());

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

/// An agreement allocation states its fee in the link tag, which is the one place
/// a fee reaches the validator without an entry to carry it.
fn parked_spend_stating(fee: UnitMap) -> TypedAction<CreateLinkData> {
    parked_link_create(
        spender(),
        Timestamp::from_micros(2),
        LinkTypes::ParkedSpendBalance,
        ActionHash::from_raw_32(vec![234; 32]),
        fee_collector(),
        parked_spend_tag(
            UnitMap::from(vec![(0, "100")]),
            fee,
            Ledger::new(vec![(0, "890")], vec![], vec![(0, "10")], vec![]),
            global_definition_hash(),
        ),
    )
}

fn validate_link(action: TypedAction<CreateLinkData>) -> ExternResult<()> {
    let processor = TxProcessor::try_from(&action).expect("build a TxProcessor from a parked link");
    processor.validate_ledger(&mut chain_holding("1000").walk(), action.into(), false)
}

#[test]
fn valid_when_a_parked_spend_states_the_fee_it_was_charged() {
    set_network(vec![charging_ten_percent()]);

    let result = validate_link(parked_spend_stating(charged_ten()));

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

#[test]
fn invalid_when_a_parked_spend_states_a_fee_it_was_not_charged() {
    set_network(vec![charging_ten_percent()]);

    assert_errs_containing(
        validate_link(parked_spend_stating(UnitMap::from(vec![(0, "1")]))),
        "Fee mismatch",
    );
}

#[test]
fn valid_when_the_stated_fee_is_the_one_recomputed() {
    set_network(vec![charging_ten_percent()]);

    let result = validate(proposal_spending_100(charged_ten()));

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

#[test]
fn invalid_when_the_stated_fee_is_understated() {
    set_network(vec![charging_ten_percent()]);

    assert_errs_containing(
        validate(proposal_spending_100(UnitMap::from(vec![(0, "1")]))),
        "Fee mismatch",
    );
}

#[test]
fn invalid_when_the_stated_fee_is_overstated() {
    set_network(vec![charging_ten_percent()]);

    assert_errs_containing(
        validate(proposal_spending_100(UnitMap::from(vec![(0, "500")]))),
        "Fee mismatch",
    );
}

/// The field carries no `serde` default for this reason: an empty fee is a claim
/// of "charged nothing", refused rather than degraded.
#[test]
fn invalid_when_a_charged_transaction_states_no_fee() {
    set_network(vec![charging_ten_percent()]);

    assert_errs_containing(
        validate(proposal_spending_100(UnitMap::new())),
        "Fee mismatch",
    );
}

/// The mirror case: a network that charges nothing must state nothing.
#[test]
fn invalid_when_an_uncharged_transaction_states_a_fee() {
    set_network(vec![]);

    let mut processor = proposal_spending_100(charged_ten());
    processor.ledger = Ledger::new(vec![(0, "1000")], vec![], vec![], vec![(0, "-100")]);

    assert_errs_containing(validate(processor), "Fee mismatch");
}

#[test]
fn valid_when_a_network_charging_nothing_states_nothing() {
    set_network(vec![]);

    let mut processor = proposal_spending_100(UnitMap::new());
    processor.ledger = Ledger::new(vec![(0, "1000")], vec![], vec![], vec![(0, "-100")]);

    let result = validate(processor);

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

fn holding_890(owed: Vec<(u32, &str)>) -> Ledger {
    Ledger::new(vec![(0, "890")], vec![], owed, vec![])
}

/// The spender's commitment of 100 from a balance of 1000, charged its 10%.
fn commitment_of_100() -> CommitmentWrapper {
    CommitmentWrapper {
        id: ActionHash::from_raw_32(vec![243; 32]).into(),
        author: spender().into(),
        timestamp: Timestamp::from_micros(0),
        data: Commitment {
            proposal: None,
            committed_amount: UnitMap::from(vec![(0, "-100")]),
            fee: charged_ten(),
            counterparty: agent_pub_key_from_seed_32(245),
            payload: Payload::None,
            ledger: holding_890(vec![(0, "10")]),
            timestamp: Timestamp::from_micros(0),
            global_definition: global_definition_hash(),
            lane_definitions: Vec::new(),
        },
    }
}

/// Validates the reclaim of [`commitment_of_100`] once its counterparty rejected
/// it, stating `reclaimed`, on a chain whose newest ledger is `previous`.
fn reclaim_after(previous: Ledger, reclaimed: Ledger) -> ExternResult<()> {
    let processor = TxProcessor {
        state: TxStateManager::Reclaim((
            ActionHash::from_raw_32(vec![244; 32]),
            NegHistory::Commitment(Box::new(CommitmentHistory {
                commitment: commitment_of_100(),
                proposal: None,
                previous_proposal: None,
            })),
        )),
        amount: UnitMap::from(vec![(0, "-100")]),
        fee: UnitMap::new(),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(2),
        ledger: reclaimed,
        global_definition: global_definition_hash(),
        lane_definitions: Vec::new(),
        executor: None,
    };
    processor.validate_ledger(
        &mut chain_ending_on(spender(), previous).walk(),
        create_app_action(spender()),
        false,
    )
}

#[test]
fn a_reclaim_keeps_the_fee_its_commitment_charged() {
    set_network(vec![charging_ten_percent()]);

    let still_owed = reclaim_after(
        holding_890(vec![(0, "10")]),
        Ledger::new(vec![(0, "990")], vec![], vec![(0, "10")], vec![]),
    );
    assert!(still_owed.is_ok(), "expected Ok, got {still_owed:?}");

    let collected = reclaim_after(
        holding_890(vec![]),
        Ledger::new(vec![(0, "990")], vec![], vec![], vec![]),
    );
    assert!(collected.is_ok(), "expected Ok, got {collected:?}");
}

#[test]
fn a_reclaim_that_gives_back_its_fee_is_refused() {
    set_network(vec![charging_ten_percent()]);

    assert_errs_containing(
        reclaim_after(
            holding_890(vec![(0, "10")]),
            Ledger::new(vec![(0, "1000")], vec![], vec![], vec![]),
        ),
        "what is owed is only cleared by a spend parked against the fee collection agreement",
    );
    assert_errs_containing(
        reclaim_after(
            holding_890(vec![]),
            Ledger::new(vec![(0, "1000")], vec![], vec![(0, "-10")], vec![]),
        ),
        "does not match the ledger its history leads to",
    );
}

/// The spender's chain holding 50 of `unit`, too little for the spend, at
/// sequence 1, then `raves`. The balance is carried by a `Reclaim` rather than a
/// spend link, which would itself refuse the spend before any RAVE is read.
fn chain_holding_50_and(unit: u32, raves: Vec<Record>) -> TestChain {
    let mut chain = TestChain::new(spender());
    chain.extend(holding_50_and(unit, raves));
    chain
}

fn holding_50_and(unit: u32, raves: Vec<Record>) -> Vec<Record> {
    let reclaim = Entry::try_from(Reclaim {
        rejection: ActionHash::from_raw_32(vec![235; 32]),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(1),
        ledger: Ledger::new(vec![(unit, "50")], vec![], vec![], vec![]),
    })
    .expect("serialize a Reclaim");
    let mut chain = vec![record_with_app_entry_at::<Reclaim>(
        spender(),
        Timestamp::from_micros(1),
        1,
        reclaim,
    )];
    chain.extend(raves);
    chain
}

fn credit_limit_agreement() -> ActionHash {
    global_definition(vec![])
        .system_rave_agreements
        .compute_credit_limit
        .into()
}

fn credit_check_rave() -> Entry {
    credit_limit_rave_entry(
        credit_limit_agreement(),
        global_definition_hash(),
        UnitMap::from(vec![(0u32, "1000")]),
    )
}

/// The credit limit is whatever the newest RAVE on the author's own chain says,
/// so a record they committed under another type carrying a RAVE's bytes must
/// not be read as one. Nobody else is involved: the forger plants it on their
/// own chain.
#[test]
fn a_credit_limit_is_not_read_from_a_record_committed_as_another_type() {
    set_network(vec![charging_ten_percent()]);

    let forged = chain_holding_50_and(
        0,
        vec![record_with_app_entry::<DocDef>(credit_check_rave())],
    );

    assert_errs_containing(
        proposal_spending_100_from("50", charged_ten()).validate_ledger(
            &mut forged.walk(),
            create_app_action(spender()),
            false,
        ),
        "no credit check RAVEs executed",
    );
}

/// The control: the same bytes at the RAVE slot are the credit check, and the
/// spend into credit validates.
#[test]
fn valid_when_the_credit_check_rave_is_committed_as_a_rave() {
    set_network(vec![charging_ten_percent()]);

    let chain = chain_holding_50_and(0, vec![record_with_app_entry::<RAVE>(credit_check_rave())]);

    let result = proposal_spending_100_from("50", charged_ten()).validate_ledger(
        &mut chain.walk(),
        create_app_action(spender()),
        false,
    );

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

/// Unit `1` in the global lane, whose bridging agent is the spender and whose
/// credit limit adjustment is [`adjustment_agreement_hash`], so a run of it on
/// the spender's chain is one Rule 8 accepts. `other_global_definition` is set
/// as a second definition a RAVE can cite.
fn set_network_bridged_by_the_spender(other_global_definition: GlobalDefinition) {
    let mut gd = global_definition(vec![]);
    gd.lane_def
        .service_units
        .0
        .insert("1".to_string(), bridged_unit_definition_hash().into());
    gd.lane_def.special_agents.bridging_agent.pub_key = spender().into();
    gd.lane_def.rave_agreements.credit_limit_adjustment = Some(adjustment_agreement_hash().into());
    set_network_holding(
        gd,
        vec![
            (
                other_global_definition_hash(),
                global_definition_record(other_global_definition),
            ),
            (
                bridged_unit_definition_hash(),
                unit_definition_record(monetary_unit()),
            ),
        ],
    );
}

fn spending_100_of_the_bridged_unit_from_50() -> TxProcessor {
    let amount = UnitMap::from(vec![(1, "-100")]);
    TxProcessor {
        state: TxStateManager::InitialProposal(amount.clone()),
        amount,
        fee: UnitMap::new(),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(4),
        ledger: Ledger::new(vec![(1, "50")], vec![], vec![], vec![(1, "-100")]),
        global_definition: global_definition_hash(),
        lane_definitions: Vec::new(),
        executor: None,
    }
}

fn raising_1000_of_the_bridged_unit(
    agreement: ActionHash,
    global_definition: ActionHash,
    action_seq: u32,
) -> Record {
    record_with_app_entry_at::<RAVE>(
        spender(),
        Timestamp::from_micros(action_seq as i64),
        action_seq,
        credit_limit_rave_entry(
            agreement,
            global_definition,
            UnitMap::from(vec![(1u32, "1000")]),
        ),
    )
}

fn validate_spend_of_the_bridged_unit(chain: TestChain) -> ExternResult<()> {
    spending_100_of_the_bridged_unit_from_50().validate_ledger(
        &mut chain.walk(),
        create_app_action(spender()),
        false,
    )
}

#[test]
fn a_spend_does_not_take_its_limit_from_a_lane_adjustment() {
    set_network_bridged_by_the_spender(global_definition(vec![]));

    let chain = chain_holding_50_and(
        1,
        vec![raising_1000_of_the_bridged_unit(
            adjustment_agreement_hash(),
            global_definition_hash(),
            2,
        )],
    );

    assert_errs_containing(
        validate_spend_of_the_bridged_unit(chain),
        "should be a credit check",
    );
}

#[test]
fn valid_when_a_credit_limit_run_follows_the_adjustment() {
    set_network_bridged_by_the_spender(global_definition(vec![]));

    let chain = chain_holding_50_and(
        1,
        vec![
            raising_1000_of_the_bridged_unit(
                adjustment_agreement_hash(),
                global_definition_hash(),
                2,
            ),
            raising_1000_of_the_bridged_unit(credit_limit_agreement(), global_definition_hash(), 3),
        ],
    );

    let result = validate_spend_of_the_bridged_unit(chain);

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

/// A run under a definition that is not the spend's does not count, whichever
/// agreement it names.
#[test]
fn a_credit_limit_run_counts_only_under_the_definition_the_spend_cites() {
    let mut other = global_definition(vec![]);
    other.system_rave_agreements.compute_credit_limit = other_credit_limit_agreement_hash().into();
    set_network_bridged_by_the_spender(other);

    let chain = chain_holding_50_and(
        1,
        vec![raising_1000_of_the_bridged_unit(
            credit_limit_agreement(),
            other_global_definition_hash(),
            2,
        )],
    );

    assert_errs_containing(
        validate_spend_of_the_bridged_unit(chain),
        "the check ran under definition",
    );
}

/// A run under the definition naming its own agreement is no longer enough: the
/// spend cites the next definition, so a limit granted under the previous one
/// does not back it. This is what V4 changed.
#[test]
fn a_credit_limit_run_under_the_definition_naming_it_does_not_back_a_spend_under_another() {
    let mut other = global_definition(vec![]);
    other.system_rave_agreements.compute_credit_limit = other_credit_limit_agreement_hash().into();
    set_network_bridged_by_the_spender(other);

    let chain = chain_holding_50_and(
        1,
        vec![raising_1000_of_the_bridged_unit(
            other_credit_limit_agreement_hash(),
            other_global_definition_hash(),
            2,
        )],
    );

    assert_errs_containing(
        validate_spend_of_the_bridged_unit(chain),
        "the check ran under definition",
    );
}

/// The control: a run under the spend's own definition, naming that definition's
/// credit limit agreement, backs the spend.
#[test]
fn valid_when_the_credit_limit_run_cites_the_spends_own_definition() {
    set_network_bridged_by_the_spender(global_definition(vec![]));

    let chain = chain_holding_50_and(
        1,
        vec![raising_1000_of_the_bridged_unit(
            credit_limit_agreement(),
            global_definition_hash(),
            2,
        )],
    );

    let result = validate_spend_of_the_bridged_unit(chain);

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

fn another_lane_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![243; 32])
}

/// A credit limit run over `lanes`, on the spender's chain at sequence 2.
fn raising_1000_over_lanes(lanes: Vec<ActionHash>) -> Record {
    record_with_app_entry_at::<RAVE>(
        spender(),
        Timestamp::from_micros(2),
        2,
        credit_limit_rave_entry_over(
            credit_limit_agreement(),
            global_definition_hash(),
            UnitMap::from(vec![(1u32, "1000")]),
            lanes,
        ),
    )
}

/// The two lanes a spend may cite, both in window, on the network the spender
/// bridges.
fn set_network_holding_two_lanes() {
    let mut gd = global_definition(vec![]);
    gd.lane_def
        .service_units
        .0
        .insert("1".to_string(), bridged_unit_definition_hash().into());
    gd.lane_def.special_agents.bridging_agent.pub_key = spender().into();
    gd.lane_def.rave_agreements.credit_limit_adjustment = Some(adjustment_agreement_hash().into());
    let lane = || lane_definition_record(test_lane_definition_with_window(0, i64::MAX));
    set_network_holding(
        gd,
        vec![
            (
                bridged_unit_definition_hash(),
                unit_definition_record(monetary_unit()),
            ),
            (lane_definition_hash(), lane()),
            (another_lane_definition_hash(), lane()),
        ],
    );
}

/// A run over other lanes prices some other trade, however right its definition
/// is.
#[test]
fn a_credit_limit_run_counts_only_over_the_lanes_the_spend_cites() {
    set_network_holding_two_lanes();

    let chain = chain_holding_50_and(
        1,
        vec![raising_1000_over_lanes(vec![lane_definition_hash()])],
    );

    assert_errs_containing(
        validate_spend_of_the_bridged_unit(chain),
        "the check ran over lanes",
    );
}

/// The lanes are compared as sets: the order a client lists them in is its own.
#[test]
fn valid_when_the_credit_limit_run_names_the_same_lanes_in_another_order() {
    set_network_holding_two_lanes();

    let chain = chain_holding_50_and(
        1,
        vec![raising_1000_over_lanes(vec![
            another_lane_definition_hash(),
            lane_definition_hash(),
        ])],
    );

    let mut spend = spending_100_of_the_bridged_unit_from_50();
    spend.lane_definitions = vec![lane_definition_hash(), another_lane_definition_hash()];

    let result = spend.validate_ledger(&mut chain.walk(), create_app_action(spender()), false);

    assert!(result.is_ok(), "expected Ok, got {:?}", result);
}

// -----------------------------------------------------------------------------
// What a refused or logged transaction carries. A stated ledger or amount is
// its author's to size, and every validator formats what it reports.
// -----------------------------------------------------------------------------

#[test]
fn a_ledger_that_does_not_match_is_reported_bounded() {
    set_network(vec![charging_ten_percent()]);
    let mut processor = proposal_spending_100(charged_ten());
    processor.ledger.balance = UnitMap::from(vec![(0, "999")]);
    processor.ledger.carry_forward_units = bulky_carry_forward();

    let refusal = validate(processor)
        .expect_err("the stated balance is not the one derived")
        .to_string();

    assert!(refusal.contains("does not match the ledger"), "{refusal}");
    assert_bounded(&refusal);
}

#[test]
fn an_amount_that_does_not_match_is_reported_bounded() {
    set_network(vec![charging_ten_percent()]);
    let mut processor = proposal_spending_100(charged_ten());
    processor.amount = bulky_unit_map();

    let refusal = validate(processor)
        .expect_err("the stated amount is not the one derived")
        .to_string();

    assert!(refusal.contains("Amount mismatch"), "{refusal}");
    assert_bounded(&refusal);
}

#[test]
fn a_fee_that_does_not_match_is_reported_bounded() {
    set_network(vec![charging_ten_percent()]);

    let refusal = validate(proposal_spending_100(bulky_unit_map()))
        .expect_err("the stated fee is not the one recomputed")
        .to_string();

    assert!(refusal.contains("Fee mismatch"), "{refusal}");
    assert_bounded(&refusal);
}

#[test]
fn validating_a_ledger_logs_the_ledgers_bounded() {
    let validate = || {
        set_network(vec![charging_ten_percent()]);
        let mut processor = proposal_spending_100(charged_ten());
        processor.ledger.carry_forward_units = bulky_carry_forward();
        let mut previous = Ledger::new(vec![(0, "1000")], vec![], vec![], vec![]);
        previous.carry_forward_units = bulky_carry_forward();
        processor
            .validate_ledger(
                &mut chain_ending_on(spender(), previous).walk(),
                create_app_action(spender()),
                false,
            )
            .expect("valid, carried-forward units and all")
    };
    let _guest = log_as_the_guest(validate);
    take_longest_log_line();
    validate();
    let longest = take_longest_log_line();
    assert!(longest > 0, "the guest subscriber handed the host no line");
    assert!(
        longest < 4 * rave_engine::bounded::MAX_DETAIL_BYTES,
        "a log line copied a ledger: {longest} bytes"
    );
}

// -----------------------------------------------------------------------------
// What a spend reads, after a short history and a long one
// -----------------------------------------------------------------------------

fn agreement_parked_against() -> ActionHash {
    ActionHash::from_raw_32(vec![234; 32])
}

/// The spend into credit the credit check backs, judged on top of the
/// spender's chain: the walk stops at the credit check RAVE and the ledger
/// carrier below it.
#[test]
fn a_spend_into_credit_reads_as_much_however_long_its_authors_history() {
    assert_reads_do_not_grow_with_history(spender(), |mut chain, mock| {
        set_zome_info_with_link_types(mock, 32, LINK_TYPE_COUNT);
        expect_log_lines(mock);
        chain.extend(holding_50_and(
            0,
            vec![record_with_app_entry::<RAVE>(credit_check_rave())],
        ));
        let action = create_app_action_on(&chain, Timestamp::from_micros(4));
        (
            vec![chain],
            network_holding(global_definition(vec![charging_ten_percent()]), vec![]),
            Box::new(move || {
                proposal_spending_100_from("50", charged_ten())
                    .validate_ledger(&mut AuthorsChain::below(&action), action.clone(), false)
                    .map(|()| ValidateCallbackResult::Valid)
            }),
        )
    });
}

/// A parked spend through its whole validation: the agreement's gate, then
/// the ledger, read from the carrier just below it.
#[test]
fn a_parked_spend_reads_as_much_however_long_its_authors_history() {
    assert_reads_do_not_grow_with_history(spender(), |mut chain, mock| {
        set_zome_info_with_link_types(mock, 32, LINK_TYPE_COUNT);
        expect_log_lines(mock);
        chain.extend(chain_holding("1000").records()[1..].to_vec());
        let tag = parked_spend_tag(
            UnitMap::from(vec![(0, "100")]),
            charged_ten(),
            Ledger::new(vec![(0, "890")], vec![], vec![(0, "10")], vec![]),
            global_definition_hash(),
        );
        let action = TypedAction {
            header: chain.next_header(Timestamp::from_micros(2)),
            data: CreateLinkData {
                base_address: agreement_parked_against().into(),
                target_address: fee_collector().into(),
                zome_index: 0.into(),
                link_type: link_type_index(LinkTypes::ParkedSpendBalance).into(),
                tag: LinkTag(tag),
            },
        };
        (
            vec![chain],
            network_holding(
                global_definition(vec![charging_ten_percent()]),
                vec![
                    (
                        agreement_parked_against(),
                        smart_agreement_record_with_roles(
                            ExecutorRules::Any,
                            vec![ea_role("spender", RoleQualification::Any)],
                        ),
                    ),
                    (
                        smart_agreement_code_template_hash(),
                        code_template_record(dummy_code_template(PermissionSpace::default())),
                    ),
                ],
            ),
            Box::new(move || validate_parked_spend_balance(action)),
        )
    });
}
