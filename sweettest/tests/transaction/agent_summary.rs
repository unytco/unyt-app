/// Sweettest for `get_agent_summary` (N3).
use anyhow::Result;
use rave_engine::types::ext_types::GetAgentSummaryInput;
use serde_json::json;
use sweettest::prelude::*;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn agent_summary_matches_alliance_slice(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    let alice = &test_env.agents[0];
    let carol = &test_env.agents[2];

    test_env.await_consistency().await?;

    let snapshot: AllianceSnapshot = carol
        .zome_calls()
        .call_transactor_zome("get_alliance_snapshot", json!(null))
        .await?;

    let summary: AgentSummary = carol
        .zome_calls()
        .call_transactor_zome(
            "get_agent_summary",
            GetAgentSummaryInput {
                agent: alice.pubkey.clone(),
                get_strategy: Some(GetStrategy::Network),
            },
        )
        .await?;

    let alice_key: AgentPubKeyB64 = alice.pubkey.clone().into();
    let slice = snapshot
        .agents
        .get(&alice_key)
        .expect("alice should appear in alliance snapshot");

    assert_eq!(summary.action_seq, slice.action_seq);
    assert_eq!(summary.is_warranted, slice.is_warranted);
    assert_eq!(summary.is_chain_closed, slice.is_chain_closed);
    assert_eq!(summary.balance, slice.balance);

    Ok(())
}
