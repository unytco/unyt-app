use anyhow::Result;
use sweettest::prelude::*;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn infra_networks_bridging(#[case] arc_mode: ArcMode) -> Result<()> {
    println!("----------Starting unyt networks bridging test------------");
    // One shared in-process bootstrap + iroh relay across both bridged
    // networks and the bridge server. Network separation comes from each
    // TestEnv generating its own progenitor pubkey -> distinct DNA hash.
    let rendezvous = SweetLocalRendezvous::new().await;
    let mut im_env = TestEnv::new_with_rendezvous(rendezvous.clone())
        .await
        .with_definition_window(TEST_WINDOW);
    im_env.setup_test_env(1, arc_mode, None, None).await?;
    println!("----------im_env setup complete------------");
    let alice_im = &im_env.agents[0];
    let mut hf_env = TestEnv::new_with_rendezvous(rendezvous.clone())
        .await
        .with_definition_window(TEST_WINDOW);
    hf_env.setup_test_env(1, arc_mode, None, None).await?;
    println!("----------hf_env setup complete------------");
    let alice_hf = &hf_env.agents[0];
    let bridge_server = UnytNetworkBridgingServer::new(
        alice_im.dna.clone().unwrap(),
        alice_hf.dna.clone().unwrap(),
        rendezvous.clone(),
    )
    .await?;
    println!("----------Bridge_server setup complete------------");
    let bridge_im = bridge_server.zome_calls_network_1();
    let (_gd_im, _cla_im, ba_im) =
        setup_bridging_env(&im_env, &bridge_im, "_lane_bridging_infra", 1).await?;
    bridge_im.get_ledger().await?;
    let bridge_hf = bridge_server.zome_calls_network_2();
    let (_gd_hf, _cla_hf, ba_hf) =
        setup_bridging_env(&hf_env, &bridge_hf, "_lane_bridging_hf_2_infra", 0).await?;
    bridge_hf.get_ledger().await?;

    // Withdraw from im to HF Workflow:
    // Neither network pauses at `await_consistency`, so each keeps itself alive.
    keep_network_alive(im_env.progenitor()).await?;
    keep_network_alive(hf_env.progenitor()).await?;
    workflow(
        UnitMap::from(vec![(0, "100")]),
        alice_hf,
        alice_im,
        &bridge_hf,
        &bridge_im,
        ba_hf.clone(),
        "0xholofuel_testnet".to_string(),
        "0xholofuel_testnet".to_string(),
    )
    .await?;
    // verify the balances on the holofuel network
    alice_hf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-101")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));
    bridge_hf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "100")],
        vec![],
        vec![],
        vec![],
    ));
    // verify the balances on the infrastructure network
    bridge_im.get_ledger().await?.expect_param(Ledger::new(
        vec![(1, "-100")],
        vec![],
        vec![],
        vec![],
    ));
    alice_im.get_ledger().await?.expect_param(Ledger::new(
        vec![(1, "100")],
        vec![],
        vec![],
        vec![],
    ));

    // Withdraw  from HF to im Workflow:
    // waiting cool down period
    tokio::time::sleep(Duration::from_secs(2)).await;
    workflow(
        UnitMap::from(vec![(1, "99")]),
        alice_im,
        alice_hf,
        &bridge_im,
        &bridge_hf,
        ba_im.clone(),
        "0xholofuel_testnet".to_string(),
        "0xholofuel_testnet".to_string(),
    )
    .await?;
    // verify the balances on the holofuel network
    // alice is sending hf to im
    // here it would be 100 - 99 - fees
    alice_im
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(1, "1")], vec![], vec![], vec![]));
    // here -100 + 99
    bridge_im.get_ledger().await?.expect_param(Ledger::new(
        vec![(1, "-1")],
        vec![],
        vec![],
        vec![],
    ));
    // here 100 - 99 - fees
    bridge_hf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "0.01")],
        vec![],
        vec![(0, "0.99")],
        vec![],
    ));
    // here -101 + 99
    alice_hf.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-2")],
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
    // Withdraw from im to HF Workflow:
    // On the im network:
    // Step 1: requesting agent on the holofuel network creates a parked spend to an agreement to initiate a withdrawal
    println!("----------Alice makes a request to withdraw from the im network------------");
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
    // The bridge is about to read and delete this parked link, so the whole
    // withdraw network has to have settled.
    println!("----------Settling the withdraw network------------");
    sync_network(withdrawer, bridge_withdrawen_network).await;
    // Step 2:
    // We make a coustom zome call that will do the following
    // - bridge agent reads the parked links since its the executor of the agreement
    // - when it detects it will execute selected links
    // - makes a remote call to the bridge agent in the holofuel network to initiate deposit
    // - bridge agent in holofuel network creates a link to the credit limit adjustment agreement
    println!("----------Bridge agent in the im network initiates the transfer to the HF network------------");
    bridge_withdrawen_network
        .schedule_unyt_bridging_n1_collect_withdrawals(UnytBridgingAgentInitiateInput {
            connect_bridge_agent: bridge_deposited_network.cell.agent_pubkey().clone(),
            connect_bridge_dna: bridge_deposited_network.cell.dna_hash().clone(),
            contract_address: deposit_contract_address.clone(),
        })
        .await?;
    println!(
        "----------Confirmaion of im agents balance and the im bridge agents balance------------"
    );
    // // verify the balances on the holofuel network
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
    bridge_deposited_network
        .unyt_bridging_n2_initiate_deposit()
        .await?;
    println!("----------Checking for incoming RAVEs------------");
    println!("agent pubkey: {}", depositor.pubkey);
    // - requestor checks node that it has running on the second network.
    // Wait on the assertion itself.
    let incoming_raves = await_value_visible(
        "depositor's incoming RAVE",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            let raves = depositor.get_incoming_raves().await?.result;
            if raves.len() == 1 {
                Ok(raves)
            } else {
                Err(anyhow::anyhow!(
                    "expected 1 incoming RAVE, saw {}",
                    raves.len()
                ))
            }
        },
    )
    .await?;
    println!("Incoming RAVEs: {incoming_raves:?}");

    println!("----------Collecting from RAVE------------");
    // Step 4: it will find a RAVE to collect from. The collect deletes the
    // bridge's parked link, so the deposit network has to have settled too.
    sync_network(depositor, bridge_deposited_network).await;
    depositor
        .create_collect_from_rave(incoming_raves[0].clone())
        .await?;

    println!(
        "----------Confirmaion of hf agents balance and the hf bridge agents balance------------"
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
    unyt_index: u32,
) -> Result<(ActionHash, ActionHash, ActionHash)> {
    let progenitor = env.progenitor();
    //
    // Setup credit limit adjustment RAVE
    let credit_limit_adjustment = setup_credit_limit_adjustment(
        progenitor,
        &bridging_agent.pubkey,
        &bridging_agent.pubkey,
        unyt_index,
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

    let gd = progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: updated_global.into(),
            new_unit_definitions: vec![UnitDefinition {
                unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties {
                    precision: Precision::DEFAULT,
                    is_external: true,
                }),
                unit_symbol: "MU".to_string(), // this would be im or HF
                unit_name: "Mirrored Units".to_string(),
                unit_description: "mirrored unit".to_string(),
                unit_color: "#02b4b3".to_string(),
            }
            .into()],
            migration: None,
        })
        .await?
        .result;
    // The bridging agent this names is not the bridging agent until the terms in
    // force expire.
    await_terms(progenitor).await?;

    Ok((gd, credit_limit_adjustment, bridging_agreement))
}
