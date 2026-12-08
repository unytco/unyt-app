//! MonetaryUnit unit scenario: agents 0=alice, 1=bob, 2=charlie. Baseline + delta assertions.

use sweettest::prelude::*;

use super::assert_ledger_after_delta;

pub async fn run_monetary_unit(test_env: &mut TestEnv) -> Result<()> {
    keep_network_alive(test_env.progenitor()).await?;
    let alice = &test_env.agents[0];
    let bob = &test_env.agents[1];
    let charlie = &test_env.agents[2];
    let progenitor = test_env.progenitor();

    let baseline_alice = alice.get_ledger().await?.result;
    let baseline_bob = bob.get_ledger().await?.result;
    let baseline_charlie = charlie.get_ledger().await?.result;

    // Base unit is MonetaryUnit by default (when first scenario)
    let global_units_details = progenitor.get_global_units_details().await?.result;
    assert!(
        !global_units_details.is_empty(),
        "Should have at least base unit"
    );
    assert_eq!(
        global_units_details[0].unit_symbol, "ZF",
        "Base unit should be ZF"
    );
    assert!(
        matches!(global_units_details[0].unit_type, UnytType::MonetaryUnit(_)),
        "Base unit should be MonetaryUnit"
    );

    // Test 1: Basic direct spend
    let spend1 = alice
        .create_commitment(CommitmentInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-100")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();
    bob.create_accept(&spend1).await?.expect();

    assert_ledger_after_delta(
        bob,
        &baseline_bob,
        &Ledger::new(vec![(0, "100")], vec![], vec![], vec![]),
    )
    .await?;
    assert_ledger_after_delta(
        alice,
        &baseline_alice,
        &Ledger::new(vec![(0, "-101")], vec![], vec![(0, "1")], vec![]),
    )
    .await?;

    // Re-baseline for subsequent deltas
    let _baseline_bob_after_1 = bob.get_ledger().await?.result;

    // Test 2: Credit limit enforcement (no ledger change)
    let mut should_fail = false;
    if let Err(e) = charlie
        .create_commitment(CommitmentInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-100000")]),
            note: None,
            lane_definitions: vec![],
        })
        .await
    {
        should_fail = true;
        assert!(
            e.to_string().contains("credit limit") || e.to_string().contains("balance"),
            "Error should mention credit limit or balance"
        );
    }
    assert!(should_fail, "Should not allow spending beyond credit limit");

    // Test 3: Precision handling
    progenitor
        .update_unit_def(UnitDefinitionExt {
            index: 0,
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                precision: Precision::DEFAULT,
                is_external: false,
            }),
            unit_symbol: "ZF".to_string(),
            unit_name: "Fuel".to_string(),
            unit_description: "Base Unit with 6 decimal precision".to_string(),
            unit_color: "#02b4b3".to_string(),
        })
        .await?
        .expect();

    let spend2 = bob
        .create_commitment(CommitmentInput {
            counterparty: charlie.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-25.123456")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();
    charlie.create_accept(&spend2).await?.expect();

    assert_ledger_after_delta(
        charlie,
        &baseline_charlie,
        &Ledger::new(vec![(0, "25.123456")], vec![], vec![], vec![]),
    )
    .await?;

    let baseline_bob_after_3 = bob.get_ledger().await?.result;
    let baseline_charlie_after_3 = charlie.get_ledger().await?.result;

    // Test 4: Multiple transactions accumulate
    let spend3 = bob
        .create_commitment(CommitmentInput {
            counterparty: charlie.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();
    charlie.create_accept(&spend3).await?.expect();

    let spend4 = bob
        .create_commitment(CommitmentInput {
            counterparty: charlie.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-20")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .expect();
    charlie.create_accept(&spend4).await?.expect();

    // Bob: started Test 4 at 74.625309, fees 0.251235; after -10-0.1 and -20-0.2 => 44.325309, fees 0.551235
    assert_ledger_after_delta(
        bob,
        &baseline_bob_after_3,
        &Ledger::new(vec![(0, "-30.3")], vec![], vec![(0, "0.3")], vec![]),
    )
    .await?;
    // Charlie: +10 + 20 from Test 4
    assert_ledger_after_delta(
        charlie,
        &baseline_charlie_after_3,
        &Ledger::new(vec![(0, "30")], vec![], vec![], vec![]),
    )
    .await?;

    Ok(())
}
