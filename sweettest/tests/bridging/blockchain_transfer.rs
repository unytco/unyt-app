use anyhow::Result;
use holochain::prelude::{ActionHash, GetStrategy};
use rave_engine::types::{entries::*, Ledger, UnitMap};
use serde_json::json;
use sweettest::prelude::*;

// =============================================================================
// Test
// =============================================================================

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn blockchain_transfer(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    log::info!("Test environment setup");
    let oracle = &test_env.agents[0];
    let bridging_agent = &test_env.agents[1];
    let client = &test_env.agents[2];
    let progenitor = test_env.progenitor();
    let global_definition = test_env.global_definition.clone().unwrap();
    let vault = bridge_lock_vault()?;

    let _ = client.get_ledger().await?;

    let credit_limit_adjustment = setup_credit_limit_adjustment(
        progenitor,
        &bridging_agent.pubkey,
        &oracle.pubkey,
        1,
        None,
        None,
    )
    .await?;
    log::info!("CreditLimitAdjustment: {credit_limit_adjustment:?}");

    let bridging_agreement =
        setup_bridging_agreement(progenitor, &bridging_agent.pubkey, None, None).await?;
    log::info!("Bridging agreement: {bridging_agreement:?}");

    let mut admitting_anyone: SmartAgreement = progenitor
        .get_smart_agreement(&credit_limit_adjustment)
        .await?
        .result
        .into();
    for role in &mut admitting_anyone.roles {
        role.qualification = RoleQualification::Any;
    }
    let admitting_anyone = progenitor
        .create_smart_agreement(admitting_anyone)
        .await?
        .expect();
    assert_refused(
        progenitor
            .initialize_lane(
                test_lane_definition_with_rave_agreements(
                    bridging_agent,
                    admitting_anyone,
                    Some(bridging_agreement.clone().into()),
                )
                .await?,
            )
            .await,
        "does not list the agents its oracle role admits",
        "a lane naming a credit limit adjustment any agent may park a deposit to",
    );

    let lane_def = test_lane_definition_with_rave_agreements(
        bridging_agent,
        credit_limit_adjustment.clone(),
        Some(bridging_agreement.clone().into()),
    )
    .await?;

    progenitor.initialize_lane(lane_def).await?;

    let lanes = progenitor.get_all_lane().await?.result;
    assert_eq!(lanes.len(), 1);

    let lane_definition_hash: ActionHash = lanes[0]
        .definition
        .as_ref()
        .unwrap()
        .definition_hash
        .clone()
        .into();

    let bridging_agreement_hash: ActionHash = lanes[0]
        .definition
        .as_ref()
        .unwrap()
        .rave_agreements
        .bridging_agreement
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("No bridging agreement set for this lane"))?
        .clone()
        .into();

    let client_encoded = client.pubkey.to_string();

    // ========== Scenario 1: Deposit Only ==========
    // Lock-watcher detects two blockchain deposits, bridge service processes
    // them in a single unified execution with no pending withdrawals.

    log::info!("=== Scenario 1: Deposit Only ===");

    test_env.await_consistency().await?;
    assert_refused(
        lock_watcher_create_parked_link(
            client,
            &credit_limit_adjustment,
            &bridging_agent.pubkey,
            &[("100", vault.as_str(), client_encoded.as_str())],
        )
        .await,
        "is not authorized for role oracle",
        "a deposit proof from an agent the adjustment does not list as its oracle",
    );

    lock_watcher_create_parked_link(
        oracle,
        &credit_limit_adjustment,
        &bridging_agent.pubkey,
        &[
            ("100", vault.as_str(), client_encoded.as_str()),
            ("50", vault.as_str(), client_encoded.as_str()),
        ],
    )
    .await?;

    bridge_service_process_deposits(
        bridging_agent,
        &bridging_agent.pubkey,
        &credit_limit_adjustment,
        &bridging_agreement_hash,
        std::slice::from_ref(&lane_definition_hash),
        vec![
            json!({
                "method": "deposit",
                "contract_address": vault,
                "amount": "100",
                "depositor_wallet_address": client_encoded
            }),
            json!({
                "method": "deposit",
                "contract_address": vault,
                "amount": "50",
                "depositor_wallet_address": client_encoded
            }),
        ],
        UnitMap::from(vec![(1, "150")]),
    )
    .await?;

    let rave = bridge_service_execute_bridging_rave(
        bridging_agent,
        bridging_agreement_hash.clone(),
        vec![lane_definition_hash.clone()],
        serde_json::Map::new(),
    )
    .await?;

    let computed = rave
        .output
        .computed_values
        .as_ref()
        .expect("computed_values should be present");
    assert_eq!(computed["coupons"], json!({}));

    let incoming_raves = client.get_incoming_raves().await?.result;
    assert_eq!(incoming_raves.len(), 1);
    client
        .create_collect_from_rave(incoming_raves[0].clone())
        .await?;

    let _client_ledger = client.get_ledger().await?.expect_param(Ledger::new(
        vec![(1, "150")],
        vec![],
        vec![],
        vec![],
    ));

    // ========== Scenario 2: Combined Deposit + Withdrawal ==========
    // A client withdrawal request is pending while a new deposit arrives.
    // The bridge service processes both atomically in a single execution.

    log::info!("=== Scenario 2: Combined Deposit + Withdrawal ===");

    tokio::time::sleep(tokio::time::Duration::from_secs(2)).await;

    let withdraw_to = "0x0000000000000000000000000000000000000000";
    let withdraw_link_hash = client_request_withdrawal(
        client,
        &bridging_agreement_hash,
        &bridging_agent.pubkey,
        UnitMap::from(vec![(1, "100")]),
        &vault,
        withdraw_to,
        vec![lane_definition_hash.clone()],
    )
    .await?;
    log::info!("Withdrawal link hash: {withdraw_link_hash:?}");

    let parked = signer_reads_standing(oracle, &withdraw_link_hash, |standing| match standing {
        ParkedLinkStanding::Parked(withdrawal) => Some(withdrawal),
        _ => None,
    })
    .await?;
    assert_eq!(parked.amount, UnitMap::from(vec![(1, "100")]));
    let TransactionDetails::ParkedSpend {
        attached_payload, ..
    } = &parked.details
    else {
        panic!("a withdrawal is a parked spend, not {:?}", parked.details);
    };
    assert_eq!(attached_payload["withdraw_to_address"], withdraw_to);

    lock_watcher_create_parked_link(
        oracle,
        &credit_limit_adjustment,
        &bridging_agent.pubkey,
        &[("50", vault.as_str(), client_encoded.as_str())],
    )
    .await?;

    bridge_service_process_deposits(
        bridging_agent,
        &bridging_agent.pubkey,
        &credit_limit_adjustment,
        &bridging_agreement_hash,
        std::slice::from_ref(&lane_definition_hash),
        vec![json!({
            "method": "deposit",
            "contract_address": vault,
            "amount": "50",
            "depositor_wallet_address": client_encoded
        })],
        UnitMap::from(vec![(1, "50")]),
    )
    .await?;

    let coupons = bridge_service_scan_withdrawals_and_generate_coupons(std::slice::from_ref(
        &withdraw_link_hash,
    ));

    let rave = bridge_service_execute_bridging_rave(
        bridging_agent,
        bridging_agreement_hash.clone(),
        vec![lane_definition_hash.clone()],
        coupons,
    )
    .await?;
    log::info!("Unified bridging RAVE executed successfully");

    signer_reads_standing(oracle, &withdraw_link_hash, |standing| {
        (standing == ParkedLinkStanding::Unparked).then_some(())
    })
    .await?;

    let computed = rave
        .output
        .computed_values
        .as_ref()
        .expect("computed_values should be present");
    assert_eq!(
        computed["coupons"],
        json!({ withdraw_link_hash.to_string(): "placeholder_coupon" })
    );
    assert_eq!(
        rave.required_inputs.recorded_input("coupons"),
        Some(&json!([{ "data": "placeholder_coupon", "link_hash": withdraw_link_hash }]))
    );

    let allocations = rave
        .output
        .unyt_allocation
        .as_ref()
        .expect("unyt_allocation should be present");
    let withdrawal_alloc = allocations
        .iter()
        .find(|a| a.sources.contains(&withdraw_link_hash))
        .expect("should have an allocation sourced from the withdrawal link");
    assert_eq!(withdrawal_alloc.amounts, UnitMap::from(vec![(1, "100")]));

    let carryover = rave
        .output
        .carryover
        .as_ref()
        .expect("carryover should be present");
    assert_eq!(carryover, &json!({ vault.as_str(): "100" }));

    let incoming_raves = client.get_incoming_raves().await?.result;
    assert_eq!(incoming_raves.len(), 1);
    client
        .create_collect_from_rave(incoming_raves[0].clone())
        .await?;

    // Client: had 150, withdrew 100, got 50 more deposit = 100
    let _client_ledger = client.get_ledger().await?.expect_param(Ledger::new(
        vec![(1, "100")],
        vec![],
        vec![],
        vec![],
    ));

    // Bridging agent: issued 200 total in credit limit RAVEs
    let _bridging_ledger = bridging_agent.get_ledger().await?.expect_param(Ledger::new(
        vec![(1, "-200")],
        vec![],
        vec![],
        vec![],
    ));

    let _oracle_ledger =
        oracle
            .get_ledger()
            .await?
            .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    // ========== Scenario 3: Coupons of withdrawals the run leaves parked ==========
    // Coupons are made for all three withdrawals. The run pays one, rejects one
    // from a vault with no balance, and is not handed the third. Only the paid
    // one's coupon is recorded.

    log::info!("=== Scenario 3: Coupons of withdrawals the run leaves parked ===");

    let mut withdrawals = vec![];
    for contract_address in [
        vault.as_str(),
        "0x1111111111111111111111111111111111111111",
        vault.as_str(),
    ] {
        withdrawals.push(
            client_request_withdrawal(
                client,
                &bridging_agreement_hash,
                &bridging_agent.pubkey,
                UnitMap::from(vec![(1, "10")]),
                contract_address,
                withdraw_to,
                vec![lane_definition_hash.clone()],
            )
            .await?,
        );
    }
    let [paid, rejected, held] =
        <[ActionHashB64; 3]>::try_from(withdrawals.clone()).expect("three withdrawals");

    let handed = await_value_visible(
        "the withdrawals parked to the bridging agent",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            let parked = bridging_agent
                .zome_calls()
                .get_parked_links_by_ea(bridging_agreement_hash.clone())
                .await?
                .result;
            let handed: Vec<Transaction> = parked
                .into_iter()
                .filter(|link| link.id == paid || link.id == rejected)
                .collect();
            (handed.len() == 2)
                .then_some(handed)
                .ok_or_else(|| anyhow::anyhow!("the bridging agent does not hold both yet"))
        },
    )
    .await?;
    signer_reads_standing(oracle, &held, |standing| match standing {
        ParkedLinkStanding::Parked(_) => Some(()),
        _ => None,
    })
    .await?;

    let rave = bridging_agent
        .execute_rave(RAVEExecuteInputs {
            ea_id: bridging_agreement_hash.clone(),
            executor_inputs: json!({
                "coupons": bridge_service_scan_withdrawals_and_generate_coupons(&withdrawals)
            }),
            links: handed,
            global_definition: global_definition.clone(),
            lane_definitions: vec![lane_definition_hash.clone()],
            strategy: GetStrategy::Local,
        })
        .await?
        .result
        .0;

    assert_eq!(
        rave.required_inputs.recorded_input("coupons"),
        Some(&json!([{ "data": "placeholder_coupon", "link_hash": paid }]))
    );
    assert_eq!(
        rave.output
            .computed_values
            .as_ref()
            .map(|computed| &computed["coupons"]),
        Some(&json!({ paid.to_string(): "placeholder_coupon" }))
    );
    signer_reads_standing(oracle, &paid, |standing| {
        (standing == ParkedLinkStanding::Unparked).then_some(())
    })
    .await?;
    for left in [&rejected, &held] {
        signer_reads_standing(oracle, left, |standing| match standing {
            ParkedLinkStanding::Parked(_) => Some(()),
            _ => None,
        })
        .await?;
    }

    test_env.shutdown().await?;

    Ok(())
}

// =============================================================================
// Helper functions that mirror the bridge service operations.
// Each function represents what a specific service component does, making the
// test serve as documentation for the expected service flow.
// =============================================================================

/// Mirrors lock-watcher / orchestrator: batches all detected and confirmed
/// blockchain deposits into ONE `create_parked_link` on the credit limit EA
/// with an array of proof_of_deposit objects.
///
/// See: bridge-orchestrator/src/orchestrator.rs `run_bridge_cycle` step 2
async fn lock_watcher_create_parked_link(
    oracle: &impl TransactorZomeCalls,
    credit_limit_ea: &ActionHash,
    bridging_agent_pubkey: &AgentPubKey,
    deposits: &[(&str, &str, &str)], // (amount, contract_address, depositor_wallet_address)
) -> Result<()> {
    let proofs: Vec<serde_json::Value> = deposits
        .iter()
        .map(|(amount, contract_address, depositor)| {
            json!({
                "method": "deposit",
                "contract_address": contract_address,
                "amount": amount,
                "depositor_wallet_address": depositor
            })
        })
        .collect();

    let mut total_amount = UnitMap::new();
    for (amount, _, _) in deposits {
        total_amount.add(UnitMap::from(vec![(1, *amount)]))?;
    }

    oracle
        .create_parked_link(CreateParkedLinkInput {
            ea_id: credit_limit_ea.clone(),
            executor: Some(bridging_agent_pubkey.clone()),
            parked_link_type: ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: "oracle".to_string(),
                    amount: Some(total_amount),
                    payload: json!({ "proof_of_deposit": proofs }),
                },
                true,
            )),
        })
        .await?;
    Ok(())
}

/// Mirrors bridge-orchestrator deposit processing: consume all pending oracle
/// parked links on the credit limit EA, then create a deposit spend
/// (ParkedSpendCredit) on the bridging EA with the aggregated proof of deposit.
///
/// In the real service, `deposit_proofs` and `total_deposit_amount` are extracted
/// from the parked links read back via `get_parked_links_by_ea`. In the test we
/// pass them directly since we know what the oracle created.
///
/// See: bridge-orchestrator/src/orchestrator.rs `process_lock_initiate_deposit`
async fn bridge_service_process_deposits(
    bridging_agent: &impl TransactorZomeCalls,
    bridging_agent_pubkey: &AgentPubKey,
    credit_limit_ea: &ActionHash,
    bridging_ea: &ActionHash,
    lane_definitions: &[ActionHash],
    deposit_proofs: Vec<serde_json::Value>,
    total_deposit_amount: UnitMap,
) -> Result<()> {
    bridging_agent
        .execute_rave(RAVEExecuteInputs {
            ea_id: credit_limit_ea.clone(),
            executor_inputs: json!({ "call_method": "bridge" }),
            links: vec![],
            global_definition: definition_in_force(bridging_agent).await?,
            lane_definitions: lane_definitions.to_vec(),
            strategy: GetStrategy::Local,
        })
        .await?;

    bridging_agent
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: bridging_ea.clone(),
            executor: Some(bridging_agent_pubkey.clone()),
            ct_role_id: Some("bridging_agent".to_string()),
            amount: total_deposit_amount,
            spender_payload: json!({
                "proof_of_deposit": deposit_proofs,
            }),
            lane_definitions: lane_definitions.to_vec(),
        })
        .await?;

    Ok(())
}

/// Mirrors the bridge-orchestrator's coupon flow: scan the bridging EA for
/// pending withdrawal links (ParkedSpendBalance), then generate a signed coupon
/// for each one.
///
/// In the real service (see bridge-orchestrator/src/coupon_flow.rs `run_cycle`
/// and orchestrator.rs `process_coupon_execute_rave`), this involves:
/// 1. `get_parked_links_by_ea` on the bridging EA to find ParkedSpendBalance links
/// 2. For each withdrawal, extract `withdraw_to_address` and `amount`
/// 3. Call `generate_coupon(amount, recipient, signer_context)` using the
///    signer's private key (see bridge-orchestrator/src/signer.rs)
/// 4. The coupon is a signed message the client uses to claim funds on-chain
///
/// In the test we use placeholder coupon values. The shape is what matters:
/// `{ "<link_hash>": "<coupon_string>" }`, one entry per withdrawal.
///
/// NOTE for orchestrator update: the current coupon flow processes withdrawals
/// one at a time with `call_method: "withdraw"` and a single `coupon` string.
/// After the unified agreement change, it should instead batch-scan all pending
/// withdrawals, generate a coupon for each, build the full coupons map, and pass
/// it to `bridge_service_execute_bridging_rave`.
fn bridge_service_scan_withdrawals_and_generate_coupons(
    withdrawal_link_hashes: &[ActionHashB64],
) -> serde_json::Map<String, serde_json::Value> {
    let mut coupons = serde_json::Map::new();
    for hash in withdrawal_link_hashes {
        coupons.insert(hash.to_string(), json!("placeholder_coupon"));
    }
    coupons
}

/// Mirrors the unified bridging RAVE execution: a single `execute_rave` call
/// that consumes ALL pending links on the bridging EA -- both deposit
/// (ParkedSpendCredit) and withdrawal (ParkedSpendBalance) -- atomically.
///
/// `links: vec![]` means "use all parked links on this EA".
/// `coupons` is the map of `{ withdrawal_link_hash: coupon_string }` built by
/// the coupon scanning step. Empty map `{}` for deposit-only executions.
async fn bridge_service_execute_bridging_rave(
    bridging_agent: &impl TransactorZomeCalls,
    bridging_ea: ActionHash,
    lane_definitions: Vec<ActionHash>,
    coupons: serde_json::Map<String, serde_json::Value>,
) -> Result<RAVE> {
    let rave_result = bridging_agent
        .execute_rave(RAVEExecuteInputs {
            ea_id: bridging_ea,
            executor_inputs: json!({ "coupons": serde_json::Value::Object(coupons) }),
            links: vec![],
            global_definition: definition_in_force(bridging_agent).await?,
            lane_definitions,
            strategy: GetStrategy::Local,
        })
        .await?;
    Ok(rave_result.result.0)
}

/// Mirrors the coupon signer's standing check, from a cell that does not
/// execute the withdrawal.
async fn signer_reads_standing<T>(
    signer: &impl TransactorZomeCalls,
    withdrawal: &ActionHashB64,
    expected: impl Fn(ParkedLinkStanding) -> Option<T>,
) -> Result<T> {
    await_value_visible(
        "the withdrawal's standing",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            let standing = signer
                .zome_calls()
                .get_parked_link_standing(withdrawal.clone().into())
                .await?
                .result;
            expected(standing.clone())
                .ok_or_else(|| anyhow::anyhow!("the standing is {standing:?}"))
        },
    )
    .await
}

/// Mirrors what the client / UI does to request a withdrawal: create a
/// ParkedSpendBalance on the bridging EA. Returns the link hash, which the
/// bridge service uses as the key in the coupons map.
async fn client_request_withdrawal(
    client: &impl TransactorZomeCalls,
    bridging_ea: &ActionHash,
    bridging_agent_pubkey: &AgentPubKey,
    amount: UnitMap,
    contract_address: &str,
    withdraw_to_address: &str,
    lane_definitions: Vec<ActionHash>,
) -> Result<ActionHashB64> {
    let link_hash = client
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: bridging_ea.clone(),
            executor: Some(bridging_agent_pubkey.clone()),
            ct_role_id: Some("withdrawer".to_string()),
            amount,
            spender_payload: json!({
                "withdraw_contract_address": contract_address,
                "withdraw_to_address": withdraw_to_address,
            }),
            lane_definitions,
        })
        .await?
        .result;
    Ok(link_hash)
}

/// A bridging agent keeps bridging across a DNA migration, against the real
/// bridging agreement. Three assertions over one migration: the close captures
/// the agreement's `carryover`, the successor pulls it back through
/// `GetCarryForward`, and the agent can then take a new deposit.
///
/// The arithmetic lands on the gate's boundary, which is what production hits.
/// With 100 deposited on each side:
///   carried balance -100, v2 spend -100           => net -200
///   limit dropped: 0 (base) + 100 (v2 adjustment) => 100, and 100 - 200 < 0, refused
///   limit carried: 100 + 100                      => 200, and 200 - 200 == 0, allowed
/// `check_credit_limit` gates on `credit_limit + net_balance >= 0`, so a carried
/// limit clears by exactly zero. No fee muddies it: the GD charges unit index 0
/// and the bridge moves index 1.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn migration_round_trips_bridging_agreement_carryover(
    #[case] arc_mode: ArcMode,
) -> Result<()> {
    let mut test_env = TestEnv::new()
        .await
        .with_definition_window(TEST_WINDOW)
        .with_notary_count(1);
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    let dna_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("dnas/alliance/workdir/alliance.dna");
    let properties = serde_json::json!({
        "progenitor_pubkey": test_env.progenitor().pubkey.to_string(),
    });

    // agents[0]=oracle, agents[1]=bridging_agent, agents[2]=client.
    let oracle_key = test_env.agents[0].pubkey.clone();
    let bridging_key = test_env.agents[1].pubkey.clone();
    let client_encoded = test_env.agents[2].pubkey.to_string();
    let vault = bridge_lock_vault()?;
    let v1_notaries = vec![test_env.notaries[0].pubkey.clone()];
    // The successor (v2) DNA this close binds to — computed up front (the close
    // now carries a target_dna_hash that must be in v1's upgrade_targets). The
    // hash is deterministic from the bundle + modifiers, so it matches the v2
    // cells installed after the close; the v1 source DNA is keyed into v2's
    // opening_predecessors.
    let v2_seed = "v2-bridging-migration".to_string();
    let v2_dna_hash = successor_dna_file(&dna_path, Some(&properties), &v2_seed)
        .await?
        .dna_hash()
        .clone();
    let v1_dna_hash = test_env.progenitor().dna_hash();

    // ---- v1: set up the bridge and accumulate carryover via one deposit ----
    let V1BridgeState {
        credit_limit_agreement: v1_credit_agreement_id,
        bridging_agreement: v1_agreement_id,
        carryover: v1_carryover,
    } = drive_bridge_deposit_once(
        &test_env.agents[0],
        &test_env.agents[1],
        test_env.progenitor(),
        &client_encoded,
    )
    .await?;
    log::info!("v1 bridging carryover: {v1_carryover:?}");
    assert!(
        !v1_carryover
            .as_object()
            .map(|m| m.is_empty())
            .unwrap_or(true),
        "v1 carryover should record the deposited contract balance"
    );

    close_bridging_agent_on_v1(&mut test_env, &v1_notaries, &v2_dna_hash).await?;

    // Capture: the close summary records the agreement's carryover, keyed by the
    // agreement's action hash.
    let bridging_close = test_env.agents[1].get_migration_close_state().await?.result;
    let captured = bridging_close
        .payload
        .closing_state
        .agreement_carry_forward
        .iter()
        .find(|a| a.smart_agreement_hash == v1_agreement_id)
        .expect("bridging agreement carry-forward must be captured at close");
    assert_eq!(
        captured.carryover, v1_carryover,
        "captured carry-forward must match the v1 bridge state"
    );
    // Pinned at the capture, so a later failure is the pull and not this.
    let captured_limit = bridging_close
        .payload
        .closing_state
        .agreement_carry_forward
        .iter()
        .find(|a| a.smart_agreement_hash == v1_credit_agreement_id)
        .expect("the credit-limit adjustment's carry-forward must be captured at close");
    assert_eq!(
        captured_limit.credit_limit,
        Some(UnitMap::from(vec![(1, "100")])),
        "the close must capture the limit the v1 adjustment accumulated"
    );

    open_bridging_agent_on_v2(
        &mut test_env,
        arc_mode,
        &dna_path,
        &properties,
        &v2_seed,
        &bridging_key,
        &v1_dna_hash,
        &v1_notaries,
    )
    .await?;

    // ---- v2: re-establish the bridge, reusing the v2 GD (with notary_agents) ----
    // Both agreements are re-published with GetCarryForward(v1 hash) in place of
    // their GetPreviousExecution rule, so their first run pulls the migrated
    // value rather than starting empty.
    let v2_credit = setup_credit_limit_adjustment(
        test_env.progenitor(),
        &bridging_key,
        &oracle_key,
        1,
        None,
        Some(&v1_credit_agreement_id),
    )
    .await?;
    let v2_bridging_agreement = setup_bridging_agreement(
        test_env.progenitor(),
        &bridging_key,
        None,
        Some(&v1_agreement_id),
    )
    .await?;
    let lane_def = test_lane_definition_with_rave_agreements(
        &test_env.agents[1],
        v2_credit.clone(),
        Some(v2_bridging_agreement.clone().into()),
    )
    .await?;
    test_env.progenitor().initialize_lane(lane_def).await?;

    let v2_lanes = test_env.progenitor().get_all_lane().await?.result;
    let v2_lane_hash: ActionHash = v2_lanes[0]
        .definition
        .as_ref()
        .unwrap()
        .definition_hash
        .clone()
        .into();
    let v2_bridging_hash: ActionHash = v2_lanes[0]
        .definition
        .as_ref()
        .unwrap()
        .rave_agreements
        .bridging_agreement
        .as_ref()
        .unwrap()
        .clone()
        .into();

    // No new deposit, so the state output here is purely what the pull recovered.
    // A fresh chain without the pull would start empty.
    let v2_rave = bridge_service_execute_bridging_rave(
        &test_env.agents[1],
        v2_bridging_hash.clone(),
        vec![v2_lane_hash.clone()],
        serde_json::Map::new(),
    )
    .await?;

    let v2_carryover = v2_rave
        .output
        .carryover
        .clone()
        .expect("v2 bridging RAVE should carry state");
    log::info!("v2 bridging carryover (post-migration): {v2_carryover:?}");

    assert_eq!(
        v2_carryover, v1_carryover,
        "v2 first execution must recover the migrated v1 bridge state via GetCarryForward"
    );

    // ---- the credit-limit half of the same cutover ----
    // The agent left v1 at -100, exactly its limit. The balance carries either
    // way, so a fresh deposit only clears if the limit carried with it.
    lock_watcher_create_parked_link(
        &test_env.agents[0],
        &v2_credit,
        &bridging_key,
        &[("100", vault.as_str(), &client_encoded)],
    )
    .await?;

    // Runs the credit-limit adjustment and THEN creates the parked spend, which is
    // the call the validator refuses.
    let deposit = bridge_service_process_deposits(
        &test_env.agents[1],
        &bridging_key,
        &v2_credit,
        &v2_bridging_hash,
        std::slice::from_ref(&v2_lane_hash),
        vec![json!({"method":"deposit","contract_address":vault,"amount":"100","depositor_wallet_address":client_encoded})],
        UnitMap::from(vec![(1, "100")]),
    )
    .await;

    assert!(
        deposit.is_ok(),
        "a migrated bridging agent must be able to take a deposit; a refusal here \
         means its v1 credit limit was dropped at the close while its negative \
         balance carried: {:?}",
        deposit.err()
    );

    let _v2_bridging_ledger = test_env.agents[1]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(1, "-200")], vec![], vec![], vec![]));

    test_env.shutdown().await?;
    Ok(())
}

/// Clears fees, opens the v1 closing window (1-of-1 with the test's single
/// notary), and closes the bridging agent's chain against `v2_dna_hash`. Only the
/// bridging agent closes; the notary, progenitor, fee collector and oracle keep
/// serving v1.
async fn close_bridging_agent_on_v1(
    test_env: &mut TestEnv,
    v1_notaries: &[AgentPubKey],
    v2_dna_hash: &DnaHash,
) -> Result<()> {
    for i in 0..3 {
        let _ = test_env.agents[i].drop_off_fees().await;
    }
    let _ = test_env.progenitor().drop_off_fees().await;
    let _ = test_env.fee_collector().drop_off_fees().await;
    let _ = test_env.notaries[0].drop_off_fees().await;

    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        None,
        MigrationConfig {
            closing_notaries: v1_notaries.to_vec(),
            closing_threshold: 1,
            upgrade_targets: vec![v2_dna_hash.clone()],
            ..Default::default()
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;
    test_env.await_consistency().await?;

    test_env.agents[1]
        .close_after_notary_checks(v2_dna_hash.clone())
        .await?;
    Ok(())
}

/// Installs the v2 cells, networks them, establishes the v2 GlobalDefinition, and
/// opens the bridging agent on it. Every agent is left switched to its v2 cell, so
/// the `&UnytAgent` helpers run against v2 afterwards.
///
/// The bridging agent alone carries its v1 close as install-time `init_properties`
/// and migrates at `init`; everyone else installs fresh. `verify_if_migrated` is
/// deliberately its first zome call, since that call is what drives `init`.
#[allow(clippy::too_many_arguments)]
async fn open_bridging_agent_on_v2(
    test_env: &mut TestEnv,
    arc_mode: ArcMode,
    dna_path: &std::path::Path,
    properties: &serde_json::Value,
    v2_seed: &str,
    bridging_key: &AgentPubKey,
    v1_dna_hash: &DnaHash,
    v1_notaries: &[AgentPubKey],
) -> Result<()> {
    test_env.await_consistency().await?;
    let bridging_v1_migration_data = {
        let notary_v1_cell = test_env.notaries[0].cell();
        let notary_v1_calls = test_env.notaries[0].zome_calls_for_cell(notary_v1_cell);
        ZomeCallManager::attested_migration_package(&[notary_v1_calls], bridging_key.clone())
            .await?
    };

    let notary_v2 = test_env.notaries[0]
        .install_v2_on_same_conductor(
            "notary-v2".to_string(),
            dna_path,
            Some(properties.clone()),
            v2_seed.to_string(),
            None,
        )
        .await?;
    let progenitor_v2 = test_env
        .progenitor
        .as_mut()
        .unwrap()
        .install_v2_on_same_conductor(
            "progenitor-v2".to_string(),
            dna_path,
            Some(properties.clone()),
            v2_seed.to_string(),
            None,
        )
        .await?;
    let fc_v2 = test_env
        .fee_collector
        .as_mut()
        .unwrap()
        .install_v2_on_same_conductor(
            "fc-v2".to_string(),
            dna_path,
            Some(properties.clone()),
            v2_seed.to_string(),
            None,
        )
        .await?;
    let oracle_v2 = test_env.agents[0]
        .install_v2_on_same_conductor(
            "oracle-v2".to_string(),
            dna_path,
            Some(properties.clone()),
            v2_seed.to_string(),
            None,
        )
        .await?;
    let bridging_v2 = test_env.agents[1]
        .install_v2_on_same_conductor(
            "bridging-v2".to_string(),
            dna_path,
            Some(properties.clone()),
            v2_seed.to_string(),
            Some(bridging_v1_migration_data),
        )
        .await?;

    // Zero-arc oracle/bridging contribute their authored ops without their own DHT
    // DBs needing to converge.
    let mut v2_full_arc_nodes: Vec<std::rc::Rc<holochain::sweettest::SweetCell>> = vec![
        std::rc::Rc::new(progenitor_v2.clone()),
        std::rc::Rc::new(fc_v2.clone()),
        std::rc::Rc::new(notary_v2.clone()),
    ];
    let mut v2_zero_arc_nodes: Vec<std::rc::Rc<holochain::sweettest::SweetCell>> = vec![];
    if arc_mode.is_zero() {
        v2_zero_arc_nodes.push(std::rc::Rc::new(oracle_v2.clone()));
        v2_zero_arc_nodes.push(std::rc::Rc::new(bridging_v2.clone()));
    } else {
        v2_full_arc_nodes.push(std::rc::Rc::new(oracle_v2.clone()));
        v2_full_arc_nodes.push(std::rc::Rc::new(bridging_v2.clone()));
    }
    test_env.rewire_topology(v2_full_arc_nodes, v2_zero_arc_nodes);

    // The progenitor must be on v2 before it establishes the v2 GlobalDefinition.
    test_env
        .progenitor
        .as_mut()
        .unwrap()
        .switch_to_cell(progenitor_v2.clone());

    let notary_v2_calls = test_env.notaries[0].zome_calls_for_cell(&notary_v2);
    let progenitor_v2_calls = test_env.progenitor().zome_calls_for_cell(&progenitor_v2);
    let fc_v2_calls = test_env.fee_collector().zome_calls_for_cell(&fc_v2);
    let oracle_v2_calls = test_env.agents[0].zome_calls_for_cell(&oracle_v2);
    let bridging_v2_calls = test_env.agents[1].zome_calls_for_cell(&bridging_v2);

    // The non-migrating cells init first, so the GD exists before the bridging
    // agent's own init reads it.
    notary_v2_calls.init().await?;
    progenitor_v2_calls.init().await?;
    fc_v2_calls.init().await?;
    oracle_v2_calls.init().await?;
    test_env.await_consistency().await?;

    // The opening pair mirrors the v1 closing pair: the v1 notary's signature,
    // fetched with the close, is what the v2 validator verifies.
    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        None,
        MigrationConfig {
            closing_notaries: vec![],
            closing_threshold: 0,
            upgrade_targets: vec![],
            opening_predecessors: vec![PredecessorTrust {
                dna_hash: v1_dna_hash.clone(),
                notaries: v1_notaries.to_vec(),
                threshold: 1,
            }],
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;
    test_env.await_consistency().await?;

    assert!(
        bridging_v2_calls.verify_if_migrated().await?,
        "bridging agent must be migrated at init via init_properties"
    );
    test_env.await_consistency().await?;

    test_env.notaries[0].switch_to_cell(notary_v2);
    test_env
        .fee_collector
        .as_mut()
        .unwrap()
        .switch_to_cell(fc_v2);
    test_env.agents[0].switch_to_cell(oracle_v2);
    test_env.agents[1].switch_to_cell(bridging_v2);

    Ok(())
}

/// What one v1 deposit leaves for the successor chain to point at: the two
/// agreements whose state has to survive the cutover, and the bridge state the
/// pull is checked against.
struct V1BridgeState {
    credit_limit_agreement: ActionHash,
    bridging_agreement: ActionHash,
    carryover: serde_json::Value,
}

/// Drives one deposit batch through the bridging agreement.
async fn drive_bridge_deposit_once(
    oracle: &UnytAgent,
    bridging_agent: &UnytAgent,
    progenitor: &UnytAgent,
    client_encoded: &str,
) -> Result<V1BridgeState> {
    let bridging_key = bridging_agent.pubkey.clone();
    let vault = bridge_lock_vault()?;
    let credit =
        setup_credit_limit_adjustment(progenitor, &bridging_key, &oracle.pubkey, 1, None, None)
            .await?;
    let agreement = setup_bridging_agreement(progenitor, &bridging_key, None, None).await?;
    let lane_def = test_lane_definition_with_rave_agreements(
        bridging_agent,
        credit.clone(),
        Some(agreement.clone().into()),
    )
    .await?;
    progenitor.initialize_lane(lane_def).await?;

    let lanes = progenitor.get_all_lane().await?.result;
    let lane_hash: ActionHash = lanes[0]
        .definition
        .as_ref()
        .unwrap()
        .definition_hash
        .clone()
        .into();
    let bridging_hash: ActionHash = lanes[0]
        .definition
        .as_ref()
        .unwrap()
        .rave_agreements
        .bridging_agreement
        .as_ref()
        .unwrap()
        .clone()
        .into();

    lock_watcher_create_parked_link(
        oracle,
        &credit,
        &bridging_key,
        &[("100", vault.as_str(), client_encoded)],
    )
    .await?;
    bridge_service_process_deposits(
        bridging_agent,
        &bridging_key,
        &credit,
        &bridging_hash,
        std::slice::from_ref(&lane_hash),
        vec![json!({"method":"deposit","contract_address":vault,"amount":"100","depositor_wallet_address":client_encoded})],
        UnitMap::from(vec![(1, "100")]),
    )
    .await?;
    let rave = bridge_service_execute_bridging_rave(
        bridging_agent,
        bridging_hash,
        vec![lane_hash],
        serde_json::Map::new(),
    )
    .await?;
    let carryover = rave
        .output
        .carryover
        .clone()
        .expect("bridging RAVE should carry state");
    Ok(V1BridgeState {
        credit_limit_agreement: credit,
        bridging_agreement: rave.smart_agreement.clone(),
        carryover,
    })
}
