use anyhow::Result;
use sweettest::prelude::*;

/// Full M-of-N migration test, staged as sub-cases along one set of conductors
/// (N=3 notaries, M=2):
///
/// 1. transactions on v1, fee gate (prepare refused while fees are owed);
/// 2. **staleness**: notaries approve the payload without signing it, n0 does
///    not attest the still-open chain, the agent transacts, and the stale close
///    is refused;
/// 3. **GD rotation**: the progenitor updates the closing notary list on
///    chain (no reinstall); the next prepare sees the rotated set, and the
///    rotated-out notary refuses to act;
/// 4. **happy path with substitution**: one listed notary has no reachable
///    node (a real key that never joined the network), its check fails,
///    another listed notary is used instead; close; two listed notaries each
///    attest the closed chain, and their signatures install v2 as
///    `init_properties` (opens at `init`), verify carried ledgers, resume
///    transacting;
/// 5. **forged opens**: an open attested by fewer notaries than the threshold,
///    and one whose signatures do not cover its payload, are refused at `init`.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn migration_full_flow(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new()
        .await
        .with_definition_window(TEST_WINDOW)
        .with_notary_count(3);
    test_env.setup_test_env(2, arc_mode, None, None).await?;

    let dna_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("dnas/alliance/workdir/alliance.dna");

    let n0_key = test_env.notaries[0].pubkey.clone();
    let n1_key = test_env.notaries[1].pubkey.clone();
    let n2_key = test_env.notaries[2].pubkey.clone();
    // The "non-responding notary": a genuine agent key with NO node behind it
    // (minted on a keystore, never joins the network). A close check sent to it
    // fails at the network layer, as it would for a notary whose machine is
    // offline.
    let ghost_key =
        holochain::sweettest::SweetAgents::one(test_env.progenitor().conductor.keystore()).await;
    let properties = serde_json::json!({
        "progenitor_pubkey": test_env.progenitor().pubkey.to_string(),
    });

    // The successor (v2) DNA every close binds to — computed up front (the close
    // now carries a target_dna_hash that must be in v1's upgrade_targets). The
    // hash is deterministic from the bundle + modifiers, so it matches the v2
    // cells installed later; the v1 source DNA is keyed into v2's
    // opening_predecessors.
    let v2_network_seed = "v2-migration-test".to_string();
    let v2_dna_hash = successor_dna_file(&dna_path, Some(&properties), &v2_network_seed)
        .await?
        .dna_hash()
        .clone();
    let v1_dna_hash = test_env.progenitor().dna_hash();

    // 1. v1 GlobalDefinition with the initial closing pair: {n0, n1}, M=2.
    //    (Rotated to {n0, ghost, n2} later: the rotation sub-case.)
    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        None,
        MigrationConfig {
            closing_notaries: vec![n0_key.clone(), n1_key.clone()],
            closing_threshold: 2,
            upgrade_targets: vec![v2_dna_hash.clone()],
            ..Default::default()
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;

    let smart_agreement = setup_test_smart_agreement(&test_env.notaries[0]).await?;

    // 2. Two transactions: spender -> receiver, 100 then 50.
    log::info!("First transaction...");
    transact(
        smart_agreement.clone(),
        &test_env.agents[0], // spender
        &test_env.notaries[0],
        &test_env.agents[1], // receiver
        UnitMap::from(vec![(0, "100")]),
        vec![],
    )
    .await?;

    test_env.agents[1]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "100")], vec![], vec![], vec![]));
    test_env.agents[0]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(
            vec![(0, "-101")],
            vec![],
            vec![(0, "1")],
            vec![],
        ));

    log::info!("Second transaction...");
    transact(
        smart_agreement.clone(),
        &test_env.agents[0],
        &test_env.notaries[0],
        &test_env.agents[1],
        UnitMap::from(vec![(0, "50")]),
        vec![],
    )
    .await?;

    test_env.agents[1]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "150")], vec![], vec![], vec![]));
    test_env.agents[0]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(
            vec![(0, "-151.5")],
            vec![],
            vec![(0, "1.5")],
            vec![],
        ));

    // 3. Fee gate: the spender cannot prepare a close while fees are owed.
    log::info!("Pre-migration checks...");
    let prepare_result = test_env.agents[0]
        .prepare_closing_summary(v2_dna_hash.clone())
        .await;
    assert!(
        prepare_result.is_err(),
        "Should not be able to prepare a close with fees owed"
    );

    let drop_result = test_env.agents[0].drop_off_fees().await?.result;
    log::info!("Drop off fees result: {}", drop_result);
    test_env.await_consistency().await?;

    // 4. Staleness: both notaries approve the payload and sign nothing; n0
    //    does not attest the chain while it is open; then the agent transacts,
    //    moving the chain past the prepared top.
    log::info!("Staleness sub-case: approve, transact, close must be refused...");
    let stale_prepared = test_env.agents[0]
        .prepare_closing_summary(v2_dna_hash.clone())
        .await?;
    assert_eq!(
        stale_prepared.closing_notaries,
        vec![n0_key.clone(), n1_key.clone()],
        "prepare must surface the GD's closing notaries"
    );
    assert_eq!(stale_prepared.closing_threshold, 2);
    for notary in &stale_prepared.closing_notaries {
        let verdict = test_env.agents[0]
            .request_close_check(migration::v0_2::CloseCheckRequest {
                notary: notary.clone(),
                payload: stale_prepared.payload.clone(),
            })
            .await?;
        assert!(
            matches!(verdict, migration::v0_2::CloseCheckResponse::Approved),
            "a listed notary must approve a payload matching the chain, got {verdict:?} from {notary:?}"
        );
    }
    let open_chain_attestation = test_env.notaries[0]
        .notary_attest_close(test_env.agents[0].pubkey.clone())
        .await?;
    assert!(
        matches!(
            open_chain_attestation,
            migration::v0_2::AttestCloseResponse::NoCloseFound
        ),
        "a notary must not attest a chain that has not closed, got {open_chain_attestation:?}"
    );

    log::info!("Third transaction (moves the chain past the prepared top)...");
    transact(
        smart_agreement.clone(),
        &test_env.agents[0],
        &test_env.notaries[0],
        &test_env.agents[1],
        UnitMap::from(vec![(0, "100")]),
        vec![],
    )
    .await?;

    let stale_close = test_env.agents[0]
        .close_agent_chain(stale_prepared.payload.clone())
        .await;
    assert_refused(
        stale_close,
        "Stale close",
        "a close whose chain moved since it was prepared",
    );

    // Recover: clear the third transaction's fees so the re-prepare succeeds.
    test_env.agents[0].drop_off_fees().await?;

    // 5. GD rotation: the progenitor updates the closing notary list on chain
    //    (no DNA reinstall): n1 rotates OUT; the ghost (a listed notary with
    //    no reachable node) and n2 rotate IN.
    log::info!("Rotating the closing notary set to {{n0, ghost, n2}}...");
    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        None,
        MigrationConfig {
            closing_notaries: vec![n0_key.clone(), ghost_key.clone(), n2_key.clone()],
            closing_threshold: 2,
            upgrade_targets: vec![v2_dna_hash.clone()],
            ..Default::default()
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;
    test_env.await_consistency().await?;

    // 6. Happy path: re-prepare against the rotated set, substitute past the
    //    unreachable ghost, close once n0 and the rotated-in n2 approve.
    log::info!("Re-preparing after staleness + rotation...");
    let prepared = test_env.agents[0]
        .prepare_closing_summary(v2_dna_hash.clone())
        .await?;
    assert_eq!(
        prepared.closing_notaries,
        vec![n0_key.clone(), ghost_key.clone(), n2_key.clone()],
        "prepare must surface the ROTATED closing notary set"
    );

    let check_with = |notary: AgentPubKey, payload: migration::v0_2::SummaryStatePayload| {
        let agent = &test_env.agents[0];
        async move {
            agent
                .request_close_check(migration::v0_2::CloseCheckRequest { notary, payload })
                .await
        }
    };

    // preview_migration_state at the extern boundary: pins the wire shape
    // (SummaryState decodes) and the plumbing back to the same generator
    // prepare used. A shape/plumbing check, not generator coverage (the
    // generator itself is pinned by the close validation below).
    let preview = test_env.agents[0].preview_migration_state().await?.result;
    assert_eq!(
        preview.closing_balance, prepared.payload.closing_state.closing_balance,
        "preview must mirror the prepared closing balance"
    );

    // Provenance guard: only the closing agent itself may ask about its own
    // payload. The receiver asking n0 to check the SPENDER's payload must be
    // refused outright (an error, not a verdict). The message fragment pins
    // the NOTARY's provenance check as the reason, since any transport failure
    // on the same call_remote path is also an Err.
    let foreign_request = test_env.agents[1]
        .request_close_check(migration::v0_2::CloseCheckRequest {
            notary: n0_key.clone(),
            payload: prepared.payload.clone(),
        })
        .await;
    assert_refused(
        foreign_request,
        "does not match the payload's agent",
        "notary check request over another agent's payload",
    );

    // Rotated out, n1 no longer acts as a notary, whatever the payload.
    let rotated_out = check_with(n1_key.clone(), prepared.payload.clone()).await?;
    assert!(
        matches!(
            rotated_out,
            migration::v0_2::CloseCheckResponse::NotAClosingNotary
        ),
        "a rotated-out notary must refuse before reading the chain, got {rotated_out:?}"
    );

    // A listed notary refuses a target the definition does not approve.
    let mut unapproved = prepared.payload.clone();
    unapproved.target_dna_hash = v1_dna_hash.clone();
    let unapproved_attempt = check_with(n0_key.clone(), unapproved).await?;
    assert!(
        matches!(
            unapproved_attempt,
            migration::v0_2::CloseCheckResponse::TargetNotApproved
        ),
        "a notary must refuse an unapproved target, got {unapproved_attempt:?}"
    );

    // A tampered payload is refused: the notary recomputes the close state
    // from the agent's chain, and a doctored balance cannot match.
    let mut tampered = prepared.payload.clone();
    tampered.closing_state.closing_balance = UnitMap::from(vec![(0, "999")]);
    let tampered_attempt = check_with(n0_key.clone(), tampered).await?;
    assert!(
        matches!(
            tampered_attempt,
            migration::v0_2::CloseCheckResponse::StateMismatch
        ),
        "a notary must refuse a payload that does not match the chain, got {tampered_attempt:?}"
    );

    let n0_verdict = check_with(n0_key.clone(), prepared.payload.clone()).await?;
    assert!(
        matches!(n0_verdict, migration::v0_2::CloseCheckResponse::Approved),
        "Expected n0 to approve, got {n0_verdict:?}"
    );
    // The unreachable notary must not approve: this is the substitution
    // trigger.
    let ghost_attempt = check_with(ghost_key.clone(), prepared.payload.clone()).await;
    assert!(
        !matches!(
            ghost_attempt,
            Ok(migration::v0_2::CloseCheckResponse::Approved)
        ),
        "an unreachable notary must not approve"
    );
    log::info!("ghost unresponsive as expected ({ghost_attempt:?}); substituting n2...");
    let n2_verdict = check_with(n2_key.clone(), prepared.payload.clone()).await?;
    assert!(
        matches!(n2_verdict, migration::v0_2::CloseCheckResponse::Approved),
        "Expected n2 (rotated-in notary) to approve, got {n2_verdict:?}"
    );

    log::info!("Closing the spender after 2-of-3 approvals...");
    test_env.agents[0]
        .close_agent_chain(prepared.payload.clone())
        .await?;

    // No spend validates after the close: the spender's own conductor refuses
    // one more on v1.
    let after_close = test_env.agents[0]
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: smart_agreement.clone(),
            executor: Some(test_env.notaries[0].pubkey.clone()),
            ct_role_id: None,
            amount: UnitMap::from(vec![(0, "1")]),
            spender_payload: json!({}),
            lane_definitions: vec![],
        })
        .await;
    assert_refused(
        after_close,
        "No more actions are allowed after a chain close",
        "a spend after the spender's close",
    );

    // 7. The other migrating agents close via the helper, which walks the
    //    rotated list and substitutes past the ghost the same way. Notaries
    //    and the progenitor stay open on v1: nothing in the flow requires them
    //    to close.
    log::info!("Closing fee_collector and receiver...");
    test_env
        .fee_collector()
        .close_after_notary_checks(v2_dna_hash.clone())
        .await?;
    test_env.agents[1]
        .close_after_notary_checks(v2_dna_hash.clone())
        .await?;

    // 8. Verify the spender's committed close.
    let close_state = test_env.agents[0].get_migration_close_state().await?.result;
    log::info!("Spender committed close: {:?}", close_state.close_action);

    assert_eq!(
        close_state.payload.closing_state.opening_balance,
        UnitMap::new(),
        "Opening balance should be empty (fresh chain, no prior migration)"
    );
    assert_eq!(
        close_state.payload.closing_state.closing_balance,
        UnitMap::from(vec![(0, "-252.5")]),
        "Closing balance should match ledger"
    );
    // spend_links: 3 transactions (parked spends) + 2 fee drop offs = 5
    assert_eq!(
        close_state
            .payload
            .closing_state
            .summary_tx
            .spend_links
            .len(),
        5,
        "Should have 5 spend_links (3 transactions + 2 fee drop offs)"
    );

    // Verify other agents' ledger state before migration: none of them spent
    // or received, so each ledger is empty.
    test_env
        .progenitor()
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));
    test_env
        .fee_collector()
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));
    test_env.notaries[0]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    // 9. Migration to v2. Each migrating agent's opening summary rides in
    //    install-time init_properties, so its chain opens at `init` with no
    //    post-install migration call. (n1/n2 stay v1-only; the ghost has no
    //    node at all.)
    log::info!("Starting migration to v2...");

    // 9a. Collect M attestations per migrating agent from nodes still serving
    //     v1, one each from n0's and n2's read of the closed chain, and
    //     combine them into the v2 install-time init_properties.
    //
    //     Warranted path: NOT reachable in a sweettest. A warrant needs an agent
    //     to author ops that fail integrity validation, and sweettest agents run
    //     the same validated coordinator, so the Warranted arms of
    //     notary_attest_close / notary_check_closing_summary (a thin mapping of
    //     holochain's get_agent_activity warrant reporting) have no automated
    //     coverage; the integrity unit tests cover the close VALIDATION
    //     rejections only.
    test_env.await_consistency().await?;
    let (fc_v1_migration_data, spender_v1_migration_data, receiver_v1_migration_data) = {
        let notary_v1 = |i: usize| {
            let notary = &test_env.notaries[i];
            notary.zome_calls_for_cell(notary.cell())
        };

        // An agent that never closed (the progenitor) has nothing to attest.
        let progenitor_fetch = notary_v1(0)
            .notary_attest_close(test_env.progenitor().pubkey.clone())
            .await?;
        assert!(
            matches!(
                progenitor_fetch,
                migration::v0_2::AttestCloseResponse::NoCloseFound
            ),
            "an unclosed agent must report NoCloseFound, got {progenitor_fetch:?}"
        );

        // Rotated out, n1 refuses to attest a close it would once have.
        let rotated_out = notary_v1(1)
            .notary_attest_close(test_env.agents[0].pubkey.clone())
            .await?;
        assert!(
            matches!(
                rotated_out,
                migration::v0_2::AttestCloseResponse::NotAClosingNotary
            ),
            "a rotated-out notary must refuse to attest, got {rotated_out:?}"
        );

        let attesters = [notary_v1(0), notary_v1(2)];
        let attest =
            |agent: AgentPubKey| ZomeCallManager::attested_migration_package(&attesters, agent);
        (
            attest(test_env.fee_collector().pubkey.clone()).await?,
            attest(test_env.agents[0].pubkey.clone()).await?,
            attest(test_env.agents[1].pubkey.clone()).await?,
        )
    };
    assert_eq!(
        spender_v1_migration_data.close_action, close_state.close_action,
        "the notaries attest the CloseChain the spender committed"
    );
    assert_eq!(
        spender_v1_migration_data
            .notary_signatures
            .iter()
            .map(|s| s.notary.clone())
            .collect::<Vec<_>>(),
        vec![n0_key.clone(), n2_key.clone()],
        "each attesting notary signs with its own key"
    );

    // Two forged opens for step 12, each on a key of its own: a refused `init`
    // leaves its cell unopened, and that key cannot install again without
    // forking its genesis. Rotated out, n1 is still a v1 agent: it closes, and
    // only n0 attests, one signature short of the threshold. The forger replays
    // the spender's attested close with the payload naming its own key.
    let n1 = &test_env.notaries[1];
    let n1_prepared = n1.prepare_closing_summary(v2_dna_hash.clone()).await?;
    for notary in [&n0_key, &n2_key] {
        let verdict = n1
            .request_close_check(migration::v0_2::CloseCheckRequest {
                notary: notary.clone(),
                payload: n1_prepared.payload.clone(),
            })
            .await?;
        assert!(
            matches!(verdict, migration::v0_2::CloseCheckResponse::Approved),
            "Expected {notary:?} to approve n1's close, got {verdict:?}"
        );
    }
    n1.close_agent_chain(n1_prepared.payload).await?;
    test_env.await_consistency().await?;
    let n1_attested_once = ZomeCallManager::attested_migration_package(
        &[test_env.notaries[0].zome_calls()],
        n1_key.clone(),
    )
    .await?;
    let forger =
        holochain::sweettest::SweetAgents::one(test_env.notaries[1].conductor.keystore()).await;
    let mut forger_replay = spender_v1_migration_data.clone();
    forger_replay.payload.agent_pubkey = forger.clone();

    // Captured before the install consumes the package: the B49 cross-check
    // below compares the new chain's committed agreement hashes against this
    // sorted set, and `OpenedAgreementState` returns them sorted too, so the two
    // compare as sets rather than as counts.
    let mut spender_carried_agreement_hashes: Vec<holochain::prelude::ActionHash> =
        spender_v1_migration_data
            .payload
            .closing_state
            .agreement_carry_forward
            .iter()
            .map(|c| c.smart_agreement_hash.clone())
            .collect();
    spender_carried_agreement_hashes.sort();

    // 9b. Install the v2 cells. The progenitor + notary install fresh — they
    //     establish/serve v2 but never migrate onto it (`None`). The migrating
    //     agents carry their opening summary as init_properties (`Some`); their
    //     `init` (triggered below, once the v2 GD exists) opens the chain.
    let notary_v2_cell = test_env.notaries[0]
        .install_v2_on_same_conductor(
            "notary-v2".to_string(),
            &dna_path,
            Some(properties.clone()),
            v2_network_seed.clone(),
            None,
        )
        .await?;
    let progenitor_v2_cell = test_env
        .progenitor
        .as_mut()
        .unwrap()
        .install_v2_on_same_conductor(
            "progenitor-v2".to_string(),
            &dna_path,
            Some(properties.clone()),
            v2_network_seed.clone(),
            None,
        )
        .await?;
    let fc_v2_cell = test_env
        .fee_collector
        .as_mut()
        .unwrap()
        .install_v2_on_same_conductor(
            "fee-collector-v2".to_string(),
            &dna_path,
            Some(properties.clone()),
            v2_network_seed.clone(),
            Some(fc_v1_migration_data),
        )
        .await?;
    let spender_v2_cell = test_env.agents[0]
        .install_v2_on_same_conductor(
            "spender-v2".to_string(),
            &dna_path,
            Some(properties.clone()),
            v2_network_seed.clone(),
            Some(spender_v1_migration_data),
        )
        .await?;
    let receiver_v2_cell = test_env.agents[1]
        .install_v2_on_same_conductor(
            "receiver-v2".to_string(),
            &dna_path,
            Some(properties.clone()),
            v2_network_seed.clone(),
            Some(receiver_v1_migration_data),
        )
        .await?;

    let under_threshold_v2_cell = test_env.notaries[1]
        .install_v2_on_same_conductor(
            "n1-v2".to_string(),
            &dna_path,
            Some(properties.clone()),
            v2_network_seed.clone(),
            Some(n1_attested_once),
        )
        .await?;
    let replayed_v2_cell = test_env.notaries[1]
        .install_v2_for(
            forger,
            "forger-v2".to_string(),
            &dna_path,
            Some(properties.clone()),
            v2_network_seed.clone(),
            Some(forger_replay),
        )
        .await?;

    // Network the v2 cells. Zero-arc spender/receiver contribute their
    // authored ops without their own DHT DBs needing to converge.
    let mut v2_full_arc_nodes: Vec<std::rc::Rc<holochain::sweettest::SweetCell>> = vec![
        std::rc::Rc::new(progenitor_v2_cell.clone()),
        std::rc::Rc::new(fc_v2_cell.clone()),
        std::rc::Rc::new(notary_v2_cell.clone()),
        // Full-arc members like any node, kept in sync until step 12 opens them.
        std::rc::Rc::new(under_threshold_v2_cell.clone()),
        std::rc::Rc::new(replayed_v2_cell.clone()),
    ];
    let mut v2_zero_arc_nodes: Vec<std::rc::Rc<holochain::sweettest::SweetCell>> = vec![];
    if arc_mode.is_zero() {
        v2_zero_arc_nodes.push(std::rc::Rc::new(spender_v2_cell.clone()));
        v2_zero_arc_nodes.push(std::rc::Rc::new(receiver_v2_cell.clone()));
    } else {
        v2_full_arc_nodes.push(std::rc::Rc::new(spender_v2_cell.clone()));
        v2_full_arc_nodes.push(std::rc::Rc::new(receiver_v2_cell.clone()));
    }
    test_env.rewire_topology(v2_full_arc_nodes, v2_zero_arc_nodes);

    // Switch the progenitor to its v2 cell now (a mutable borrow that ends
    // here) so the v2 GlobalDefinition setup below — which uses the default
    // cell via `test_env.progenitor()` — runs on v2. Doing it before the
    // zome-call managers are created avoids a borrow conflict.
    test_env
        .progenitor
        .as_mut()
        .unwrap()
        .switch_to_cell(progenitor_v2_cell.clone());

    let notary_v2_calls = test_env.notaries[0].zome_calls_for_cell(&notary_v2_cell);
    let progenitor_v2_calls = test_env
        .progenitor()
        .zome_calls_for_cell(&progenitor_v2_cell);
    let fc_v2_calls = test_env.fee_collector().zome_calls_for_cell(&fc_v2_cell);
    let spender_v2_calls = test_env.agents[0].zome_calls_for_cell(&spender_v2_cell);
    let receiver_v2_calls = test_env.agents[1].zome_calls_for_cell(&receiver_v2_cell);

    // Init the non-migrating v2 cells first: the progenitor, which writes the
    // v2 GD below, and the notary, which serves v2. Neither carries
    // init_properties, so this is a normal fresh init.
    notary_v2_calls.init().await?;
    progenitor_v2_calls.init().await?;

    test_env.await_consistency().await?;

    // Bootstrap the v2 GlobalDefinition (the progenitor's chain-start on v2).
    // Its opening pair mirrors the v1 closing pair: the v1 closing notaries'
    // signatures, fetched with the close, are what the v2 OpeningStateSummary
    // validator verifies. The progenitor does not migrate — it establishes
    // the GD instead. It must exist before any migrating agent inits, since
    // each opening summary is validated against it at `init`.
    log::info!("Setting up v2 global definition...");
    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        None,
        MigrationConfig {
            // A fresh successor has no successor of its own yet — closing
            // stays disabled until a real closing pair is rotated in.
            closing_notaries: vec![],
            closing_threshold: 0,
            upgrade_targets: vec![],
            // The opening trust mirrors the v1 closing pair (the rotated set),
            // keyed by the v1 source DNA the close came from.
            opening_predecessors: vec![PredecessorTrust {
                dna_hash: v1_dna_hash.clone(),
                notaries: vec![n0_key.clone(), ghost_key.clone(), n2_key.clone()],
                threshold: 2,
            }],
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;
    test_env.await_consistency().await?;

    // No-migration path: the progenitor installed fresh (no init_properties), so
    // its init runs normally and verify_if_migrated is false.
    assert!(
        !progenitor_v2_calls.verify_if_migrated().await?,
        "a fresh, non-migrating install must report not-migrated"
    );

    // Migrate fee_collector, then spender, then receiver — one at a time, letting
    // the network settle between each. The v2 GD now exists and is gossiped, so a
    // migrating cell's first zome call drives its `init`, which reads the
    // install-time init_properties and opens the migrated chain;
    // `verify_if_migrated` IS that first call, so it both triggers the migration
    // and confirms it. Staging the three (rather than firing all three inits
    // back-to-back) keeps their init-time opening summaries from cross-validating
    // while still in flight — the same single-agent settle the bridging migration
    // test relies on, repeated.
    log::info!("Migrating fee_collector at init...");
    assert!(
        fc_v2_calls.verify_if_migrated().await?,
        "fee_collector must be migrated at init via init_properties"
    );
    test_env.await_consistency().await?;

    log::info!("Migrating spender at init...");
    assert!(
        spender_v2_calls.verify_if_migrated().await?,
        "spender must be migrated at init via init_properties"
    );
    test_env.await_consistency().await?;

    // The open is the chain's first DNA-declared entry: before it sit only
    // genesis, the init capability grant and the spender's InitAgent link.
    let mut spender_v2_chain: Vec<Action> = test_env.agents[0]
        .conductor
        .raw_handle()
        .dump_full_cell_state(spender_v2_cell.cell_id(), None, None)
        .await?
        .source_chain_dump
        .records
        .into_iter()
        .map(|record| record.action)
        .collect();
    spender_v2_chain.sort_by_key(|action| action.action_seq());
    let declared: Vec<&Action> = spender_v2_chain
        .iter()
        .filter(|action| {
            matches!(action.entry_type(), Some(EntryType::App(_)))
                || matches!(action.data, ActionData::CreateLink(_))
        })
        .collect();
    let spender_key: AnyLinkableHash = test_env.agents[0].pubkey.clone().into();
    assert!(
        matches!(
            declared.first().map(|action| &action.data),
            Some(ActionData::CreateLink(link)) if link.target_address == spender_key
        ),
        "the spender's InitAgent link must be its first declared action: {declared:?}"
    );
    assert!(
        declared
            .get(1)
            .is_some_and(|action| migration::OpeningStateSummary::is_declared_by(action)),
        "the open must be the first entry after it: {declared:?}"
    );

    // B49: the new chain's COMMITTED agreement state, read back independently
    // of the carried package — the extern the headless-migrator's verify
    // cross-checks against (a count from the package alone is a
    // self-comparison). Identity + the exact agreement-hash SET must match what
    // the close carried.
    let opened = spender_v2_calls
        .get_opened_agreement_state()
        .await?
        .expect("a migrated chain must expose its opened agreement state");
    assert_eq!(opened.agent_pubkey, test_env.agents[0].pubkey);
    assert_eq!(opened.source_dna_hash, v1_dna_hash);
    assert_eq!(opened.target_dna_hash, v2_dna_hash);
    assert_eq!(
        opened.agreement_hashes, spender_carried_agreement_hashes,
        "committed agreement hashes must exactly match the carried summary's set \
         (a count-preserving substitution must not pass)"
    );

    log::info!("Migrating receiver at init...");
    assert!(
        receiver_v2_calls.verify_if_migrated().await?,
        "receiver must be migrated at init via init_properties"
    );
    test_env.await_consistency().await?;

    // 10. Verify ledger state is preserved on v2
    log::info!("Verifying post-migration ledger state...");

    let progenitor_ledger: Ledger = progenitor_v2_calls
        .call_transactor_zome("get_ledger", ())
        .await?;
    assert_eq!(
        progenitor_ledger,
        Ledger::new(vec![], vec![], vec![], vec![]),
        "Progenitor v2 ledger mismatch"
    );

    let fc_ledger: Ledger = fc_v2_calls.call_transactor_zome("get_ledger", ()).await?;
    assert_eq!(
        fc_ledger,
        Ledger::new(vec![], vec![], vec![], vec![]),
        "Fee collector v2 ledger mismatch"
    );

    let receiver_ledger: Ledger = receiver_v2_calls
        .call_transactor_zome("get_ledger", ())
        .await?;
    assert_eq!(
        receiver_ledger,
        Ledger::new(vec![(0, "250")], vec![], vec![], vec![]),
        "Receiver v2 ledger mismatch"
    );

    let spender_ledger: Ledger = spender_v2_calls
        .call_transactor_zome("get_ledger", ())
        .await?;
    assert_eq!(
        spender_ledger,
        Ledger::new(vec![(0, "-252.5")], vec![], vec![], vec![]),
        "Spender v2 ledger mismatch"
    );

    let notary_ledger: Ledger = notary_v2_calls
        .call_transactor_zome("get_ledger", ())
        .await?;
    assert_eq!(
        notary_ledger,
        Ledger::new(vec![], vec![], vec![], vec![]),
        "Notary v2 ledger mismatch"
    );

    // 11. Perform another transaction on v2 to verify continued operation
    log::info!("Post-migration transaction on v2...");

    // Switch agents to v2 cells for transact helper (topology already updated above).
    // The progenitor is already on its v2 cell (switched before GD setup).
    test_env.agents[0].switch_to_cell(spender_v2_cell);
    test_env.notaries[0].switch_to_cell(notary_v2_cell);
    test_env.agents[1].switch_to_cell(receiver_v2_cell);
    test_env
        .fee_collector
        .as_mut()
        .unwrap()
        .switch_to_cell(fc_v2_cell);

    let v2_smart_agreement = setup_test_smart_agreement(&test_env.notaries[0]).await?;

    transact(
        v2_smart_agreement,
        &test_env.agents[0],
        &test_env.notaries[0],
        &test_env.agents[1],
        UnitMap::from(vec![(0, "100")]),
        vec![],
    )
    .await?;

    test_env.agents[0]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(
            vec![(0, "-353.5")],
            vec![],
            vec![(0, "1")],
            vec![],
        ));
    test_env.agents[1]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "350")], vec![], vec![], vec![]));

    // 12. The forged opens are refused at `init`, where the honest ones above
    //     opened. Integrity checks the signatures against the v2 GD's opening
    //     pair (`verify_notary_threshold`, integrity/.../migration/mod.rs).
    test_env.await_consistency().await?;
    let n1 = &test_env.notaries[1];
    assert_refused(
        n1.zome_calls_for_cell(&under_threshold_v2_cell)
            .verify_if_migrated()
            .await,
        "Open carries 1 valid notary signature(s); the threshold is 2",
        "an open attested by one notary fewer than the threshold",
    );
    assert_refused(
        n1.zome_calls_for_cell(&replayed_v2_cell)
            .verify_if_migrated()
            .await,
        "Notary signature does not verify over the payload and close action",
        "an attested close rewritten to open another agent's chain",
    );

    log::info!("Migration test completed successfully!");

    test_env.shutdown().await?;
    Ok(())
}

/// Direct version SKIP (the headline of this feature, which `migration_full_flow`'s
/// single v1->v2 hop does not exercise): an agent on v1 migrates STRAIGHT to v3, past
/// the intermediate v2 — one close bound to v3 + one open on v3. v1's GD lists v3 in
/// `upgrade_targets`, and v3's GD trusts v1 DIRECTLY in `opening_predecessors`, so v2 is
/// never installed for the migrating agent. Proves the single-landing bind (the close's
/// `target_dna_hash` is v3, not the skipped v2) and the ledger carrying across the skip.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn migration_skip_v1_to_v3(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new()
        .await
        .with_definition_window(TEST_WINDOW)
        .with_notary_count(2);
    test_env.setup_test_env(2, arc_mode, None, None).await?;

    let dna_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("dnas/alliance/workdir/alliance.dna");

    let n0_key = test_env.notaries[0].pubkey.clone();
    let n1_key = test_env.notaries[1].pubkey.clone();
    let properties = serde_json::json!({
        "progenitor_pubkey": test_env.progenitor().pubkey.to_string(),
    });
    let v1_dna_hash = test_env.progenitor().dna_hash();

    // v2 + v3 hashes, deterministic from the bundle + seed (so they match the cells
    // installed later). v2 is the intermediate the agent SKIPS — it appears in v1's
    // upgrade_targets but is never installed; the close binds to v3.
    let v2_dna_hash = successor_dna_file(&dna_path, Some(&properties), "v2-skip-intermediate")
        .await?
        .dna_hash()
        .clone();
    let v3_network_seed = "v3-skip-target".to_string();
    let v3_dna_hash = successor_dna_file(&dna_path, Some(&properties), &v3_network_seed)
        .await?
        .dna_hash()
        .clone();

    // v1 GD: closing pair {n0,n1}/M2; upgrade_targets lists BOTH the intermediate v2 and
    // the further v3, so binding the close to v3 is a genuine skip (v2 was reachable, not
    // taken).
    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        None,
        MigrationConfig {
            closing_notaries: vec![n0_key.clone(), n1_key.clone()],
            closing_threshold: 2,
            upgrade_targets: vec![v2_dna_hash.clone(), v3_dna_hash.clone()],
            ..Default::default()
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;

    // Build a ledger on v1: spender -> receiver, 100.
    let smart_agreement = setup_test_smart_agreement(&test_env.notaries[0]).await?;
    transact(
        smart_agreement.clone(),
        &test_env.agents[0],
        &test_env.notaries[0],
        &test_env.agents[1],
        UnitMap::from(vec![(0, "100")]),
        vec![],
    )
    .await?;
    test_env.agents[0]
        .get_ledger()
        .await?
        .expect_param(Ledger::new(
            vec![(0, "-101")],
            vec![],
            vec![(0, "1")],
            vec![],
        ));

    // Close the spender, BOUND TO v3 (the skip target — not the intermediate v2).
    test_env.agents[0].drop_off_fees().await?;
    test_env.await_consistency().await?;
    test_env.agents[0]
        .close_after_notary_checks(v3_dna_hash.clone())
        .await?;

    // The committed close binds to v3 (single-landing) — NOT the skipped intermediate v2.
    let close_state = test_env.agents[0].get_migration_close_state().await?.result;
    assert_eq!(
        close_state.payload.target_dna_hash, v3_dna_hash,
        "the close must bind to the v3 skip target"
    );
    assert_eq!(
        close_state.payload.source_dna_hash, v1_dna_hash,
        "the close records v1 as its source"
    );
    assert_ne!(
        close_state.payload.target_dna_hash, v2_dna_hash,
        "the close must NOT bind to the skipped intermediate v2"
    );

    // Install v3 (NOT v2) for the progenitor (GD), fee_collector, notary, and
    // spender. The spender carries its v1 close as install-time init_properties,
    // so it opens on v3 at `init`.
    log::info!("Installing v3 — the intermediate v2 is never installed (the skip)...");

    // Both v1 notaries attest the spender's closed chain from nodes still
    // serving v1; their signatures become the spender's v3 install-time
    // init_properties.
    test_env.await_consistency().await?;
    let spender_v1_migration_data = {
        let notary_v1 = |i: usize| {
            let notary = &test_env.notaries[i];
            notary.zome_calls_for_cell(notary.cell())
        };
        ZomeCallManager::attested_migration_package(
            &[notary_v1(0), notary_v1(1)],
            test_env.agents[0].pubkey.clone(),
        )
        .await?
    };

    let notary_v3_cell = test_env.notaries[0]
        .install_v2_on_same_conductor(
            "notary-v3".to_string(),
            &dna_path,
            Some(properties.clone()),
            v3_network_seed.clone(),
            None,
        )
        .await?;
    let progenitor_v3_cell = test_env
        .progenitor
        .as_mut()
        .unwrap()
        .install_v2_on_same_conductor(
            "progenitor-v3".to_string(),
            &dna_path,
            Some(properties.clone()),
            v3_network_seed.clone(),
            None,
        )
        .await?;
    let fc_v3_cell = test_env
        .fee_collector
        .as_mut()
        .unwrap()
        .install_v2_on_same_conductor(
            "fee-collector-v3".to_string(),
            &dna_path,
            Some(properties.clone()),
            v3_network_seed.clone(),
            None,
        )
        .await?;
    let spender_v3_cell = test_env.agents[0]
        .install_v2_on_same_conductor(
            "spender-v3".to_string(),
            &dna_path,
            Some(properties.clone()),
            v3_network_seed.clone(),
            Some(spender_v1_migration_data),
        )
        .await?;

    // Network the v3 cells. A zero-arc spender contributes its authored ops
    // without its own DHT DB needing to converge.
    let mut v3_full_arc_nodes: Vec<std::rc::Rc<holochain::sweettest::SweetCell>> = vec![
        std::rc::Rc::new(progenitor_v3_cell.clone()),
        std::rc::Rc::new(fc_v3_cell.clone()),
        std::rc::Rc::new(notary_v3_cell.clone()),
    ];
    let mut v3_zero_arc_nodes: Vec<std::rc::Rc<holochain::sweettest::SweetCell>> = vec![];
    if arc_mode.is_zero() {
        v3_zero_arc_nodes.push(std::rc::Rc::new(spender_v3_cell.clone()));
    } else {
        v3_full_arc_nodes.push(std::rc::Rc::new(spender_v3_cell.clone()));
    }
    test_env.rewire_topology(v3_full_arc_nodes, v3_zero_arc_nodes);

    // Switch the progenitor to v3 before the GD setup (which uses the default cell).
    test_env
        .progenitor
        .as_mut()
        .unwrap()
        .switch_to_cell(progenitor_v3_cell.clone());

    let notary_v3_calls = test_env.notaries[0].zome_calls_for_cell(&notary_v3_cell);
    let progenitor_v3_calls = test_env
        .progenitor()
        .zome_calls_for_cell(&progenitor_v3_cell);
    let fc_v3_calls = test_env.fee_collector().zome_calls_for_cell(&fc_v3_cell);
    let spender_v3_calls = test_env.agents[0].zome_calls_for_cell(&spender_v3_cell);
    // Init the non-migrating cells first (the progenitor writes the v3 GD below).
    // The spender migrates at `init` below, once that GD exists.
    notary_v3_calls.init().await?;
    progenitor_v3_calls.init().await?;
    fc_v3_calls.init().await?;
    test_env.await_consistency().await?;

    // v3 GD: opening_predecessors trusts v1 DIRECTLY (no v2 entry) — this is what lets a
    // v1 close open on v3 in one hop (the open side of the skip).
    log::info!("Setting up v3 global definition (trusts v1 directly)...");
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
                notaries: vec![n0_key.clone(), n1_key.clone()],
                threshold: 2,
            }],
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;
    test_env.await_consistency().await?;

    // Migrate the spender v1 -> v3 (skipping v2): its first zome call drives
    // `init`, which reads the install-time init_properties (the v1 close) and
    // opens on v3 in one hop. `verify_if_migrated` below IS that first call.
    log::info!("Migrating the spender v1 -> v3 (skipping v2) at init...");

    // The spender is migrated on v3, and its v1 ledger carried across the skip.
    assert!(
        spender_v3_calls.verify_if_migrated().await?,
        "the spender must be migrated on v3 after opening its v1 close (the skip)"
    );
    let spender_v3_ledger: Ledger = spender_v3_calls
        .call_transactor_zome("get_ledger", ())
        .await?;
    assert_eq!(
        spender_v3_ledger,
        Ledger::new(vec![(0, "-101")], vec![], vec![], vec![]),
        "the v1 ledger must carry forward to v3 across the skip"
    );

    log::info!("v1 -> v3 skip migration completed successfully!");
    test_env.shutdown().await?;
    Ok(())
}

/// init FAILS when the successor GlobalDefinition has not synced. A migrating
/// install whose v2 GD does not yet exist must error at `init` rather than come
/// up open-but-unmigrated: this is what makes a too-early install retriable, as
/// the install side reinstalls once the GD has gossiped in. It omits the v2
/// `setup_global_definition_*`, and its error assertion pins that as the cause.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn migration_init_fails_without_successor_gd(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new()
        .await
        .with_definition_window(TEST_WINDOW)
        .with_notary_count(1);
    test_env.setup_test_env(1, arc_mode, None, None).await?;

    let dna_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("dnas/alliance/workdir/alliance.dna");
    let properties = serde_json::json!({
        "progenitor_pubkey": test_env.progenitor().pubkey.to_string(),
    });
    let n0_key = test_env.notaries[0].pubkey.clone();

    let v2_seed = "v2-missing-gd".to_string();
    let v2_dna_hash = successor_dna_file(&dna_path, Some(&properties), &v2_seed)
        .await?
        .dna_hash()
        .clone();

    // v1 GD with a 1-of-1 closing pair so the spender can close, bound to v2.
    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        None,
        MigrationConfig {
            closing_notaries: vec![n0_key.clone()],
            closing_threshold: 1,
            upgrade_targets: vec![v2_dna_hash.clone()],
            ..Default::default()
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;
    test_env.await_consistency().await?;

    // The spender closes its (empty) chain, bound to v2 — no transaction needed.
    test_env.agents[0]
        .close_after_notary_checks(v2_dna_hash.clone())
        .await?;

    // The notary attests the spender's closed v1 chain: the v2 install-time
    // init_properties.
    test_env.await_consistency().await?;
    let spender_v1_migration_data = {
        let notary_v1_cell = test_env.notaries[0].cell();
        let notary_v1_calls = test_env.notaries[0].zome_calls_for_cell(notary_v1_cell);
        ZomeCallManager::attested_migration_package(
            &[notary_v1_calls],
            test_env.agents[0].pubkey.clone(),
        )
        .await?
    };

    // Install the spender's v2 cell carrying the close, plus a v2 notary to serve
    // the v2 DHT — but never establish the v2 GlobalDefinition. The notary inits
    // fresh (no GD created), so the migrating init's GD lookup gets a definitive
    // "no GlobalDefinition", not a not-yet-gossiped miss.
    let notary_v2_cell = test_env.notaries[0]
        .install_v2_on_same_conductor(
            "notary-v2".to_string(),
            &dna_path,
            Some(properties.clone()),
            v2_seed.clone(),
            None,
        )
        .await?;
    let spender_v2_cell = test_env.agents[0]
        .install_v2_on_same_conductor(
            "spender-v2".to_string(),
            &dna_path,
            Some(properties.clone()),
            v2_seed.clone(),
            Some(spender_v1_migration_data),
        )
        .await?;

    // rewire_topology also re-points the progenitor/fee-collector — the
    // canonical-topology invariant this block previously missed, leaving
    // `test_env.await_consistency()` (which delegates to the progenitor)
    // waiting on the v1 lists instead of the v2 DHT it means to settle.
    let mut v2_full_arc_nodes: Vec<std::rc::Rc<holochain::sweettest::SweetCell>> =
        vec![std::rc::Rc::new(notary_v2_cell.clone())];
    let mut v2_zero_arc_nodes: Vec<std::rc::Rc<holochain::sweettest::SweetCell>> = vec![];
    if arc_mode.is_zero() {
        v2_zero_arc_nodes.push(std::rc::Rc::new(spender_v2_cell.clone()));
    } else {
        v2_full_arc_nodes.push(std::rc::Rc::new(spender_v2_cell.clone()));
    }
    test_env.rewire_topology(v2_full_arc_nodes, v2_zero_arc_nodes);

    let notary_v2_calls = test_env.notaries[0].zome_calls_for_cell(&notary_v2_cell);
    let spender_v2_calls = test_env.agents[0].zome_calls_for_cell(&spender_v2_cell);

    // The notary establishes the v2 DHT but no GD; let it settle so the migrating
    // init's lookup gets a definitive "no GlobalDefinition" answer.
    notary_v2_calls.init().await?;
    test_env.await_consistency().await?;

    // The migrating spender's first call drives its `init`, which cannot resolve
    // the absent successor GD and fails, so the install is retriable.
    // Assert on the canonical absence message: `get_current_global_definition`
    // emits "No Global Definition found ..." only when none is in effect for the
    // current timestamp — a transient network/host error at the same lookup reads
    // differently — so this pins the missing-GD reason, not merely "init failed".
    let err = format!(
        "{:?}",
        spender_v2_calls
            .verify_if_migrated()
            .await
            .expect_err("a migrating init must fail when the successor GlobalDefinition is absent")
    );
    assert!(
        err.contains("No Global Definition found"),
        "init must fail specifically because no successor GD is in effect, but the error was: {err}"
    );

    test_env.shutdown().await?;
    Ok(())
}

/// E (chain-closure semantics): once an agreement's **authorized executor**
/// closes their chain (e.g. to migrate away), other agents must be refused when
/// trying to park a new link to that agreement — the parked link could never be
/// executed. Exercises the `assert_agent_active` gate in
/// `handle_create_parked_link`. A refused parked spend leaves the spender's
/// chain as it was, though the call drops off fees and runs a credit check first.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn parking_blocked_after_executor_closes(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new()
        .await
        .with_definition_window(TEST_WINDOW)
        .with_notary_count(1);
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    // A dummy successor for the close to bind to — this test never opens on v2,
    // it only proves parking is refused after a close, so any DNA in
    // upgrade_targets (distinct from this one) works.
    let parking_target = holochain::prelude::DnaHash::from_raw_36(vec![9; 36]);

    // A closing pair must exist before any chain can close: 1-of-1 with the
    // test's single notary.
    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        Some(vec![fee_percent(0, 1, "1")]),
        MigrationConfig {
            closing_notaries: vec![test_env.notaries[0].pubkey.clone()],
            closing_threshold: 1,
            upgrade_targets: vec![parking_target.clone()],
            ..Default::default()
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;
    test_env.await_consistency().await?;

    let executor = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let requestor = &test_env.agents[2];

    // Agreement whose authorized executor is agents[0].
    let smart_agreement = setup_aggregate_requests(executor, spender).await?;
    test_env.await_consistency().await?;

    let park_input = || CreateParkedLinkInput {
        ea_id: smart_agreement.clone(),
        executor: executor.pubkey.clone().into(),
        parked_link_type: ParkedLinkType::ParkedData((
            ParkedData {
                ct_role_id: "requestor".to_string(),
                amount: Some(UnitMap::from(vec![(0, "100")])),
                payload: json!({
                    "receiver": requestor.pubkey.to_string(),
                    "work_proof": "test data"
                }),
            },
            true,
        )),
    };
    let spend_input = || CreateParkedSpendInput {
        ea_id: smart_agreement.clone(),
        executor: Some(executor.pubkey.clone()),
        ct_role_id: None,
        amount: UnitMap::from(vec![(0, "100")]),
        spender_payload: Value::Null,
        lane_definitions: vec![],
    };

    // Sanity: parking succeeds while the executor's chain is open.
    requestor.create_parked_link(park_input()).await?;
    spender.create_parked_spend(spend_input()).await?;
    test_env.await_consistency().await?;

    // The executor closes their chain, as when migrating away.
    executor
        .close_after_notary_checks(parking_target.clone())
        .await?;
    test_env.await_consistency().await?;

    // A new park to the same agreement must now be refused: the authorized
    // executor's chain is closed, so the link could never be executed.
    let Err(refusal) = requestor.create_parked_link(park_input()).await else {
        panic!("parking to an agreement whose executor has closed their chain must fail");
    };
    assert!(
        format!("{refusal:?}").contains("has closed their chain"),
        "{refusal:?}"
    );

    assert_eq!(
        spender.get_ledger().await?.result.fees_owed,
        UnitMap::from(vec![(0, "1")]),
        "the spender's fees are at their trigger, so the next spend drops them off"
    );
    let chain_before = spender.source_chain().await?.len();
    let spent = spender.create_parked_spend(spend_input()).await;
    assert_eq!(
        spender.source_chain().await?.len(),
        chain_before,
        "a refused parked spend leaves no fee drop-off or credit check on the chain"
    );
    assert_refused(
        spent,
        "has closed their chain",
        "a parked spend to an agreement whose executor has closed their chain",
    );

    test_env.shutdown().await?;
    Ok(())
}

/// A reclaim of a rejected commitment does not give back the fee it charged, so
/// once a collection has paid that fee the agent owes nothing and can close.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn a_reclaim_after_a_fee_collection_still_closes(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new()
        .await
        .with_definition_window(TEST_WINDOW)
        .with_notary_count(1);
    test_env.setup_test_env(2, arc_mode, None, None).await?;

    let target = holochain::prelude::DnaHash::from_raw_36(vec![9; 36]);
    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        None,
        MigrationConfig {
            closing_notaries: vec![test_env.notaries[0].pubkey.clone()],
            closing_threshold: 1,
            upgrade_targets: vec![target.clone()],
            ..Default::default()
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;
    test_env.await_consistency().await?;

    let spender = &test_env.agents[0];
    let receiver = &test_env.agents[1];

    let commitment = spender
        .create_commitment(CommitmentInput {
            counterparty: receiver.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-100")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;
    spender.drop_off_fees().await?;
    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-101")],
        vec![],
        vec![],
        vec![],
    ));
    test_env.await_consistency().await?;

    let rejection = receiver.create_reject_proposal(&commitment).await?.result;
    test_env.await_consistency().await?;
    spender.create_reclaim_balance(&rejection).await?;

    spender
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "-1")], vec![], vec![], vec![]));

    spender.close_after_notary_checks(target).await?;
    let closed = spender.get_migration_close_state().await?.result;
    assert_eq!(
        closed.payload.closing_state.closing_balance,
        UnitMap::from(vec![(0, "-1")])
    );

    test_env.shutdown().await?;
    Ok(())
}

/// B54: migration trust has ONE write channel — the top-level
/// `InitializeGlobalDefinition.migration` override. The GD-write extern
/// ignores the entry's own `global_definition.migration`, so a caller that
/// populates that (obvious) field would silently lose their config; the
/// extern instead rejects it loudly. A read-modify-write caller that
/// round-trips the CURRENT config unchanged stays accepted.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn gd_write_rejects_wrong_channel_migration_config(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new()
        .await
        .with_definition_window(TEST_WINDOW)
        .with_notary_count(1);
    test_env.setup_test_env(1, arc_mode, None, None).await?;

    // A real migration window, written through the correct channel (the
    // helper rides the top-level override).
    let n0_key = test_env.notaries[0].pubkey.clone();
    let target = holochain::prelude::DnaHash::from_raw_36(vec![7; 36]);
    setup_global_definition_with_migration_window(
        test_env.progenitor(),
        test_env.fee_collector(),
        None,
        None,
        MigrationConfig {
            closing_notaries: vec![n0_key.clone()],
            closing_threshold: 1,
            upgrade_targets: vec![target.clone()],
            ..Default::default()
        },
        TEST_WINDOW,
    )
    .await?;
    await_terms(test_env.progenitor()).await?;
    test_env.await_consistency().await?;

    let current = test_env
        .progenitor()
        .get_current_global_definition()
        .await?
        .result;
    assert_eq!(
        current.migration.closing_threshold, 1,
        "the window must have been written via the override"
    );

    // Round-trip write: the nested field carries the UNCHANGED current config
    // (what any get-modify-write caller naturally holds) — accepted, and the
    // config is preserved.
    let round_trip: GlobalDefinition = current.clone().into();
    test_env
        .progenitor()
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: round_trip,
            new_unit_definitions: vec![],
            migration: None,
        })
        .await?
        .expect();
    test_env.await_consistency().await?;
    let after = test_env
        .progenitor()
        .get_current_global_definition()
        .await?
        .result;
    assert_eq!(
        after.migration, current.migration,
        "a round-trip write preserves the migration config"
    );

    // Wrong channel: a nested config that DIFFERS from the current one, with
    // no override — the silent-drop mistake B54 closes. Must fail loudly.
    let mut wrong_channel: GlobalDefinition = after.into();
    wrong_channel.migration.closing_threshold = 0;
    wrong_channel.migration.closing_notaries = vec![];
    let err = match test_env
        .progenitor()
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: wrong_channel,
            new_unit_definitions: vec![],
            migration: None,
        })
        .await
    {
        Ok(_) => panic!("a nested migration write must be rejected, not silently dropped"),
        Err(e) => format!("{e:?}"),
    };
    assert!(
        err.contains("top-level"),
        "the rejection must point at the right channel, got: {err}"
    );

    test_env.shutdown().await?;
    Ok(())
}
