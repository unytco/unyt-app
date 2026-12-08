//! RatedUnit unit scenario: developer=0, rater=1, provider1=2, provider2=3. Uses dynamic unit indices.

use sweettest::prelude::*;

use super::{assert_ledger_after_delta, unit_index_for_symbol};
use crate::unit_types::utils::create_lane_with_rated_unit;

pub async fn run_rated_unit(test_env: &mut TestEnv) -> Result<()> {
    keep_network_alive(test_env.progenitor()).await?;
    let developer = &test_env.agents[0];
    let rater = &test_env.agents[1];
    let provider1 = &test_env.agents[2];
    let provider2 = &test_env.agents[3];
    let progenitor = test_env.progenitor();

    let baseline_provider1 = provider1.get_ledger().await?.result;
    let baseline_provider2 = provider2.get_ledger().await?.result;
    let baseline_rater = rater.get_ledger().await?.result;

    let smart_agreement = setup_test_smart_agreement(developer).await?;

    let lane_star = create_lane_with_rated_unit(
        progenitor,
        rater,
        smart_agreement.clone(),
        "STAR",
        "Star Rating",
        "5-star rating system",
        StateSummaryFunction::Balance,
        "_rated_unit_lane",
        "RAT",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_star = unit_index_for_symbol(&units, "STAR").expect("STAR unit");

    transact(
        smart_agreement.clone(),
        rater,
        developer,
        provider1,
        UnitMap::from(vec![(idx_star, "4")]),
        vec![lane_star.clone()],
    )
    .await?;

    let delta_provider1 = Ledger::new(vec![(idx_star, "4")], vec![], vec![], vec![]);
    assert_ledger_after_delta(provider1, &baseline_provider1, &delta_provider1).await?;

    let rater_ledger = rater.get_ledger().await?.result;
    assert_ledger_after_delta(
        rater,
        &baseline_rater,
        &Ledger::new(vec![], vec![], vec![], vec![]),
    )
    .await?;
    assert!(
        rater_ledger.balance.get(&idx_star.to_string()).is_none(),
        "Rater should not have rated_unit unit balance"
    );

    let lane_score = create_lane_with_rated_unit(
        progenitor,
        rater,
        smart_agreement.clone(),
        "SCORE",
        "Score",
        "Integer scores only",
        StateSummaryFunction::Balance,
        "_score_lane",
        "SCR",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_score = unit_index_for_symbol(&units, "SCORE").expect("SCORE unit");

    let mut should_fail = false;
    if let Err(e) = transact(
        smart_agreement.clone(),
        rater,
        developer,
        provider1,
        UnitMap::from(vec![(idx_score, "3.5")]),
        vec![lane_score.clone()],
    )
    .await
    {
        should_fail = true;
        assert!(
            e.to_string().contains("whole number") || e.to_string().contains("precision"),
            "Error should mention whole number or precision"
        );
    }
    assert!(
        should_fail,
        "Should reject decimal values for RatedUnit units"
    );

    let lane_point = create_lane_with_rated_unit(
        progenitor,
        rater,
        smart_agreement.clone(),
        "POINT",
        "Points",
        "Reputation points",
        StateSummaryFunction::Balance,
        "_point_lane",
        "PT",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_point = unit_index_for_symbol(&units, "POINT").expect("POINT unit");

    transact(
        smart_agreement.clone(),
        rater,
        developer,
        provider2,
        UnitMap::from(vec![(idx_point, "5")]),
        vec![lane_point.clone()],
    )
    .await?;
    transact(
        smart_agreement.clone(),
        rater,
        developer,
        provider2,
        UnitMap::from(vec![(idx_point, "3")]),
        vec![lane_point.clone()],
    )
    .await?;
    transact(
        smart_agreement.clone(),
        rater,
        developer,
        provider2,
        UnitMap::from(vec![(idx_point, "4")]),
        vec![lane_point.clone()],
    )
    .await?;

    let delta_provider2 = Ledger::new(vec![(idx_point, "12")], vec![], vec![], vec![]);
    assert_ledger_after_delta(provider2, &baseline_provider2, &delta_provider2).await?;

    Ok(())
}
