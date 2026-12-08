//! B65 — conservation must reject a MASKED signed pair on a real conductor.
//!
//! The sum check alone cannot see it: `+150` to the executor and `−50` to a
//! dummy receiver nets to `+100` against 100 parked, so the conserved unit
//! never shows up as differing while 50 was minted (the executor collects
//! +150; the dummy never collects its −50). Rule 1 forces the output to equal
//! the template's, so the pair requires a hostile template — which regular
//! (permissionless) agreements can be. This drives exactly that template and
//! asserts the per-component conservation check refuses the commit.
//!
//! The hostile agreement's `spender` role is `Authorized` to the attacker
//! alone, which doubles as the conductor-level proof of that gate: the
//! attacker's own park lands and any other agent's is refused.
//!
//! It then runs an honest agreement under the same `Any` rule: an agent other
//! than the one a spend is parked to loads none of it and consumes nothing,
//! and the named executor's run consumes it. A template naming a spend as its
//! source pays out only on the agreement the spend was parked on, and only
//! through the executor it was parked to.
//!
//! Full-arc only: zero-arc consistency is a known failure until Holochain 0.7.

use std::collections::HashMap;
use sweettest::prelude::*;

#[tokio::test(flavor = "multi_thread")]
async fn conservation_rejects_masked_negative_pair_full_arc() -> Result<()> {
    let mut test_env = TestEnv::new().await;
    let mut base_credit = HashMap::new();
    base_credit.insert("0".to_string(), "100000".to_string());
    test_env
        .setup_test_env(3, ArcMode::Full, Some(base_credit), None)
        .await?;

    let attacker = &test_env.agents[0]; // spender + executor, self-funded
    let dummy_receiver = test_env.agents[1].pubkey.to_string(); // sock puppet
    let global_definition = test_env.global_definition.clone().unwrap();

    // The hostile template: pay the executor MORE than parked and pad the
    // difference with a negative allocation to the dummy, so the summed
    // conserved total still equals the parked input.
    let code = r#"
        let src = consumed_inputs.spender_allocations[0].data.source;
        let plus = #{};
        plus["0"] = "150";
        let minus = #{};
        minus["0"] = "-50";
        #{ "output": #{ "unyt_allocation": [
            #{ "receiver": executor_pub_key, "amounts": plus, "sources": [src] },
            #{ "receiver": inputs.dummy_receiver.data, "amounts": minus, "sources": [] }
        ] } }
    "#;
    let template = |title: &str, code: &str| -> Result<CodeTemplate> {
        Ok(CodeTemplate {
            title: title.to_string(),
            version: semver::Version::new(0, 0, 0),
            execution_engine: ExecutionEngine::Rhai,
            execution_code: rmp_serde::to_vec(&code.to_string())?,
            // A role-provided input aggregated across links must declare an array
            // signature (the code_template validator enforces this for an
            // `aggregate_execution` EA).
            runtime_input_signature: serde_json::json!({
                "type": "object",
                "properties": {
                    "consumed_inputs": {
                        "type": "object",
                        "properties": {
                            "spender_allocations": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "amount": { "type": "object", "additionalProperties": { "type": "string" } },
                                        "source": { "type": "string" }
                                    },
                                    "required": ["amount", "source"]
                                }
                            }
                        }
                    },
                    "inputs": {
                        "type": "object",
                        "properties": { "dummy_receiver": { "type": "string" } }
                    }
                },
                "required": ["consumed_inputs", "inputs"]
            }),
            // The template validator refuses a bare `{}` ("not a valid JSON
            // Schema"), so declare the allocation shape the script emits.
            output_signature: serde_json::json!({
                "type": "object",
                "properties": {
                    "unyt_allocation": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "receiver": { "type": "string" },
                                "amounts": { "type": "object", "additionalProperties": { "type": "string" } },
                                "sources": { "type": "array", "items": { "type": "string" } }
                            }
                        }
                    }
                }
            }),
            agreement_definition_input: AgreementDefInput(serde_json::json!({
                "type": "object",
                "properties": {
                    "expected_roles": {
                        "type": "array",
                        "items": [
                            { "const": { "id": "spender", "parked_link_type": "ParkedSpendCredit" } }
                        ],
                        "minItems": 1,
                        "maxItems": 1,
                        "uniqueItems": true
                    }
                },
                "required": ["expected_roles"],
                "additionalProperties": false
            })),
            one_time_run: false,
            aggregate_execution: true,
            tags: vec![],
            permissions: PermissionSpace::default(),
        })
    };
    let code_template_hash = attacker
        .create_code_template(template("masked pair mint attempt", code)?)
        .await?
        .expect();

    let agreement = |title: &str, code_template_id: ActionHash| SmartAgreement {
        title: title.to_string(),
        version: semver::Version::new(0, 0, 0),
        code_template_id,
        input_rules: InputRules(vec![
            DataFetchInstruction {
                name: "spender_allocations".to_string(),
                instruction: Instruction::ProvidedBy(ProvidedBy("spender".to_string())),
            },
            DataFetchInstruction {
                name: "dummy_receiver".to_string(),
                instruction: Instruction::ExecutorProvided,
            },
        ]),
        roles: vec![EARole {
            ct_role_id: "spender".to_string(),
            display_name: "Spender".to_string(),
            description: "funds the agreement".to_string(),
            qualification: RoleQualification::Authorized(vec![attacker.pubkey.clone().into()]),
        }],
        executor_rules: ExecutorRules::Any,
        tags: vec![],
        permissions: PermissionSpace::default(),
    };
    let ea = attacker
        .create_smart_agreement(agreement("masked pair mint attempt", code_template_hash))
        .await?
        .expect();
    test_env.await_consistency().await?;

    let park_100_on = |ea: &ActionHash| CreateParkedSpendInput {
        ea_id: ea.clone(),
        executor: Some(attacker.pubkey.clone()),
        ct_role_id: Some("spender".to_string()),
        amount: UnitMap::from(vec![(0, "100")]),
        spender_payload: serde_json::json!({}),
        lane_definitions: vec![],
    };

    // Fund it with 100 — the pair's masked sum. The attacker is the only agent
    // `Authorized` for `spender`, so this park landing is the gate's accept side.
    attacker.create_parked_spend(park_100_on(&ea)).await?;
    test_env.await_consistency().await?;

    // Its refuse side, on the same agreement: an agent outside the `Authorized`
    // list is turned away, and on the role rather than on credit, since every
    // agent here carries the same 100000 base limit.
    assert_refused(
        test_env.agents[2]
            .create_parked_spend(park_100_on(&ea))
            .await,
        "is not authorized for role spender",
        "an agent outside the Authorized list parking under `spender`",
    );
    test_env.await_consistency().await?;

    // The commit must be REFUSED by the per-component conservation check —
    // under the sum-only check this validated and minted 50 ZF.
    let err = match attacker
        .execute_rave(RAVEExecuteInputs {
            executor_inputs: serde_json::json!({ "dummy_receiver": dummy_receiver }),
            ea_id: ea.clone(),
            global_definition: global_definition.clone(),
            lane_definitions: vec![],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await
    {
        Ok(_) => panic!("a masked +150/−50 conserved pair must be rejected, not minted"),
        Err(e) => format!("{e:?}"),
    };
    assert!(
        err.contains("mask a mint"),
        "the rejection must be the per-component conservation check, got: {err}"
    );

    // The same agent as the named executor of an honest agreement. Under `Any`,
    // a bystander running it loads none of the spend parked to that agent.
    let named = attacker;
    let honest = r#"
        let allocations = [];
        for allocation in consumed_inputs.spender_allocations {
            allocations.push(#{ "receiver": executor_pub_key, "amounts": allocation.data.amount, "sources": [allocation.data.source] });
        }
        #{ "output": #{ "unyt_allocation": allocations } }
    "#;
    let honest_template = named
        .create_code_template(template("pay the executor what is parked", honest)?)
        .await?
        .expect();
    let honest_ea = named
        .create_smart_agreement(agreement(
            "pay the executor what is parked",
            honest_template,
        ))
        .await?
        .expect();
    test_env.await_consistency().await?;
    named.create_parked_spend(park_100_on(&honest_ea)).await?;
    test_env.await_consistency().await?;

    let run = || RAVEExecuteInputs {
        executor_inputs: serde_json::json!({ "dummy_receiver": dummy_receiver }),
        ea_id: honest_ea.clone(),
        global_definition: global_definition.clone(),
        lane_definitions: vec![],
        strategy: GetStrategy::Network,
        links: vec![],
    };
    let consumed = |rave: &RAVE| -> Result<usize> {
        Ok(rave
            .required_inputs
            .get_consumed_inputs()?
            .get_link_hashes()
            .len())
    };
    let parked_to_named = || async {
        Ok::<usize, anyhow::Error>(
            named
                .zome_calls()
                .get_parked_links_by_ea(honest_ea.clone())
                .await?
                .result
                .len(),
        )
    };

    let (bystander_rave, _) = test_env.agents[1].execute_rave(run()).await?.result;
    assert_eq!(
        consumed(&bystander_rave)?,
        0,
        "a bystander must consume nothing parked to another executor"
    );
    test_env.await_consistency().await?;
    assert_eq!(
        parked_to_named().await?,
        1,
        "the spend parked to the named executor must still be there"
    );

    // A template that pays out from whichever source its executor names.
    let spend = named
        .zome_calls()
        .get_parked_links_by_ea(honest_ea.clone())
        .await?
        .result[0]
        .id
        .clone();
    let named_source = r#"
        #{ "output": #{ "unyt_allocation": [
            #{ "receiver": executor_pub_key, "amounts": #{ "0": "100" }, "sources": [inputs.source.data] }
        ] } }
    "#;
    let named_source_template = named
        .create_code_template(template(
            "pay from the source its executor names",
            named_source,
        )?)
        .await?
        .expect();
    let mut named_source_agreement = agreement(
        "pay from the source its executor names",
        named_source_template,
    );
    named_source_agreement
        .input_rules
        .0
        .push(DataFetchInstruction {
            name: "source".to_string(),
            instruction: Instruction::ExecutorProvided,
        });
    let named_source_ea = named
        .create_smart_agreement(named_source_agreement)
        .await?
        .expect();
    test_env.await_consistency().await?;
    let pay_from = |source: &ActionHashB64| RAVEExecuteInputs {
        executor_inputs: serde_json::json!({ "dummy_receiver": dummy_receiver, "source": source }),
        ea_id: named_source_ea.clone(),
        ..run()
    };
    assert_refused(
        named.execute_rave(pay_from(&spend)).await,
        "parked on another agreement",
        "a spend paying out on an agreement it was not parked to",
    );

    named
        .create_parked_spend(park_100_on(&named_source_ea))
        .await?;
    test_env.await_consistency().await?;
    let parked_here = named
        .zome_calls()
        .get_parked_links_by_ea(named_source_ea.clone())
        .await?
        .result[0]
        .id
        .clone();
    assert_refused(
        test_env.agents[1]
            .execute_rave(pay_from(&parked_here))
            .await,
        "parked to another executor",
        "a bystander paying itself from a spend parked to another executor",
    );
    let (named_source_rave, _) = named.execute_rave(pay_from(&parked_here)).await?.result;
    assert_eq!(
        consumed(&named_source_rave)?,
        1,
        "the executor a spend is parked to still pays out from it"
    );
    test_env.await_consistency().await?;

    let (executor_rave, _) = named.execute_rave(run()).await?.result;
    assert_eq!(
        consumed(&executor_rave)?,
        1,
        "the named executor consumes the spend parked to it"
    );
    test_env.await_consistency().await?;
    assert_eq!(parked_to_named().await?, 0, "and it is gone once consumed");

    test_env.shutdown().await?;
    Ok(())
}
