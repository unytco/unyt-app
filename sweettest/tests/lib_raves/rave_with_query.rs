//! Phase 5: rave_with_query — all 6 agents; custom code template and agreement.
//! Spender = agent 3: after phase 3 had (400,-100) and 0 fees (they were receiver in phase 3; in phase 2 they only spent lane, no base fee). This phase parks 100 and then 10 under the one spender role of an agreement that is not aggregate: a run pays the 10 and leaves the 100 parked, a second run pays the 100. That deducts 110 base + 1.1 fee → balance 288.9, fees 1.1.

use sweettest::prelude::*;

pub async fn run_rave_with_query(test_env: &mut TestEnv) -> Result<()> {
    let developer = &test_env.agents[0];
    let dao_agent = &test_env.agents[1];
    let invoice_gateway = &test_env.agents[2];
    let spender = &test_env.agents[3];
    let executor = &test_env.agents[4];
    let receiver = &test_env.agents[5];

    let code = r#"
      // get_data_for_agent_key
      let unyt_allocation = [];
      unyt_allocation.push(#{
        "receiver": inputs.receiver.data,
        "amounts": consumed_inputs.spender_allocations.data.amount,
        "sources": [consumed_inputs.spender_allocations.data.source]
      });
      return #{
        "output": #{
          "get_data_for_agent_key": inputs.get_data_for_agent_key.data,
          "unyt_allocation": unyt_allocation
        }
      }
    "#;

    let execution_code = rmp_serde::to_vec(&code)?;

    let code_template = CodeTemplate {
        title: "Template: Test query".to_string(),
        version: semver::Version::new(0, 0, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code,
        runtime_input_signature: json!({
            "type": "object",
            "properties": {
                "consumed_inputs": {
                    "type": "object",
                    "properties": {
                        "spender_allocations": {
                            "type": "object",
                            "properties": {
                                "amount": {"type": "object", "additionalProperties": {"type": "string"}},
                                "source": {"type": "string"}
                            },
                            "required": ["amount", "source"]
                        }
                    },
                    "required": ["spender_allocations"]
                },
                "inputs": {
                    "type": "object",
                    "properties": {
                        "get_data_for_agent_key": {"type": "any"},
                        "receiver": {"type": "string"}
                    },
                    "required": ["get_data_for_agent_key", "receiver"]
                }
            },
            "required": ["consumed_inputs"]
        }),
        output_signature: json!({
            "type": "object",
            "properties": {
                "unyt_allocation": {
                    "type": "object",
                    "properties": {
                        "amount": {"type": "object", "additionalProperties": {"type": "string"}},
                        "receiver": {"type": "string"},
                        "sources": {"type": "array", "items": {"type": "string"}}
                    },
                    "required": ["amount", "receiver", "sources"]
                }
            },
            "required": ["unyt_allocation"]
        }),
        agreement_definition_input: AgreementDefInput(json!({
            "type": "object",
            "properties": {
                "expected_roles": {
                    "type": "array",
                    "items": [
                        {"const": {"id": "spender", "parked_link_type": "ParkedSpendCredit"}},
                        {"const": {"id": "invoice_gateway", "parked_link_type": { "ParkedData": false }}}
                    ],
                    "minItems": 2,
                    "maxItems": 2,
                    "uniqueItems": true
                }
            },
            "required": ["expected_roles"],
            "additionalProperties": false
        })),
        one_time_run: false,
        aggregate_execution: false,
        permissions: PermissionSpace::Default,
        tags: vec![],
    };

    let code_template_id = developer
        .create_code_template(code_template)
        .await?
        .expect();

    let input_rules = InputRules(vec![
        DataFetchInstruction {
            name: "get_data_for_agent_key".to_string(),
            instruction: Instruction::Query(HdiCall::MustGetAgentActivity(
                developer.pubkey.clone(),
                ChainFilter::new(code_template_id.clone()),
                TransformInput {
                    hdk_queries: vec![QueryFilter::new()
                        .sequence_range(ChainQueryFilterRange::ActionSeqRange(0, 1))],
                    filter_entry_type: vec![],
                    return_type: ReturnType::RegisterAgentActivity,
                },
            )),
        },
        DataFetchInstruction {
            name: "spender_allocations".to_string(),
            instruction: Instruction::ProvidedBy(ProvidedBy("spender".to_string())),
        },
        DataFetchInstruction {
            name: "receiver".to_string(),
            instruction: Instruction::ProvidedBy(ProvidedBy("invoice_gateway".to_string())),
        },
    ]);

    let roles = vec![
        EARole {
            ct_role_id: "spender".to_string(),
            display_name: "Spender".to_string(),
            description: "The spender role".to_string(),
            qualification: RoleQualification::Authorized(vec![spender.pubkey.clone().into()]),
        },
        EARole {
            ct_role_id: "invoice_gateway".to_string(),
            display_name: "Invoice Gateway".to_string(),
            description: "The invoice gateway role".to_string(),
            qualification: RoleQualification::Any,
        },
    ];

    let smart_agreement = SmartAgreement {
        title: "title".to_string(),
        version: semver::Version::new(0, 0, 0),
        code_template_id,
        input_rules,
        roles,
        executor_rules: ExecutorRules::Any,
        tags: vec![],
        permissions: PermissionSpace::Default,
    };

    let mut past_the_bound = smart_agreement.clone();
    if let Instruction::Query(HdiCall::MustGetAgentActivity(_, _, transformer)) =
        &mut past_the_bound.input_rules.0[0].instruction
    {
        transformer.hdk_queries = vec![QueryFilter::new(); MAX_HDK_QUERIES + 1];
    }
    assert_refused(
        dao_agent.create_smart_agreement(past_the_bound).await,
        "runs 9 queries over its walk",
        "an agreement whose query input runs more queries than a walk allows",
    );

    let smart_agreement_id = dao_agent
        .create_smart_agreement(smart_agreement)
        .await?
        .expect();

    let parked_link_input = CreateParkedLinkInput {
        ea_id: smart_agreement_id.clone(),
        executor: executor.pubkey.clone().into(),
        parked_link_type: ParkedLinkType::ParkedData((
            ParkedData {
                ct_role_id: "invoice_gateway".to_string(),
                amount: Some(UnitMap::from(vec![(0, "100")])),
                payload: json!({
                    "receiver": receiver.pubkey.to_string()
                }),
            },
            false,
        )),
    };

    invoice_gateway
        .create_parked_link(parked_link_input)
        .await?;

    let requests = spender.get_sorted_requests_to_spend().await?.result;

    let transactions = expect_grouped_parked(&requests[0]);

    let payment_payload = json!({
        "payload": transactions,
        "spender_payload": null
    });

    spender
        .accept_paying_parked_invoice(payment_payload)
        .await?;

    // A second spend under the same role, stamped after the first. The
    // agreement is not aggregate, so a run reads only the latest spend.
    let later_spend: ActionHashB64 = spender
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: smart_agreement_id.clone(),
            executor: Some(executor.pubkey.clone()),
            ct_role_id: Some("spender".to_string()),
            amount: UnitMap::from(vec![(0, "10")]),
            spender_payload: json!({}),
            lane_definitions: vec![],
        })
        .await?
        .expect();
    test_env.await_consistency().await?;

    let run = |global_definition| RAVEExecuteInputs {
        executor_inputs: json!({}),
        ea_id: smart_agreement_id.clone(),
        global_definition,
        lane_definitions: vec![],
        links: vec![],
        strategy: GetStrategy::Network,
    };
    let paid = |rave: &RAVE| -> String {
        rave.output.unyt_allocation.as_ref().unwrap()[0]
            .amounts
            .get("0")
            .unwrap()
            .to_string()
    };
    let consumed = |rave: &RAVE| -> Result<Vec<ActionHashB64>> {
        Ok(rave
            .required_inputs
            .get_consumed_inputs()?
            .get_link_hashes())
    };
    let spends_parked_to_executor = || async {
        Ok::<Vec<ActionHashB64>, anyhow::Error>(
            executor
                .zome_calls()
                .get_parked_links_by_ea(smart_agreement_id.clone())
                .await?
                .result
                .into_iter()
                .filter(|t| matches!(t.details, TransactionDetails::ParkedSpend { .. }))
                .map(|t| t.id)
                .collect(),
        )
    };

    let (first_rave, first_hash) = executor
        .execute_rave(run(definition_in_force(executor).await?))
        .await?
        .expect();
    assert_eq!(paid(&first_rave), "10", "the run pays the later spend");
    assert_eq!(consumed(&first_rave)?, vec![later_spend.clone()]);
    assert_eq!(
        first_rave
            .required_inputs
            .recorded_input("get_data_for_agent_key")
            .and_then(|input| input["data"].as_array())
            .map(Vec::len),
        Some(2),
        "the query keeps the developer's first two actions"
    );
    test_env.await_consistency().await?;

    let unpaid = spends_parked_to_executor().await?;
    assert_eq!(
        unpaid.len(),
        1,
        "the spend the run did not record is still parked, not deleted with the one it paid"
    );
    assert_ne!(unpaid[0], later_spend);

    let (second_rave, second_hash) = executor
        .execute_rave(run(definition_in_force(executor).await?))
        .await?
        .expect();
    assert_eq!(
        paid(&second_rave),
        "100",
        "a later run pays the earlier spend"
    );
    assert_eq!(consumed(&second_rave)?, unpaid);
    test_env.await_consistency().await?;
    assert!(spends_parked_to_executor().await?.is_empty());

    for rave in [first_hash, second_hash] {
        receiver
            .create_receipt_from_rave(&rave.into())
            .await?
            .expect();
    }

    // Exact: after phase 3 receiver 5 had 0, spender 3 had (400,-100) fees 0; this phase −110 base −1.1 fee → (288.9, -100), fees 1.1
    receiver.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "110")],
        vec![],
        vec![],
        vec![],
    ));

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "288.9"), (1, "-100")],
        vec![],
        vec![(0, "1.1")],
        vec![],
    ));

    // thread 'raves_consolidated::all_phases::raves_all_phases' has overflowed its stack
    // let pp = spender.get_parked_spend().await?.expect();
    // assert_eq!(pp.len(), 1, "Should have 1 parked spend from this phase");

    Ok(())
}
