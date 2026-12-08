//! Counterparty-notification reception across both arc modes.
//!
//! For each notification handler in
//! `dnas/alliance/zomes/coordinator/transactor/src/entries/{proposal,commitment,accept,reject,receipt,reclaim}.rs`:
//!
//! * `proposal` / `commitment` / `accept` / `reject` create a notification
//!   link on the counterparty's pubkey. When alice creates the trigger
//!   entry, bob (the counterparty) must:
//!   1. see the notification link via `get_all_notification_links` /
//!      `get_actionable_transactions`, and
//!   2. be able to load the underlying entry (the entry hash the link points
//!      at).
//! * `receipt` / `reclaim` are tear-down handlers — `accept_receipt_notification`
//!   and `create_reclaim_balance_notification` only remove the prior accept /
//!   reject notification link from the actor's own pubkey; there is no
//!   `ReceiptNotification` / `ReclaimNotification` link type, and `Actionable`
//!   has no `receipt_actionable` / `reclaim_actionable` field. Coverage for
//!   these handlers asserts the tear-down: the prior notification count drops
//!   to zero after the trigger entry is committed.
//!
//! In the `zero_arc` case both reads go over the network, exercising the
//! cache pre-warm done in `entries/mod.rs:95-212` (the `let _ =
//! TxProcessor::try_from(...);` calls before each `commit()`).

use anyhow::Result;
use sweettest::prelude::*;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn counterparty_notifications_all_handlers(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(2, arc_mode, None, None).await?;

    let alice = &test_env.agents[0];
    let bob = &test_env.agents[1];

    // ===== 1. Proposal notification: alice -> bob =====
    let proposal_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;

    let bob_links = bob.get_all_notification_links().await?.result;
    assert_eq!(
        bob_links.proposal.len(),
        1,
        "bob ({}) should see 1 proposal notification link from alice",
        arc_mode.label()
    );
    let bob_actionable = bob.get_actionable_transactions().await?.result;
    assert_eq!(
        bob_actionable.proposal_actionable.len(),
        1,
        "bob ({}) should be able to load the proposal entry from the notification link",
        arc_mode.label()
    );

    // ===== 2. Counter-proposal notification: bob -> alice (also tears down bob's prev notification) =====
    let counter_hash = bob
        .create_counter_proposal(&proposal_hash, UnitMap::from(vec![(0, "-8")]))
        .await?
        .result;

    let alice_links = alice.get_all_notification_links().await?.result;
    assert_eq!(
        alice_links.proposal.len(),
        1,
        "alice ({}) should see the counter-proposal as a proposal notification",
        arc_mode.label()
    );
    let alice_actionable = alice.get_actionable_transactions().await?.result;
    assert_eq!(
        alice_actionable.proposal_actionable.len(),
        1,
        "alice ({}) should be able to load the counter-proposal entry",
        arc_mode.label()
    );

    // ===== 3. Commitment notification: alice commits to bob's counter -> bob =====
    let commitment_hash = alice.create_commit_to_proposal(&counter_hash).await?.result;

    let bob_links = bob.get_all_notification_links().await?.result;
    assert_eq!(
        bob_links.commitment.len(),
        1,
        "bob ({}) should see 1 commitment notification link",
        arc_mode.label()
    );
    let bob_actionable = bob.get_actionable_transactions().await?.result;
    assert_eq!(
        bob_actionable.commitment_actionable.len(),
        1,
        "bob ({}) should be able to load the commitment entry from the notification link",
        arc_mode.label()
    );

    // ===== 4. Accept notification: bob accepts -> alice =====
    let accept_hash = bob.create_accept(&commitment_hash).await?.result;

    let alice_links = alice.get_all_notification_links().await?.result;
    assert_eq!(
        alice_links.accept.len(),
        1,
        "alice ({}) should see 1 accept notification link",
        arc_mode.label()
    );
    let alice_actionable = alice.get_actionable_transactions().await?.result;
    assert_eq!(
        alice_actionable.accept_actionable.len(),
        1,
        "alice ({}) should be able to load the accept entry from the notification link",
        arc_mode.label()
    );

    // ===== 5. Receipt tear-down: alice creates a receipt for bob's accept =====
    // `accept_receipt_notification` (entries/receipt.rs) removes the accept
    // notification link from alice's own pubkey. There is no counterparty-
    // facing notification — receipt coverage asserts the tear-down.
    let _receipt_hash = alice.create_receipt_for_accept(&accept_hash).await?.result;

    test_env.await_consistency().await?;

    let alice_links = alice.get_all_notification_links().await?.result;
    assert_eq!(
        alice_links.accept.len(),
        0,
        "alice ({}) should have her accept notification torn down after creating a receipt",
        arc_mode.label()
    );
    let alice_actionable = alice.get_actionable_transactions().await?.result;
    assert_eq!(
        alice_actionable.accept_actionable.len(),
        0,
        "alice ({}) should have no actionable accepts after the receipt tears the notification down",
        arc_mode.label()
    );

    // ===== 6. Reject notification: alice creates a fresh proposal that bob rejects =====
    let reject_proposal_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "5")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;
    // sanity: bob sees the new proposal as actionable before rejecting
    let bob_actionable = bob.get_actionable_transactions().await?.result;
    assert_eq!(
        bob_actionable.proposal_actionable.len(),
        1,
        "bob ({}) should see the fresh proposal before rejecting",
        arc_mode.label()
    );

    let reject_hash = bob
        .create_reject_proposal(&reject_proposal_hash)
        .await?
        .result;

    test_env.await_consistency().await?;

    let alice_links = alice.get_all_notification_links().await?.result;
    assert_eq!(
        alice_links.reject.len(),
        1,
        "alice ({}) should see 1 reject notification link",
        arc_mode.label()
    );
    let alice_actionable = alice.get_actionable_transactions().await?.result;
    assert_eq!(
        alice_actionable.reject_actionable.len(),
        1,
        "alice ({}) should be able to load the reject entry from the notification link",
        arc_mode.label()
    );

    // ===== 7. Reclaim tear-down: alice reclaims her rejected proposal =====
    // `create_reclaim_balance_notification` (entries/reclaim.rs) removes the
    // reject notification link from alice's own pubkey. There is no
    // counterparty-facing notification — reclaim coverage asserts the
    // tear-down.
    let _reclaim_hash = alice.create_reclaim_balance(&reject_hash).await?.result;

    test_env.await_consistency().await?;

    let alice_links = alice.get_all_notification_links().await?.result;
    assert_eq!(
        alice_links.reject.len(),
        0,
        "alice ({}) should have her reject notification torn down after reclaiming",
        arc_mode.label()
    );
    let alice_actionable = alice.get_actionable_transactions().await?.result;
    assert_eq!(
        alice_actionable.reject_actionable.len(),
        0,
        "alice ({}) should have no actionable rejects after the reclaim tears the notification down",
        arc_mode.label()
    );

    test_env.shutdown().await?;
    Ok(())
}
