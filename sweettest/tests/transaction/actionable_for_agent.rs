/// Sweettest for `get_actionable_transactions_for_agent`.
///
/// Setup:
/// 1. A third-party observer can see another agent's actionable
///    proposals / commitments / accepts / rejects.
/// 2. The caller-scoped `get_actionable_transactions` still returns
///    the caller's own actionable list -- data is unchanged.
///
/// Both halves run against the same strut so we can also compare
/// the two responses for the same target agent and assert they
/// have a deep match...
use anyhow::Result;
use rave_engine::types::ext_types::GetActionableForAgentInput;
use serde_json::json;
use sweettest::prelude::*;

/// Alice to Bob proposal; Carol observes Bob's actionable list.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn cross_agent_actionable_proposal(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    // 3 agents: alice (author), bob (counterparty), carol (observer).
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    let alice = &test_env.agents[0];
    let bob = &test_env.agents[1];
    let carol = &test_env.agents[2];

    // Alice creates a proposal targeting Bob. This commits a Proposal
    // entry on Alice's chain and creates a `ProposalNotification` link
    // anchored at Bob's pubkey.
    let _proposal_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    // Wait for the notification link to gossip to Carol.
    test_env.await_consistency().await?;

    // Caller-scoped check (Bob) for the baseline.
    let bob_self: Actionable = bob
        .zome_calls()
        .call_transactor_zome(
            "get_actionable_transactions",
            json!({ "input": [], "local": false }),
        )
        .await?;
    assert_eq!(
        bob_self.proposal_actionable.len(),
        1,
        "Bob's own caller-scoped view should see 1 actionable proposal (the one Alice sent him)",
    );

    // Carol checks on Bob's actionable list.
    let carol_view: Actionable = carol
        .zome_calls()
        .call_transactor_zome(
            "get_actionable_transactions_for_agent",
            json!({
                "input": GetActionableForAgentInput {
                    agent: bob.pubkey.clone(),
                    links: vec![],
                },
                "local": false,
            }),
        )
        .await?;
    assert_eq!(
        carol_view.proposal_actionable.len(),
        1,
        "Carol's view-scope view of Bob should see the same 1 actionable proposal",
    );

    // The two views should match item-for-item.
    let bob_self_hashes: Vec<_> = bob_self
        .proposal_actionable
        .iter()
        .map(|t| t.id.clone())
        .collect();
    let carol_view_hashes: Vec<_> = carol_view
        .proposal_actionable
        .iter()
        .map(|t| t.id.clone())
        .collect();
    assert_eq!(
        bob_self_hashes, carol_view_hashes,
        "view-scope and caller-scope should return identical hashes for the same target agent",
    );

    // The other three buckets should be empty.
    assert!(carol_view.commitment_actionable.is_empty());
    assert!(carol_view.accept_actionable.is_empty());
    assert!(carol_view.reject_actionable.is_empty());

    test_env.shutdown().await?;
    Ok(())
}

/// View with an unknown pubkey returns an empty `Actionable`
/// rather than panicking.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn cross_agent_actionable_unknown_pubkey(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(1, arc_mode, None, None).await?;
    let alice = &test_env.agents[0];

    // Construct a fake agent pubkey so the test hits
    // the "unknown agent" path/doesn't crash.
    let mut buf = vec![0x84u8, 0x20, 0x24];
    buf.extend(std::iter::repeat_n(0xFFu8, 36));
    let bogus_agent = AgentPubKey::try_from_raw_39(buf)
        .expect("39-byte AgentPubKey with valid prefix must parse");

    let result: Actionable = alice
        .zome_calls()
        .call_transactor_zome(
            "get_actionable_transactions_for_agent",
            json!({
                "input": GetActionableForAgentInput {
                    agent: bogus_agent,
                    links: vec![],
                },
                "local": true,
            }),
        )
        .await?;

    assert!(result.proposal_actionable.is_empty());
    assert!(result.commitment_actionable.is_empty());
    assert!(result.accept_actionable.is_empty());
    assert!(result.reject_actionable.is_empty());

    test_env.shutdown().await?;
    Ok(())
}
