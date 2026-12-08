use anyhow::Result;
use sweettest::prelude::*;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn unyt_networks_bridging(#[case] arc_mode: ArcMode) -> Result<()> {
    println!("----------Starting unyt networks bridging test------------");
    // One shared in-process bootstrap + iroh relay across both bridged
    // networks and the bridge server. Network separation comes from each
    // TestEnv generating its own progenitor pubkey -> distinct DNA hash.
    let rendezvous = SweetLocalRendezvous::new().await;
    let mut yf_env = TestEnv::new_with_rendezvous(rendezvous.clone())
        .await
        .with_definition_window(TEST_WINDOW);
    yf_env.setup_test_env(1, arc_mode, None, None).await?;
    println!("----------yf_env setup complete------------");
    let alice_yf = &yf_env.agents[0];
    let mut hf_env = TestEnv::new_with_rendezvous(rendezvous.clone())
        .await
        .with_definition_window(TEST_WINDOW);
    hf_env.setup_test_env(1, arc_mode, None, None).await?;
    println!("----------hf_env setup complete------------");
    let alice_hf = &hf_env.agents[0];
    let bridge_server = UnytNetworkBridgingServer::new(
        alice_yf.dna.clone().unwrap(),
        alice_hf.dna.clone().unwrap(),
        rendezvous.clone(),
    )
    .await?;
    println!("----------Bridge_server setup complete------------");
    let bridge_yf = bridge_server.zome_calls_network_1();
    let (cla_yf, ba_yf) = setup_bridging_env(&yf_env, &bridge_yf, "_lane_bridging_yf").await?;
    bridge_yf.get_ledger().await?;

    // The global lane's credit limit adjustment raises credit only for that
    // lane's bridging agent or reserver. Alice running it through the stock
    // coordinator is refused; the bridge's own run is the deposit in `workflow`
    // below.
    sync_network(alice_yf, &bridge_yf).await;
    let not_the_bridge = alice_yf
        .execute_rave(RAVEExecuteInputs {
            ea_id: cla_yf,
            executor_inputs: serde_json::json!({ "call_method": "bridge" }),
            links: vec![],
            global_definition: definition_in_force(alice_yf).await?,
            lane_definitions: vec![],
            strategy: GetStrategy::Network,
        })
        .await;
    assert_refused(
        not_the_bridge,
        "Only the lane's Bridging Agent or Reserver can run the Credit Limit Adjustment EA",
        "a non-bridging agent running the global lane's credit limit adjustment",
    );
    // `()` is none of these externs' input, so a call the grant lets through
    // fails decoding it and runs nothing.
    let bridge_transactor = bridge_yf.cell.zome("transactor");
    for bridge_extern in [
        "__unyt_bridging_n2_oracle_deposit",
        "__forward_transfer_in_request",
        "__listening_for_transfer_in_request",
        "__notify_user_of_transfer_in_request",
    ] {
        let from_alice = bridge_yf
            .conductor
            .call_from_fallible::<_, ()>(
                &alice_yf.pubkey,
                None,
                &bridge_transactor,
                bridge_extern,
                (),
            )
            .await
            .map_err(anyhow::Error::from);
        assert_refused(from_alice, "BadCapGrant", bridge_extern);
        let from_bridge = bridge_yf
            .conductor
            .call_fallible::<_, ()>(&bridge_transactor, bridge_extern, ())
            .await
            .map_err(anyhow::Error::from);
        assert_refused(from_bridge, "Deserialize([192])", bridge_extern);
    }
    let bridge_hf = bridge_server.zome_calls_network_2();
    let (_cla_hf, ba_hf) =
        setup_bridging_env(&hf_env, &bridge_hf, "_lane_bridging_hf_2_yf").await?;
    bridge_hf.get_ledger().await?;

    // Withdraw from YF to HF Workflow:
    // Neither network pauses at `await_consistency`, so each keeps itself alive.
    keep_network_alive(yf_env.progenitor()).await?;
    keep_network_alive(hf_env.progenitor()).await?;
    workflow(
        UnitMap::from(vec![(0, "100")]),
        alice_yf,
        alice_hf,
        &bridge_yf,
        &bridge_hf,
        ba_yf.clone(),
        "0xholofuel_testnet".to_string(),
        "0xyolofuel_testnet".to_string(),
    )
    .await?;
    // verify the balances on the yolofuel network
    alice_yf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-101")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));
    bridge_yf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "100")],
        vec![],
        vec![],
        vec![],
    ));
    // verify the balances on the holofuel network
    bridge_hf.get_ledger().await?.expect_param(Ledger::new(
        vec![(1, "-100")],
        vec![],
        vec![],
        vec![],
    ));
    alice_hf.get_ledger().await?.expect_param(Ledger::new(
        vec![(1, "100")],
        vec![],
        vec![],
        vec![],
    ));

    // Withdraw  from HF to YF Workflow:
    workflow(
        UnitMap::from(vec![(0, "100")]),
        alice_hf,
        alice_yf,
        &bridge_hf,
        &bridge_yf,
        ba_hf,
        "0xyolofuel_testnet".to_string(),
        "0xholofuel_testnet".to_string(),
    )
    .await?;
    // verify the balances on the holofuel network
    // alice is sending hf to yf
    alice_hf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-101"), (1, "100")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));
    bridge_hf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "100"), (1, "-100")],
        vec![],
        vec![],
        vec![],
    ));

    bridge_yf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "100"), (1, "-100")],
        vec![],
        vec![],
        vec![],
    ));
    alice_yf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-101"), (1, "100")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));
    println!(
        "----------Confirmaion of hf agents balance and the hf bridge agents balance------------"
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn workflow(
    amount: UnitMap,
    withdrawer: &UnytAgent,
    depositor: &UnytAgent,
    bridge_withdrawen_network: &ZomeCallManager<'_>,
    bridge_deposited_network: &ZomeCallManager<'_>,
    bridging_agreement_withdrawen_network: ActionHash,
    // bridging_agreement_deposited_network: ActionHash,
    withdraw_contract_address: String,
    deposit_contract_address: String,
) -> Result<()> {
    println!("---------Deposit Workflow: Starting----------");
    // Withdraw from YF to HF Workflow:
    // On the YF network:
    // Step 1: requesting agent on the yolofuel network creates a parked spend to an agreement to initiate a withdrawal
    println!("----------Alice makes a request to withdraw from the YF network------------");
    withdrawer
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: bridging_agreement_withdrawen_network,
            executor: Some(bridge_withdrawen_network.pubkey.clone()),
            ct_role_id: Some("withdrawer".to_string()),
            amount,
            spender_payload: serde_json::json!({
                "withdraw_contract_address": withdraw_contract_address.clone(),
                "withdraw_to_address": depositor.pubkey.to_string(),
            }),
            lane_definitions: vec![],
        })
        .await?;
    // Wait for the withdraw-side bridge to actually see the parked spend.
    println!("----------Settling the withdraw network------------");
    sync_network(withdrawer, bridge_withdrawen_network).await;

    // Step 2:
    // We make a coustom zome call that will do the following
    // - bridge agent reads the parked links since its the executor of the agreement
    // - when it detects it will execute selected links
    // - makes a remote call to the bridge agent in the holofuel network to initiate deposit
    // - bridge agent in holofuel network creates a link to the credit limit adjustment agreement
    println!("----------Bridge agent in the YF network initiates the transfer to the HF network------------");
    let collected = bridge_withdrawen_network
        .schedule_unyt_bridging_n1_collect_withdrawals(UnytBridgingAgentInitiateInput {
            connect_bridge_agent: bridge_deposited_network.cell.agent_pubkey().clone(),
            connect_bridge_dna: bridge_deposited_network.cell.dna_hash().clone(),
            contract_address: deposit_contract_address.clone(),
        })
        .await?
        .result;
    assert_eq!(
        collected, "completed successfully",
        "withdraw-side bridge did not process the parked spend"
    );
    println!(
        "----------Confirmaion of yf agents balance and the yf bridge agents balance------------"
    );
    // // verify the balances on the yolofuel network
    // withdrawer.get_ledger().await?.expect_param(Ledger::new(
    //     vec![(0, "-101")],
    //     vec![],
    //     vec![(0, "1")],
    //     vec![],
    // ));
    // bridge_withdrawen_network
    //     .get_ledger()
    //     .await?
    //     .expect_param(Ledger::new(vec![(0, "100")], vec![], vec![], vec![]));
    println!("----------Second half: transferring within the Second network------------");
    // Step 3: deposit initiated in the holofuel network
    // call a coustom zome call that will do the following:
    // - execute the  credit limit adjustment agreement and initiate deposit
    let deposited = bridge_deposited_network
        .unyt_bridging_n2_initiate_deposit()
        .await?
        .result;
    assert_eq!(
        deposited, "completed successfully",
        "deposit-side bridge did not create the RAVE"
    );
    println!("----------Checking for incoming RAVEs------------");
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            if depositor.get_incoming_raves().await.unwrap().result.len() == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    })
    .await
    .unwrap();
    println!("agent pubkey: {}", depositor.pubkey);
    // - requestor checks node that it has running on the second network
    let incoming_raves = depositor.get_incoming_raves().await?.result;
    println!("Incoming RAVEs: {incoming_raves:?}");

    println!("----------Collecting from RAVE------------");
    // Step 4: it will find a RAVE to collect from. The collect deletes the
    // bridge's parked link, so the deposit network has to have settled too.
    sync_network(depositor, bridge_deposited_network).await;
    depositor
        .create_collect_from_rave(incoming_raves[0].clone())
        .await?;

    println!(
        "----------Confirmation of hf agents balance and the hf bridge agents balance------------"
    );
    // // verify the balances on the holofuel network
    // bridge_deposited_network
    //     .get_ledger()
    //     .await?
    //     .expect_param(Ledger::new(vec![(0, "-101")], vec![], vec![(0, "1")], vec![]));
    // depositor
    //     .get_ledger()
    //     .await?
    //     .expect_param(Ledger::new(vec![(0, "100")], vec![], vec![], vec![]));

    Ok(())
}

async fn setup_bridging_env(
    env: &TestEnv,
    bridging_agent: &ZomeCallManager<'_>,
    bridging_agreement_title: &str,
) -> Result<(ActionHash, ActionHash)> {
    let progenitor = env.progenitor();
    //
    // Setup credit limit adjustment RAVE
    // Index 1 mirrors the legacy `__system_credit_limit_adjustment_infra`
    // template (which hard-coded `unyt_index = "1"`).
    let credit_limit_adjustment = setup_credit_limit_adjustment(
        progenitor,
        &bridging_agent.pubkey,
        &bridging_agent.pubkey,
        1,
        Some("__system_credit_limit_adjustment"),
        None,
    )
    .await?;
    log::info!("CreditLimitAdjustment: {credit_limit_adjustment:?}");

    // Setup bridging agreement RAVE
    let bridging_agreement = setup_bridging_agreement(
        progenitor,
        &bridging_agent.pubkey,
        Some(bridging_agreement_title),
        None,
    )
    .await?;
    let global = progenitor.get_current_global_definition().await?.result;
    let mut updated_global = global.clone();
    updated_global.lane_def.rave_agreements.bridging_agreement =
        Some(bridging_agreement.clone().into());
    updated_global
        .lane_def
        .rave_agreements
        .credit_limit_adjustment = Some(credit_limit_adjustment.clone().into());
    updated_global.lane_def.special_agents.bridging_agent = AddressBook {
        pub_key: bridging_agent.pubkey.clone().into(),
        address_book_data: Value::Null,
    };

    progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: updated_global.into(),
            new_unit_definitions: vec![UnitDefinition {
                unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                    precision: Precision::DEFAULT,
                    is_external: true,
                }),
                unit_symbol: "MU".to_string(), // this would be YF or HF
                unit_name: "Mirrored Units".to_string(),
                unit_description: "mirrored unit".to_string(),
                unit_color: "#02b4b3".to_string(),
            }
            .into()],
            migration: None,
        })
        .await?;
    // The bridging agent this names is not the bridging agent until the terms in
    // force expire.
    await_terms(progenitor).await?;

    Ok((credit_limit_adjustment, bridging_agreement))
}
