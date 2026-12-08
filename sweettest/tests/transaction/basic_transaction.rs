use anyhow::Result;
use sweettest::prelude::*;

use super::history_pagination;

/// Consolidated test: direct flow then history pagination (state persists).
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn direct_flow_then_history(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(2, arc_mode, None, None).await?;

    let prior_accepted = run_direct_flow(&mut test_env).await?;
    history_pagination::run_history_pagination(&test_env, prior_accepted).await?;

    test_env.shutdown().await?;
    Ok(())
}

/// Runs the direct commit/accept flow (no negotiation). Returns the number of
/// accepted commitments so the history step can compute expected totals.
pub async fn run_direct_flow(test_env: &mut TestEnv) -> Result<u32> {
    let alice = &test_env.agents[0];
    let bob = &test_env.agents[1];

    // Single unit direct commit and accept (success)
    let commitment_hash = alice
        .create_commitment(CommitmentInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-10.1")],
        vec![],
        vec![(0, "0.1")],
        vec![],
    ));

    let _accept_hash = bob.create_accept(&commitment_hash).await?.result;

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "10")], vec![], vec![], vec![]));

    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-10.1")],
        vec![],
        vec![(0, "0.1")],
        vec![],
    ));

    // More than one batch of a chain walk, none carrying a ledger: the next
    // ledger read and the next commitment's validation read past the batch.
    for at in 0..70u32 {
        alice
            .create_data_blob(DataBlob::new(at.to_be_bytes().to_vec(), None, vec![]))
            .await?;
    }
    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-10.1")],
        vec![],
        vec![(0, "0.1")],
        vec![],
    ));

    // Second direct commit and accept
    let commitment_hash_2 = alice
        .create_commitment(CommitmentInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-5")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-15.15")],
        vec![],
        vec![(0, "0.15")],
        vec![],
    ));

    bob.create_accept(&commitment_hash_2).await?;

    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-15.15")],
        vec![],
        vec![(0, "0.15")],
        vec![],
    ));

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "15")], vec![], vec![], vec![]));

    // Zero amount (failure)
    let zero_commitment_result = alice
        .create_commitment(CommitmentInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "0")]),
            note: None,
            lane_definitions: vec![],
        })
        .await;

    assert!(
        zero_commitment_result.is_err(),
        "Creating commitment with zero amount should fail"
    );

    // Commit to self (failure)
    let self_commitment_result = alice
        .create_commitment(CommitmentInput {
            counterparty: alice.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await;

    assert!(
        self_commitment_result.is_err(),
        "Creating commitment to self should fail"
    );

    Ok(2)
}
