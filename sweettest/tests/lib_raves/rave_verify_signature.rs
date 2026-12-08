//! Phase 1: rave_verify_signature — agents 0,1,2 as spender, executor, receiver.

use sweettest::prelude::*;

pub async fn run_rave_verify_signature(test_env: &mut TestEnv) -> Result<()> {
    let spender = &test_env.agents[0];
    let executor = &test_env.agents[1];
    let receiver = &test_env.agents[2];

    test_env.await_consistency().await?;

    let smart_agreement_id = create_verify_signature_rave(executor, "").await?;

    test_env.await_consistency().await?;

    let parked_spend_input = CreateParkedSpendInput {
        ea_id: smart_agreement_id.clone(),
        executor: Some(executor.pubkey.clone()),
        ct_role_id: None,
        amount: UnitMap::from(vec![(0, "1")]),
        spender_payload: serde_json::json!({
            "receiver": receiver.pubkey.to_string(),
        }),
        lane_definitions: vec![],
    };

    spender.create_parked_spend(parked_spend_input).await?;

    test_env.await_consistency().await?;

    let requests = executor.get_requests_to_execute_agreements().await?.result;
    assert_eq!(requests.len(), 1, "Should have 1 request to execute");

    let rave_execute_input = RAVEExecuteInputs {
        executor_inputs: serde_json::json!({}),
        ea_id: requests[0].id.clone().into(),
        global_definition: definition_in_force(executor).await?,
        lane_definitions: vec![],
        links: vec![],
        strategy: GetStrategy::Network,
    };

    let rave_result = executor.execute_rave(rave_execute_input).await?.expect();

    let computed_values = &rave_result.0.output.computed_values;
    assert!(
        computed_values
            .as_ref()
            .unwrap()
            .get("signature_valid")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        "Signature should be valid"
    );
    assert_eq!(
        computed_values
            .as_ref()
            .unwrap()
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        "",
        "Should have no error"
    );

    run_at_the_deepest_nesting_the_caps_allow(test_env).await?;

    Ok(())
}

/// The same agreement, its script prefixed with the deepest value the engine's
/// caps allow.
///
/// Rhai counts, clones and drops a value by recursing through it in rust, so
/// the deepest a script may nest has to fit the stack of the wasm the network
/// runs, which no host test measures: this runs it in a real conductor, in the
/// executor's wasm and in every validator's re-run of it.
async fn run_at_the_deepest_nesting_the_caps_allow(test_env: &mut TestEnv) -> Result<()> {
    let spender = &test_env.agents[0];
    let executor = &test_env.agents[1];
    let receiver = &test_env.agents[2];

    // One array element and one map property per level, so this is the most
    // either cap allows.
    let nesting = format!(
        r#"let deep = 0; for i in 0..{} {{ deep = [#{{ "a": deep }}]; }}"#,
        rave_engine::prelude::MAX_ARRAY_SIZE
    );
    let smart_agreement_id = create_verify_signature_rave(executor, &nesting).await?;

    test_env.await_consistency().await?;

    spender
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: smart_agreement_id.clone(),
            executor: Some(executor.pubkey.clone()),
            ct_role_id: None,
            amount: UnitMap::from(vec![(0, "1")]),
            spender_payload: serde_json::json!({
                "receiver": receiver.pubkey.to_string(),
            }),
            lane_definitions: vec![],
        })
        .await?;

    test_env.await_consistency().await?;

    let requests = executor.get_requests_to_execute_agreements().await?.result;
    let request = requests
        .iter()
        .find(|request| ActionHash::from(request.id.clone()) == smart_agreement_id)
        .expect("the deeply nesting agreement is ready to execute");

    let rave_result = executor
        .execute_rave(RAVEExecuteInputs {
            executor_inputs: serde_json::json!({}),
            ea_id: request.id.clone().into(),
            global_definition: definition_in_force(executor).await?,
            lane_definitions: vec![],
            links: vec![],
            strategy: GetStrategy::Network,
        })
        .await?
        .expect();

    assert!(
        rave_result
            .0
            .output
            .computed_values
            .as_ref()
            .expect("the script still returns computed_values")
            .get("signature_valid")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        "the run carrying the deepest allowed value still reaches its verdict"
    );

    Ok(())
}
