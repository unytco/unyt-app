use std::collections::BTreeMap;
use sweettest::prelude::*;

async fn update_global_definition_with_units(
    progenitor: &UnytAgent,
    new_unit_definitions: Vec<UnitDefinition>,
) -> Result<ActionHash> {
    let current = progenitor.get_current_global_definition().await?.expect();
    let updated = progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: current.into(),
            new_unit_definitions: new_unit_definitions.into_iter().map(Into::into).collect(),
            migration: None,
        })
        .await?
        .expect();
    // Units and issuers reach a spend only through the definition in force.
    await_terms(progenitor).await?;
    Ok(updated)
}

async fn set_unit_issuers(
    progenitor: &UnytAgent,
    unit_issuers: UnitIssuerMap,
) -> Result<ActionHash> {
    let current = progenitor.get_current_global_definition().await?.expect();
    let mut global_definition = GlobalDefinition::from(current);
    global_definition.lane_def.special_agents.unit_issuers = unit_issuers;

    let updated = progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition,
            new_unit_definitions: vec![],
            migration: None,
        })
        .await?
        .expect();
    // Units and issuers reach a spend only through the definition in force.
    await_terms(progenitor).await?;
    Ok(updated)
}

pub async fn run_unit_guards_and_issuers(test_env: &mut TestEnv) -> Result<()> {
    keep_network_alive(test_env.progenitor()).await?;
    let progenitor = test_env.progenitor();
    let executor = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let receiver = &test_env.agents[2];

    // Add one rated + one nameable unit for negotiated-flow guard checks.
    let _ = update_global_definition_with_units(
        progenitor,
        vec![
            UnitDefinition {
                unit_type: UnytType::RatedUnit(RatedUnitProperties {
                    range: None,
                    summary_function: StateSummaryFunction::List,
                }),
                unit_symbol: "RT_GUARD".to_string(),
                unit_name: "Rated Guard".to_string(),
                unit_description: "rated unit negotiated-flow guard".to_string(),
                unit_color: "#02b4b3".to_string(),
            },
            UnitDefinition {
                unit_type: UnytType::NameableUnit(NameableUnitProperties {
                    dictionary: BTreeMap::from([(
                        ZFuel::from_str("1")?,
                        DictionaryData {
                            name: "Badge One".to_string(),
                            badge: None,
                        },
                    )]),
                    carry_forward: true,
                    expiration_duration: None,
                }),
                unit_symbol: "NM_GUARD".to_string(),
                unit_name: "Nameable Guard".to_string(),
                unit_description: "nameable unit negotiated-flow guard".to_string(),
                unit_color: "#02b4b3".to_string(),
            },
        ],
    )
    .await?;
    test_env.await_consistency().await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_rated = units
        .iter()
        .position(|u| u.unit_symbol == "RT_GUARD")
        .expect("RT_GUARD unit index") as u32;
    let idx_nameable = units
        .iter()
        .position(|u| u.unit_symbol == "NM_GUARD")
        .expect("NM_GUARD unit index") as u32;

    // Negotiated flow should block rated/nameable.
    let rated_commit = executor
        .create_commitment(CommitmentInput {
            counterparty: spender.pubkey.clone().into(),
            amount: UnitMap::from(vec![(idx_rated, "1")]),
            note: None,
            lane_definitions: vec![],
        })
        .await;
    assert!(
        rated_commit.is_err(),
        "RatedUnit should be blocked in negotiated flow"
    );

    let nameable_commit = executor
        .create_commitment(CommitmentInput {
            counterparty: spender.pubkey.clone().into(),
            amount: UnitMap::from(vec![(idx_nameable, "1")]),
            note: None,
            lane_definitions: vec![],
        })
        .await;
    assert!(
        nameable_commit.is_err(),
        "NameableUnit should be blocked in negotiated flow"
    );

    // Agreement flow should still allow rated units.
    let agreement = setup_test_smart_agreement(executor).await?;
    transact(
        agreement.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(idx_rated, "1")]),
        vec![],
    )
    .await?;

    // check the carry forward units
    let spender_ledger = spender.get_ledger().await?.result;
    println!("spender_ledger: {spender_ledger:?}");
    assert_eq!(
        spender_ledger.carry_forward_units,
        CarryForwardUnits::from(vec![])
    );
    let receiver_ledger = receiver.get_ledger().await?.result;
    println!("receiver_ledger: {receiver_ledger:?}");
    assert_eq!(
        receiver_ledger.carry_forward_units,
        CarryForwardUnits::from(vec![(idx_rated, vec!["1"])])
    );

    // Issuer permissions on rated unit apply on create side (ParkedLink author = spender).
    // First, set issuers so spender is NOT authorized for rated unit.
    set_unit_issuers(
        progenitor,
        BTreeMap::from([(idx_rated.to_string(), vec![receiver.pubkey.clone().into()])]),
    )
    .await?;
    test_env.await_consistency().await?;

    // Unauthorized create path: spender creates ParkedLink for rated issuance but is not in issuers.
    let unauthorized = spender
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: agreement.clone(),
            executor: Some(executor.pubkey.clone()),
            ct_role_id: None,
            amount: UnitMap::from(vec![(idx_rated, "1")]),
            spender_payload: json!({}),
            lane_definitions: vec![],
        })
        .await;
    assert!(
        unauthorized.is_err(),
        "ParkedLink create should reject unauthorized issuer for rated unit"
    );

    // Authorized create path: include spender in issuers and ensure agreement flow succeeds.
    set_unit_issuers(
        progenitor,
        BTreeMap::from([(idx_rated.to_string(), vec![spender.pubkey.clone().into()])]),
    )
    .await?;
    test_env.await_consistency().await?;
    transact(
        agreement.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(idx_rated, "1")]),
        vec![],
    )
    .await?;

    // Missing key in btree => anyone can issue (spender allowed again).
    set_unit_issuers(progenitor, BTreeMap::new()).await?;
    test_env.await_consistency().await?;
    transact(
        agreement,
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(idx_rated, "1")]),
        vec![],
    )
    .await?;

    Ok(())
}
