use super::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::smart_agreement::{
    CustomQuery, DataFetchInstruction, InputRules, Instruction,
};
use rave_engine::types::{
    AgreementDefInput, CodeTemplate, ExecutionEngine, ExecutorRules, GlobalDefinition,
    LaneDefinition, MigrationConfig, PermissionSpace, RAVEInput, RAVEInputHandler,
    RAVEInputStdPayload, RAVEInputStdPayloadInner, RAVEOutput, SmartAgreement, UnitMap, RAVE,
};
use serde_json::{json, Value};
use transactor_integrity::prelude::validate_create_rave;

/// An agreement these RAVEs run under must name this template too.
pub fn rave_code_template() -> ActionHash {
    action_hash_from_seed(11)
}

pub fn single(data: Value, link_hash: Option<ActionHash>) -> RAVEInputStdPayload {
    RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
        data: Box::new(data),
        link_hash: link_hash.map(Into::into),
    })
}

/// Asserting on a rule name alone would also pass on Rule 2's schema failure,
/// which names the input too.
pub const DERIVED_MISMATCH: &str = "does not match what validation derives";

/// Read from the library rather than restated, so tests run against what is
/// deployed.
fn credit_library_file(name: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../../smart_agreement_library/library/__system_credit_limit_computation")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

pub fn credit_check_code_template() -> CodeTemplate {
    CodeTemplate {
        version: semver::Version::new(0, 0, 0),
        title: "__system_credit_limit_computation".to_string(),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rmp_serde::to_vec(&credit_library_file("execution_code.rhai"))
            .expect("encode the rhai script"),
        agreement_definition_input: AgreementDefInput(
            serde_json::from_str(&credit_library_file("agreement_definition_input.json"))
                .expect("the agreement definition input schema parses"),
        ),
        runtime_input_signature: serde_json::from_str(&credit_library_file(
            "runtime_input_signature.json",
        ))
        .expect("the runtime input signature parses"),
        output_signature: serde_json::from_str(&credit_library_file("output_signature.json"))
            .expect("the output signature parses"),
        one_time_run: false,
        aggregate_execution: false,
        tags: Vec::new(),
        permissions: PermissionSpace::Global(None),
    }
}

/// A `Fixed` base of 10000 and the adjustment the executor derives.
pub fn credit_check_agreement() -> SmartAgreement {
    credit_check_agreement_fixing(json!({ "0": "10000" }))
}

/// The script outputs `base` as is when there is no adjustment.
pub fn credit_check_agreement_fixing(base: Value) -> SmartAgreement {
    SmartAgreement {
        title: "Global: credit check".to_string(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: rave_code_template(),
        input_rules: InputRules(vec![
            DataFetchInstruction {
                name: "credit_limit".to_string(),
                instruction: Instruction::Fixed(base),
            },
            DataFetchInstruction {
                name: "credit_adjustment_execution".to_string(),
                instruction: Instruction::Custom(CustomQuery::GetCreditAdjustment),
            },
        ]),
        roles: Vec::new(),
        executor_rules: ExecutorRules::Any,
        tags: Vec::new(),
        permissions: PermissionSpace::Global(None),
    }
}

pub fn credit_global_definition() -> GlobalDefinition {
    let mut gd = test_global_definition_with_window(MigrationConfig::default(), 0, i64::MAX);
    gd.system_rave_agreements.compute_credit_limit = credit_check_agreement_hash().into();
    gd
}

pub fn credit_global_definition_hash() -> ActionHash {
    action_hash_from_seed(12)
}

/// Named in a B64 field, which checks its location bytes on deserialize, so
/// built with `from_raw_32`.
pub fn credit_check_agreement_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![70; 32])
}

pub fn credit_check_rave(adjustments: Value, limit: &str) -> RAVE {
    credit_check_rave_naming(adjustments, limit, Vec::new())
}

/// Nothing but the executor constrains `lane_definitions` for a `Global` code
/// template.
pub fn credit_check_rave_naming(
    adjustments: Value,
    limit: &str,
    lane_definitions: Vec<ActionHash>,
) -> RAVE {
    let mut inputs = RAVEInputHandler::new();
    inputs.insert(
        "credit_limit".to_string(),
        single(json!({ "0": "10000" }), None),
    );
    inputs.insert(
        "credit_adjustment_execution".to_string(),
        single(adjustments, None),
    );
    RAVE {
        code_template: rave_code_template(),
        smart_agreement: credit_check_agreement_hash(),
        required_inputs: Box::new(RAVEInput::new(RAVEInputHandler::new(), inputs)),
        output: Box::new(RAVEOutput {
            unyt_allocation: None,
            credit_limit: Some(UnitMap::from(vec![(0u32, limit)])),
            locked: None,
            carryover: None,
            computed_values: None,
        }),
        global_definition: credit_global_definition_hash(),
        lane_definitions,
        executed_timestamp: Timestamp::from_micros(1),
    }
}

/// The `Custom` check is exact JSON equality, so a value the msgpack round trip
/// changes would be a false refusal only this path can see.
pub fn through_entry(rave: RAVE) -> RAVE {
    let entry = Entry::try_from(rave).expect("serialize the RAVE into an entry");
    RAVE::try_from(&entry).expect("read the RAVE back out of its entry")
}

pub fn validate_credit_check_rave(
    author: AgentPubKey,
    global_definition: GlobalDefinition,
    chain: Vec<Record>,
    rave: RAVE,
) -> ExternResult<ValidateCallbackResult> {
    validate_credit_rave(
        author,
        global_definition,
        chain,
        rave,
        credit_check_agreement(),
        Vec::new(),
    )
}

pub fn validate_credit_rave(
    author: AgentPubKey,
    global_definition: GlobalDefinition,
    chain: Vec<Record>,
    rave: RAVE,
    agreement: SmartAgreement,
    lanes: Vec<(ActionHash, LaneDefinition)>,
) -> ExternResult<ValidateCallbackResult> {
    validate_credit_rave_under(
        credit_check_code_template(),
        author,
        global_definition,
        chain,
        rave,
        agreement,
        lanes,
    )
}

pub fn validate_credit_rave_under(
    code_template: CodeTemplate,
    author: AgentPubKey,
    global_definition: GlobalDefinition,
    chain: Vec<Record>,
    rave: RAVE,
    agreement: SmartAgreement,
    lanes: Vec<(ActionHash, LaneDefinition)>,
) -> ExternResult<ValidateCallbackResult> {
    let mut mock = MockHdkT::new();
    let mut records = vec![
        (
            credit_check_agreement_hash(),
            smart_agreement_record_from(agreement),
        ),
        (rave_code_template(), code_template_record(code_template)),
        (
            credit_global_definition_hash(),
            global_definition_record(global_definition),
        ),
    ];
    records.extend(
        lanes
            .into_iter()
            .map(|(hash, lane)| (hash, lane_definition_record(lane))),
    );
    let served = expect_walk_and_records(&mut mock, author.clone(), chain, records);
    set_hdk(mock);
    validate_create_rave(
        create_app_action_on(&served, Timestamp::from_micros(1)),
        through_entry(rave),
    )
}

/// So these RAVEs meet Rule 8 as a lane's adjustment, not as the credit check.
pub fn other_credit_check_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![73; 32])
}

pub fn credit_rave_limited_to(limit: Value, lane_definitions: Vec<ActionHash>) -> RAVE {
    let mut rave = credit_check_rave_naming(json!([]), "0", lane_definitions);
    let mut inputs = RAVEInputHandler::new();
    inputs.insert("credit_limit".to_string(), single(limit.clone(), None));
    inputs.insert(
        "credit_adjustment_execution".to_string(),
        single(json!([]), None),
    );
    rave.required_inputs = Box::new(RAVEInput::new(RAVEInputHandler::new(), inputs));
    rave.output.credit_limit =
        Some(serde_json::from_value(limit).expect("a credit limit is a unit map"));
    rave
}
