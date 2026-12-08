//! Single test that runs all raves phases in one TestEnv with 6 agents.

use holochain::prelude::ActionHash;
use std::collections::HashMap;
use sweettest::prelude::*;

use super::holo_hosting_pos::run_holo_hosting_pos;
use super::rave_aggregate_requests::run_rave_aggregate_requests;
use super::rave_multi_unyt::run_rave_multi_unyt;
use super::rave_updater::run_rave_updater;
use super::rave_verify_signature::run_rave_verify_signature;
use super::rave_with_query::run_rave_with_query;

/// Credit limit for base unit (0) and lane units (1, 2) so phase 2's multi-unit transact with lane can run.
fn consolidated_credit_limit() -> HashMap<String, String> {
    let mut m = HashMap::new();
    m.insert("0".to_string(), "100000".to_string());
    m.insert("1".to_string(), "100000".to_string());
    m.insert("2".to_string(), "100000".to_string());
    m.insert("3".to_string(), "100000".to_string());
    // Indices 4–6 back the holo_hosting_pos phase's gets + WindTunnel placeholder
    // dimensions; the Log Harvester runs negative on them when allocating.
    m.insert("4".to_string(), "100000".to_string());
    m.insert("5".to_string(), "100000".to_string());
    m.insert("6".to_string(), "100000".to_string());
    m
}

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn raves_all_phases(#[case] arc_mode: ArcMode) -> Result<()> {
    // `rave_updater` republishes the definition and then pins a permission space
    // to it, which authorises nobody until it is the one in force, so this
    // network runs on a short window.
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);
    test_env
        .setup_test_env(6, arc_mode, Some(consolidated_credit_limit()), None)
        .await?;

    let lane_definition_id: ActionHash = setup_test_lane(&test_env).await?;

    run_rave_verify_signature(&mut test_env).await?;
    run_rave_multi_unyt(&mut test_env, lane_definition_id.clone()).await?;
    run_rave_aggregate_requests(&mut test_env).await?;
    run_rave_updater(&mut test_env).await?;
    run_rave_with_query(&mut test_env).await?;
    run_holo_hosting_pos(&mut test_env, lane_definition_id).await?;

    test_env.shutdown().await?;

    Ok(())
}
