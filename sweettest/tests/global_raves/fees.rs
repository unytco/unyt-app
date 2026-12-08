use anyhow::{Context, Result};
use serde_json::json;
use std::collections::HashMap;
use sweettest::prelude::*;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn test_scenario(#[case] arc_mode: ArcMode) -> Result<()> {
    // This network changes its terms three times and measures each set, so it
    // runs on a short window and every phase keeps it alive.
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);
    test_env
        .setup_test_env(4, arc_mode, None, Some(vec![fee_percent(0, 1, "2")]))
        .await?;

    basic_fee_dropoff_and_collection(&mut test_env).await?;
    configure_transaction_fees(&mut test_env).await?;
    configure_rave(&mut test_env).await?;
    a_fee_names_a_unit_that_exists(&test_env).await?;
    merged_fees_refuse_a_repeated_index(&test_env).await?;
    a_write_refuses_a_unit_the_definition_holds(&test_env).await?;
    a_second_definition_charges_the_unit_the_network_holds(&test_env).await?;

    test_env.shutdown().await?;
    Ok(())
}

fn monetary_unit(symbol: &str) -> UnitDefinition {
    UnitDefinition {
        unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
            precision: Precision::DEFAULT,
            is_external: false,
        }),
        unit_symbol: symbol.to_string(),
        unit_name: format!("{symbol} unit"),
        unit_description: format!("the monetary unit {symbol}"),
        unit_color: "#02b4b3".to_string(),
    }
}

async fn a_fee_names_a_unit_that_exists(test_env: &TestEnv) -> Result<()> {
    let progenitor = test_env.progenitor();
    let current = progenitor.get_current_global_definition().await?.result;

    assert!(
        !current
            .system_rave_agreements
            .compute_transaction_fee
            .unit_fees
            .is_empty(),
        "this network charges on its base unit"
    );

    let not_a_unit = current
        .system_rave_agreements
        .compute_transaction_fee
        .agreement
        .clone();
    let mut orphan = GlobalDefinition::from(current.clone());
    orphan
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees = vec![fee_percent(0, 1, "10").naming(not_a_unit)];
    assert!(
        progenitor
            .initialize_global_definition(InitializeGlobalDefinition {
                global_definition: orphan,
                new_unit_definitions: vec![],
                migration: None,
            })
            .await
            .is_err(),
        "a fee naming something that is not a unit must be rejected"
    );

    assert_eq!(
        progenitor
            .get_current_global_definition()
            .await?
            .result
            .system_rave_agreements
            .compute_transaction_fee
            .unit_fees,
        current
            .system_rave_agreements
            .compute_transaction_fee
            .unit_fees
    );

    Ok(())
}

async fn merged_fees_refuse_a_repeated_index(test_env: &TestEnv) -> Result<()> {
    let progenitor = test_env.progenitor();
    let current = progenitor.get_current_global_definition().await?.result;
    // This network has no lanes, so the definition holds every unit there is and
    // the next one registered lands past the end of its map.
    let next_index = current.lane_def.service_units.0.len() as UnitIndex;
    let base_unit = current
        .lane_def
        .service_units
        .0
        .get("0")
        .cloned()
        .context("the network holds a base unit at index 0")?;

    let mut clashing = GlobalDefinition::from(current);
    clashing
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees = vec![fee_percent(next_index, 1, "10").naming(base_unit)];

    let err = match progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: clashing,
            new_unit_definitions: vec![NewUnit {
                definition: monetary_unit("CLASH"),
                fee: Some(fee_percent(next_index, 5, "10").terms),
            }],
            migration: None,
        })
        .await
    {
        Ok(_) => panic!("one unit charged twice must be rejected"),
        Err(e) => format!("{e:?}"),
    };
    assert!(
        err.contains("Duplicate transaction fee"),
        "the rejection must name the duplicate, got: {err}"
    );

    Ok(())
}

async fn a_write_refuses_a_unit_the_definition_holds(test_env: &TestEnv) -> Result<()> {
    let progenitor = test_env.progenitor();
    let current = progenitor.get_current_global_definition().await?.result;
    let units_before = progenitor.get_global_units_details().await?.result.len();

    let err = match progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: current.clone().into(),
            new_unit_definitions: vec![
                monetary_unit("KEEP").into(),
                NewUnit {
                    definition: UnitDefinition::base_unit(),
                    fee: Some(fee_percent(1, 1, "10").terms),
                },
            ],
            migration: None,
        })
        .await
    {
        Ok(_) => panic!("a second unit of the base unit's symbol must be refused"),
        Err(e) => format!("{e:?}"),
    };
    assert!(
        err.contains("already holds ZF at index 0"),
        "the rejection must name the unit the definition holds, got: {err}"
    );
    let units = progenitor.get_global_units_details().await?.result;
    assert_eq!(
        units.len(),
        units_before,
        "a refused write commits none of its units, the ones it got through included"
    );
    assert!(units.iter().all(|unit| unit.unit_symbol != "KEEP"));

    let err = match progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: current.clone().into(),
            new_unit_definitions: vec![
                monetary_unit("TWICE").into(),
                monetary_unit("TWICE").into(),
            ],
            migration: None,
        })
        .await
    {
        Ok(_) => panic!("one write naming a symbol twice must be refused"),
        Err(e) => format!("{e:?}"),
    };
    assert!(
        err.contains("names TWICE twice"),
        "the rejection must name the repeated symbol, got: {err}"
    );

    progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: current.into(),
            new_unit_definitions: vec![monetary_unit("SPARE").into()],
            migration: None,
        })
        .await?
        .expect();
    test_env.await_consistency().await?;

    let units = progenitor.get_global_units_details().await?.result;
    assert_eq!(
        units.len(),
        units_before + 1,
        "a unit the definition does not hold is created as before"
    );
    assert_eq!(units[units_before].unit_symbol, "SPARE");

    Ok(())
}

async fn a_second_definition_charges_the_unit_the_network_holds(test_env: &TestEnv) -> Result<()> {
    let progenitor = test_env.progenitor();
    let developer = &test_env.agents[0];
    let receiver = &test_env.agents[3];
    let units_before = progenitor.get_global_units_details().await?.result.len();
    let terms_before = progenitor.get_current_global_definition().await?.result.id;

    let rotated = setup_global_definition_with_window(
        progenitor,
        test_env.fee_collector(),
        None,
        Some(vec![fee_percent(0, 10, "1000")]),
        TEST_WINDOW,
    )
    .await?;
    test_env.await_consistency().await?;

    // Only one definition is in force at a time, and writing another does not
    // make it that one: the terms in force run to their expiry, and the
    // definition just written takes over there and not before.
    let still_in_force = progenitor.get_current_global_definition().await?.result;
    assert_eq!(
        still_in_force.id, terms_before,
        "a definition written now does not displace the one in force"
    );
    assert_ne!(
        ActionHash::from(still_in_force.id.clone()),
        rotated,
        "the definition just written is not the one in force"
    );

    await_terms(progenitor).await?;

    let published = progenitor.get_current_global_definition().await?.result;
    assert_eq!(
        ActionHash::from(published.id.clone()),
        rotated,
        "at the boundary the definition written is the one in force"
    );
    assert_eq!(
        progenitor.get_global_units_details().await?.result.len(),
        units_before,
        "the second definition must charge the base unit, not add another one"
    );
    let fees = &published
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees;
    assert_eq!(fees.len(), 1, "one unit charged");
    assert_eq!(fees[0].unit_index, 0);
    assert_eq!(
        Some(&fees[0].unit_definition),
        published.lane_def.service_units.0.get("0"),
        "the fee names the base unit the network already held"
    );

    // The developer holds the 10 it collected earlier, so 10 - 100 - 10% is -100.
    developer
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-100")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    developer.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-100")],
        vec![],
        vec![(0, "10")],
        vec![],
    ));

    Ok(())
}

/// The fee the network agreed this transaction was charged, read back the way a
/// client reads it.
async fn stated_fee(agent: &UnytAgent, id: &ActionHashB64) -> Result<UnitMap> {
    let history = agent
        .get_history(Pagination {
            high_boundary: None,
            per_page: 50,
        })
        .await?
        .result;
    history
        .items
        .into_iter()
        .find(|tx| &tx.id == id)
        .map(|tx| tx.fee)
        .with_context(|| format!("transaction {id} in {}'s own history", agent.pubkey))
}

async fn collect_fees(fee_collector: &UnytAgent) -> Result<()> {
    let requests = fee_collector
        .get_requests_to_execute_agreements()
        .await?
        .result;

    assert_eq!(requests.len(), 1, "Should have 1 fee collection request");

    let rave_execute_input = RAVEExecuteInputs {
        executor_inputs: json!({
            "receiver": fee_collector.pubkey.to_string(),
        }),
        ea_id: requests[0].id.clone().into(),
        links: vec![],
        global_definition: definition_in_force(fee_collector).await?,
        lane_definitions: vec![],
        strategy: Default::default(),
    };

    fee_collector
        .execute_rave(rave_execute_input)
        .await?
        .expect();

    let incoming_raves = fee_collector.get_incoming_raves().await?.expect();

    fee_collector
        .create_receipt_from_rave(&incoming_raves[0].clone().id)
        .await?
        .expect();

    Ok(())
}

async fn basic_fee_dropoff_and_collection(test_env: &mut TestEnv) -> Result<()> {
    let developer = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let executor = &test_env.agents[2];
    let receiver = &test_env.agents[3];
    let fee_collector = test_env.fee_collector();

    let instances = setup_test_smart_agreement(developer).await?;

    println!("Fee trigger is set to 2");

    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "200")]),
        vec![],
    )
    .await?;

    receiver.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "200")],
        vec![],
        vec![],
        vec![],
    ));

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-202")],
        vec![],
        vec![(0, "2")],
        vec![],
    ));

    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "100")]),
        vec![],
    )
    .await?;

    receiver.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "300")],
        vec![],
        vec![],
        vec![],
    ));

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-303")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));

    collect_fees(fee_collector).await?;

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "2")],
        vec![],
        vec![],
        vec![],
    ));

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-303")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));

    let commitment = spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-200")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-505")],
        vec![],
        vec![(0, "3")],
        vec![],
    ));

    // What is owed carries the 1 left from the last dropoff; what the commitment
    // states is its own 1% of 200.
    assert_eq!(
        stated_fee(spender, &commitment).await?,
        UnitMap::from(vec![(0, "2")]),
        "the commitment states the fee it was charged, the rise in what it owes"
    );

    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-200")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-707")],
        vec![],
        vec![(0, "2")],
        vec![],
    ));

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "2")],
        vec![],
        vec![],
        vec![],
    ));

    collect_fees(fee_collector).await?;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-707")],
        vec![],
        vec![(0, "2")],
        vec![],
    ));

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "5")],
        vec![],
        vec![],
        vec![],
    ));

    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-200")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-909")],
        vec![],
        vec![(0, "2")],
        vec![],
    ));

    collect_fees(fee_collector).await?;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-909")],
        vec![],
        vec![(0, "2")],
        vec![],
    ));

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "7")],
        vec![],
        vec![],
        vec![],
    ));

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-909")],
        vec![],
        vec![(0, "2")],
        vec![],
    ));

    let proposal_to_spender = receiver
        .create_proposal(ProposalInput {
            counterparty: spender.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    test_env.await_consistency().await?;

    // A reject is not a spend and drops off no fees, so owing at or above the
    // trigger must not gate it.
    spender
        .create_reject_proposal(&proposal_to_spender)
        .await?
        .expect();

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-909")],
        vec![],
        vec![(0, "2")],
        vec![],
    ));

    Ok(())
}

async fn configure_transaction_fees(test_env: &mut TestEnv) -> Result<()> {
    let developer = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let executor = &test_env.agents[2];
    let receiver = &test_env.agents[3];
    let fee_collector = test_env.fee_collector();
    let progenitor = test_env.progenitor();

    println!("Running configure_transaction_fees");

    set_transaction_fees(progenitor, &[fee_percent(0, 10, "10")]).await?;

    let instances = setup_test_smart_agreement(developer).await?;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-909")],
        vec![],
        vec![(0, "2")],
        vec![],
    ));

    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "200")]),
        vec![],
    )
    .await?;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1129")],
        vec![],
        vec![(0, "22")],
        vec![],
    ));

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "7")],
        vec![],
        vec![],
        vec![],
    ));

    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "100")]),
        vec![],
    )
    .await?;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1239")],
        vec![],
        vec![(0, "10")],
        vec![],
    ));

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "7")],
        vec![],
        vec![],
        vec![],
    ));
    collect_fees(fee_collector).await?;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1239")],
        vec![],
        vec![(0, "10")],
        vec![],
    ));

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "29")],
        vec![],
        vec![],
        vec![],
    ));

    Ok(())
}

async fn configure_rave(test_env: &mut TestEnv) -> Result<()> {
    let developer = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let executor = &test_env.agents[2];
    let receiver = &test_env.agents[3];
    let fee_collector = test_env.fee_collector();
    let progenitor = test_env.progenitor();

    println!("Running configure_rave");

    let current_global_definition = progenitor.get_current_global_definition().await?.expect();

    let pay_transaction_fee_rave = create_fee_collector_rave(progenitor, developer).await?;

    let mut new_global_definition = GlobalDefinition::from(current_global_definition.clone());
    new_global_definition.lane_def.effective_start_date = Timestamp::now();
    new_global_definition.lane_def.expiration_date = (Timestamp::now() + TEST_WINDOW).unwrap();
    new_global_definition.oracles = Oracles {
        pricing_oracle: None,
    };
    new_global_definition
        .system_rave_agreements
        .compute_transaction_fee
        .agreement = pay_transaction_fee_rave.into();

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

    let instances = setup_test_smart_agreement(developer).await?;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1239")],
        vec![],
        vec![(0, "10")],
        vec![],
    ));

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "29")],
        vec![],
        vec![],
        vec![],
    ));

    developer
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    transact(
        instances.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "200")]),
        vec![],
    )
    .await?;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1459")],
        vec![],
        vec![(0, "20")],
        vec![],
    ));

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "29")],
        vec![],
        vec![],
        vec![],
    ));

    developer
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    collect_fees(developer).await?;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1459")],
        vec![],
        vec![(0, "20")],
        vec![],
    ));

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "29")],
        vec![],
        vec![],
        vec![],
    ));

    developer.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "10")],
        vec![],
        vec![],
        vec![],
    ));

    Ok(())
}

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn per_unit_fees_accrue_and_sweep_together(#[case] arc_mode: ArcMode) -> Result<()> {
    // Changes its fee schedule several times and measures each, so it runs on a
    // short window; `set_transaction_fees` waits out each boundary.
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);
    let credit_limit = HashMap::from([
        ("0".to_string(), "10000".to_string()),
        ("1".to_string(), "10000".to_string()),
    ]);
    test_env
        .setup_test_env(4, arc_mode, Some(credit_limit), Some(vec![]))
        .await?;

    let spender = &test_env.agents[1];
    let receiver = &test_env.agents[3];
    let fee_collector = test_env.fee_collector();
    let progenitor = test_env.progenitor();

    let current = progenitor.get_current_global_definition().await?.result;
    let mut with_second_unit = GlobalDefinition::from(current.clone());
    with_second_unit
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees = vec![fee_percent(0, 1, "100").on(&current.lane_def.service_units)?];
    progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: with_second_unit,
            new_unit_definitions: vec![NewUnit {
                definition: monetary_unit("SU"),
                fee: Some(fee_percent(1, 10, "10").terms),
            }],
            migration: None,
        })
        .await?
        .expect();
    await_terms(progenitor).await?;
    test_env.await_consistency().await?;

    let published = progenitor.get_current_global_definition().await?.result;
    let fees = &published
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees;
    assert_eq!(fees.len(), 2, "one fee from each source");
    assert_eq!(fees[0].unit_index, 0);
    assert_eq!(fees[1].unit_index, 1);
    assert_eq!(
        Some(&fees[1].unit_definition),
        published.lane_def.service_units.0.get("1"),
        "the fee that rode with the new unit charges on that unit"
    );

    let charged_on_both = spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-1000"), (1, "-50")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1010"), (1, "-55")],
        vec![],
        vec![(0, "10"), (1, "5")],
        vec![],
    ));

    assert_eq!(
        stated_fee(spender, &charged_on_both).await?,
        UnitMap::from(vec![(0, "10"), (1, "5")]),
        "the commitment states what each unit charged it, the rise in what it owes"
    );

    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(1, "-100")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1010"), (1, "-165")],
        vec![],
        vec![(0, "10"), (1, "15")],
        vec![],
    ));

    // Unit 1 is over its trigger and the base unit is not, but a dropoff sweeps
    // every unit that owes anything: only the base unit's new 1% of 100 is left.
    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-100")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1111"), (1, "-165")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));

    collect_fees(fee_collector).await?;
    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "10"), (1, "15")],
        vec![],
        vec![],
        vec![],
    ));

    set_transaction_fees(
        progenitor,
        &[
            fee_percent(0, 1, "100").capped_at("5"),
            fee_percent(1, 10, "10"),
        ],
    )
    .await?;
    test_env.await_consistency().await?;

    let capped = spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-1000")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-2116"), (1, "-165")],
        vec![],
        vec![(0, "6")],
        vec![],
    ));

    assert_eq!(
        stated_fee(spender, &capped).await?,
        UnitMap::from(vec![(0, "5")]),
        "a capped fee states the cap, not the percent"
    );

    let proposal = spender
        .create_proposal(ProposalInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-500"), (1, "-20")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-2116"), (1, "-165")],
        vec![],
        vec![(0, "6")],
        vec![(0, "-505"), (1, "-22")],
    ));

    assert_eq!(
        stated_fee(spender, &proposal).await?,
        UnitMap::from(vec![(0, "5"), (1, "2")]),
        "the proposal states the fee it reserved"
    );

    test_env.await_consistency().await?;
    let rejection = receiver.create_reject_proposal(&proposal).await?.result;
    test_env.await_consistency().await?;

    // Reversing a proposal returns the fee that proposal already stated, so
    // neither entry that reverses it states one of its own.
    assert_eq!(
        stated_fee(receiver, &rejection).await?,
        UnitMap::new(),
        "a reject states no fee"
    );

    let reclaim = spender.create_reclaim_balance(&rejection).await?.result;
    assert_eq!(
        stated_fee(spender, &reclaim).await?,
        UnitMap::new(),
        "a reclaim states no fee"
    );

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-2116"), (1, "-165")],
        vec![],
        vec![(0, "6")],
        vec![],
    ));

    exempt_agents_and_the_collector_pay_no_fee(&test_env).await?;
    a_trade_charges_each_side_on_the_unit_it_sends(&test_env).await?;

    test_env.shutdown().await?;
    Ok(())
}

/// A trade sends on one unit and receives on another, so each side is charged on
/// the unit it sends. Triggers sit far above what is owed here, so no dropoff
/// rides along.
async fn a_trade_charges_each_side_on_the_unit_it_sends(test_env: &TestEnv) -> Result<()> {
    let spender = &test_env.agents[1];
    let receiver = &test_env.agents[3];

    set_transaction_fees(
        test_env.progenitor(),
        &[fee_percent(0, 10, "1000"), fee_percent(1, 10, "1000")],
    )
    .await?;
    test_env.await_consistency().await?;

    let trade = spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-100"), (1, "50")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;
    assert_eq!(
        stated_fee(spender, &trade).await?,
        UnitMap::from(vec![(0, "10")]),
        "the trade states the fee on the unit its author sends, not the one it receives"
    );

    test_env.await_consistency().await?;
    let accept = receiver.create_accept(&trade).await?.result;

    receiver.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-120"), (1, "-110")],
        vec![],
        vec![(0, "10"), (1, "5")],
        vec![],
    ));
    assert_eq!(
        stated_fee(receiver, &accept).await?,
        UnitMap::from(vec![(1, "5")]),
        "the accept states the fee on the unit its author sends"
    );

    test_env.await_consistency().await?;
    let receipt = spender.create_receipt_for_accept(&accept).await?.result;
    assert_eq!(
        stated_fee(spender, &receipt).await?,
        UnitMap::new(),
        "a receipt states no fee"
    );

    Ok(())
}

async fn exempt_agents_and_the_collector_pay_no_fee(test_env: &TestEnv) -> Result<()> {
    let counterparty = &test_env.agents[0];
    let exempt = &test_env.agents[2];
    let pays = &test_env.agents[3];
    let fee_collector = test_env.fee_collector();
    let progenitor = test_env.progenitor();

    for agent in [counterparty, exempt, pays] {
        agent
            .get_ledger()
            .await?
            .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));
    }

    set_transaction_fees(
        progenitor,
        &[
            fee_percent(0, 10, "10").exempting(&[exempt]),
            fee_percent(1, 10, "10"),
        ],
    )
    .await?;
    test_env.await_consistency().await?;

    let charged_on_one_unit = exempt
        .create_commitment(CommitmentInput {
            counterparty: counterparty.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-100"), (1, "-50")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    exempt.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-100"), (1, "-55")],
        vec![],
        vec![(1, "5")],
        vec![],
    ));

    assert_eq!(
        stated_fee(exempt, &charged_on_one_unit).await?,
        UnitMap::from(vec![(1, "5")]),
        "the unit the agent is exempt on states nothing, the other states its fee"
    );

    pays.create_commitment(CommitmentInput {
        counterparty: counterparty.pubkey.clone().into(),
        amount: UnitMap::from(vec![(0, "-100"), (1, "-50")]),
        note: None,
        lane_definitions: vec![],
    })
    .await?
    .expect();

    pays.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-110"), (1, "-55")],
        vec![],
        vec![(0, "10"), (1, "5")],
        vec![],
    ));

    pays.create_commitment(CommitmentInput {
        counterparty: counterparty.pubkey.clone().into(),
        amount: UnitMap::from(vec![(0, "-100")]),
        note: None,
        lane_definitions: vec![],
    })
    .await?
    .expect();

    pays.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-220"), (1, "-55")],
        vec![],
        vec![(0, "10")],
        vec![],
    ));

    collect_fees(fee_collector).await?;
    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "20"), (1, "20")],
        vec![],
        vec![],
        vec![],
    ));

    // The collector is charged on neither unit, though `exempt_agents` names it nowhere.
    fee_collector
        .create_commitment(CommitmentInput {
            counterparty: counterparty.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-5"), (1, "-2")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();

    fee_collector.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "15"), (1, "18")],
        vec![],
        vec![],
        vec![],
    ));

    // A spend parked against the fee collection agreement is charged nothing.
    let fee_agreement: ActionHash = progenitor
        .get_current_global_definition()
        .await?
        .result
        .system_rave_agreements
        .compute_transaction_fee
        .agreement
        .into();

    counterparty
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: fee_agreement,
            executor: Some(fee_collector.pubkey.clone()),
            ct_role_id: None,
            amount: UnitMap::from(vec![(0, "50")]),
            spender_payload: json!({}),
            lane_definitions: vec![],
        })
        .await?
        .expect();

    counterparty.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-50")],
        vec![],
        vec![],
        vec![],
    ));

    let proposal = exempt
        .create_proposal(ProposalInput {
            counterparty: counterparty.pubkey.clone().into(),
            amount: UnitMap::from(vec![(1, "-50")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    exempt.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-100"), (1, "-55")],
        vec![],
        vec![(1, "5")],
        vec![(1, "-55")],
    ));

    set_transaction_fees(
        progenitor,
        &[
            fee_percent(0, 10, "10").exempting(&[exempt]),
            fee_percent(1, 10, "10").exempting(&[exempt]),
        ],
    )
    .await?;
    test_env.await_consistency().await?;

    let rejection = counterparty.create_reject_proposal(&proposal).await?.result;
    test_env.await_consistency().await?;
    exempt.create_reclaim_balance(&rejection).await?.expect();

    // A reversal recomputes the fee against the global definition its proposal
    // named, not the current one, so it returns exactly what was reserved.
    exempt.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-100"), (1, "-55")],
        vec![],
        vec![(1, "5")],
        vec![],
    ));

    // The other direction: exempt when it reserved, not exempt when it reclaims.
    let proposal = exempt
        .create_proposal(ProposalInput {
            counterparty: counterparty.pubkey.clone().into(),
            amount: UnitMap::from(vec![(1, "-50")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    exempt.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-100"), (1, "-55")],
        vec![],
        vec![(1, "5")],
        vec![(1, "-50")],
    ));

    assert_eq!(
        stated_fee(exempt, &proposal).await?,
        UnitMap::new(),
        "an agent exempt on every unit it spends states no fee"
    );

    set_transaction_fees(
        progenitor,
        &[
            fee_percent(0, 10, "10").exempting(&[exempt]),
            fee_percent(1, 10, "10"),
        ],
    )
    .await?;
    test_env.await_consistency().await?;

    let rejection = counterparty.create_reject_proposal(&proposal).await?.result;
    test_env.await_consistency().await?;
    exempt.create_reclaim_balance(&rejection).await?.expect();

    exempt.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-100"), (1, "-55")],
        vec![],
        vec![(1, "5")],
        vec![],
    ));

    Ok(())
}

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn a_fee_charges_on_a_unit_a_lane_holds(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);
    let credit_limit = HashMap::from([
        ("0".to_string(), "10000".to_string()),
        ("1".to_string(), "10000".to_string()),
    ]);
    test_env
        .setup_test_env(4, arc_mode, Some(credit_limit), Some(vec![]))
        .await?;

    let lane_definition = setup_test_lane(&test_env).await?;
    test_env.await_consistency().await?;

    let progenitor = test_env.progenitor();
    let lane = progenitor
        .get_all_lane()
        .await?
        .result
        .into_iter()
        .next()
        .context("the lane just created")?
        .definition
        .context("the lane carries a definition")?;

    let current = progenitor.get_current_global_definition().await?.result;
    assert!(
        !current.lane_def.service_units.0.contains_key("1"),
        "the lane's first unit is the lane's, not the global definition's"
    );

    let mut charging_a_lane_unit = GlobalDefinition::from(current);
    charging_a_lane_unit
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees = vec![fee_percent(1, 10, "1000").on(&lane.service_units)?];
    progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: charging_a_lane_unit,
            new_unit_definitions: vec![],
            migration: None,
        })
        .await?
        .expect();
    await_terms(progenitor).await?;
    test_env.await_consistency().await?;

    let published = progenitor.get_current_global_definition().await?.result;
    let fee = &published
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees[0];
    assert_eq!(fee.unit_index, 1);
    assert_eq!(
        Some(&fee.unit_definition),
        lane.service_units.0.get("1"),
        "the fee names the lane's unit"
    );

    let spender = &test_env.agents[1];
    let receiver = &test_env.agents[3];
    spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-100"), (1, "-200")]),
            note: None,
            lane_definitions: vec![lane_definition],
        })
        .await?
        .expect();

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-100"), (1, "-220")],
        vec![],
        vec![(1, "20")],
        vec![],
    ));

    test_env.shutdown().await?;
    Ok(())
}
