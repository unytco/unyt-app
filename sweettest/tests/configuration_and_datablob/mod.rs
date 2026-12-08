use anyhow::Result;
use serde_json::json;
use sweettest::prelude::*;

/// Initial unit count observed at the start of Phase 3:
/// 6 service units from lane 1 (lane 2 contributes 0) + 1 `ZF` base unit
/// inserted by `initialize_global_definition` when no prior global def exists
/// and `new_unit_definitions` is empty = 7 total. (`test_lane_definition`
/// grew from 3 to 6 service units in the holo-hosting production-lane work,
/// #419; this count follows it.)
const INITIAL_UNITS_AFTER_LANE_SETUP: usize = 7;

/// Units a fresh `test_lane_definition` lane contributes: its 6 service units.
const UNITS_PER_TEST_LANE: usize = 6;

/// Single test running all three setup phases in order on one TestEnv.
/// Order: lane setup → global definition → global unyts.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn all_test(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    setup_all_phases(&test_env).await?;

    conversion_sheet_test(&test_env).await?;

    data_blob_test(&test_env).await?;

    tag_tree_test(&test_env).await?;

    test_env.shutdown().await?;

    Ok(())
}

async fn setup_all_phases(test_env: &TestEnv) -> Result<()> {
    let progenitor = test_env.progenitor();
    let developer = &test_env.agents[0];
    let lane_admin = &test_env.agents[1];
    let bob = &test_env.agents[2];

    test_env.await_consistency().await?;

    // ========== Phase 1 – Setup lane ==========
    let credit_limit_adjustment = setup_credit_limit_adjustment(
        progenitor,
        &lane_admin.pubkey,
        &developer.pubkey,
        1,
        None,
        None,
    )
    .await?;
    let bridging_agreement =
        setup_bridging_agreement(progenitor, &lane_admin.pubkey, None, None).await?;

    let lane_def = test_lane_definition(
        lane_admin,
        credit_limit_adjustment,
        Some(bridging_agreement.clone().into()),
    )
    .await?;

    let basic_properties = lane_def.basic_properties.clone();
    let definition = lane_def.definition.clone();
    let unit_definitions = lane_def.unit_definitions.clone();

    let lanes = progenitor.get_all_lane().await?.result;
    assert_eq!(lanes.len(), 0, "Should have no lanes initially");

    let lane_init = LaneInit {
        basic_properties: basic_properties.clone(),
        definition: definition.clone(),
        unit_definitions: unit_definitions.clone(),
    };

    assert_refused(
        lane_admin.initialize_lane(lane_init.clone()).await,
        "Only the progenitor may write this entry",
        "a lane editor adding a lane",
    );

    // `()` is none of these externs' inputs, so a call a grant let through
    // would fail decoding it and write nothing.
    let progenitor_transactor = progenitor.cell().zome("transactor");
    for lane_write in [
        "initialize_lane",
        "update_lane_definition",
        "add_global_units",
        "update_unit_def",
    ] {
        let from_lane_admin = progenitor
            .conductor
            .call_from_fallible::<_, ()>(
                &lane_admin.pubkey,
                None,
                &progenitor_transactor,
                lane_write,
                (),
            )
            .await
            .map_err(anyhow::Error::from);
        assert_refused(from_lane_admin, "BadCapGrant", lane_write);
    }

    progenitor.initialize_lane(lane_init).await?;

    test_env.await_consistency().await?;

    let lanes = progenitor.get_all_lane().await?.result;
    assert_eq!(lanes.len(), 1, "Should have 1 lane");
    assert_eq!(
        lanes[0].basic_properties.name, "_humm",
        "Lane name should be _humm"
    );

    let newest = lanes[0].definition.clone().unwrap();
    let definition_update = LaneDefinitionCreate {
        origin_id: lanes[0].basic_properties.id.clone(),
        effective_start_date: newest.effective_start_date,
        expiration_date: newest.expiration_date,
        service_units: newest.service_units,
        special_agents: newest.special_agents,
        rave_agreements: newest.rave_agreements,
        additional_special_agents: newest.additional_special_agents,
        additional_rave_agreements: newest.additional_rave_agreements,
    };

    assert_refused(
        lane_admin
            .update_lane_definition(definition_update.clone())
            .await,
        "Lane definition can only be updated by the same agent",
        "a lane editor replacing the lane's definition",
    );

    progenitor.update_lane_definition(definition_update).await?;

    test_env.await_consistency().await?;

    let lanes_check_again = progenitor.get_all_lane().await?.result;
    assert_eq!(lanes_check_again.len(), 1, "Should still have 1 lane");
    assert_eq!(
        lanes_check_again[0].basic_properties.name, "_humm",
        "Lane name should still be _humm"
    );

    let mut updated_props = lanes[0].basic_properties.clone();
    updated_props.name = "_new_humm".to_string();

    progenitor
        .update_lane_basic_properties(updated_props)
        .await?;

    test_env.await_consistency().await?;

    let lanes = progenitor.get_all_lane().await?.result;
    assert_eq!(lanes.len(), 1, "Should still have 1 lane");
    assert_eq!(
        lanes[0].basic_properties.name, "_new_humm",
        "Lane name should be updated to _new_humm"
    );

    let mut updated_props = lanes[0].basic_properties.clone();
    updated_props.name = "_unauthorized".to_string();

    let result = bob
        .update_lane_basic_properties(updated_props.clone())
        .await;
    assert!(
        result.is_err(),
        "Unauthorized agent should not be able to update lane"
    );

    let mut updated_props = lanes[0].basic_properties.clone();
    updated_props.name = "_second_humm".to_string();

    lane_admin
        .update_lane_basic_properties(updated_props)
        .await?;

    test_env.await_consistency().await?;

    let lanes = progenitor.get_all_lane().await?.result;
    assert_eq!(lanes.len(), 1, "Should still have 1 lane");
    assert_eq!(
        lanes[0].basic_properties.name, "_second_humm",
        "Lane name should be updated to _second_humm"
    );

    let new_basic_properties = LaneBasicProperties {
        name: "second lane".to_string(),
        abbreviation: "SN".to_string(),
        description: "second lane for testing".to_string(),
        url: "https://example.com".to_string(),
        theme: "#084FA2".to_string(),
        lane_editors: vec![bob.pubkey.clone().into()],
    };

    let new_lane_payload = LaneInit {
        basic_properties: new_basic_properties.clone(),
        definition: definition.clone(),
        unit_definitions: vec![],
    };

    progenitor.initialize_lane(new_lane_payload).await?;

    test_env.await_consistency().await?;

    let lanes = progenitor.get_all_lane().await?.result;
    assert_eq!(lanes.len(), 2, "Should have 2 lanes");

    let check_1 = lanes
        .iter()
        .find(|lane| lane.basic_properties.name == "_second_humm");
    assert!(check_1.is_some(), "Should find _second_humm lane");

    let check_2 = lanes
        .iter()
        .find(|lane| lane.basic_properties.name == "second lane");
    assert!(check_2.is_some(), "Should find second lane");

    // ========== Phase 2 – Global definition ==========
    let smart_agreements = setup_test_smart_agreement(developer).await?;

    // The running fee config is carried forward: rewriting the whole GD would point
    // the fee at an agreement that could not collect it.
    let compute_transaction_fee =
        GlobalDefinition::from(progenitor.get_current_global_definition().await?.result)
            .system_rave_agreements
            .compute_transaction_fee;

    fn window_of(global: &GlobalDefinitionExt) -> Duration {
        Duration::from_micros(
            (global.lane_def.expiration_date.as_micros()
                - global.lane_def.effective_start_date.as_micros()) as u64,
        )
    }

    // A write asks for a window length; where that window sits is the rule's, so
    // each one starts exactly where the one it replaces ends.
    let replaced_expiry = progenitor
        .get_latest_global_definition()
        .await?
        .result
        .lane_def
        .expiration_date;
    let written_at = Timestamp::now();
    let expiration_date_1 = (written_at + TEST_WINDOW).unwrap();
    let global_definition_payload = InitializeGlobalDefinition {
        global_definition: GlobalDefinition {
            lane_def: LaneDefinition {
                effective_start_date: written_at,
                expiration_date: expiration_date_1,
                service_units: UnitIndexMap::new(),
                special_agents: CommonSpecialAgents {
                    bridging_agent: AddressBook {
                        pub_key: progenitor.pubkey.clone().into(),
                        address_book_data: Value::Null,
                    },
                    reserver: None,
                    ops_accounts: Vec::new(),
                    service_infrastructure_account: None,
                    unit_issuers: UnitIssuerMap::new(),
                },
                rave_agreements: CommonRAVEAgreements {
                    credit_limit_adjustment: Some(smart_agreements.clone().into()),
                    bridging_agreement: None,
                    proof_of_service: smart_agreements.clone().into(),
                },
                additional_special_agents: Vec::new(),
                additional_rave_agreements: Vec::new(),
            },
            oracles: Oracles {
                pricing_oracle: None,
            },
            system_rave_agreements: SystemRAVEAgreements {
                compute_credit_limit: smart_agreements.clone().into(),
                compute_transaction_fee,
            },
            migration: MigrationConfig::default(),
            unit_recovery: None,
        },
        new_unit_definitions: vec![],
        migration: None,
    };

    let _global_def_hash = progenitor
        .initialize_global_definition(global_definition_payload)
        .await?
        .expect();

    await_terms(progenitor).await?;
    test_env.await_consistency().await?;

    let global = progenitor.get_current_global_definition().await?.result;
    assert_eq!(
        global.lane_def.effective_start_date, replaced_expiry,
        "a definition starts where the one it replaces ends"
    );
    assert_eq!(
        window_of(&global),
        TEST_WINDOW,
        "and runs for the length the write asked for"
    );

    // What a write replaces is the newest definition, which is not the one in
    // force whenever a successor is already waiting.
    let replaced_expiry = progenitor
        .get_latest_global_definition()
        .await?
        .result
        .lane_def
        .expiration_date;
    let mut updated_global = global.clone();
    updated_global.lane_def.expiration_date =
        (updated_global.lane_def.effective_start_date + TEST_WINDOW * 2).unwrap();

    progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: updated_global.into(),
            new_unit_definitions: vec![],
            migration: None,
        })
        .await?;

    await_terms(progenitor).await?;
    test_env.await_consistency().await?;

    let global = progenitor.get_current_global_definition().await?.result;
    assert_eq!(
        global.lane_def.effective_start_date, replaced_expiry,
        "the next one starts where that one ends"
    );
    assert_eq!(
        window_of(&global),
        TEST_WINDOW * 2,
        "and a write asking for a longer window gets it"
    );

    // A third write, left pending: it starts where the newest one ends, which is
    // where the one in force ends unless a successor is already waiting.
    let expiration_date_3 = progenitor
        .get_latest_global_definition()
        .await?
        .result
        .lane_def
        .expiration_date;

    progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: global.clone().into(),
            new_unit_definitions: vec![],
            migration: None,
        })
        .await?;

    test_env.await_consistency().await?;

    let global = progenitor.get_latest_global_definition().await?.result;
    assert_eq!(
        global.lane_def.effective_start_date, expiration_date_3,
        "and the one after that starts where the newest one ends, pending until then"
    );

    // Drain it before going on: writes queue, so every one left pending puts the
    // next one a further window out.
    await_terms(progenitor).await?;

    // A write is placed at the newest definition's expiry and keeps only the
    // length its dates span, so an expiry it names in the past is moved, and
    // what it can ask for wrongly is a length. One of none is refused.
    let mut invalid_global = global.clone();
    invalid_global.lane_def.expiration_date = invalid_global.lane_def.effective_start_date;

    let result = progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: invalid_global.into(),
            new_unit_definitions: vec![],
            migration: None,
        })
        .await;

    assert!(
        result.is_err(),
        "Should fail asking for a window of no length"
    );

    // A window that starts after it ends asks for no window at all.
    let mut invalid_global2 = global.clone();
    invalid_global2.lane_def.effective_start_date =
        (global.lane_def.expiration_date + Duration::from_secs(1)).unwrap();

    let result2 = progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: invalid_global2.into(),
            new_unit_definitions: vec![],
            migration: None,
        })
        .await;

    assert!(
        result2.is_err(),
        "Should fail with effective_start_date after expiration"
    );

    // ========== Phase 3 – Global unyts (initial state: 2 lanes, 7 units) ==========
    // Adding one lane here (6 more units from `test_lane_definition`) → 3 lanes, 13 units.

    let global_units_details = progenitor.get_global_units_details().await?.result;
    assert_eq!(
        global_units_details.len(),
        INITIAL_UNITS_AFTER_LANE_SETUP,
        "Phase 3 runs after lane setup; initial state is 2 lanes, 7 units (6 from lane 1 + 1 ZF base)"
    );
    assert_eq!(global_units_details[0].index, 0, "Index should be 0");

    let update_payload = UnitDefinitionExt {
        index: 0,
        unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
            precision: Precision::DEFAULT,
            is_external: false,
        }),
        unit_symbol: "Alice2".to_string(),
        unit_name: "Alice2".to_string(),
        unit_description: "Alice2".to_string(),
        unit_color: "#02b4b3".to_string(),
    };

    let result = lane_admin.update_unit_def(update_payload).await;
    assert!(
        result.is_err(),
        "Unauthorized user should not be able to update global units"
    );

    let update_payload = UnitDefinitionExt {
        index: 0,
        unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
            precision: Precision::DEFAULT,
            is_external: false,
        }),
        unit_symbol: "UNYT2".to_string(),
        unit_name: "UNYT2".to_string(),
        unit_description: "UNYT2".to_string(),
        unit_color: "#02b4b3".to_string(),
    };

    progenitor.update_unit_def(update_payload).await?;

    test_env.await_consistency().await?;

    let global_units_details = progenitor.get_global_units_details().await?.result;
    assert_eq!(
        global_units_details.len(),
        INITIAL_UNITS_AFTER_LANE_SETUP,
        "Should still have the initial global units before adding lane (an update replaces, not adds)"
    );
    assert_eq!(global_units_details[0].index, 0, "Index should be 0");
    assert_eq!(
        global_units_details[0].unit_symbol.as_str(),
        "UNYT2",
        "Symbol should be UNYT2"
    );
    assert_eq!(
        global_units_details[0].unit_name.as_str(),
        "UNYT2",
        "Name should be UNYT2"
    );
    assert_eq!(
        global_units_details[0].unit_description.as_str(),
        "UNYT2",
        "Description should be UNYT2"
    );

    // Try to update a unit that doesn't exist yet (should fail)
    let update_payload = UnitDefinitionExt {
        index: 10,
        unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
            precision: Precision::DEFAULT,
            is_external: false,
        }),
        unit_symbol: "UNYT2".to_string(),
        unit_name: "UNYT2".to_string(),
        unit_description: "UNYT2".to_string(),
        unit_color: "#02b4b3".to_string(),
    };

    let result = progenitor.update_unit_def(update_payload).await;
    assert!(
        result.is_err(),
        "Should not be able to update a unit that doesn't exist"
    );

    let global_units_details = progenitor.get_global_units_details().await?.result;
    assert_eq!(
        global_units_details.len(),
        INITIAL_UNITS_AFTER_LANE_SETUP,
        "Should still have the initial global units"
    );
    assert_eq!(global_units_details[0].unit_symbol.as_str(), "UNYT2");

    // Add one more lane → 3 lanes, INITIAL + one lane's worth of units
    let lane_def_3 = test_lane_definition(progenitor, smart_agreements.clone(), None).await?;

    let basic_properties_3 = lane_def_3.basic_properties.clone();
    let definition_3 = lane_def_3.definition.clone();
    let unit_definitions_3 = lane_def_3.unit_definitions.clone();

    test_env.await_consistency().await?;

    let lane_payload_3 = LaneInit {
        basic_properties: basic_properties_3,
        definition: definition_3,
        unit_definitions: unit_definitions_3,
    };

    let _lane_definition_id = progenitor.initialize_lane(lane_payload_3).await?.expect();

    test_env.await_consistency().await?;

    let global_units_details = progenitor.get_global_units_details().await?.result;
    assert_eq!(
        global_units_details.len(),
        INITIAL_UNITS_AFTER_LANE_SETUP + UNITS_PER_TEST_LANE,
        "Should have INITIAL + one lane's units after adding the new lane"
    );
    assert_eq!(global_units_details[0].index, 0, "Index should be 0");
    assert_eq!(
        global_units_details[0].unit_symbol.as_str(),
        "UNYT2",
        "Symbol should be UNYT2"
    );

    let lanes = progenitor.get_all_lane().await?.result;
    assert_eq!(lanes.len(), 3, "Should have 3 lanes");

    let add_units_payload = AddLaneUnit {
        lane_origin_id: lanes[0].basic_properties.id.clone(),
        unit_definitions: vec![UnitDefinition {
            unit_type: UnytType::default(),
            unit_symbol: "ALICe1".to_string(),
            unit_name: "ALICe1".to_string(),
            unit_description: "ALICe1".to_string(),
            unit_color: "#02b4b3".to_string(),
        }],
    };

    assert_refused(
        lane_admin.add_global_units(add_units_payload).await,
        "Only the progenitor may write this entry",
        "a lane editor adding units",
    );

    let update_payload = UnitDefinitionExt {
        index: 0,
        unit_type: UnytType::MeasurementUnit(MeasurementUnitProperties {
            precision: Precision::DEFAULT,
        }),
        unit_symbol: "UNYT2".to_string(),
        unit_name: "UNYT2".to_string(),
        unit_description: "UNYT2".to_string(),
        unit_color: "#02b4b3".to_string(),
    };

    let result = progenitor.update_unit_def(update_payload).await;
    assert!(
        result.is_err(),
        "Should not be able to change unit type of existing unit"
    );

    Ok(())
}

/// Conversion sheet DNA test: only pricing oracle can create; get_latest / get_all work.
async fn conversion_sheet_test(test_env: &TestEnv) -> Result<()> {
    let progenitor = test_env.progenitor();
    let developer = &test_env.agents[0];
    let bob = &test_env.agents[2];

    // The oracle an agreement is checked against is the one in force, so this
    // waits out the boundary before anything is published against it.
    let global = progenitor.get_latest_global_definition().await?.result;
    let mut updated_global = global.clone();
    updated_global.oracles.pricing_oracle = Some(developer.pubkey.clone());
    progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: updated_global.into(),
            new_unit_definitions: vec![],
            migration: None,
        })
        .await?;
    await_terms(progenitor).await?;
    test_env.await_consistency().await?;

    let global_with_oracle = progenitor.get_current_global_definition().await?.result;
    let global_def_hash: ActionHash = global_with_oracle.id.clone().into();

    // The oracle resolves its citation before it prices, so across a boundary
    // it cites a definition that has ended. The table cites the one in force.
    let conversion_table = ConversionTable {
        reference_unit: ReferenceUnit {
            symbol: "USD".to_string(),
            name: "US Dollar".to_string(),
        },
        data: std::collections::HashMap::new(),
        forex_rates: vec![ForexRate {
            symbol: "EUR".to_string(),
            name: "Euro".to_string(),
            rate: ZFuel::from_str("1.08").unwrap(),
        }],
        additional_data: None,
        global_definition: global.id.clone().into(),
    };

    let create_hash = developer
        .create_conversion_table(conversion_table)
        .await?
        .expect();

    test_env.await_consistency().await?;

    let latest = progenitor.get_latest_conversion_sheet().await?.result;
    let ConversionSheetExt {
        hash: latest_hash,
        entry: latest_entry,
        timestamp: latest_timestamp,
    } = latest;
    assert_eq!(
        latest_hash,
        create_hash.clone().into(),
        "Latest hash should match created"
    );
    assert_eq!(
        latest_entry.reference_unit.symbol, "USD",
        "Reference unit symbol should match"
    );
    assert_eq!(
        latest_entry.reference_unit.name, "US Dollar",
        "Reference unit name should match"
    );
    assert_eq!(
        latest_entry.forex_rates.len(),
        1,
        "Should have one forex rate"
    );
    assert_eq!(latest_entry.forex_rates[0].symbol, "EUR");
    assert_eq!(latest_entry.forex_rates[0].name, "Euro");
    assert_eq!(latest_entry.forex_rates[0].rate.to_string(), "1.08");
    assert_eq!(latest_entry.global_definition, global_def_hash);

    let all_sheets = progenitor.get_all_conversion_sheets().await?.result;
    assert_eq!(
        all_sheets.len(),
        1,
        "Should have exactly one conversion sheet"
    );
    let ConversionSheetExt {
        hash: all_sheets_hash,
        entry: all_sheets_entry,
        timestamp: all_sheets_timestamp,
    } = all_sheets[0].clone();
    assert_eq!(all_sheets_entry.reference_unit.symbol, "USD");
    assert_eq!(all_sheets_entry.reference_unit.name, "US Dollar");
    assert_eq!(all_sheets_entry.forex_rates.len(), 1);
    assert_eq!(all_sheets_entry.forex_rates[0].symbol, "EUR");
    assert_eq!(all_sheets_entry.forex_rates[0].name, "Euro");
    assert_eq!(all_sheets_entry.forex_rates[0].rate.to_string(), "1.08");
    assert_eq!(all_sheets_timestamp, latest_timestamp);
    assert_eq!(all_sheets_hash, latest_hash);

    // Non-oracle (bob) cannot create conversion table
    let bad_table = ConversionTable {
        reference_unit: ReferenceUnit {
            symbol: "EUR".to_string(),
            name: "Euro".to_string(),
        },
        data: std::collections::HashMap::new(),
        forex_rates: vec![],
        additional_data: None,
        global_definition: global_def_hash,
    };
    let result_bob = bob.create_conversion_table(bad_table).await;
    assert!(
        result_bob.is_err(),
        "Non-oracle agent should not be able to create conversion table"
    );
    // Capture the pre-bob latest so we can confirm bob's failed write
    // did not advance the conversion-sheet head.
    let prev_latest_hash = latest_hash.clone();
    let prev_latest_timestamp = latest_timestamp;

    let latest = progenitor.get_latest_conversion_sheet().await?.result;
    let ConversionSheetExt {
        hash: latest_hash,
        entry: latest_entry,
        timestamp: latest_timestamp,
    } = latest;
    assert_eq!(
        latest_entry.reference_unit.symbol, "USD",
        "Reference unit symbol should match"
    );
    assert_eq!(
        latest_entry.reference_unit.name, "US Dollar",
        "Reference unit name should match"
    );
    assert_eq!(latest_timestamp, prev_latest_timestamp);
    assert_eq!(latest_hash, prev_latest_hash);

    Ok(())
}

/// Polls a tag search until `accept` takes its version groups, one group per
/// linked create in chain order, and returns them.
async fn await_data_blob_search(
    agent: &UnytAgent,
    tag: &TagFilter,
    label: &str,
    accept: impl Fn(&[Vec<ActionHash>]) -> bool,
) -> Result<Vec<Vec<ActionHash>>> {
    await_value_visible(label, AWAIT_VISIBLE_DEFAULT_TIMEOUT, || async {
        let groups: Vec<Vec<ActionHash>> = agent
            .search_data_blob(ZomeFnInput {
                input: tag.clone(),
                local: false,
            })
            .await?
            .expect()
            .into_iter()
            .map(|group| group.into_iter().map(|blob| blob.id.into()).collect())
            .collect();
        if accept(&groups) {
            Ok(groups)
        } else {
            Err(anyhow::anyhow!("{label}: saw {groups:?}"))
        }
    })
    .await
}

async fn data_blob_test(test_env: &TestEnv) -> Result<()> {
    let alice = &test_env.agents[0];

    // Test 1: Create and get a data blob
    let payload1 = DataBlob::new(
        rmp_serde::to_vec(&json!({ "message": "Hello, world!" }))?,
        None,
        vec![],
    );
    let data_blob_hash1 = alice.create_data_blob(payload1).await?.expect();
    assert!(!data_blob_hash1.to_string().is_empty());

    let data_blob1 = alice.get_data_blob(data_blob_hash1).await?.expect();
    let decoded1: serde_json::Value = rmp_serde::from_slice(&data_blob1.data.data)?;
    assert_eq!(decoded1["message"], "Hello, world!");

    // Test 2: Update a data blob, retagging it on every step of the update chain.
    // Distinct three-character prefixes: tags sharing one hang off the same
    // prefix path, and `remove_tag` removes the first link there for the entry,
    // whichever tag it carries.
    let kept_one = TagFilter::Public("alpha-kept".to_string());
    let kept_two = TagFilter::Public("bravo-kept".to_string());
    let dropped = TagFilter::Public("dropped-tag".to_string());
    let late = TagFilter::Public("charlie-late".to_string());

    let payload2 = DataBlob::new(
        rmp_serde::to_vec(&json!({ "count": 1 }))?,
        None,
        vec![kept_one.clone(), kept_two.clone()],
    );
    let data_blob_hash2 = alice.create_data_blob(payload2).await?.expect();

    let updated_payload = UpdateDataBlobInput {
        previous_data_blob_hash: data_blob_hash2.clone(),
        updated_data_blob: DataBlob::new(
            rmp_serde::to_vec(&json!({ "count": 2 }))?,
            None,
            vec![kept_one.clone(), kept_two.clone(), dropped.clone()],
        ),
    };
    let updated_hash = alice.update_data_blob(updated_payload).await?.expect();
    assert!(!updated_hash.to_string().is_empty());

    let updated_data_blob = alice.get_data_blob(updated_hash.clone()).await?.expect();
    let decoded_updated: serde_json::Value = rmp_serde::from_slice(&updated_data_blob.data.data)?;
    assert_eq!(decoded_updated["count"], 2);

    await_data_blob_search(
        alice,
        &dropped,
        "the tag added by the first update is linked at the create",
        |groups| groups == [vec![data_blob_hash2.clone(), updated_hash.clone()]],
    )
    .await?;

    let untagged_payload = UpdateDataBlobInput {
        previous_data_blob_hash: updated_hash.clone(),
        updated_data_blob: DataBlob::new(
            rmp_serde::to_vec(&json!({ "count": 3 }))?,
            None,
            vec![kept_one.clone(), kept_two.clone(), late.clone()],
        ),
    };
    let untagged_hash = alice.update_data_blob(untagged_payload).await?.expect();

    let mut versions = vec![
        data_blob_hash2.clone(),
        updated_hash.clone(),
        untagged_hash.clone(),
    ];
    for (tag, label) in [
        (&kept_one, "a tag from the create, after the second update"),
        (
            &kept_two,
            "the other tag from the create, after the second update",
        ),
        (
            &late,
            "the tag added by the second update is linked at the create",
        ),
    ] {
        await_data_blob_search(alice, tag, label, |groups| groups == [versions.clone()]).await?;
    }
    await_data_blob_search(
        alice,
        &dropped,
        "the tag dropped by the second update finds no version",
        |groups| groups.iter().flatten().all(|id| !versions.contains(id)),
    )
    .await?;

    let deep_payload = UpdateDataBlobInput {
        previous_data_blob_hash: untagged_hash.clone(),
        updated_data_blob: DataBlob::new(
            rmp_serde::to_vec(&json!({ "count": 4 }))?,
            None,
            vec![kept_one.clone(), late.clone()],
        ),
    };
    let deep_hash = alice.update_data_blob(deep_payload).await?.expect();
    versions.push(deep_hash.clone());

    for (tag, label) in [
        (&kept_one, "a tag from the create, after the third update"),
        (&late, "the tag added by the second update, after the third"),
    ] {
        await_data_blob_search(alice, tag, label, |groups| groups == [versions.clone()]).await?;
    }
    await_data_blob_search(
        alice,
        &kept_two,
        "the tag dropped by the third update finds no version",
        |groups| groups.iter().flatten().all(|id| !versions.contains(id)),
    )
    .await?;

    // Test 3: Create multiple data blobs and get all
    let payload3 = DataBlob::new(rmp_serde::to_vec(&json!({ "id": 1 }))?, None, vec![]);
    alice.create_data_blob(payload3).await?;

    let payload4 = DataBlob::new(rmp_serde::to_vec(&json!({ "id": 2 }))?, None, vec![]);
    alice.create_data_blob(payload4).await?;

    let all_blobs = alice.get_all_my_data_blobs().await?.expect();
    // Creates only, so test 2's updates do not count: 1 from test 1, 1 from test 2, 2 from test 3
    assert!(all_blobs.len() >= 4);

    // Find the blobs with id: 1 and id: 2
    let mut found_id1 = false;
    let mut found_id2 = false;
    for blob in &all_blobs {
        if let Ok(decoded) = rmp_serde::from_slice::<serde_json::Value>(&blob.data.data) {
            if let Some(id) = decoded["id"].as_i64() {
                if id == 1 {
                    found_id1 = true;
                } else if id == 2 {
                    found_id2 = true;
                }
            }
        }
    }
    assert!(found_id1);
    assert!(found_id2);

    // Test 4: Search data blobs with tags
    let payload5 = DataBlob::new(
        rmp_serde::to_vec(&json!({ "type": "document" }))?,
        None,
        vec![TagFilter::Public("docs".to_string())],
    );
    alice.create_data_blob(payload5).await?;

    let payload6 = DataBlob::new(
        rmp_serde::to_vec(&json!({ "type": "image" }))?,
        None,
        vec![TagFilter::Public("media".to_string())],
    );
    alice.create_data_blob(payload6).await?;

    let search_input: ZomeFnInput<TagFilter> = ZomeFnInput {
        input: TagFilter::Public("docs".to_string()),
        local: false,
    };
    let search_results = alice.search_data_blob(search_input).await?.expect();
    assert!(!search_results.is_empty());
    assert!(!search_results[0].is_empty());

    let decoded_search: serde_json::Value = rmp_serde::from_slice(&search_results[0][0].data.data)?;
    assert_eq!(decoded_search["type"], "document");

    // Tags sharing their first three characters file under one prefix path, and
    // `alpha` is a prefix of the other two. The dropped tags' links on the blob
    // are created after the kept one's, so a match on target alone or on tag
    // alone finds a sibling link first.
    let alpha_kept = TagFilter::Public("alpha-kept".to_string());
    let alpha_other = TagFilter::Public("alpha-other".to_string());
    let alpha = TagFilter::Public("alpha".to_string());
    let shared_prefix_data = rmp_serde::to_vec(&json!({ "type": "shared-prefix" }))?;
    let other_holder_hash = alice
        .create_data_blob(DataBlob::new(
            rmp_serde::to_vec(&json!({ "type": "other-holder" }))?,
            None,
            vec![alpha_other.clone()],
        ))
        .await?
        .expect();
    let shared_prefix_hash = alice
        .create_data_blob(DataBlob::new(
            shared_prefix_data.clone(),
            None,
            vec![alpha_kept.clone(), alpha_other.clone(), alpha],
        ))
        .await?
        .expect();
    test_env.await_consistency().await?;
    alice
        .update_data_blob(UpdateDataBlobInput {
            previous_data_blob_hash: shared_prefix_hash.clone(),
            updated_data_blob: DataBlob::new(shared_prefix_data, None, vec![alpha_kept.clone()]),
        })
        .await?
        .expect();
    for (tag, finds_shared, finds_other, label) in [
        (
            &alpha_kept,
            true,
            false,
            "the kept tag still finds the blob",
        ),
        (
            &alpha_other,
            false,
            true,
            "the dropped tag finds only the other blob",
        ),
    ] {
        await_value_visible(label, AWAIT_VISIBLE_DEFAULT_TIMEOUT, || async {
            let ids: Vec<ActionHash> = alice
                .search_data_blob(ZomeFnInput {
                    input: tag.clone(),
                    local: false,
                })
                .await?
                .expect()
                .into_iter()
                .flatten()
                .map(|blob| ActionHash::from(blob.id))
                .collect();
            let seen = (
                ids.contains(&shared_prefix_hash),
                ids.contains(&other_holder_hash),
            );
            if seen == (finds_shared, finds_other) {
                Ok(())
            } else {
                Err(anyhow::anyhow!(
                    "{label}: shared {}, other {}",
                    seen.0,
                    seen.1
                ))
            }
        })
        .await?;
    }

    // Test 5: Create and get a DocDef
    let doc_def_payload1 = DocDef {
        content_schema: rmp_serde::to_vec(&json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "age": { "type": "number" }
            }
        }))?,
        ui_schema: rmp_serde::to_vec(&json!({ "format": "json" }))?,
        tags: vec![TagFilter::Public("user-schema".to_string())],
    };
    let doc_def_hash1 = alice.create_doc_def(doc_def_payload1).await?.expect();
    assert!(!doc_def_hash1.to_string().is_empty());

    let doc_def1 = alice.get_doc_def(doc_def_hash1.clone()).await?.expect();
    assert_eq!(doc_def1.id, doc_def_hash1.clone().into());

    let decoded_schema1: serde_json::Value = rmp_serde::from_slice(&doc_def1.data.content_schema)?;
    assert_eq!(decoded_schema1["type"], "object");
    assert!(decoded_schema1["properties"]["name"].is_object());

    // Test 6: Create a DataBlob referencing a DocDef
    let doc_def_payload2 = DocDef {
        content_schema: rmp_serde::to_vec(&json!({
            "type": "object",
            "properties": {
                "title": { "type": "string" },
                "content": { "type": "string" }
            }
        }))?,
        ui_schema: rmp_serde::to_vec(&json!({ "format": "markdown" }))?,
        tags: vec![TagFilter::Public("blog-post-schema".to_string())],
    };
    let doc_def_hash2 = alice.create_doc_def(doc_def_payload2).await?.expect();

    let data_blob_payload_ref = DataBlob::new(
        rmp_serde::to_vec(&json!({
            "title": "My First Blog Post",
            "content": "This is the content of my blog post."
        }))?,
        Some(doc_def_hash2.clone()),
        vec![TagFilter::Public("blog-posts".to_string())],
    );
    let data_blob_hash_ref = alice
        .create_data_blob(data_blob_payload_ref)
        .await?
        .expect();
    assert!(!data_blob_hash_ref.to_string().is_empty());

    let data_blob_ref = alice.get_data_blob(data_blob_hash_ref).await?.expect();
    let decoded_data_ref: serde_json::Value = rmp_serde::from_slice(&data_blob_ref.data.data)?;
    assert_eq!(decoded_data_ref["title"], "My First Blog Post");

    // Test 7: Get all DataBlobs linked to a DocDef
    let doc_def_payload3 = DocDef {
        content_schema: rmp_serde::to_vec(&json!({
            "type": "object",
            "properties": {
                "product_name": { "type": "string" },
                "price": { "type": "number" }
            }
        }))?,
        ui_schema: rmp_serde::to_vec(&json!({ "format": "json" }))?,
        tags: vec![TagFilter::Public("product-schema".to_string())],
    };
    let doc_def_hash3 = alice.create_doc_def(doc_def_payload3).await?.expect();

    let product1 = DataBlob::new(
        rmp_serde::to_vec(&json!({ "product_name": "Widget", "price": 19.99 }))?,
        Some(doc_def_hash3.clone()),
        vec![TagFilter::Public("products".to_string())],
    );
    alice.create_data_blob(product1).await?;

    let product2 = DataBlob::new(
        rmp_serde::to_vec(&json!({ "product_name": "Gadget", "price": 29.99 }))?,
        Some(doc_def_hash3.clone()),
        vec![TagFilter::Public("products".to_string())],
    );
    alice.create_data_blob(product2).await?;

    let product3 = DataBlob::new(
        rmp_serde::to_vec(&json!({ "product_name": "Doohickey", "price": 39.99 }))?,
        Some(doc_def_hash3.clone()),
        vec![TagFilter::Public("products".to_string())],
    );
    alice.create_data_blob(product3).await?;

    // Wait until all three products are linked.
    let linked_blobs = await_value_visible(
        "all 3 products linked to doc_def_hash3",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            let blobs = alice
                .get_data_blobs_for_doc_def(doc_def_hash3.clone())
                .await?
                .expect();
            if blobs.len() == 3 {
                Ok(blobs)
            } else {
                Err(anyhow::anyhow!(
                    "expected 3 linked blobs, saw {}",
                    blobs.len()
                ))
            }
        },
    )
    .await?;

    let product_names: Vec<String> = linked_blobs
        .iter()
        .map(|blob| {
            let data: serde_json::Value = rmp_serde::from_slice(&blob.data.data).unwrap();
            data["product_name"].as_str().unwrap().to_string()
        })
        .collect();

    assert!(product_names.contains(&"Widget".to_string()));
    assert!(product_names.contains(&"Gadget".to_string()));
    assert!(product_names.contains(&"Doohickey".to_string()));

    // Test 8: Get all DocDefs
    let doc_def3 = DocDef {
        content_schema: rmp_serde::to_vec(&json!({ "type": "string" }))?,
        ui_schema: rmp_serde::to_vec(&json!({ "format": "text" }))?,
        tags: vec![TagFilter::Public("schema-1".to_string())],
    };
    alice.create_doc_def(doc_def3).await?;

    let doc_def4 = DocDef {
        content_schema: rmp_serde::to_vec(&json!({ "type": "number" }))?,
        ui_schema: rmp_serde::to_vec(&json!({ "format": "numeric" }))?,
        tags: vec![TagFilter::Public("schema-2".to_string())],
    };
    alice.create_doc_def(doc_def4).await?;

    let all_doc_defs = alice.get_all_my_doc_defs().await?.expect();
    // Should have at least 5 DocDefs: 1 from test 5, 1 from test 6, 1 from test 7, 2 from test 8
    assert!(all_doc_defs.len() >= 5);

    // Test 9: Create a DataBlob without doc_def_hash
    let data_blob_payload_no_def = DataBlob::new(
        rmp_serde::to_vec(&json!({ "free_form": "data" }))?,
        None,
        vec![TagFilter::Public("unstructured".to_string())],
    );
    let data_blob_hash_no_def = alice
        .create_data_blob(data_blob_payload_no_def)
        .await?
        .expect();
    assert!(!data_blob_hash_no_def.to_string().is_empty());

    let data_blob_no_def = alice.get_data_blob(data_blob_hash_no_def).await?.expect();
    assert!(data_blob_no_def.data.doc_def_hash.is_none());

    Ok(())
}

/// The tag tree behind every listing, on a live conductor.
///
/// A listing calls `children_paths()`, which decodes every child link's tag and
/// propagates a decode failure, so integrity accepts a `PrefixPath` link only
/// when it is byte for byte what `TypedPath::ensure()` writes. Two things have
/// to hold once it does: the honest producer's links still commit, and a tag
/// whose prefix holds a dot lands where the reader walking down from
/// `{root}.{scope}` looks for it.
async fn tag_tree_test(test_env: &TestEnv) -> Result<()> {
    let alice = &test_env.agents[0];
    // The progenitor is the always-full-arc backbone, so it is the reader that
    // settles in both arc modes.
    let peer = test_env.progenitor();

    let dotted_tag = "u.s.a payroll";
    let mut code_template = CodeTemplate::from(RaveTemplate::load("_lane_proof_of_service")?);
    code_template.title = dotted_tag.to_string();
    code_template.tags = vec![TagFilter::Public(dotted_tag.to_string())];
    // The library template is lane scoped, which only a lane editor may set.
    // Alice is an ordinary agent filing an ordinary tag.
    code_template.permissions = PermissionSpace::Default;
    alice.create_code_template(code_template).await?.expect();

    test_env.await_consistency().await?;

    for (label, reader) in [("alice", alice), ("progenitor", peer)] {
        let public = reader
            .get_code_templates_by_folder(ZomeFnInput {
                input: FolderType::Public,
                local: false,
            })
            .await?
            .expect();
        let titles: Vec<&str> = public
            .iter()
            .flatten()
            .map(|template| template.title.as_str())
            .collect();
        assert!(
            titles.contains(&dotted_tag),
            "{label} should list the template tagged {dotted_tag:?}, saw {titles:?}"
        );
    }

    // Walked for the walk's own sake: `children_paths()` builds and validates the
    // first two levels of a scope's tree before it reads anything under them.
    for folder in [FolderType::System, FolderType::Lane] {
        alice
            .get_code_templates_by_folder(ZomeFnInput {
                input: folder,
                local: false,
            })
            .await?
            .expect();
    }

    Ok(())
}

/// Minimal reproduction proving the zero-arc fetch issue: one agent
/// publishes a single data blob and every other agent must fetch it by
/// hash. In `ArcMode::Full` this passes; in `ArcMode::Zero` the published
/// entry never becomes reachable, so the zero-arc case fails. We keep it
/// on `develop` to track the issue — revisit once Holochain's zero-arc
/// gossip / network-fetch works again. (Zero-arc sweettests are not run
/// in CI, so this does not gate the suite.)
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn data_blob_shared_across_agents(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    data_blob_shared_across_agents_test(&test_env).await?;

    test_env.shutdown().await?;

    Ok(())
}

/// Alice (agents[0]) publishes a single data blob; every other fixture
/// agent (progenitor, fee_collector, agents[1..]) must fetch it by hash
/// and decode the same payload. There is no cross-agent "get all" in the
/// data_blob extern surface today (`get_all_my_data_blobs` is
/// author-scoped via `QueryFilter`), so the by-hash get is the right
/// shape for verifying that a peer-published entry is reachable across
/// the topology — including zero-arc clients that depend on gossip /
/// network fetch.
async fn data_blob_shared_across_agents_test(test_env: &TestEnv) -> Result<()> {
    let alice = &test_env.agents[0];

    let message = json!({ "shared_message": "Hello from Alice!" });
    let payload = DataBlob::new(rmp_serde::to_vec(&message)?, None, vec![]);
    let blob_hash = alice.create_data_blob(payload).await?.expect();

    let mut readers: Vec<(String, &UnytAgent)> = vec![
        ("progenitor".to_string(), test_env.progenitor()),
        ("fee_collector".to_string(), test_env.fee_collector()),
    ];
    // progenitor + fee_collector above are the always-full-arc backbone;
    // agents[1..] share alice's `arc_mode` (zero-arc in the failing case).
    for (i, agent) in test_env.agents.iter().enumerate().skip(1) {
        readers.push((format!("agents[{i}]"), agent));
    }

    // No `await_consistency()` was called between alice's publish and these
    // reads, so zero-arc readers may need a couple of gossip / network-fetch
    // cycles before the entry resolves. Retry up to 3 times with a 5s gap.
    const MAX_ATTEMPTS: usize = 3;
    const RETRY_DELAY: Duration = Duration::from_secs(5);

    for (label, reader) in readers {
        let blob = {
            let mut attempt = 1;
            loop {
                match reader.get_data_blob(blob_hash.clone()).await {
                    Ok(zcr) => break zcr.expect(),
                    Err(e) if attempt < MAX_ATTEMPTS => {
                        eprintln!(
                            "{label} get_data_blob attempt {attempt}/{MAX_ATTEMPTS} failed: {e}; retrying in {RETRY_DELAY:?}"
                        );
                        tokio::time::sleep(RETRY_DELAY).await;
                        attempt += 1;
                    }
                    Err(e) => {
                        return Err(e.context(format!(
                            "{label} could not fetch alice's data blob after {MAX_ATTEMPTS} attempts"
                        )));
                    }
                }
            }
        };
        println!("Blob for {label}: {blob:?}");
        assert_eq!(
            blob.id,
            blob_hash.clone().into(),
            "{label} should see the same blob id as alice published"
        );
        assert_eq!(
            blob.author,
            alice.pubkey.clone().into(),
            "{label} should see alice as the author"
        );
        let decoded: serde_json::Value = rmp_serde::from_slice(&blob.data.data)?;
        assert_eq!(
            decoded["shared_message"], "Hello from Alice!",
            "{label} should decode alice's payload"
        );
    }

    Ok(())
}
