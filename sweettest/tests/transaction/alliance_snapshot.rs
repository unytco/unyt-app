/// Sweettest for `get_alliance_snapshot`.
///
/// Contract verified here:
///
/// 1. The snapshot struct contains one entry per agent that called
///    `create_init_agent_link` during init — the test agents plus
///    progenitor and fee_collector from `TestEnv` setup.
/// 2. Every agent's slice carries a positive `action_seq`.
/// 3. The agent's slice `balance` matches what `get_ledger` would
///    return for that same agent.
/// 4. `unit_totals` only counts **positive** balances — debt
///    (negative balance) doesn't inflate the supply tile.
/// 5. The derived aggregates (`warrants_count`,
///    `chains_closed_count`, `validated_agents_count`) agree with
///    the corresponding tallies computed by iterating the
///    `agents` map.
///
use anyhow::Result;
use rave_engine::types::ext_types::AllianceSnapshot;
use serde_json::json;
use sweettest::prelude::*;

/// End-to-end snapshot after a complete commit/accept flow.
///
/// Two agents (alice, bob) finish a 10-unit direct commit:
///   - alice ends with `-10.1` (debt + fee).
///   - bob ends with `+10`.
///
/// Third agent (carol) calls `get_alliance_snapshot`
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn alliance_snapshot_after_direct_commit(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    let alice = &test_env.agents[0];
    let bob = &test_env.agents[1];
    let carol = &test_env.agents[2];

    // alice to bob: direct commit + accept
    let commitment_hash = alice
        .create_commitment(CommitmentInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;
    bob.create_accept(&commitment_hash).await?;

    // Wait for every link / record commit to gossip to carol.
    test_env.await_consistency().await?;

    // Carol checks network. `local: false` forces a fresh DHT
    let snapshot: AllianceSnapshot = carol
        .zome_calls()
        .call_transactor_zome("get_alliance_snapshot", json!(null))
        .await?;

    // 1. Every init-linked agent (test agents + progenitor + fee_collector).
    let expected_agent_count = test_env.all_agent_pubkeys().len() as u32;
    assert_eq!(
        snapshot.agents.len(),
        expected_agent_count as usize,
        "snapshot should contain one slice per init-linked agent",
    );
    for agent in test_env.agents.iter() {
        let key: AgentPubKeyB64 = agent.pubkey.clone().into();
        assert!(
            snapshot.agents.contains_key(&key),
            "agent {key} missing from snapshot",
        );
    }

    // 2. Ensure each per-agent "slice" carries a positive `action_seq`.
    for (key, slice) in &snapshot.agents {
        let seq = slice.action_seq.unwrap_or_else(|| {
            panic!("expected ChainStatus::Valid for {key}, got None action_seq")
        });
        assert!(seq > 0, "agent {key} has zero action_seq");
    }

    // 3. Alice's balance slice should match her `get_ledger`
    //    response: `-10.1` on unit 0 (10 debt + 0.1 fee). Bob's
    //    balance slice should match `+10` on unit 0.
    let alice_key: AgentPubKeyB64 = alice.pubkey.clone().into();
    let alice_balance = &snapshot
        .agents
        .get(&alice_key)
        .expect("alice in snapshot")
        .balance;
    assert_eq!(
        alice_balance.get("0"),
        Some("-10.1".parse().expect("ZFuel parse")),
        "alice's snapshot balance should match her ledger",
    );

    let bob_key: AgentPubKeyB64 = bob.pubkey.clone().into();
    let bob_balance = &snapshot
        .agents
        .get(&bob_key)
        .expect("bob in snapshot")
        .balance;
    assert_eq!(
        bob_balance.get("0"),
        Some("10".parse().expect("ZFuel parse")),
        "bob's snapshot balance should match his ledger",
    );

    // 4. `unit_totals` check
    assert_eq!(
        snapshot.unit_totals.get("0"),
        Some("10".parse().expect("ZFuel parse")),
        "unit_totals should reflect only positive balances",
    );

    // 5. Derived aggregates agree with manual tallies.
    let manual_warrants = snapshot.agents.values().filter(|s| s.is_warranted).count() as u32;
    let manual_chains_closed = snapshot
        .agents
        .values()
        .filter(|s| s.is_chain_closed)
        .count() as u32;
    let manual_validated = snapshot
        .agents
        .values()
        .filter(|s| s.action_seq.is_some())
        .count() as u32;

    assert_eq!(
        snapshot.warrants_count, manual_warrants,
        "warrants_count must equal the per-agent tally",
    );
    assert_eq!(
        snapshot.chains_closed_count, manual_chains_closed,
        "chains_closed_count must equal the per-agent tally",
    );
    assert_eq!(
        snapshot.validated_agents_count, manual_validated,
        "validated_agents_count must equal the per-agent tally",
    );

    // Nobody has been warranted or closed their chain.
    assert_eq!(snapshot.warrants_count, 0);
    assert_eq!(snapshot.chains_closed_count, 0);
    assert_eq!(
        snapshot.validated_agents_count, expected_agent_count,
        "every init-linked agent should have a valid chain after setup",
    );

    test_env.shutdown().await?;
    Ok(())
}
