use anyhow::Result;
use serde_json::json;
use sweettest::prelude::*;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn test_scenario(#[case] arc_mode: ArcMode) -> Result<()> {
    // Setup test environment with 4 agents
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);
    test_env.setup_test_env(4, arc_mode, None, None).await?;

    // Run the dynamic credit limit configuration test
    dynamic_credit_limit_configuration(&test_env).await?;

    // Cleanup
    test_env.shutdown().await?;
    Ok(())
}

async fn dynamic_credit_limit_configuration(test_env: &TestEnv) -> Result<()> {
    keep_network_alive(test_env.progenitor()).await?;
    let receiver = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let executor = &test_env.agents[3];
    let progenitor = test_env.progenitor();

    // Get current global definition
    let global_definition = progenitor.get_current_global_definition().await?.expect();

    // Create dynamic credit limit RAVE
    let dynamic_credit_limit_rave = create_credit_limit_rave(progenitor, true, None).await?;

    // Update global definition with dynamic credit limit
    let mut new_global_definition = GlobalDefinition::from(global_definition.clone());
    new_global_definition.lane_def.effective_start_date = Timestamp::now();
    new_global_definition.lane_def.expiration_date = (Timestamp::now() + TEST_WINDOW).unwrap();
    new_global_definition.oracles = Oracles {
        pricing_oracle: None,
    };
    new_global_definition
        .system_rave_agreements
        .compute_credit_limit = dynamic_credit_limit_rave.clone().into();

    let payload = InitializeGlobalDefinition {
        global_definition: new_global_definition,
        new_unit_definitions: vec![],
        migration: None,
    };

    progenitor
        .initialize_global_definition(payload)
        .await?
        .expect();
    await_terms(progenitor).await?;

    // Check the updated global definition
    let global_definition_updated = progenitor.get_current_global_definition().await?.expect();

    assert_eq!(
        global_definition_updated
            .system_rave_agreements
            .compute_credit_limit
            .to_string(),
        dynamic_credit_limit_rave.to_string(),
        "Dynamic credit limit RAVE should be updated"
    );

    // Check the initial credit limit (should be 10)
    let credit_limit = spender
        .get_my_current_applied_credit_limit(vec![])
        .await?
        .expect();

    assert_eq!(
        credit_limit.get_base_unyt().to_string(),
        "10".to_string(),
        "Initial credit limit should be 10"
    );

    // Setup test smart agreement
    let instances = setup_test_smart_agreement(progenitor).await?;

    // Test spending at new credit limit (should fail since fees won't be able to be paid)
    let mut should_fail = false;
    let parked_spend_input = CreateParkedSpendInput {
        ea_id: instances.clone(),
        executor: Some(executor.pubkey.clone()),
        ct_role_id: None,
        amount: UnitMap::from(vec![(0, "10")]),
        spender_payload: json!({
            "receiver": receiver.pubkey.to_string(),
            "pos": "todo",
        }),
        lane_definitions: vec![],
    };

    if let Err(e) = spender.create_parked_spend(parked_spend_input).await {
        if e.to_string().contains("exceeds credit limit") {
            should_fail = true;
        }
    }
    assert!(
        should_fail,
        "Should not be able to create a parked spend of 10 (would exceed with fees)"
    );

    // Transact with smaller amount within limit
    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "1")]),
        vec![],
    )
    .await?;

    // Check spender's ledger (balance -1.01, fees 0.01)
    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1.01")],
        vec![],
        vec![(0, "0.01")],
        vec![],
    ));

    // Check the credit limit (should increase to 20)
    let credit_limit = spender
        .get_my_current_applied_credit_limit(vec![])
        .await?
        .expect();

    assert_eq!(
        credit_limit.get_base_unyt().to_string(),
        "20".to_string(),
        "Credit limit should increase to 20 after first transaction"
    );

    // Create another parked spend (should succeed now)
    let parked_spend_input = CreateParkedSpendInput {
        ea_id: instances.clone(),
        executor: Some(executor.pubkey.clone()),
        ct_role_id: None,
        amount: UnitMap::from(vec![(0, "1")]),
        spender_payload: json!({
            "receiver": receiver.pubkey.to_string(),
            "pos": "todo",
        }),
        lane_definitions: vec![],
    };

    spender.create_parked_spend(parked_spend_input).await?;

    // Check the credit limit (should increase to 30)
    let credit_limit = spender
        .get_my_current_applied_credit_limit(vec![])
        .await?
        .expect();

    assert_eq!(
        credit_limit.get_base_unyt().to_string(),
        "30".to_string(),
        "Credit limit should increase to 30 after parked spend"
    );

    // Create a direct spend
    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-1")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    // Check the credit limit (should increase to 40)
    let credit_limit = spender
        .get_my_current_applied_credit_limit(vec![])
        .await?
        .expect();

    assert_eq!(
        credit_limit.get_base_unyt().to_string(),
        "40".to_string(),
        "Credit limit should increase to 40 after direct spend"
    );

    Ok(())
}
