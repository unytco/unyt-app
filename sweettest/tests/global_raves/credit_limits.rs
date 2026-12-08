use anyhow::Result;
use std::collections::HashMap;
use sweettest::prelude::*;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn test_scenario(#[case] arc_mode: ArcMode) -> Result<()> {
    // Setup test environment with 4 agents
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);
    test_env.setup_test_env(4, arc_mode, None, None).await?;

    // Test 1: Basic spend operations
    basic_spend_operations(&test_env).await?;

    // Test 2: Parked spend operations
    parked_spend_operations(&test_env).await?;

    // Test 3: Credit limit configuration
    credit_limit_configuration(&test_env).await?;

    // Cleanup
    test_env.shutdown().await?;
    Ok(())
}

async fn basic_spend_operations(test_env: &TestEnv) -> Result<()> {
    keep_network_alive(test_env.progenitor()).await?;
    let receiver = &test_env.agents[0];
    let spender = &test_env.agents[1];

    // Initiate credit check
    spender.initiate_credit_check(vec![]).await?;

    // Create first spend for 20 units
    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-20")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    // Check spender's ledger (balance -20.2, fees 0.2)
    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-20.2")],
        vec![],
        vec![(0, "0.2")],
        vec![],
    ));

    // // Check receiver's ledger (balance 20, fees 0)
    // receiver
    //     .get_ledger()
    //     .await?
    //     .expect_param(Ledger::new(vec![(0, "20")], "0"));

    // Test exceeding credit limit (should fail)
    let mut should_fail = false;
    if spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-20000")]),
            note: None,
            lane_definitions: vec![],
        })
        .await
        .is_err()
    {
        should_fail = true;
    }
    assert!(
        should_fail,
        "Should not be able to create a spend exceeding credit limit"
    );

    // Create another spend within limit for 20 units
    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-20")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    // Check spender's ledger after second spend (balance -40.4, fees 0.4)
    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-40.4")],
        vec![],
        vec![(0, "0.4")],
        vec![],
    ));

    // Test exceeding credit limit again (should fail)
    should_fail = false;
    if spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-20000")]),
            note: None,
            lane_definitions: vec![],
        })
        .await
        .is_err()
    {
        should_fail = true;
    }
    assert!(
        should_fail,
        "Should not be able to create a spend exceeding credit limit"
    );

    // Multiple spends within limit
    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-20")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();
    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-20")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    // Check spender's ledger after multiple spends (balance -80.8, fees 0.8)
    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-80.8")],
        vec![],
        vec![(0, "0.8")],
        vec![],
    ));

    Ok(())
}

async fn parked_spend_operations(test_env: &TestEnv) -> Result<()> {
    keep_network_alive(test_env.progenitor()).await?;
    use serde_json::json;

    let receiver = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let executor = &test_env.agents[3];
    let progenitor = test_env.progenitor();

    // Setup test smart agreement
    let instances = setup_test_smart_agreement(progenitor).await?;

    // Get smart agreement
    progenitor.get_smart_agreement(&instances).await?.expect();

    // Transact using RAVE
    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "10")]),
        vec![],
    )
    .await?;

    // Check receiver's ledger (balance 30, fees 0) - 20 from previous test + 10
    receiver
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "10")], vec![], vec![], vec![]));

    // Check spender's ledger (balance -90.9, fees 0.9)
    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-90.9")],
        vec![],
        vec![(0, "0.9")],
        vec![],
    ));

    // Test exact credit limit (should fail since fees won't be able to be paid)
    let mut should_fail = false;
    let parked_spend_input = CreateParkedSpendInput {
        ea_id: instances.clone(),
        executor: Some(executor.pubkey.clone()),
        ct_role_id: None,
        amount: UnitMap::from(vec![(0, "10000")]),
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
        "Should not be able to create a parked spend exceeding credit limit"
    );

    // Test exceed credit limit
    should_fail = false;
    let parked_spend_input = CreateParkedSpendInput {
        ea_id: instances.clone(),
        executor: Some(executor.pubkey.clone()),
        ct_role_id: None,
        amount: UnitMap::from(vec![(0, "20000")]),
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
        "Should not be able to create a parked spend exceeding credit limit"
    );

    // Check ledgers remain unchanged
    receiver
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "10")], vec![], vec![], vec![]));

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-90.9")],
        vec![],
        vec![(0, "0.9")],
        vec![],
    ));

    // Multiple spends within limit
    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "10")]),
        vec![],
    )
    .await?;
    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "10")]),
        vec![],
    )
    .await?;

    // Check receiver's ledger (balance 50, fees 0)
    receiver
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "30")], vec![], vec![], vec![]));

    // Check spender's ledger (balance -111.1, fees 1.1)
    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-111.1")],
        vec![],
        vec![(0, "1.1")],
        vec![],
    ));

    Ok(())
}

async fn credit_limit_configuration(test_env: &TestEnv) -> Result<()> {
    keep_network_alive(test_env.progenitor()).await?;
    use holochain::prelude::Timestamp;
    use serde_json::json;

    let receiver = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let executor = &test_env.agents[3];
    let progenitor = test_env.progenitor();

    // Get current global definition
    let global_definition = progenitor.get_current_global_definition().await?.expect();

    // Create new credit limit RAVE with limit of 200
    let mut credit_limit = HashMap::new();
    credit_limit.insert("0".to_string(), "200".to_string());
    let credit_limit_rave = create_credit_limit_rave(progenitor, false, Some(credit_limit)).await?;

    // Update global definition with new credit limit
    let mut new_global_definition = GlobalDefinition::from(global_definition.clone());
    new_global_definition.lane_def.effective_start_date = Timestamp::now();
    new_global_definition.lane_def.expiration_date = (Timestamp::now() + TEST_WINDOW).unwrap();
    new_global_definition.oracles = Oracles {
        pricing_oracle: None,
    };
    new_global_definition
        .system_rave_agreements
        .compute_credit_limit = credit_limit_rave.clone().into();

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
        credit_limit_rave.to_string(),
        "Credit limit RAVE should be updated"
    );

    // Check the new credit limit
    let credit_limit_result = spender
        .get_my_current_applied_credit_limit(vec![])
        .await?
        .expect();

    assert_eq!(
        credit_limit_result.get_base_unyt().to_string(),
        "200".to_string(),
        "Credit limit should be 200"
    );
    // Setup test smart agreement
    let instances = setup_test_smart_agreement(progenitor).await?;

    // Test spending about new credit limit (should fail)
    let mut should_fail = false;
    let parked_spend_input = CreateParkedSpendInput {
        ea_id: instances.clone(),
        executor: Some(executor.pubkey.clone()),
        ct_role_id: None,
        amount: UnitMap::from(vec![(0, "200")]),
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
        "Should not be able to create a parked spend of 200 (would exceed with fees)"
    );

    // Transact with smaller amount within new limit
    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "1")]),
        vec![],
    )
    .await?;

    // Check spender's ledger (balance -112.11, fees 1.11)
    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-112.11")],
        vec![],
        vec![(0, "1.11")],
        vec![],
    ));

    Ok(())
}
