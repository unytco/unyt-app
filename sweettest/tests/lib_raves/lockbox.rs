//! lockbox — end-to-end proof of the locked-funds primitive. One agreement,
//! one authorized executor (the locker), driven through the full lifecycle:
//! lock creation, carry-forward (pure hold), spend-down, and unlock. Every
//! `execute_rave` that commits is itself proof the RAVE passed conservation
//! (Rule 7), so the assertions focus on the `locked` balance and the payouts.
//!
//! Full-arc only: zero-arc consistency is a known failure until Holochain 0.7.

use std::collections::HashMap;
use sweettest::prelude::*;

/// Execute the lockbox by its agreement id (no new parked link needed for a
/// carry-only round) and return the committed RAVE with its action hash.
async fn run(
    locker: &UnytAgent,
    ea: &holochain::prelude::ActionHash,
    global_definition: &holochain::prelude::ActionHash,
    executor_inputs: serde_json::Value,
) -> Result<(RAVE, ActionHashB64)> {
    let result = locker
        .execute_rave(RAVEExecuteInputs {
            executor_inputs,
            ea_id: ea.clone(),
            global_definition: global_definition.clone(),
            lane_definitions: vec![],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await?
        .result;
    Ok((result.0, result.1.into()))
}

fn locked_base(rave: &RAVE) -> String {
    rave.output
        .locked
        .as_ref()
        .and_then(|l| l.get("0"))
        .map(|z| z.to_string())
        .unwrap_or_else(|| "none".to_string())
}

/// Total base-unit amount paid to `receiver` across the RAVE's allocations.
fn paid_base_to(rave: &RAVE, receiver: &str) -> String {
    rave.output
        .unyt_allocation
        .as_ref()
        .map(|allocs| {
            let mut total = 0.0;
            for a in allocs {
                if a.receiver.to_string() == receiver {
                    if let Some(z) = a.amounts.get("0") {
                        total += z.to_string().parse::<f64>().unwrap_or(0.0);
                    }
                }
            }
            total.to_string()
        })
        .unwrap_or_else(|| "0".to_string())
}

#[tokio::test(flavor = "multi_thread")]
async fn lockbox_lifecycle_full_arc() -> Result<()> {
    let mut test_env = TestEnv::new().await;
    let mut base_credit = HashMap::new();
    base_credit.insert("0".to_string(), "100000".to_string());
    test_env
        .setup_test_env(3, ArcMode::Full, Some(base_credit), None)
        .await?;

    let locker = &test_env.agents[0];
    let receiver_key = test_env.agents[1].pubkey.to_string();
    let locker_key = locker.pubkey.to_string();
    let global_definition = test_env.global_definition.clone().unwrap();

    let ea = create_lockbox(locker).await?;

    // Executor inputs: unlock flag + payout amount, receiver fixed to agent 1.
    let ei = |unlock: bool, payout: &str| {
        serde_json::json!({
            "unlock": unlock,
            "payout_amount": payout,
            "payout_receiver": receiver_key.clone(),
        })
    };

    // Round 1 — park 1000, pay 100 to the receiver, lock the remaining 900.
    locker
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: ea.clone(),
            executor: None,
            ct_role_id: Some("locker_spender".to_string()),
            amount: UnitMap::from(vec![(0, "1000")]),
            spender_payload: serde_json::json!({}),
            lane_definitions: vec![],
        })
        .await?;
    test_env.await_consistency().await?;

    let (r1, r1_hash) = run(locker, &ea, &global_definition, ei(false, "100")).await?;
    test_env.await_consistency().await?;
    assert_eq!(
        locked_base(&r1),
        "900",
        "round 1 locks the unspent remainder"
    );
    assert_eq!(
        paid_base_to(&r1, &receiver_key),
        "100",
        "round 1 pays the receiver"
    );

    // The receiver COLLECTS the payout — the ledger-settlement half a commit
    // alone doesn't prove (B72: a `{0:"0"}`-shaped deposit could commit but
    // never settle). The receiver's only money is this collect.
    test_env.agents[1]
        .create_receipt_from_rave(&r1_hash)
        .await?;
    test_env.await_consistency().await?;
    test_env.agents[1]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "100")], vec![], vec![], vec![]));

    // Round 2 — no new funding, no payout: re-lock the carried 900 (pure hold).
    // Conserves only because locked_in is the predecessor's lock unconditionally.
    let (r2, _r2_hash) = run(locker, &ea, &global_definition, ei(false, "0")).await?;
    test_env.await_consistency().await?;
    assert_eq!(locked_base(&r2), "900", "round 2 holds the carried lock");

    // Round 3 — spend 300 from the carried lock, re-lock 600 (spend-down).
    let (r3, _r3_hash) = run(locker, &ea, &global_definition, ei(false, "300")).await?;
    test_env.await_consistency().await?;
    assert_eq!(
        locked_base(&r3),
        "600",
        "round 3 spends the lock down and re-locks"
    );
    assert_eq!(
        paid_base_to(&r3, &receiver_key),
        "300",
        "round 3 pays from the lock"
    );

    // Round 4 — unlock: return the remaining 600 to the creator, no new lock.
    let (r4, r4_hash) = run(locker, &ea, &global_definition, ei(true, "0")).await?;
    test_env.await_consistency().await?;
    assert_eq!(locked_base(&r4), "none", "unlock leaves no lock");
    assert_eq!(
        paid_base_to(&r4, &locker_key),
        "600",
        "unlock returns the balance to the creator"
    );

    // Round 5 — fresh pure hold: park 500, pay nothing, lock all 500. The escrow
    // case (0 paid + 500 locked == 500 parked): it conserves because the
    // zero-payout path names the freshly-parked source (a parked spend is an
    // input only when a `unyt_allocation` names it).
    locker
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: ea.clone(),
            executor: None,
            ct_role_id: Some("locker_spender".to_string()),
            amount: UnitMap::from(vec![(0, "500")]),
            spender_payload: serde_json::json!({}),
            lane_definitions: vec![],
        })
        .await?;
    test_env.await_consistency().await?;

    let (r5, r5_hash) = run(locker, &ea, &global_definition, ei(false, "0")).await?;
    test_env.await_consistency().await?;
    assert_eq!(
        locked_base(&r5),
        "500",
        "round 5 holds all freshly-parked funds (pure escrow, no payout)"
    );
    assert_eq!(
        paid_base_to(&r5, &receiver_key),
        "0",
        "round 5 pays the receiver nothing (the naming allocation goes to the executor)"
    );

    // The pure hold's naming allocation is NAME-ONLY (empty amounts): the
    // executor must get NO deposit notification for it — there is nothing they
    // could ever collect (B72's phantom). The real return (round 4's unlock to
    // the creator) must still be notified — the filter must not over-filter.
    let incoming: Vec<String> = test_env.agents[0]
        .get_incoming_raves()
        .await?
        .result
        .iter()
        .map(|t| t.id.to_string())
        .collect();
    assert!(
        !incoming.contains(&r5_hash.to_string()),
        "a pure hold's name-only allocation must not surface as a collectable deposit"
    );
    assert!(
        incoming.contains(&r4_hash.to_string()),
        "the unlock's real return to the creator must still be notified"
    );

    // Round 6 — unlock the pure-held escrow back to the creator.
    let (r6, r6_hash) = run(locker, &ea, &global_definition, ei(true, "0")).await?;
    test_env.await_consistency().await?;
    assert_eq!(locked_base(&r6), "none", "round 6 unlock leaves no lock");
    assert_eq!(
        paid_base_to(&r6, &locker_key),
        "500",
        "round 6 returns the escrow to the creator"
    );

    // The creator collects the escrow return — the pure-held funds round-trip
    // all the way to a settled ledger, not just to a committed RAVE.
    test_env.agents[0]
        .create_receipt_from_rave(&r6_hash)
        .await?;
    test_env.await_consistency().await?;

    Ok(())
}
