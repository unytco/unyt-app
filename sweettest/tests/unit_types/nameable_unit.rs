//! NameableUnit unit scenario: developer=0, assigner=1, agent1=2, agent2=3, payer=4. Uses dynamic unit indices.

use std::collections::BTreeMap;
use std::str::FromStr;

use sweettest::prelude::*;
use zfuel::fuel::ZFuel;

fn dict_entry(name: &str) -> DictionaryData {
    DictionaryData {
        name: name.to_string(),
        badge: None,
    }
}

use super::{assert_ledger_after_delta, unit_index_for_symbol};
use crate::unit_types::utils::create_lane_with_nameable_unit;

pub async fn run_nameable_unit(test_env: &mut TestEnv) -> Result<()> {
    keep_network_alive(test_env.progenitor()).await?;
    let developer = &test_env.agents[0];
    let assigner = &test_env.agents[1];
    let agent1 = &test_env.agents[2];
    let agent2 = &test_env.agents[3];
    let payer = &test_env.agents[4];
    let progenitor = test_env.progenitor();

    let baseline_agent1 = agent1.get_ledger().await?.result;
    let baseline_payer = payer.get_ledger().await?.result;

    let smart_agreement = setup_test_smart_agreement(developer).await?;

    let mut region_dict = BTreeMap::new();
    region_dict.insert(ZFuel::from_str("0")?, dict_entry("Western Region"));
    region_dict.insert(ZFuel::from_str("1")?, dict_entry("Central Region"));
    region_dict.insert(ZFuel::from_str("2")?, dict_entry("Eastern Region"));

    let lane_region = create_lane_with_nameable_unit(
        progenitor,
        assigner,
        smart_agreement.clone(),
        "REGION",
        "Sales Region",
        "Geographic sales regions",
        NameableUnitProperties {
            dictionary: region_dict,
            expiration_duration: None,
            carry_forward: false,
        },
        "_nameable_unit_lane",
        "REL",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_region = unit_index_for_symbol(&units, "REGION").expect("REGION unit");
    transact(
        smart_agreement.clone(),
        assigner,
        developer,
        agent1,
        UnitMap::from(vec![(idx_region, "1")]),
        vec![lane_region.clone()],
    )
    .await?;
    let mut dept_dict = BTreeMap::new();
    dept_dict.insert(ZFuel::from_str("0")?, dict_entry("Engineering"));
    dept_dict.insert(ZFuel::from_str("1")?, dict_entry("Sales"));
    dept_dict.insert(ZFuel::from_str("2")?, dict_entry("Marketing"));
    dept_dict.insert(ZFuel::from_str("3")?, dict_entry("HR"));
    dept_dict.insert(ZFuel::from_str("4")?, dict_entry("Finance"));

    let lane_dept = create_lane_with_nameable_unit(
        progenitor,
        assigner,
        smart_agreement.clone(),
        "DEPT",
        "Department",
        "Company departments",
        NameableUnitProperties {
            dictionary: dept_dict,
            carry_forward: false,
            expiration_duration: None,
        },
        "_dept_lane",
        "DPT",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_dept = unit_index_for_symbol(&units, "DEPT").expect("DEPT unit");
    transact(
        smart_agreement.clone(),
        assigner,
        developer,
        agent2,
        UnitMap::from(vec![(idx_dept, "0")]),
        vec![lane_dept.clone()],
    )
    .await?;
    let mut status_dict = BTreeMap::new();
    status_dict.insert(ZFuel::from_str("0")?, dict_entry("Pending"));
    status_dict.insert(ZFuel::from_str("1")?, dict_entry("Active"));
    status_dict.insert(ZFuel::from_str("2")?, dict_entry("Suspended"));
    status_dict.insert(ZFuel::from_str("3")?, dict_entry("Closed"));

    let lane_status = create_lane_with_nameable_unit(
        progenitor,
        assigner,
        smart_agreement.clone(),
        "STATUS",
        "User Status",
        "Account status codes",
        NameableUnitProperties {
            dictionary: status_dict,
            carry_forward: false,
            expiration_duration: None,
        },
        "_status_lane",
        "STS",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_status = unit_index_for_symbol(&units, "STATUS").expect("STATUS unit");

    transact(
        smart_agreement.clone(),
        assigner,
        developer,
        agent1,
        UnitMap::from(vec![(idx_status, "1")]),
        vec![lane_status.clone()],
    )
    .await?;

    let mut level_dict = BTreeMap::new();
    level_dict.insert(ZFuel::from_str("0")?, dict_entry("Beginner"));
    level_dict.insert(ZFuel::from_str("1")?, dict_entry("Intermediate"));
    level_dict.insert(ZFuel::from_str("2")?, dict_entry("Advanced"));

    let lane_level = create_lane_with_nameable_unit(
        progenitor,
        assigner,
        smart_agreement.clone(),
        "LEVEL",
        "User Level",
        "User experience levels",
        NameableUnitProperties {
            dictionary: level_dict,
            carry_forward: false,
            expiration_duration: None,
        },
        "_level_lane",
        "LVL",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_level = unit_index_for_symbol(&units, "LEVEL").expect("LEVEL unit");

    let mut should_fail = false;
    if let Err(e) = transact(
        smart_agreement.clone(),
        assigner,
        developer,
        agent1,
        UnitMap::from(vec![(idx_level, "5")]),
        vec![lane_level.clone()],
    )
    .await
    {
        should_fail = true;
        assert!(
            e.to_string().contains("dictionary") || e.to_string().contains("not defined"),
            "Error should mention dictionary or not defined"
        );
    }
    assert!(should_fail, "Should reject values not in dictionary");

    let mut badge_dict = BTreeMap::new();
    badge_dict.insert(ZFuel::from_str("0")?, dict_entry("First Transaction"));
    badge_dict.insert(ZFuel::from_str("1")?, dict_entry("100 Transactions"));
    badge_dict.insert(ZFuel::from_str("2")?, dict_entry("1000 Transactions"));
    badge_dict.insert(ZFuel::from_str("3")?, dict_entry("Power User"));

    let lane_badge = create_lane_with_nameable_unit(
        progenitor,
        assigner,
        smart_agreement.clone(),
        "BADGE",
        "Achievement Badge",
        "Achievement badges",
        NameableUnitProperties {
            dictionary: badge_dict,
            carry_forward: false,
            expiration_duration: None,
        },
        "_badge_lane",
        "BDG",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_badge = unit_index_for_symbol(&units, "BADGE").expect("BADGE unit");
    transact(
        smart_agreement.clone(),
        assigner,
        developer,
        agent2,
        UnitMap::from(vec![(idx_badge, "0")]),
        vec![lane_badge.clone()],
    )
    .await?;
    transact(
        smart_agreement.clone(),
        assigner,
        developer,
        agent2,
        UnitMap::from(vec![(idx_badge, "3")]),
        vec![lane_badge.clone()],
    )
    .await?;

    let smart_agreement_payer = setup_test_smart_agreement(developer).await?;

    let mut priority_dict = BTreeMap::new();
    priority_dict.insert(ZFuel::from_str("0")?, dict_entry("Standard"));
    priority_dict.insert(ZFuel::from_str("1")?, dict_entry("Express"));
    priority_dict.insert(ZFuel::from_str("2")?, dict_entry("Rush"));

    let lane_priority = create_lane_with_nameable_unit(
        progenitor,
        payer,
        smart_agreement_payer.clone(),
        "PRIORITY",
        "Priority Level",
        "Payment priority levels",
        NameableUnitProperties {
            dictionary: priority_dict,
            carry_forward: false,
            expiration_duration: None,
        },
        "_priority_lane",
        "PRI",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_priority = unit_index_for_symbol(&units, "PRIORITY").expect("PRIORITY unit");

    transact(
        smart_agreement_payer.clone(),
        payer,
        developer,
        agent1,
        UnitMap::from(vec![(0, "50"), (idx_priority, "2")]),
        vec![lane_priority.clone()],
    )
    .await?;

    let delta_agent1 = Ledger::new(vec![(0, "50")], vec![], vec![], vec![]);
    assert_ledger_after_delta(agent1, &baseline_agent1, &delta_agent1).await?;

    let delta_payer = Ledger::new(vec![(0, "-50.5")], vec![], vec![(0, "0.5")], vec![]);
    assert_ledger_after_delta(payer, &baseline_payer, &delta_payer).await?;

    transact(
        smart_agreement.clone(),
        assigner,
        developer,
        agent1,
        UnitMap::from(vec![(idx_region, "2")]),
        vec![lane_region.clone()],
    )
    .await?;

    assert_ledger_after_delta(agent1, &baseline_agent1, &delta_agent1).await?;

    Ok(())
}
