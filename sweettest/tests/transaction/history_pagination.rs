use sweettest::prelude::*;

/// Runs history pagination checks: 50 create_commitment (no accept), then get_history.
/// `prior_accepted_commits` is the number of already-accepted commitments (from direct flow)
/// so we can compute expected total history items (100 + 2 * prior_accepted_commits).
pub async fn run_history_pagination(test_env: &TestEnv, prior_accepted_commits: u32) -> Result<()> {
    let alice = &test_env.agents[0];
    let _bob = &test_env.agents[1];

    let mut transfer_ids = Vec::new();

    for i in 1..=50 {
        let spend_result = alice
            .create_commitment(CommitmentInput {
                counterparty: test_env.agents[1].pubkey.clone().into(),
                amount: UnitMap::from(vec![(0, "-1")]),
                note: None,
                lane_definitions: vec![],
            })
            .await?
            .expect();
        transfer_ids.push(spend_result);

        if i % 10 == 0 {
            println!("Completed {i} transfers");
        }
    }

    let mut alice_history = alice
        .get_history(Pagination {
            high_boundary: None,
            per_page: 21,
        })
        .await?
        .result;

    let mut all_alice_transactions = alice_history.items.clone();
    let mut iterations = 1;

    while !alice_history.end_of_chain {
        alice_history = alice
            .get_history(Pagination {
                high_boundary: Some(alice_history.low_boundary),
                per_page: 21,
            })
            .await?
            .result;
        all_alice_transactions.extend(alice_history.items.clone());
        iterations += 1;
    }

    assert_eq!(
        iterations, 5,
        "Should have fetched history in 5 iterations with per_page=21"
    );

    let expected_total = 100 + (prior_accepted_commits * 2) as usize;
    assert_eq!(
        all_alice_transactions.len(),
        expected_total,
        "Alice's history should contain 50 spend + 50 RAVE + {} from prior accepted commits",
        prior_accepted_commits * 2
    );

    let alice_tx_ids: Vec<_> = all_alice_transactions.iter().map(|tx| &tx.id).collect();
    for transfer_id in &transfer_ids {
        assert!(
            alice_tx_ids.contains(&transfer_id),
            "Transfer ID {transfer_id:?} should be in Alice's history"
        );
    }

    Ok(())
}
