//! Phase 6: holo_hosting_pos — edge_node_customer=0, log_harvester=1, edge_host=2, wind_host=3.
//!
//! One agreement settles BOTH Holo services through one instance: the EdgeNode
//! host invoices storage/gossip/gets, the WindTunnel host invoices its two
//! placeholders (wt1/wt2). Counts are asymmetric so each dimension's executor
//! total is distinct — any dimension landing on the wrong unit index fails the
//! per-index assertion. The price
//! sheet omits `base_per_wt2` and the EdgeNode logs omit `g` in one entry, so the
//! "absent rate/count => 0" defensive paths settle in the same execution.
//!
//! Parameterized ledger: get current ledger for each agent at start, add phase
//! deltas, assert after. In the consolidated run earlier phases leave state, so
//! we collect the RAVE for *this* phase's agreement (instances), not incoming_raves[0].
//!
//! Price sheet (per unit): st=5, gsp=0.5, get=2, wt1=3, wt2=absent(=>0).
//! Two identical harvester spends (aggregate_execution) each invoice both hosts:
//!   EdgeNode  (logs s=2+1, g=1+absent, gt=1+1) => s=3, g=1, gt=2  => 3*5 + 1*0.5 + 2*2  = 19.5
//!   WindTunnel(logs wt1=4, wt2=5)              => wt1=4, wt2=5    => 4*3 + 5*0          = 12
//! Per host across 2 spends, paid on base unit 0: EdgeNode 39, WindTunnel 24 (total 63).
//! Executor dimension totals on their own units: gsp@2=2, st@3=6, get@4=4, wt1@5=8, wt2@6=10.
//!
//! After the first settlement (locks 67), the later rounds exercise the
//! carry-forward and reclaim paths: round 2 spends the carried lock down against a
//! fresh invoice with no new funding and re-locks the 35.5 remainder; round 3
//! `unlock`s that balance back to the EdgeNode Customer; rounds 4–5 pin the
//! no-metered-work lock + unlock (B72). Rounds 6–8 re-run the whole flow with a
//! SINGLE lump-sum park — the deliberate contrast to round 1's split funding
//! (B58): one 100 ZF source overpays a 31.5 invoice round (each host invoice
//! settles single-source, 68.5 locks), the carried lock alone covers a second
//! 31.5 round (re-locks 37), and the final unlock returns the 37.

use holochain::prelude::ActionHash;
use std::collections::HashMap;
use sweettest::prelude::*;

/// Base-unit (ZF) amount a RAVE locks, or "none" if it emits no lock.
fn locked_base(rave: &RAVE) -> String {
    rave.output
        .locked
        .as_ref()
        .and_then(|l| l.get("0"))
        .map(|z| z.to_string())
        .unwrap_or_else(|| "none".to_string())
}

/// Total base-unit (ZF) amount a RAVE pays to `receiver` across its allocations.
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

pub async fn run_holo_hosting_pos(
    test_env: &mut TestEnv,
    lane_definition_id: ActionHash,
) -> Result<()> {
    let edge_node_customer = &test_env.agents[0];
    let log_harvester = &test_env.agents[1];
    let edge_host = &test_env.agents[2];
    let wind_host = &test_env.agents[3];

    // Capture baseline ledgers before this phase (agents may have state from earlier phases)
    let baseline_edge_host = edge_host.get_ledger().await?.result;
    let baseline_wind_host = wind_host.get_ledger().await?.result;
    let baseline_harvester = log_harvester.get_ledger().await?.result;
    let baseline_customer = edge_node_customer.get_ledger().await?.result;

    // base_per_wt2 is intentionally absent — the WindTunnel `wt2` placeholder is
    // metered but priced 0, exercising the "absent rate => 0" path. base_per_gsp
    // is deliberately a STRING among number rates: the agreement reads authored
    // numerics through `to_num`, which accepts either JSON shape.
    let price_sheet = rmp_serde::to_vec(&serde_json::json!({
        "base_per_st": 5,
        "base_per_gsp": "0.5",
        "base_per_get": 2,
        "base_per_wt1": 3,
    }))?;

    let price_sheet_data_blob_hash = edge_node_customer
        .create_data_blob(DataBlob::new(price_sheet, None, vec![]))
        .await?
        .expect();

    let instances = create_holo_hosting_pos(
        edge_node_customer,
        log_harvester,
        price_sheet_data_blob_hash,
    )
    .await?;

    let edge_host_encoded = edge_host.pubkey.to_string();
    let wind_host_encoded = wind_host.pubkey.to_string();

    for _ in 0..2 {
        log_harvester
            .create_parked_spend(CreateParkedSpendInput {
                ea_id: instances.clone(),
                executor: None,
                ct_role_id: Some("log_harvester_spender".to_string()),
                // Per-spend dimension totals: gsp=1, st=3, get=2, wt1=4, wt2=5 —
                // the service units the executor receives, sourced from here.
                amount: UnitMap::from(vec![(2, "1"), (3, "3"), (4, "2"), (5, "4"), (6, "5")]),
                spender_payload: serde_json::json!({
                    "invoice_payloads": [
                        {
                            "host_pub_key": edge_host_encoded,
                            "logs": [
                                {"k": "AgentInfo", "s": "2", "g": "1", "gt": "1"},
                                // Log counts are schema-pinned to numeric STRINGS
                                // (runtime_input_signature pattern) — Rule 2
                                // rejects a JSON number before the template runs,
                                // so only the string shape is valid here.
                                {"k": "AgentInfo", "s": "1", "gt": "1"},
                            ],
                        },
                        {
                            "host_pub_key": wind_host_encoded,
                            "logs": [
                                {"k": "AgentInfo", "wt1": "4", "wt2": "5"},
                            ],
                        },
                    ],
                }),
                lane_definitions: vec![lane_definition_id.clone()],
            })
            .await?;
    }

    // Underpay first: 20 ZF covers the first EdgeNode invoice (19.5) but not the
    // next, so execution throws with the full outstanding total (63 ZF).
    edge_node_customer
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: instances.clone(),
            executor: None,
            ct_role_id: Some("edge_node_customer_spender".to_string()),
            amount: UnitMap::from(vec![(0, "20")]),
            spender_payload: serde_json::json!({}),
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?;
    test_env.await_consistency().await?;

    let requests = edge_node_customer
        .get_requests_to_execute_agreements()
        .await?
        .result;

    let execute_result = edge_node_customer
        .execute_rave(RAVEExecuteInputs {
            // `unlock` omitted entirely: it is declared optional in the input
            // signature (in `properties`, absent from `required`), so the executor
            // may leave it out and the agreement treats it as `false`.
            executor_inputs: serde_json::json!({}),
            ea_id: requests[0].id.clone().into(),
            global_definition: definition_in_force(edge_node_customer).await?,
            lane_definitions: vec![lane_definition_id.clone()],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await;

    if let Err(e) = execute_result {
        let error_msg = format!("{e:?}");
        assert!(
            error_msg.contains("For execution to succeed, a payment of")
                || error_msg.contains("insufficient"),
            "Expected payment error, got: {error_msg}"
        );
    } else {
        panic!("Expected execution to fail with insufficient payment");
    }

    // Top up with the same 100 ZF as SPLIT sources (16×5 + 10×2, all < 19.5):
    // with the invoices at 19.5/12/19.5/12, no fresh source singly covers an
    // EdgeNode invoice, so the run settles only because the agreement draws one
    // invoice from several allocations (B58) — the old single-source match
    // refused exactly this funding despite a sufficient total. The overall
    // numbers (130 parked, 63 paid, 67 locked) stay what the ledger deltas and
    // rounds 2–3 below expect.
    for amount in ["16", "16", "16", "16", "16", "10", "10"] {
        edge_node_customer
            .create_parked_spend(CreateParkedSpendInput {
                ea_id: instances.clone(),
                executor: None,
                ct_role_id: Some("edge_node_customer_spender".to_string()),
                amount: UnitMap::from(vec![(0, amount)]),
                spender_payload: serde_json::json!({}),
                lane_definitions: vec![lane_definition_id.clone()],
            })
            .await?;
    }
    test_env.await_consistency().await?;

    // An extra fresh parked source beyond what the invoices need. Whether the
    // greedy draw touches it depends on allocation order; either way every
    // source still carrying a remainder funds the lock without appearing in a
    // host payment, so the agreement must name it on the executor's dimension
    // allocation for the parked total to be conserved. This pins the
    // overfunded/unspent-source case: without that naming, paid + locked would
    // exceed named parked + locked_in and Rule 7 would reject this execution.
    edge_node_customer
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: instances.clone(),
            executor: None,
            ct_role_id: Some("edge_node_customer_spender".to_string()),
            amount: UnitMap::from(vec![(0, "10")]),
            spender_payload: serde_json::json!({}),
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?;
    test_env.await_consistency().await?;

    let rave = edge_node_customer
        .execute_rave(RAVEExecuteInputs {
            // `unlock` omitted entirely: it is declared optional in the input
            // signature (in `properties`, absent from `required`), so the executor
            // may leave it out and the agreement treats it as `false`.
            executor_inputs: serde_json::json!({}),
            ea_id: requests[0].id.clone().into(),
            global_definition: definition_in_force(edge_node_customer).await?,
            lane_definitions: vec![lane_definition_id.clone()],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await?
        .result;
    test_env.await_consistency().await?;

    if let Some(unyt_allocation) = &rave.0.output.unyt_allocation {
        // First two allocations are spend 1's per-invoice host payments.
        assert_eq!(
            unyt_allocation[0].amounts.get("0").unwrap().to_string(),
            "19.5",
            "EdgeNode host invoice"
        );
        assert_eq!(
            unyt_allocation[1].amounts.get("0").unwrap().to_string(),
            "12",
            "WindTunnel host invoice"
        );

        // Split funding (B58): by the third invoice (19.5), no ordering of the
        // {20, 16×5, 10×3} pool can leave a single source covering it (the
        // only >19.5 source was either drained by invoice 1 or sits behind a
        // remnant the greedy draw consumes first), so this payment settles
        // from at least two named sources — under single-source matching the
        // whole run refused right here despite ample total funding.
        assert_eq!(
            unyt_allocation[2].amounts.get("0").unwrap().to_string(),
            "19.5",
            "second EdgeNode host invoice"
        );
        assert!(
            unyt_allocation[2].sources.len() >= 2,
            "the second EdgeNode invoice must be funded from split sources, got {}",
            unyt_allocation[2].sources.len()
        );

        // The executor (EdgeNode Customer) receives each dimension's total on its
        // own unit index.
        let dims = unyt_allocation
            .iter()
            .find(|a| a.amounts.get("2").is_some())
            .expect("executor should receive per-dimension service-unit totals");
        assert_eq!(
            dims.amounts.get("2").unwrap().to_string(),
            "2",
            "gossip -> unit 2"
        );
        assert_eq!(
            dims.amounts.get("3").unwrap().to_string(),
            "6",
            "storage -> unit 3"
        );
        assert_eq!(
            dims.amounts.get("4").unwrap().to_string(),
            "4",
            "gets -> unit 4"
        );
        assert_eq!(
            dims.amounts.get("5").unwrap().to_string(),
            "8",
            "wt1 -> unit 5"
        );
        assert_eq!(
            dims.amounts.get("6").unwrap().to_string(),
            "10",
            "wt2 -> unit 6"
        );

        // The unspent customer funding (130 parked − 63 paid to hosts) is locked
        // for the next execution, not returned to the executor. Sources still
        // carrying a remainder fund the lock without appearing in any host
        // payment, so the agreement must name them (on the executor's dimension
        // allocation) for the parked total to stay conserved — without that
        // naming Rule 7 would reject this execution.
        assert_eq!(
            rave.0
                .output
                .locked
                .as_ref()
                .and_then(|l| l.get("0"))
                .map(|z| z.to_string())
                .unwrap_or_default(),
            "67",
            "unspent base funding (incl. unspent-source remainders) is locked, not returned"
        );
    } else {
        panic!("Expected a unyt_allocation from the holo_hosting_pos execution");
    }

    let instances_b64: ActionHashB64 = instances.clone().into();

    let incoming_raves_edge = edge_host.get_incoming_raves().await?.result;
    let rave_for_edge = find_incoming_rave_for_agreement(&incoming_raves_edge, &instances_b64)
        .expect("edge_host should have incoming RAVE for holo_hosting_pos");
    edge_host
        .create_receipt_from_rave(&rave_for_edge.id)
        .await?;

    let incoming_raves_wind = wind_host.get_incoming_raves().await?.result;
    let rave_for_wind = find_incoming_rave_for_agreement(&incoming_raves_wind, &instances_b64)
        .expect("wind_host should have incoming RAVE for holo_hosting_pos");
    wind_host
        .create_receipt_from_rave(&rave_for_wind.id)
        .await?;

    let customer_incoming_raves = edge_node_customer.get_incoming_raves().await?.result;
    let rave_for_customer =
        find_incoming_rave_for_agreement(&customer_incoming_raves, &instances_b64)
            .expect("edge_node_customer should have incoming RAVE for holo_hosting_pos");
    edge_node_customer
        .create_receipt_from_rave(&rave_for_customer.id)
        .await?;
    test_env.await_consistency().await?;

    // Parameterized: expected = baseline + phase delta.
    // EdgeNode host paid 39 (base), WindTunnel host paid 24 (base).
    let delta_edge_host = Ledger::new(vec![(0, "39")], vec![], vec![], vec![]);
    let delta_wind_host = Ledger::new(vec![(0, "24")], vec![], vec![], vec![]);
    // Harvester parks out every dimension's service units to the executor.
    let delta_harvester = Ledger::new(
        vec![(2, "-2"), (3, "-6"), (4, "-4"), (5, "-8"), (6, "-10")],
        vec![],
        vec![],
        vec![],
    );
    // Customer parks 130 (20 + the split 100 top-up + the extra 10), pays 63 base
    // to the hosts, LOCKS the unspent 67 (not returned), and receives each
    // dimension's total. Base delta = −130 parked (all of it leaves the customer:
    // 63 paid to hosts + 67 locked, none returned) − 1.30 fee = −131.30 (the 67
    // stays locked in the agreement, reclaimable via `unlock`). The GD's 1% fee on
    // 130 parked (= 1.30) is deducted from the base balance and accrued to
    // fees_owed (below the 1000 trigger).
    let delta_customer = Ledger::new(
        vec![
            (0, "-131.3"),
            (2, "2"),
            (3, "6"),
            (4, "4"),
            (5, "8"),
            (6, "10"),
        ],
        vec![],
        vec![(0, "1.3")],
        vec![],
    );

    println!("for edge host");
    assert_ledger_after_delta(edge_host, &baseline_edge_host, &delta_edge_host).await?;
    println!("for wind host");
    assert_ledger_after_delta(wind_host, &baseline_wind_host, &delta_wind_host).await?;
    println!("for log harvester");
    assert_ledger_after_delta(log_harvester, &baseline_harvester, &delta_harvester).await?;
    println!("for edge node customer");
    assert_ledger_after_delta(edge_node_customer, &baseline_customer, &delta_customer).await?;

    // Round 2 — carry-forward spend-down. No fresh customer funding: the carried
    // lock (67) from round 1 auto-applies via `previous_execution` and covers one
    // fresh invoice round (19.5 + 12 = 31.5), re-locking the 35.5 remainder. Pins
    // the previous-execution source path and the re-lock of a predecessor-funded
    // balance — a regression there would otherwise pass the first-settlement checks.
    log_harvester
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: instances.clone(),
            executor: None,
            ct_role_id: Some("log_harvester_spender".to_string()),
            amount: UnitMap::from(vec![(2, "1"), (3, "3"), (4, "2"), (5, "4"), (6, "5")]),
            spender_payload: serde_json::json!({
                "invoice_payloads": [
                    {
                        "host_pub_key": edge_host_encoded,
                        "logs": [
                            {"k": "AgentInfo", "s": "2", "g": "1", "gt": "1"},
                            {"k": "AgentInfo", "s": "1", "gt": "1"},
                        ],
                    },
                    {
                        "host_pub_key": wind_host_encoded,
                        "logs": [
                            {"k": "AgentInfo", "wt1": "4", "wt2": "5"},
                        ],
                    },
                ],
            }),
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?;
    test_env.await_consistency().await?;

    let r2 = edge_node_customer
        .execute_rave(RAVEExecuteInputs {
            // `unlock` omitted entirely: it is declared optional in the input
            // signature (in `properties`, absent from `required`), so the executor
            // may leave it out and the agreement treats it as `false`.
            executor_inputs: serde_json::json!({}),
            ea_id: instances.clone(),
            global_definition: definition_in_force(edge_node_customer).await?,
            lane_definitions: vec![lane_definition_id.clone()],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await?
        .result
        .0;
    test_env.await_consistency().await?;

    assert_eq!(
        locked_base(&r2),
        "35.5",
        "round 2 spends the carried 67 down by 31.5 and re-locks the remainder"
    );
    assert_eq!(
        paid_base_to(&r2, &edge_host_encoded),
        "19.5",
        "round 2 pays the EdgeNode host from the carried lock"
    );
    assert_eq!(
        paid_base_to(&r2, &wind_host_encoded),
        "12",
        "round 2 pays the WindTunnel host from the carried lock"
    );

    // Round 3 — unlock. Reclaim the remaining carried balance (35.5) to the EdgeNode
    // Customer and emit no new lock. Runs with no fresh funding or invoices; the
    // unlock branch returns before invoicing.
    let r3 = edge_node_customer
        .execute_rave(RAVEExecuteInputs {
            executor_inputs: serde_json::json!({ "unlock": true }),
            ea_id: instances.clone(),
            global_definition: definition_in_force(edge_node_customer).await?,
            lane_definitions: vec![lane_definition_id.clone()],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await?
        .result
        .0;
    test_env.await_consistency().await?;

    assert_eq!(locked_base(&r3), "none", "round 3 unlock emits no new lock");
    assert_eq!(
        paid_base_to(&r3, &edge_node_customer.pubkey.to_string()),
        "35.5",
        "round 3 returns the carried balance to the EdgeNode Customer"
    );

    // Round 4 — a lock with NO metered work (B72): fresh customer funding plus
    // one all-zero-count invoice. Previously Rule 7 rejected this run — the
    // funding sources had no non-zero allocation to carry their names; the
    // NAME-ONLY (empty-amounts) executor allocation now carries them, so the
    // funding locks, no host payment is emitted (a zero amount is
    // uncollectable), and the executor gets no phantom deposit.
    log_harvester
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: instances.clone(),
            executor: None,
            ct_role_id: Some("log_harvester_spender".to_string()),
            // EMPTY, not zeros: an explicit 0 on a dimension unit fails the
            // ledger's zero-validity check at park time; no billable work
            // means no unit value at all — the park just carries the invoice.
            amount: UnitMap::new(),
            spender_payload: serde_json::json!({
                "invoice_payloads": [
                    {
                        "host_pub_key": edge_host_encoded,
                        "logs": [ {"k": "AgentInfo", "s": "0", "g": "0", "gt": "0"} ],
                    },
                ],
            }),
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?;
    edge_node_customer
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: instances.clone(),
            executor: None,
            ct_role_id: Some("edge_node_customer_spender".to_string()),
            amount: UnitMap::from(vec![(0, "50")]),
            spender_payload: serde_json::json!({}),
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?;
    test_env.await_consistency().await?;

    let (r4, r4_hash) = {
        let result = edge_node_customer
            .execute_rave(RAVEExecuteInputs {
                executor_inputs: serde_json::json!({}),
                ea_id: instances.clone(),
                global_definition: definition_in_force(edge_node_customer).await?,
                lane_definitions: vec![lane_definition_id.clone()],
                strategy: GetStrategy::Local,
                links: vec![],
            })
            .await?
            .result;
        (result.0, result.1)
    };
    test_env.await_consistency().await?;

    assert_eq!(
        locked_base(&r4),
        "50",
        "a no-metered-work lock settles with the funding locked"
    );
    let r4_allocs = r4
        .output
        .unyt_allocation
        .as_ref()
        .expect("the naming allocation must be present");
    assert_eq!(
        r4_allocs.len(),
        1,
        "no host payment for zero-count work — only the naming allocation"
    );
    assert!(
        r4_allocs[0].amounts.is_empty(),
        "the naming allocation is name-only (empty amounts, not a zero amount)"
    );
    assert!(
        !r4_allocs[0].sources.is_empty(),
        "the name-only allocation carries the funding sources"
    );
    let customer_incoming: Vec<String> = edge_node_customer
        .get_incoming_raves()
        .await?
        .result
        .iter()
        .map(|t| t.id.to_string())
        .collect();
    assert!(
        !customer_incoming.contains(&r4_hash.to_string()),
        "a name-only allocation must not surface as a collectable deposit"
    );

    // Round 5 — unlock the no-work lock; the funding returns to the customer.
    let r5 = edge_node_customer
        .execute_rave(RAVEExecuteInputs {
            executor_inputs: serde_json::json!({ "unlock": true }),
            ea_id: instances.clone(),
            global_definition: definition_in_force(edge_node_customer).await?,
            lane_definitions: vec![lane_definition_id.clone()],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await?
        .result
        .0;
    test_env.await_consistency().await?;
    assert_eq!(locked_base(&r5), "none", "round 5 unlock emits no new lock");
    assert_eq!(
        paid_base_to(&r5, &edge_node_customer.pubkey.to_string()),
        "50",
        "round 5 returns the no-work lock's funding to the EdgeNode Customer"
    );

    // Round 6 — single lump-sum overpayment. The contrast to round 1's split
    // funding (B58): ONE 100 ZF park overpays one invoice round (19.5 + 12 =
    // 31.5). Every host invoice settles from that single source and the 68.5
    // remainder locks — round 1 never pinned this shape (its pool was split by
    // design, forcing at least one invoice onto multiple sources). r5 unlocked
    // everything (asserted above), so no carry funds this round — the lump is
    // the only source.
    log_harvester
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: instances.clone(),
            executor: None,
            ct_role_id: Some("log_harvester_spender".to_string()),
            amount: UnitMap::from(vec![(2, "1"), (3, "3"), (4, "2"), (5, "4"), (6, "5")]),
            spender_payload: serde_json::json!({
                "invoice_payloads": [
                    {
                        "host_pub_key": edge_host_encoded,
                        "logs": [
                            {"k": "AgentInfo", "s": "2", "g": "1", "gt": "1"},
                            {"k": "AgentInfo", "s": "1", "gt": "1"},
                        ],
                    },
                    {
                        "host_pub_key": wind_host_encoded,
                        "logs": [
                            {"k": "AgentInfo", "wt1": "4", "wt2": "5"},
                        ],
                    },
                ],
            }),
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?;
    edge_node_customer
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: instances.clone(),
            executor: None,
            ct_role_id: Some("edge_node_customer_spender".to_string()),
            amount: UnitMap::from(vec![(0, "100")]),
            spender_payload: serde_json::json!({}),
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?;
    test_env.await_consistency().await?;

    let r6 = edge_node_customer
        .execute_rave(RAVEExecuteInputs {
            executor_inputs: serde_json::json!({}),
            ea_id: instances.clone(),
            global_definition: definition_in_force(edge_node_customer).await?,
            lane_definitions: vec![lane_definition_id.clone()],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await?
        .result
        .0;
    test_env.await_consistency().await?;

    assert_eq!(
        locked_base(&r6),
        "68.5",
        "the lump overpayment's remainder (100 - 31.5) is locked, not returned"
    );
    assert_eq!(
        paid_base_to(&r6, &edge_host_encoded),
        "19.5",
        "round 6 pays the EdgeNode host from the lump"
    );
    assert_eq!(
        paid_base_to(&r6, &wind_host_encoded),
        "12",
        "round 6 pays the WindTunnel host from the lump"
    );
    let r6_allocs = r6
        .output
        .unyt_allocation
        .as_ref()
        .expect("round 6 must emit allocations");
    let r6_host_allocs: Vec<_> = r6_allocs
        .iter()
        .filter(|a| {
            let recv = a.receiver.to_string();
            recv == edge_host_encoded || recv == wind_host_encoded
        })
        .collect();
    assert_eq!(r6_host_allocs.len(), 2, "one payment per host invoice");
    for a in &r6_host_allocs {
        assert_eq!(
            a.sources.len(),
            1,
            "a lump-funded invoice settles from a single source, got {} for {}",
            a.sources.len(),
            a.receiver
        );
    }

    // Round 7 — the carried lump remainder alone covers a second invoice round:
    // fresh invoices (31.5), no new customer funding, previous_execution carries
    // the 68.5. One payment thus spans two executions, with 37 still left over.
    log_harvester
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: instances.clone(),
            executor: None,
            ct_role_id: Some("log_harvester_spender".to_string()),
            amount: UnitMap::from(vec![(2, "1"), (3, "3"), (4, "2"), (5, "4"), (6, "5")]),
            spender_payload: serde_json::json!({
                "invoice_payloads": [
                    {
                        "host_pub_key": edge_host_encoded,
                        "logs": [
                            {"k": "AgentInfo", "s": "2", "g": "1", "gt": "1"},
                            {"k": "AgentInfo", "s": "1", "gt": "1"},
                        ],
                    },
                    {
                        "host_pub_key": wind_host_encoded,
                        "logs": [
                            {"k": "AgentInfo", "wt1": "4", "wt2": "5"},
                        ],
                    },
                ],
            }),
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?;
    test_env.await_consistency().await?;

    let r7 = edge_node_customer
        .execute_rave(RAVEExecuteInputs {
            executor_inputs: serde_json::json!({}),
            ea_id: instances.clone(),
            global_definition: definition_in_force(edge_node_customer).await?,
            lane_definitions: vec![lane_definition_id.clone()],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await?
        .result
        .0;
    test_env.await_consistency().await?;

    assert_eq!(
        locked_base(&r7),
        "37",
        "round 7 spends the carried 68.5 down by 31.5 and re-locks the remainder"
    );
    assert_eq!(
        paid_base_to(&r7, &edge_host_encoded),
        "19.5",
        "round 7 pays the EdgeNode host from the carried lump remainder"
    );
    assert_eq!(
        paid_base_to(&r7, &wind_host_encoded),
        "12",
        "round 7 pays the WindTunnel host from the carried lump remainder"
    );

    // Round 8 — unlock the lump's final remainder back to the customer.
    let r8 = edge_node_customer
        .execute_rave(RAVEExecuteInputs {
            executor_inputs: serde_json::json!({ "unlock": true }),
            ea_id: instances.clone(),
            global_definition: definition_in_force(edge_node_customer).await?,
            lane_definitions: vec![lane_definition_id.clone()],
            strategy: GetStrategy::Local,
            links: vec![],
        })
        .await?
        .result
        .0;

    assert_eq!(locked_base(&r8), "none", "round 8 unlock emits no new lock");
    assert_eq!(
        paid_base_to(&r8, &edge_node_customer.pubkey.to_string()),
        "37",
        "round 8 returns the lump's unspent remainder to the EdgeNode Customer"
    );

    Ok(())
}

/// Assemble the Holofuel *production* configuration and
/// prove its parts work together: the credit-limit agreement (which elevates
/// each special agent's HoloFuel credit), the HOT reserver on the global lane's
/// own credit limit adjustment, the lane service units, and the
/// proof-of-service agreement.
#[tokio::test(flavor = "multi_thread")]
async fn holofuel_production_config_reserves_hot_for_hf_full_arc() -> Result<()> {
    // Republishes the definition and then measures the credit limit it carries,
    // so it runs on a short window and waits out the boundary.
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);

    // Base credit: index-0 (HoloFuel) = 0 so the special-agent elevation and
    // the reserver's reserved credit are visible; unit 1 (HOT) high so an agent
    // can swap it for HF; units 2-6 high so the Log Harvester can park dimension
    // units and the proof-of-service settles.
    let mut base_credit = HashMap::new();
    base_credit.insert("0".to_string(), "0".to_string());
    for i in 1..=6 {
        base_credit.insert(i.to_string(), "100000".to_string());
    }

    test_env
        .setup_test_env(6, ArcMode::Full, Some(base_credit.clone()), None)
        .await?;
    let lane_definition_id: ActionHash = setup_test_lane(&test_env).await?;

    // The EdgeNode Customer (agent 0) is a special agent: it pays hosts on
    // index 0 and so needs the elevated HoloFuel credit. The WindTunnel host
    // (agent 3) is the second, as production names two.
    let special_agents = [
        (test_env.agents[0].pubkey.clone(), "88809716770.57"),
        (test_env.agents[3].pubkey.clone(), "88809716770.57"),
    ];
    let reserver = test_env.agents[5].pubkey.clone();
    setup_holofuel_production_global_definition(
        &mut test_env,
        &special_agents,
        &reserver,
        Some(base_credit),
    )
    .await?;
    test_env.await_consistency().await?;

    // Credit-limit assertions: each special agent resolves its own elevated
    // HoloFuel (index 0); an ordinary agent (agent 4, outside the proof-of-service) does not.
    for special_agent in [0, 3] {
        assert_eq!(
            base_unit_of(&test_env.agents[special_agent]).await?,
            "88809716770.57",
            "special agent {special_agent} resolves its own elevated HoloFuel (index 0) credit"
        );
    }
    assert_eq!(
        base_unit_of(&test_env.agents[4]).await?,
        "0",
        "ordinary agent resolves the base HoloFuel limit, not the elevation"
    );

    // The proof-of-service agreement settles both invoice profiles (EdgeNode +
    // WindTunnel) under the production GD; ledger deltas are asserted in the phase.
    run_holo_hosting_pos(&mut test_env, lane_definition_id.clone()).await?;

    run_hot_reserve(&test_env, lane_definition_id).await?;
    assert_eq!(
        base_unit_of(&test_env.agents[0]).await?,
        "88809716770.57",
        "the special agent keeps its HoloFuel credit"
    );

    test_env.shutdown().await?;
    Ok(())
}

/// The base unit's credit limit a credit check would grant `agent` now.
async fn base_unit_of(agent: &UnytAgent) -> Result<String> {
    Ok(agent
        .get_my_current_applied_credit_limit(vec![])
        .await?
        .result
        .get("0")
        .map(|limit| limit.to_string())
        .unwrap_or_else(|| "0".to_string()))
}

/// The HOT reserver the production definition names reserves a swap through the
/// global lane's adjustment, then accepts it: its HF credit is the HOT it
/// reserved. Each commitment reserves once, and a commitment that is not the
/// swap of HOT for the same amount of HF reserves nothing. A swap of HF back for
/// HOT is accepted, then reserved, which lowers the total by what it pays, and
/// one that would take the total below zero is refused.
async fn run_hot_reserve(test_env: &TestEnv, lane_definition_id: ActionHash) -> Result<()> {
    let customer = &test_env.agents[4];
    let reserver = &test_env.agents[5];
    let global = customer.get_current_global_definition().await?.result;
    assert_eq!(
        global.lane_def.special_agents.reserver.map(|r| r.pub_key),
        Some(AgentPubKeyB64::from(reserver.pubkey.clone())),
        "the global lane names the HOT reserver"
    );
    let adjustment: ActionHash = global
        .lane_def
        .rave_agreements
        .credit_limit_adjustment
        .expect("the global lane has its own credit limit adjustment")
        .into();

    customer
        .initiate_credit_check(vec![lane_definition_id.clone()])
        .await?;
    test_env.await_consistency().await?;
    let commit = |amount: Vec<(u32, &str)>| {
        customer.create_commitment(CommitmentInput {
            counterparty: reserver.pubkey.clone().into(),
            amount: UnitMap::from(amount),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
    };
    let swap = commit(vec![(1, "-5"), (0, "5")]).await?.result;
    let unreserved = commit(vec![(1, "-5"), (0, "5")]).await?.result;
    let third_unit = commit(vec![(1, "-5"), (0, "5"), (2, "1")]).await?.result;
    let unequal = commit(vec![(1, "-5"), (0, "6")]).await?.result;
    let pays_nothing = commit(vec![(1, "5"), (0, "5")]).await?.result;
    test_env.await_consistency().await?;

    let reserve = |commitment: &ActionHashB64| {
        let executor_inputs = serde_json::json!({
            "call_method": "reserve",
            "commitment": commitment.to_string(),
        });
        let ea_id = adjustment.clone();
        async move {
            reserver
                .execute_rave(RAVEExecuteInputs {
                    executor_inputs,
                    ea_id,
                    links: vec![],
                    global_definition: definition_in_force(reserver).await?,
                    lane_definitions: vec![],
                    strategy: GetStrategy::Network,
                })
                .await
        }
    };

    assert_eq!(base_unit_of(reserver).await?, "0", "nothing reserved yet");
    reserve(&swap).await?;
    assert_eq!(
        base_unit_of(reserver).await?,
        "5",
        "the reserver's HF credit is the HOT it reserved"
    );
    assert_refused(
        reserve(&swap).await,
        "is reserved by run",
        "a second reserve of one commitment",
    );
    for (refused, refusal) in [
        (&third_unit, "does not name exactly units 1 and 0"),
        (&unequal, "does not pay an amount of unit 1"),
        (&pays_nothing, "does not pay an amount of unit 1"),
    ] {
        assert_refused(reserve(refused).await, refusal, "a commitment not the swap");
    }

    reserver.create_accept(&swap).await?;
    assert_refused(
        reserver.create_accept(&unreserved).await,
        "exceeds credit limit",
        "an accept the reserver has reserved nothing for",
    );
    test_env.await_consistency().await?;

    let accept = customer
        .get_actionable_transactions()
        .await?
        .result
        .accept_actionable
        .into_iter()
        .find(|accept| accept.history.iter().any(|tx| tx.id == swap))
        .expect("the customer is sent the reserver's accept");
    customer.create_receipt_for_accept(&accept.id).await?;
    test_env.await_consistency().await?;
    assert_eq!(
        customer
            .get_ledger()
            .await?
            .result
            .balance
            .get("0")
            .map(|hf| hf.to_string()),
        Some("5".to_string()),
        "the customer holds the HF it swapped HOT for"
    );

    // Paid out of that HF, so the customer can afford the other direction.
    let swap_out = commit(vec![(1, "2"), (0, "-2")]).await?.result;
    let special_agent = &test_env.agents[0];
    special_agent
        .initiate_credit_check(vec![lane_definition_id.clone()])
        .await?;
    let larger_swap_out = special_agent
        .create_commitment(CommitmentInput {
            counterparty: reserver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(1, "4"), (0, "-4")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;
    test_env.await_consistency().await?;

    reserver.create_accept(&swap_out).await?;
    reserve(&swap_out).await?;
    assert_eq!(
        base_unit_of(reserver).await?,
        "3",
        "the reserver's HF credit loses what the accepted swap out pays"
    );
    assert_refused(
        reserve(&larger_swap_out).await,
        "The total holds 3 of unit 0, less than the 4",
        "a swap out taking the total below zero",
    );

    Ok(())
}

/// Find the incoming RAVE transaction for the given smart agreement (ea_id).
/// In consolidated runs an agent may have multiple incoming RAVEs from different phases.
fn find_incoming_rave_for_agreement<'a>(
    incoming: &'a [Transaction],
    agreement_id: &ActionHashB64,
) -> Option<&'a Transaction> {
    incoming.iter().find(|tx| {
        matches!(
            &tx.details,
            TransactionDetails::RAVE {
                smart_agreement, ..
            } if smart_agreement == agreement_id
        )
    })
}

/// Assert that agent's current ledger equals baseline + delta (per-unit balance and fees).
async fn assert_ledger_after_delta(
    agent: &UnytAgent,
    baseline: &Ledger,
    delta: &Ledger,
) -> Result<()> {
    let current = agent.get_ledger().await?.result;
    // println!("current ledger: {:?}", current);
    // println!("baseline ledger: {:?}", baseline);
    // println!("delta ledger: {:?}", delta);
    let mut expected_balance = baseline.balance.clone();
    expected_balance
        .add(delta.balance.clone())
        .map_err(|e| anyhow::anyhow!("UnitMap add: {:?}", e))?;

    let mut expected_fees = baseline.fees_owed.clone();
    expected_fees
        .add(delta.fees_owed.clone())
        .map_err(|e| anyhow::anyhow!("UnitMap add fees: {:?}", e))?;

    let mut expected_proposed = baseline.proposed_balance.clone();
    expected_proposed
        .add(delta.proposed_balance.clone())
        .map_err(|e| anyhow::anyhow!("UnitMap add proposed: {:?}", e))?;

    // println!("expected balance: {:?}", expected_balance);
    assert_eq!(
        current.balance, expected_balance,
        "Balance mismatch for agent"
    );
    // println!("expected fees: {:?}", expected_fees);
    assert_eq!(
        current.fees_owed, expected_fees,
        "Fees owed mismatch for agent"
    );
    // println!("expected proposed: {:?}", expected_proposed);
    assert_eq!(
        current.proposed_balance, expected_proposed,
        "Proposed balance mismatch for agent"
    );

    Ok(())
}
