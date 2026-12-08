mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::prelude::{PresetVariables, RhaiEngine};
use rave_engine::test_support::evidence::{closed, counterparty, victim, BOB, CLOSED};
use rave_engine::types::entries::smart_agreement::{derive_credit_adjustment, InputRules};
use rave_engine::types::{
    AgreementDefInput, CodeTemplate, ExecutionEngine, ExecutorRules, GlobalDefinition, Ledger,
    MonetaryUnitProperties, Payload, PermissionSpace, RAVEInput, RAVEInputHandler, Runs,
    SmartAgreement, TxStateManager, UnitDefinition, UnitFee, UnitMap, UnitRecovery, UnytType, RAVE,
};
use serde_json::{json, Value};
use std::str::FromStr;
use transactor_integrity::prelude::{validate_create_rave, TxProcessor};
use zfuel::fraction::Fraction;
use zfuel::fuel::ZFuel;

fn recovery_agent() -> AgentPubKey {
    agent_pub_key_from_seed_32(150)
}

fn recovery() -> UnitRecovery {
    UnitRecovery {
        agent: recovery_agent().into(),
        agreement: recovery_agreement_hash().into(),
    }
}

fn recovery_agreement_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![151; 32])
}

fn naming(unit_recovery: UnitRecovery) -> GlobalDefinition {
    let mut definition = credit_global_definition();
    definition.unit_recovery = Some(unit_recovery);
    definition
}

fn recovery_run_at(author: AgentPubKey, credit_limit: &str, seq: u32) -> (RAVE, Record) {
    let rave = credit_limit_rave(
        recovery_agreement_hash(),
        credit_global_definition_hash(),
        UnitMap::from(vec![(0u32, credit_limit)]),
    );
    let record = record_with_app_entry_at::<RAVE>(
        author,
        Timestamp::from_micros(0),
        seq,
        Entry::try_from(rave.clone()).expect("serialize the recovery run"),
    );
    (rave, record)
}

fn counted(run: &RAVE) -> Value {
    json!({ "output": { "credit_limit": run.output.credit_limit } })
}

// ---------------------------------------------------------------------------
// Rule 8: who a recovery run raises credit for
// ---------------------------------------------------------------------------

/// The credit check's script stands in: Rule 8 reads a run's agreement and
/// author, never what the script did.
fn validate_run_of_the_recovery_agreement(
    author: AgentPubKey,
    unit_recovery: Option<UnitRecovery>,
) -> ExternResult<ValidateCallbackResult> {
    let mut definition = credit_global_definition();
    definition.system_rave_agreements.compute_credit_limit = other_credit_check_hash().into();
    definition.unit_recovery = unit_recovery.map(|recovery| UnitRecovery {
        agreement: credit_check_agreement_hash().into(),
        ..recovery
    });
    // Base unit credit, and a unit no lane holds.
    let limit = json!({ "0": "10", "9": "3" });
    validate_credit_rave(
        author,
        definition,
        Vec::new(),
        credit_rave_limited_to(limit.clone(), Vec::new()),
        credit_check_agreement_fixing(limit),
        Vec::new(),
    )
}

#[test]
fn a_run_by_the_recovery_agent_raises_its_credit_in_any_unit() {
    assert_valid(validate_run_of_the_recovery_agreement(
        recovery_agent(),
        Some(recovery()),
    ));
}

#[test]
fn a_run_of_the_recovery_agreement_by_another_author_is_refused() {
    assert_invalid_contains(
        validate_run_of_the_recovery_agreement(agent_pub_key_from_seed_32(9), Some(recovery())),
        "Only the recovery agent",
    );
}

/// The control: the naming is what admits the run.
#[test]
fn the_same_run_under_a_definition_naming_no_recovery_is_refused() {
    assert_invalid_contains(
        validate_run_of_the_recovery_agreement(recovery_agent(), None),
        "not enforced by the global definition",
    );
}

// ---------------------------------------------------------------------------
// What the credit check counts
// ---------------------------------------------------------------------------

/// The shipped base of 10000, raised to `limit`.
fn credit_check_by(
    author: AgentPubKey,
    definition: GlobalDefinition,
    chain: Vec<Record>,
    adjustments: Value,
    limit: &str,
) -> ExternResult<ValidateCallbackResult> {
    validate_credit_check_rave(
        author,
        definition,
        chain,
        credit_check_rave(adjustments, limit),
    )
}

#[test]
fn the_credit_check_counts_the_recovery_agents_latest_run_alone() {
    let (first, older) = recovery_run_at(recovery_agent(), "5", 1);
    let (latest, newer) = recovery_run_at(recovery_agent(), "12", 2);
    let chain = || vec![older.clone(), newer.clone()];

    assert_valid(credit_check_by(
        recovery_agent(),
        naming(recovery()),
        chain(),
        json!([counted(&latest)]),
        "10012",
    ));
    for (claimed, limit) in [
        (json!([counted(&first)]), "10005"),
        (json!([counted(&first), counted(&latest)]), "10017"),
        (
            json!([serde_json::to_value(&latest).expect("the whole run")]),
            "10012",
        ),
        (json!([]), "10000"),
    ] {
        assert_invalid_contains(
            credit_check_by(
                recovery_agent(),
                naming(recovery()),
                chain(),
                claimed,
                limit,
            ),
            DERIVED_MISMATCH,
        );
    }
}

#[test]
fn a_definition_naming_another_agreement_counts_none_of_the_old_ones_runs() {
    let (run, record) = recovery_run_at(recovery_agent(), "12", 1);
    let another = || UnitRecovery {
        agent: recovery_agent().into(),
        agreement: ActionHash::from_raw_32(vec![153; 32]).into(),
    };
    assert_valid(credit_check_by(
        recovery_agent(),
        naming(another()),
        vec![record.clone()],
        json!([]),
        "10000",
    ));
    assert_invalid_contains(
        credit_check_by(
            recovery_agent(),
            naming(another()),
            vec![record],
            json!([counted(&run)]),
            "10012",
        ),
        DERIVED_MISMATCH,
    );
}

#[test]
fn another_authors_credit_counts_no_recovery_run() {
    let other = agent_pub_key_from_seed_32(9);
    let (run, record) = recovery_run_at(other.clone(), "12", 1);
    assert_valid(credit_check_by(
        other.clone(),
        naming(recovery()),
        vec![record.clone()],
        json!([]),
        "10000",
    ));
    assert_invalid_contains(
        credit_check_by(
            other,
            naming(recovery()),
            vec![record],
            json!([counted(&run)]),
            "10012",
        ),
        DERIVED_MISMATCH,
    );
}

/// A run the lanes already counted is not counted again as the recovery.
#[test]
fn the_recovery_run_counts_after_the_lanes_runs_and_once() {
    let adjustment = ActionHash::from_raw_32(vec![71; 32]);
    let mut definition = naming(recovery());
    definition.lane_def.special_agents.bridging_agent.pub_key = recovery_agent().into();
    definition.lane_def.rave_agreements.credit_limit_adjustment = Some(adjustment.clone().into());
    let lane_run = credit_limit_rave(
        adjustment,
        credit_global_definition_hash(),
        UnitMap::from(vec![(0u32, "3")]),
    );
    let lane_record = record_with_app_entry_at::<RAVE>(
        recovery_agent(),
        Timestamp::from_micros(0),
        1,
        Entry::try_from(lane_run.clone()).expect("serialize the adjustment"),
    );
    let (run, record) = recovery_run_at(recovery_agent(), "12", 2);
    let whole = |rave: &RAVE| serde_json::to_value(rave).expect("the whole run");

    assert_valid(credit_check_by(
        recovery_agent(),
        definition,
        vec![lane_record, record.clone()],
        json!([whole(&lane_run), counted(&run)]),
        "10015",
    ));

    let mut shared = naming(recovery());
    shared.lane_def.special_agents.bridging_agent.pub_key = recovery_agent().into();
    shared.lane_def.rave_agreements.credit_limit_adjustment =
        Some(recovery_agreement_hash().into());
    assert_valid(credit_check_by(
        recovery_agent(),
        shared,
        vec![record],
        json!([whole(&run)]),
        "10012",
    ));
}

// ---------------------------------------------------------------------------
// Fees
// ---------------------------------------------------------------------------

fn unit_definition_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![231; 32])
}

fn charging_ten_percent() -> GlobalDefinition {
    let mut definition = naming(recovery());
    definition
        .lane_def
        .service_units
        .0
        .insert("0".to_string(), unit_definition_hash().into());
    definition
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees = vec![UnitFee {
        unit_definition: unit_definition_hash().into(),
        unit_index: 0,
        spender_pay_percent: Fraction::new(10, 100).expect("a percent"),
        fee_cap: None,
        fee_trigger: ZFuel::from_str("1000").expect("a trigger"),
        exempt_agents: vec![],
    }];
    definition
}

fn monetary_unit() -> Record {
    unit_definition_record(UnitDefinition {
        unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties::default()),
        unit_symbol: "ZF".to_string(),
        ..Default::default()
    })
}

fn network_records(definition: GlobalDefinition) -> Vec<(ActionHash, Record)> {
    vec![
        (
            credit_global_definition_hash(),
            global_definition_record(definition),
        ),
        (unit_definition_hash(), monetary_unit()),
        (
            fee_collection_agreement_hash(),
            smart_agreement_record(ExecutorRules::AuthorizedExecutor(fee_collector().into())),
        ),
    ]
}

fn spending(spent: &str, fee: UnitMap, ledger: Ledger) -> TxProcessor {
    let amount = UnitMap::from(vec![(0, spent)]);
    TxProcessor {
        state: TxStateManager::InitialProposal(amount.clone()),
        amount,
        fee,
        payload: Payload::None,
        timestamp: Timestamp::from_micros(2),
        ledger,
        global_definition: credit_global_definition_hash(),
        lane_definitions: Vec::new(),
        executor: None,
    }
}

fn spend_from_1000_by(spender: AgentPubKey, fee: &str, proposed: &str) -> ExternResult<()> {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_log_lines(&mut mock);
    expect_records_by_hash(&mut mock, network_records(charging_ten_percent()));
    set_hdk(mock);
    let fee = if fee == "0" {
        UnitMap::new()
    } else {
        UnitMap::from(vec![(0, fee)])
    };
    spending(
        "-100",
        fee,
        Ledger::new(vec![(0, "1000")], vec![], vec![], vec![(0, proposed)]),
    )
    .validate_ledger(
        &mut chain_ending_on(
            spender.clone(),
            Ledger::new(vec![(0, "1000")], vec![], vec![], vec![]),
        )
        .walk(),
        create_app_action(spender),
        false,
    )
}

#[test]
fn the_recovery_agent_alone_pays_no_fee_in_a_unit_that_charges_one() {
    spend_from_1000_by(recovery_agent(), "0", "-100").expect("the agent spends free of fees");
    assert_errs_containing(
        spend_from_1000_by(recovery_agent(), "10", "-110"),
        "Fee mismatch",
    );
    let other = agent_pub_key_from_seed_32(9);
    spend_from_1000_by(other.clone(), "10", "-110").expect("the fee is charged");
    assert_errs_containing(spend_from_1000_by(other, "0", "-100"), "Fee mismatch");
}

// ---------------------------------------------------------------------------
// End to end: the shipped recovery script, the credit check, and a spend
// ---------------------------------------------------------------------------

fn recovery_template_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![152; 32])
}

fn recovery_library_file(name: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../../smart_agreement_library/library/__system_unit_recovery")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn recovery_json(name: &str) -> Value {
    serde_json::from_str(&recovery_library_file(name)).expect("the library's JSON parses")
}

fn recovery_code_template() -> CodeTemplate {
    CodeTemplate {
        version: semver::Version::new(0, 0, 0),
        title: "__system_unit_recovery".to_string(),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rmp_serde::to_vec(&recovery_library_file("execution_code.rhai"))
            .expect("encode the rhai script"),
        agreement_definition_input: AgreementDefInput(recovery_json(
            "agreement_definition_input.json",
        )),
        runtime_input_signature: recovery_json("runtime_input_signature.json"),
        output_signature: recovery_json("output_signature.json"),
        one_time_run: false,
        aggregate_execution: false,
        tags: Vec::new(),
        permissions: PermissionSpace::Global(None),
    }
}

/// The shipped agreement, its executor set as the CLI publishes it.
fn recovery_agreement() -> SmartAgreement {
    let rules = recovery_json("agreements/agreement_rules_1.json");
    SmartAgreement {
        title: "Global: unit recovery".to_string(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: recovery_template_hash(),
        input_rules: serde_json::from_value::<InputRules>(rules["input_rules"].clone())
            .expect("the shipped input rules"),
        roles: Vec::new(),
        executor_rules: ExecutorRules::AuthorizedExecutor(recovery_agent().into()),
        tags: Vec::new(),
        permissions: PermissionSpace::Global(None),
    }
}

fn run(
    agreement: &ActionHash,
    template: &CodeTemplate,
    inputs: RAVEInputHandler,
    at: Timestamp,
) -> (RAVEInput, RAVE) {
    let required = RAVEInput::new(RAVEInputHandler::new(), inputs);
    let engine_input: Value = (&required).into();
    let output = RhaiEngine::new()
        .execute(
            &engine_input,
            template.execution_code.clone(),
            Some(PresetVariables {
                ea_id: agreement.clone(),
                executor: recovery_agent(),
                executed_timestamp: at,
            }),
        )
        .expect("the shipped script runs")
        .output;
    let rave = RAVE {
        code_template: template_hash_of(agreement),
        smart_agreement: agreement.clone(),
        required_inputs: Box::new(required.clone()),
        output: Box::new(output),
        global_definition: credit_global_definition_hash(),
        lane_definitions: Vec::new(),
        executed_timestamp: at,
    };
    (required, rave)
}

fn template_hash_of(agreement: &ActionHash) -> ActionHash {
    if *agreement == recovery_agreement_hash() {
        recovery_template_hash()
    } else {
        rave_code_template()
    }
}

fn input(name: &str, data: Value, into: &mut RAVEInputHandler) {
    into.insert(name.to_string(), single(data, None));
}

struct Stranded {
    chains: Vec<TestChain>,
    commitment: ActionHash,
    close: ActionHash,
}

impl Stranded {
    fn new(debited: &str) -> Self {
        let alice = victim(UnitMap::from(vec![(0, debited)]));
        let mut bob = counterparty(BOB);
        let close = closed(&mut bob, CLOSED);
        Stranded {
            chains: vec![alice.chain, alice.definitions.chain, bob],
            commitment: alice.commitment,
            close,
        }
    }

    fn serve(&self, chain: &TestChain) {
        let mut mock = MockHdkT::new();
        set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
        expect_log_lines(&mut mock);
        let mut definition = charging_ten_percent();
        definition.system_rave_agreements.compute_credit_limit =
            credit_check_agreement_hash().into();
        let mut records = network_records(definition);
        records.extend([
            (
                recovery_agreement_hash(),
                smart_agreement_record_from(recovery_agreement()),
            ),
            (
                recovery_template_hash(),
                code_template_record(recovery_code_template()),
            ),
            (
                credit_check_agreement_hash(),
                smart_agreement_record_from(credit_check_agreement_fixing(json!({ "0": "0" }))),
            ),
            (
                rave_code_template(),
                code_template_record(credit_check_code_template()),
            ),
        ]);
        let mut chains = self.chains.clone();
        chains.push(chain.clone());
        serve_chains(&mut mock, chains, records);
        set_hdk(mock);
    }
}

fn commit(stranded: &Stranded, chain: &mut TestChain, rave: RAVE) {
    stranded.serve(chain);
    let at = rave.executed_timestamp;
    assert_valid(validate_create_rave(
        create_app_action_on(chain, at),
        through_entry(rave.clone()),
    ));
    chain.push_entry::<RAVE>(at, Entry::try_from(rave).expect("serialize the RAVE"));
}

/// With no base credit, and free of fees.
#[test]
fn a_recovery_run_lets_its_agent_spend_exactly_what_it_recovered() {
    let stranded = Stranded::new("-10");
    let mut chain = chain_ending_on(recovery_agent(), Ledger::empty());

    let mut evidence = RAVEInputHandler::new();
    input("call_method", json!("stranded_commitment"), &mut evidence);
    input(
        "evidence",
        json!({
            "commitment": stranded.commitment.to_string(),
            "close": stranded.close.to_string(),
        }),
        &mut evidence,
    );
    input("previous_execution", Value::Null, &mut evidence);
    stranded.serve(&chain);
    let (_, recovered) = run(
        &recovery_agreement_hash(),
        &recovery_code_template(),
        evidence,
        Timestamp::from_micros(2),
    );
    assert_eq!(
        recovered.output.credit_limit,
        Some(UnitMap::from(vec![(0, "10")]))
    );
    commit(&stranded, &mut chain, recovered);

    stranded.serve(&chain);
    let adjustments = derive_credit_adjustment(
        &mut Runs::new(chain.walk()),
        &credit_global_definition_hash(),
        &[],
        &recovery_agent().into(),
    )
    .expect("the coordinator's derivation");
    let mut check = RAVEInputHandler::new();
    input("credit_limit", json!({ "0": "0" }), &mut check);
    input("credit_adjustment_execution", adjustments, &mut check);
    let (_, credit_check) = run(
        &credit_check_agreement_hash(),
        &credit_check_code_template(),
        check,
        Timestamp::from_micros(3),
    );
    assert_eq!(
        credit_check.output.credit_limit,
        Some(UnitMap::from(vec![(0, "10")]))
    );
    commit(&stranded, &mut chain, credit_check);

    let spend = |spent: &str| {
        stranded.serve(&chain);
        spending(
            spent,
            UnitMap::new(),
            Ledger::new(vec![], vec![], vec![], vec![(0, spent)]),
        )
        .validate_ledger(
            &mut chain.walk(),
            create_app_action_at(recovery_agent(), Timestamp::from_micros(4)),
            false,
        )
    };
    spend("-10").expect("the recovered amount is spendable");
    assert_errs_containing(spend("-11"), "exceeds credit limit");
}
