use sweettest::prelude::*;

// Focused regression for zero-arc cache pre-warm: a zero-arc agent must see the
// latest base unit definition from the DHT after a delay. Pinned to zero-arc
// only via a single `#[case]` — no full-arc variant is generated.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn sync_unit_def(#[case] arc_mode: ArcMode) -> Result<()> {
    // Setup test environment with 1 agent, configured as zero arc
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(1, arc_mode, None, None).await?;

    let progenitor = test_env.progenitor();
    let fee_collector = test_env.fee_collector();
    let test_agent = &test_env.agents[0];

    // Because of the init process, there should already be a base global unit
    // Verify initial state for progenitor
    let global_units_details = progenitor.get_global_units_details().await?.result;
    println!("Global units details for progenitor: {global_units_details:?}");
    assert_eq!(global_units_details.len(), 1, "Should have 1 global unit");
    assert_eq!(global_units_details[0].index, 0, "Index should be 0");
    assert_eq!(
        global_units_details[0].unit_symbol.as_str(),
        "ZF",
        "Symbol should be ZF"
    );
    assert_eq!(
        global_units_details[0].unit_name.as_str(),
        "Fuel",
        "Name should be Fuel"
    );
    assert_eq!(
        global_units_details[0].unit_description.as_str(),
        "Base Unit",
        "Description should be Base Unit"
    );

    // Verify initial state for fee_collector
    let global_units_details = fee_collector.get_global_units_details().await?.result;
    println!("Global units details for fee collector: {global_units_details:?}");
    assert_eq!(global_units_details.len(), 1, "Should have 1 global unit");
    assert_eq!(global_units_details[0].index, 0, "Index should be 0");
    assert_eq!(
        global_units_details[0].unit_symbol.as_str(),
        "ZF",
        "Symbol should be ZF"
    );
    assert_eq!(
        global_units_details[0].unit_name.as_str(),
        "Fuel",
        "Name should be Fuel"
    );
    assert_eq!(
        global_units_details[0].unit_description.as_str(),
        "Base Unit",
        "Description should be Base Unit"
    );

    // Verify initial state for test_agent (after pause) - zero arc should get latest from DHT
    let global_units_details = test_agent.get_global_units_details().await?.result;
    println!("Global units details for test_agent (zero arc): {global_units_details:?}");
    assert_eq!(global_units_details.len(), 1, "Should have 1 global unit");
    assert_eq!(global_units_details[0].index, 0, "Index should be 0");
    assert_eq!(
        global_units_details[0].unit_symbol.as_str(),
        "ZF",
        "Symbol should be ZF"
    );
    assert_eq!(
        global_units_details[0].unit_name.as_str(),
        "Fuel",
        "Name should be Fuel"
    );
    assert_eq!(
        global_units_details[0].unit_description.as_str(),
        "Base Unit",
        "Description should be Base Unit"
    );

    // Update global unit definition via progenitor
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

    // Verify updated state for progenitor
    let global_units_details = progenitor.get_global_units_details().await?.result;
    // println!("Global units details for progenitor: {global_units_details:?}");
    assert_eq!(global_units_details.len(), 1, "Should have 1 global unit");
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

    // Verify updated state for test_agent (zero arc should get latest from DHT)
    let global_units_details = test_agent.get_global_units_details().await?.result;
    assert_eq!(global_units_details.len(), 1, "Should have 1 global unit");
    assert_eq!(global_units_details[0].index, 0, "Index should be 0");
    assert_eq!(
        global_units_details[0].unit_symbol.as_str(),
        "UNYT2",
        "Zero arc agent should see updated symbol UNYT2"
    );
    assert_eq!(
        global_units_details[0].unit_name.as_str(),
        "UNYT2",
        "Zero arc agent should see updated name UNYT2"
    );
    assert_eq!(
        global_units_details[0].unit_description.as_str(),
        "UNYT2",
        "Zero arc agent should see updated description UNYT2"
    );

    // Verify updated state for fee_collector
    let global_units_details = fee_collector.get_global_units_details().await?.result;
    assert_eq!(global_units_details.len(), 1, "Should have 1 global unit");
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

    println!("✅ Zero arc unit definition test passed - zero arc agent sees the latest base unit from DHT");

    // Cleanup
    test_env.shutdown().await?;

    Ok(())
}
