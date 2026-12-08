use crate::json_schema_validator::{validate_json_schema, validate_rave_inputs};
use crate::rhai_engine::tests::evidence::unresolvable;
use crate::rhai_engine::tests::{
    assert_judges_invalid, run_with_input, shipped_template, shipped_template_file,
};
use crate::rhai_engine::RhaiEngineOutput;
use crate::test_support::chain::{serve_chains, TestChain};
use crate::test_support::evidence::{
    a_victim, accept_of, agent, another_commitment, closed, counterparty, key_of, millis,
    reject_of, serve, victim, ALICE, ANSWERED, BEFORE, BOB, CLOSED,
};
use crate::types::entries::utils::default_version;
use crate::types::entries::{Accept, AgreementDefInput, CodeTemplate, OtherOptions, Reject};
use crate::types::{RejectHash, SmartAgreement, UnitMap};
use ::hdk::hdk::set_hdk;
use ::hdk::prelude::MockHdkT;
use hdi::prelude::*;
use serde_json::{json, Value};

const TEMPLATE: &str = "__system_unit_recovery";

fn json_file(file: &str) -> Value {
    serde_json::from_str(&shipped_template_file(TEMPLATE, file)).expect("JSON")
}

fn input(method: &str, evidence: Value, previous: Value) -> Value {
    json!({
        "consumed_inputs": {},
        "inputs": {
            "call_method": { "data": method },
            "evidence": { "data": evidence },
            "previous_execution": { "data": previous },
        },
    })
}

fn evidence(commitment: &ActionHash, close: &ActionHash) -> Value {
    json!({ "commitment": commitment.to_string(), "close": close.to_string() })
}

fn running(input: &Value) -> ExternResult<RhaiEngineOutput> {
    run_with_input(input, &shipped_template(TEMPLATE))
}

fn recovering(evidence: Value, previous: Value) -> ExternResult<RhaiEngineOutput> {
    running(&input("stranded_commitment", evidence, previous))
}

/// `run` as `GetPreviousExecution` hands it to the next run.
fn previous(run: &RhaiEngineOutput) -> Value {
    json!({
        "id": ActionHashB64::from(ActionHash::from_raw_32(vec![77; 32])),
        "output": run.output,
    })
}

/// Its credit is a placeholder.
fn having_recovered(hashes: impl IntoIterator<Item = String>) -> Value {
    let recovered: serde_json::Map<String, Value> = hashes
        .into_iter()
        .map(|hash| (hash, json!("stranded_commitment")))
        .collect();
    json!({ "output": { "credit_limit": { "0": "1" }, "carryover": { "recovered": recovered } } })
}

/// Closed three actions after Alice's commitment, none of them an answer.
fn bob_closed() -> (TestChain, ActionHash) {
    let mut bob = counterparty(BOB);
    bob.fill(3, millis(ANSWERED));
    let close = closed(&mut bob, CLOSED);
    (bob, close)
}

/// Also checks the whole output against the shipped output signature, which no
/// rule checks.
fn assert_passes_rules_2_and_3(input: &Value, output: &RhaiEngineOutput) {
    assert_eq!(
        validate_rave_inputs(&json_file("runtime_input_signature.json"), input),
        Ok(())
    );
    let signature = json_file("output_signature.json");
    let computed_values = output
        .output
        .computed_values
        .as_ref()
        .expect("a recovery computes its values");
    assert_eq!(
        validate_json_schema(
            CodeTemplate::computed_values_schema(&signature).expect("declared"),
            computed_values
        ),
        Ok(())
    );
    let output = serde_json::to_value(&output.output).expect("the output as JSON");
    assert_eq!(validate_json_schema(&signature, &output), Ok(()));
}

#[test]
fn two_runs_add_up_their_credit_per_unit_and_recover_each_commitment_once() {
    // Negative amounts are paid out, positive ones asked for.
    let mut alice = victim(UnitMap::from(vec![(0, "-10"), (3, "-7")]));
    let second = alice.commits(UnitMap::from(vec![(0, "-5"), (2, "3")]));
    let first = alice.commitment.clone();
    let (bob, close) = bob_closed();
    serve(&alice, vec![bob], |_| {});

    let first_input = input("stranded_commitment", evidence(&first, &close), Value::Null);
    let first_run = running(&first_input).expect("the first commitment is recovered");
    let second_input = input(
        "stranded_commitment",
        evidence(&second, &close),
        previous(&first_run),
    );
    let second_run = running(&second_input).expect("the second commitment is recovered");

    let recovery = |commitment: &ActionHash, recovered: Value| {
        json!({
            "method": "stranded_commitment",
            "victim": agent(ALICE).to_string(),
            "recovered": recovered,
            "counterparty": agent(BOB).to_string(),
            "commitment": commitment.to_string(),
            "close": close.to_string(),
        })
    };
    assert_eq!(
        serde_json::to_value(&first_run.output).expect("JSON"),
        json!({
            "credit_limit": { "0": "10", "3": "7" },
            "carryover": { "recovered": { first.to_string(): "stranded_commitment" } },
            "computed_values": recovery(&first, json!({ "0": "10", "3": "7" })),
            "unyt_allocation": null,
            "locked": null,
        })
    );
    let second_output = serde_json::to_value(&second_run.output).expect("JSON");
    assert_eq!(
        second_output["credit_limit"],
        json!({ "0": "15", "3": "7" })
    );
    assert_eq!(
        second_output["carryover"],
        json!({ "recovered": {
            first.to_string(): "stranded_commitment",
            second.to_string(): "stranded_commitment",
        } })
    );
    assert_eq!(
        second_output["computed_values"],
        recovery(&second, json!({ "0": "5" }))
    );

    assert_passes_rules_2_and_3(&first_input, &first_run);
    assert_passes_rules_2_and_3(&second_input, &second_run);
}

// ---------------------------------------------------------------------------
// What a run refuses
// ---------------------------------------------------------------------------

#[test]
fn the_shipped_output_signature_refuses_a_run_missing_what_the_next_run_or_customer_service_reads()
{
    let alice = a_victim();
    let (bob, close) = bob_closed();
    serve(&alice, vec![bob], |_| {});
    let run = running(&input(
        "stranded_commitment",
        evidence(&alice.commitment, &close),
        Value::Null,
    ))
    .expect("the commitment is recovered");
    let signature = json_file("output_signature.json");
    let output = serde_json::to_value(&run.output).expect("the output as JSON");
    assert_eq!(validate_json_schema(&signature, &output), Ok(()));
    for part in ["credit_limit", "carryover", "computed_values"] {
        let mut missing = output.clone();
        missing.as_object_mut().expect("an object").remove(part);
        assert!(
            validate_json_schema(&signature, &missing).is_err(),
            "{part}"
        );
    }
}

#[test]
fn an_unknown_method_or_evidence_missing_a_hash_is_refused() {
    set_hdk(MockHdkT::new());
    let commitment = another_commitment().to_string();
    for (method, evidence, refusal) in [
        ("withdraw", json!({}), "Unknown method: withdraw"),
        (
            "stranded_commitment",
            json!("not a map"),
            "The evidence is not a map of hashes",
        ),
        (
            "stranded_commitment",
            json!({ "close": commitment }),
            "The evidence names no commitment hash",
        ),
        (
            "stranded_commitment",
            json!({ "commitment": commitment }),
            "The evidence names no close hash",
        ),
        (
            "stranded_commitment",
            json!({ "commitment": commitment, "close": 7 }),
            "The evidence names no close hash",
        ),
    ] {
        assert_judges_invalid(running(&input(method, evidence, Value::Null)), refusal);
    }
}

#[test]
fn a_commitment_that_debited_less_than_a_whole_unit_of_every_unit_is_refused() {
    // Negative amounts are paid out, positive ones asked for.
    for (amount, refusal) in [
        (vec![(2, "3")], "debited nothing"),
        (vec![(1, "-5")], "debited nothing"),
        (
            vec![(0, "-0.5"), (3, "-0.99")],
            "debited less than 1 whole unit of every unit",
        ),
    ] {
        let alice = victim(UnitMap::from(amount));
        let (bob, close) = bob_closed();
        serve(&alice, vec![bob], |_| {});
        assert_judges_invalid(
            recovering(evidence(&alice.commitment, &close), Value::Null),
            refusal,
        );
    }
    let mut alice = a_victim();
    let unowned_dust = alice.commits_to(off_curve(), UnitMap::from(vec![(0, "-0.5")]));
    serve(&alice, vec![], |_| {});
    assert_judges_invalid(
        proving(
            json!({ "commitment": unowned_dust.to_string() }),
            Value::Null,
        ),
        "less than 1 whole unit",
    );
    let alice = victim(UnitMap::from(vec![(0, "-0.5"), (3, "-1")]));
    let (bob, close) = bob_closed();
    serve(&alice, vec![bob], |_| {});
    let dust = recovering(evidence(&alice.commitment, &close), Value::Null)
        .expect("one whole unit of one unit is enough");
    let dust = serde_json::to_value(&dust.output).expect("JSON");
    let debited = json!({ "0": "0.5", "3": "1" });
    assert_eq!(dust["credit_limit"], debited);
    assert_eq!(dust["computed_values"]["recovered"], debited);
}

#[test]
fn what_needs_no_walk_is_refused_before_the_walk() {
    let alice = a_victim();
    let dust = victim(UnitMap::from(vec![(0, "-0.5")]));
    let (bob, close) = bob_closed();
    for (victim, previous, refusal) in [
        (
            &alice,
            having_recovered([alice.commitment.to_string()]),
            "is already recovered",
        ),
        (&dust, Value::Null, "less than 1 whole unit"),
    ] {
        serve(victim, vec![bob.clone()], unresolvable(close.clone()));
        assert_judges_invalid(
            recovering(evidence(&victim.commitment, &close), previous),
            refusal,
        );
    }
}

#[test]
fn a_commitment_its_counterparty_answered_is_refused_naming_the_answer() {
    let alice = a_victim();
    for kind in ["accept", "reject"] {
        let mut bob = counterparty(BOB);
        let answer = if kind == "accept" {
            bob.push_entry::<Accept>(millis(ANSWERED), accept_of(&alice.commitment))
        } else {
            bob.push_entry::<Reject>(
                millis(ANSWERED),
                reject_of(RejectHash::Commitment(alice.commitment.clone())),
            )
        };
        let close = closed(&mut bob, CLOSED);
        serve(&alice, vec![bob], |_| {});
        assert_judges_invalid(
            recovering(evidence(&alice.commitment, &close), Value::Null),
            &format!("was answered: {kind} {}", answer.action_address()),
        );
    }
}

// ---------------------------------------------------------------------------
// The shipped agreement
// ---------------------------------------------------------------------------

fn code_template() -> CodeTemplate {
    let options: OtherOptions =
        serde_json::from_value(json_file("other_options.json")).expect("the options");
    CodeTemplate {
        version: default_version(),
        title: TEMPLATE.to_string(),
        execution_engine: Default::default(),
        execution_code: rmp_serde::to_vec(&shipped_template(TEMPLATE)).expect("the script"),
        agreement_definition_input: AgreementDefInput(json_file("agreement_definition_input.json")),
        runtime_input_signature: json_file("runtime_input_signature.json"),
        output_signature: json_file("output_signature.json"),
        one_time_run: options.one_time_run,
        aggregate_execution: options.aggregate_execution,
        tags: options.tags,
        permissions: options.permissions,
    }
}

#[test]
fn the_shipped_agreement_is_the_one_the_spec_names_and_its_rules_hold() {
    let rules = json_file("agreements/agreement_rules_1.json");
    assert_eq!(
        rules,
        json!({
            "title": "Global: unit recovery",
            "input_rules": [
                { "name": "call_method", "instruction": { "ExecutorProvided": null } },
                { "name": "evidence", "instruction": { "ExecutorProvided": null } },
                { "name": "previous_execution", "instruction": { "Custom": "GetPreviousExecution" } },
            ],
            "executor_rules": { "Any": null },
            "roles": [],
            "tags": [{ "System": "recovery" }],
            "permissions": { "Global": null },
        })
    );
    assert_eq!(
        json_file("other_options.json"),
        json!({
            "one_time_run": false,
            "aggregate_execution": false,
            "tags": [{ "System": "recovery" }],
            "permissions": { "Global": null },
        })
    );

    let mut templates = TestChain::new(agent(9));
    let template = templates
        .push_entry::<CodeTemplate>(
            millis(1),
            Entry::try_from(code_template()).expect("the template as an entry"),
        )
        .action_address()
        .clone();
    let mut mock = MockHdkT::new();
    serve_chains(&mut mock, vec![templates], vec![]);
    set_hdk(mock);
    let agreement = SmartAgreement {
        title: rules["title"].as_str().expect("a title").to_string(),
        version: default_version(),
        code_template_id: template,
        input_rules: serde_json::from_value(rules["input_rules"].clone()).expect("input rules"),
        roles: serde_json::from_value(rules["roles"].clone()).expect("roles"),
        executor_rules: serde_json::from_value(rules["executor_rules"].clone())
            .expect("executor rules"),
        tags: serde_json::from_value(rules["tags"].clone()).expect("tags"),
        permissions: serde_json::from_value(rules["permissions"].clone()).expect("permissions"),
    };
    assert_eq!(
        agreement.validate_inputs_rules(&json_file("runtime_input_signature.json")),
        Ok(())
    );
}

#[test]
fn rule_2_refuses_inputs_out_of_the_signatures_shape() {
    let signature = json_file("runtime_input_signature.json");
    let hash = another_commitment().to_string();
    let well_formed = input(
        "stranded_commitment",
        json!({ "commitment": hash, "close": hash }),
        Value::Null,
    );
    assert_eq!(validate_rave_inputs(&signature, &well_formed), Ok(()));
    let mut without_method = well_formed.clone();
    without_method["inputs"]
        .as_object_mut()
        .expect("the inputs")
        .remove("call_method");
    for refused in [
        without_method,
        input(
            "stranded_commitment",
            json!({ "commitment": hash, "close": 7 }),
            Value::Null,
        ),
        input("stranded_commitment", json!([hash]), Value::Null),
        input(
            "stranded_commitment",
            json!({ "commitment": hash }),
            json!("a run"),
        ),
    ] {
        assert!(
            validate_rave_inputs(&signature, &refused).is_err(),
            "{refused}"
        );
    }
}

// ---------------------------------------------------------------------------
// not_an_agent_key
// ---------------------------------------------------------------------------

/// No point of Ed25519's curve.
fn off_curve() -> AgentPubKey {
    let mut core = vec![0; 32];
    core[0] = 2;
    AgentPubKey::from_raw_32(core)
}

fn proving(evidence: Value, previous: Value) -> ExternResult<RhaiEngineOutput> {
    running(&input("not_an_agent_key", evidence, previous))
}

#[test]
fn a_commitment_to_an_actions_hash_is_recovered_naming_the_action() {
    let mut alice = a_victim();
    let action = alice.commitment.clone();
    let commitment = alice.commits_to(key_of(&action), UnitMap::from(vec![(0, "-10")]));
    serve(&alice, vec![], |_| {});

    let evidence = json!({ "commitment": commitment.to_string(), "record": action.to_string() });
    let run_input = input("not_an_agent_key", evidence, Value::Null);
    let run = running(&run_input).expect("the commitment is recovered");
    assert_eq!(
        serde_json::to_value(&run.output).expect("JSON"),
        json!({
            "credit_limit": { "0": "10" },
            "carryover": { "recovered": { commitment.to_string(): "not_an_agent_key" } },
            "computed_values": {
                "method": "not_an_agent_key",
                "victim": agent(ALICE).to_string(),
                "recovered": { "0": "10" },
                "counterparty": key_of(&action).to_string(),
                "commitment": commitment.to_string(),
                "record": action.to_string(),
            },
            "unyt_allocation": null,
            "locked": null,
        })
    );
    assert_passes_rules_2_and_3(&run_input, &run);
}

#[test]
fn a_commitment_to_no_point_of_the_curve_is_recovered_with_no_record() {
    let mut alice = a_victim();
    let commitment = alice.commits_to(off_curve(), UnitMap::from(vec![(0, "-10")]));
    serve(&alice, vec![], |_| {});

    let run_input = input(
        "not_an_agent_key",
        json!({ "commitment": commitment.to_string() }),
        Value::Null,
    );
    let run = running(&run_input).expect("the commitment is recovered");
    assert_eq!(
        run.output.computed_values,
        Some(json!({
            "method": "not_an_agent_key",
            "victim": agent(ALICE).to_string(),
            "recovered": { "0": "10" },
            "counterparty": off_curve().to_string(),
            "commitment": commitment.to_string(),
        }))
    );
    assert_passes_rules_2_and_3(&run_input, &run);
}

/// Ed25519's base point, the public key of the private key 1.
fn on_curve() -> AgentPubKey {
    AgentPubKey::from_raw_32(
        hex::decode("5866666666666666666666666666666666666666666666666666666666666666")
            .expect("hex"),
    )
}

#[test]
fn a_counterparty_a_key_may_match_is_refused() {
    let mut alice = a_victim();
    let commitment = alice
        .commits_to(on_curve(), UnitMap::from(vec![(0, "-10")]))
        .to_string();
    let its_agent_entry = EntryHash::with_data_sync(&Entry::Agent(on_curve()));
    let mut its_chain = TestChain::new(on_curve());
    let joined = its_chain
        .push(
            millis(BEFORE),
            ActionData::Create(CreateData {
                entry_type: EntryType::AgentPubKey,
                entry_hash: its_agent_entry.clone(),
            }),
            RecordEntry::NA,
        )
        .action_address()
        .to_string();
    serve(&alice, vec![its_chain], |_| {});
    for (evidence, refusal) in [
        (
            json!({ "commitment": commitment }),
            "is a point of Ed25519's curve",
        ),
        (
            json!({ "commitment": commitment, "record": joined }),
            "creates no public app entry",
        ),
        (
            json!({ "commitment": commitment, "record": its_agent_entry.to_string() }),
            "Not an action's hash",
        ),
        (
            json!({ "commitment": commitment, "record": commitment }),
            "Neither",
        ),
        (
            json!({ "commitment": commitment, "record": 7 }),
            "The evidence names no record hash",
        ),
    ] {
        assert_judges_invalid(proving(evidence, Value::Null), refusal);
    }
}

#[test]
fn runs_of_both_methods_build_on_one_recovered_set() {
    let mut alice = a_victim();
    let stranded = alice.commitment.clone();
    let unowned = alice.commits_to(off_curve(), UnitMap::from(vec![(0, "-10")]));
    let (bob, close) = bob_closed();
    serve(&alice, vec![bob], |_| {});

    let first = recovering(evidence(&stranded, &close), Value::Null).expect("recovered");
    let second = proving(
        json!({ "commitment": unowned.to_string() }),
        previous(&first),
    )
    .expect("recovered");
    let output = serde_json::to_value(&second.output).expect("JSON");
    assert_eq!(output["credit_limit"], json!({ "0": "20" }));
    assert_eq!(
        output["carryover"],
        json!({ "recovered": {
            stranded.to_string(): "stranded_commitment",
            unowned.to_string(): "not_an_agent_key",
        } })
    );
    assert_judges_invalid(
        proving(
            json!({ "commitment": stranded.to_string() }),
            previous(&second),
        ),
        "is already recovered",
    );
    assert_judges_invalid(
        recovering(evidence(&unowned, &close), previous(&second)),
        "is already recovered",
    );
}
