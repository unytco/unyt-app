/// Sweettest for `get_project_bundle` (N1).
use anyhow::Result;
use rave_engine::types::ext_types::GetProjectBundleOptions;
use serde_json::json;
use sweettest::prelude::*;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn project_bundle_lists_lane_agreements(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    // Bootstrap a Lane with a definition + its referenced agreements
    // (credit_limit_adjustment, bridging_agreement, proof_of_service).
    // `setup_test_env` alone only publishes the global definition; it
    // does not create any Lane, so `get_all_lane` would return zero
    // entries with `definition.is_some()` and the bundle's
    // `agreements` list would be empty. Matches the pattern used by
    // `negotiated_flows.rs` and `all_phases.rs`.
    let _lane_definition_id: ActionHash = setup_test_lane(&test_env).await?;

    let alice = &test_env.agents[0];
    let carol = &test_env.agents[2];
    test_env.await_consistency().await?;

    let lanes: Vec<LaneExt> = alice
        .zome_calls()
        .call_transactor_zome("get_all_lane", json!(null))
        .await?;
    let lane = lanes
        .into_iter()
        .find(|l| l.definition.is_some())
        .expect("expected the lane created by setup_test_lane to be visible with a definition");

    let lane_id: ActionHash = lane.basic_properties.id.clone().into();

    let bundle: ProjectBundle = carol
        .zome_calls()
        .call_transactor_zome(
            "get_project_bundle",
            GetProjectBundleOptions {
                lane_id: lane_id.clone(),
                get_strategy: Some(GetStrategy::Network),
            },
        )
        .await?;

    assert_eq!(
        ActionHash::from(bundle.lane.origin_id.clone()),
        lane_id,
        "bundle lane should match requested lane_id"
    );
    assert!(
        !bundle.agreements.is_empty(),
        "lane should reference at least one agreement"
    );

    Ok(())
}
