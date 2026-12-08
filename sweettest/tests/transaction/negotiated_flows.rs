use anyhow::Result;
use std::collections::HashMap;
use sweettest::prelude::*;

// Edge cased need to be covered
// - cannot change unit types between proposals

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn negotiated_flows_all_cases(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env
        .setup_test_env(
            2,
            arc_mode,
            Some(HashMap::from([
                ("0".to_string(), "10000".to_string()),
                ("1".to_string(), "10000".to_string()),
            ])),
            None,
        )
        .await?;

    let alice = &test_env.agents[0];
    let bob = &test_env.agents[1];

    let lane_definition_id = setup_test_lane(&test_env).await?;

    // ========== Case 8: multi-counter → commit → reject → reclaim (committer reclaims) ==========
    let proposal8_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "100"), (1, "-1")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(1, "-1")]));

    let counter8_hash = bob
        .create_counter_proposal(&proposal8_hash, UnitMap::from(vec![(0, "-80"), (1, "1")]))
        .await?
        .result;

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(0, "-80.8")]));

    let counter8_hash = alice
        .create_counter_proposal(&counter8_hash, UnitMap::from(vec![(0, "100"), (1, "-1")]))
        .await?
        .result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(1, "-1")]));

    let counter8_hash = bob
        .create_counter_proposal(&counter8_hash, UnitMap::from(vec![(0, "-90"), (1, "1")]))
        .await?
        .result;

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(0, "-90.9")]));

    let commitment8_hash = alice
        .create_commit_to_proposal(&counter8_hash)
        .await?
        .result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(1, "-1")], vec![], vec![], vec![]));

    let reject8_hash = bob.create_reject_proposal(&commitment8_hash).await?.result;

    test_env.await_consistency().await?;

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    // Alice reclaims her commitment after Bob's reject (until then her ledger still reflects the commitment)
    let _reclaim8 = alice.create_reclaim_balance(&reject8_hash).await?.result;

    test_env.await_consistency().await?;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    // ========== Case 9: multi-counter → reject (no commit) → reclaim (counter-party reclaims; Bob's last counter is (0,-90) only) ==========
    let proposal9_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "100"), (1, "-1")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(1, "-1")]));

    let counter9_hash = bob
        .create_counter_proposal(&proposal9_hash, UnitMap::from(vec![(0, "-80"), (1, "1")]))
        .await?
        .result;

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(0, "-80.8")]));

    let counter9_hash = alice
        .create_counter_proposal(&counter9_hash, UnitMap::from(vec![(0, "100"), (1, "-1")]))
        .await?
        .result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(1, "-1")]));

    let counter9_hash = bob
        .create_counter_proposal(&counter9_hash, UnitMap::from(vec![(0, "-90"), (1, "1")]))
        .await?
        .result;

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(0, "-90.9")]));

    let reject9_hash = alice.create_reject_proposal(&counter9_hash).await?.result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    let _reclaim9 = bob.create_reclaim_balance(&reject9_hash).await?.result;

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    // ========== Cases 1–7: from phase_transaction_bi_directional ==========
    let proposal1_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "100"), (1, "-1")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(1, "-1")]));

    let reject1_hash = bob.create_reject_proposal(&proposal1_hash).await?.result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(1, "-1")]));
    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    let _reclaim1 = alice.create_reclaim_balance(&reject1_hash).await?.result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    // Case 2
    let proposal2_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "100"), (1, "-1")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;

    let counter2_hash = bob
        .create_counter_proposal(&proposal2_hash, UnitMap::from(vec![(0, "-80"), (1, "1")]))
        .await?
        .result;

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(0, "-80.8")]));

    let reject2_hash = alice.create_reject_proposal(&counter2_hash).await?.result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));
    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(0, "-80.8")]));

    let _reclaim2 = bob.create_reclaim_balance(&reject2_hash).await?.result;

    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    // Case 3
    let proposal3_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "100"), (1, "-1")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;

    let counter3_hash = bob
        .create_counter_proposal(&proposal3_hash, UnitMap::from(vec![(0, "-80"), (1, "1")]))
        .await?
        .result;

    let counter3b_hash = alice
        .create_counter_proposal(&counter3_hash, UnitMap::from(vec![(0, "90"), (1, "-1")]))
        .await?
        .result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(1, "-1")]));

    let reject3_hash = bob.create_reject_proposal(&counter3b_hash).await?.result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![(1, "-1")]));
    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    let _reclaim3 = alice.create_reclaim_balance(&reject3_hash).await?.result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));

    // Case 4
    let proposal4_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "100"), (1, "-1")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;

    let commitment4_hash = bob.create_commit_to_proposal(&proposal4_hash).await?.result;

    bob.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-101")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));

    let reject4_hash = alice
        .create_reject_proposal(&commitment4_hash)
        .await?
        .result;

    alice
        .get_ledger()
        .await?
        .expect_param(Ledger::new(vec![], vec![], vec![], vec![]));
    bob.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-101")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));

    let _reclaim4 = bob.create_reclaim_balance(&reject4_hash).await?.result;

    // The reclaim returns the 100, and the fee its commitment charged stays owed.
    bob.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));

    // Case 5
    let proposal5_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-100"), (1, "1")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;

    let counter5_hash = bob
        .create_counter_proposal(&proposal5_hash, UnitMap::from(vec![(0, "80"), (1, "-1")]))
        .await?
        .result;

    let commitment5_hash = alice
        .create_commit_to_proposal(&counter5_hash)
        .await?
        .result;

    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-80.8")],
        vec![],
        vec![(0, "0.8")],
        vec![],
    ));

    let reject5_hash = bob.create_reject_proposal(&commitment5_hash).await?.result;

    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-80.8")],
        vec![],
        vec![(0, "0.8")],
        vec![],
    ));
    bob.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-1")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));

    let _reclaim5 = alice.create_reclaim_balance(&reject5_hash).await?.result;

    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-0.8")],
        vec![],
        vec![(0, "0.8")],
        vec![],
    ));

    // Case 6: commit → accept → cannot reject
    let proposal6_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "100"), (1, "-1")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;

    let counter6_hash = bob
        .create_counter_proposal(&proposal6_hash, UnitMap::from(vec![(0, "-80"), (1, "1")]))
        .await?
        .result;

    let commitment6_hash = alice
        .create_commit_to_proposal(&counter6_hash)
        .await?
        .result;

    let _accept6 = bob.create_accept(&commitment6_hash).await?.result;

    bob.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-81.8"), (1, "1")],
        vec![],
        vec![(0, "1.8")],
        vec![],
    ));

    let reject6_result = bob.create_reject_proposal(&commitment6_hash).await;
    assert!(
        reject6_result.is_err(),
        "Rejecting a commitment after accept should fail"
    );

    // Case 7: commit → accept → receipt
    let proposal7_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "100"), (1, "-1")]),
            note: None,
            lane_definitions: vec![lane_definition_id.clone()],
        })
        .await?
        .result;

    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-0.8"), (1, "-1")],
        vec![],
        vec![(0, "0.8")],
        vec![(1, "-1")],
    ));

    let commitment7_hash = bob.create_commit_to_proposal(&proposal7_hash).await?.result;

    bob.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-182.8"), (1, "1")],
        vec![],
        vec![(0, "2.8")],
        vec![],
    ));

    let accept7_hash = alice.create_accept(&commitment7_hash).await?.result;

    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "99.2"), (1, "-2")],
        vec![],
        vec![(0, "0.8")],
        vec![],
    ));
    bob.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-182.8"), (1, "1")],
        vec![],
        vec![(0, "2.8")],
        vec![],
    ));

    let receipt7 = bob.create_receipt_for_accept(&accept7_hash).await?.result;
    let receipt7_dup = bob.create_receipt_for_accept(&accept7_hash).await;
    assert!(
        receipt7_dup.is_err(),
        "Creating a receipt for the same accept should fail"
    );

    bob.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-182.8"), (1, "2")],
        vec![],
        vec![(0, "2.8")],
        vec![],
    ));
    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "99.2"), (1, "-2")],
        vec![],
        vec![(0, "0.8")],
        vec![],
    ));

    let accept7_status = alice.get_status(&accept7_hash).await?.result;
    let settling = accept7_status.related_transaction.transactions();
    assert_eq!(
        settling.len(),
        1,
        "the accept carries the one receipt that settled it: {settling:?}"
    );
    assert_eq!(settling[0].tx_type, TransactionType::Receipt);
    assert_eq!(settling[0].id, receipt7);

    // ========== Case 9: legs taken after the lane their negotiation began under was replaced ==========
    // A later leg carries each lane its earlier leg cited to the version in
    // force, so every one of the three kinds of later leg is taken across the
    // boundary: without that each would cite a lane that has expired.
    let progenitor = test_env.progenitor();
    let (short_lane, replacement) = lane_about_to_be_replaced(&test_env).await?;
    let before_the_boundary = |lanes: Vec<ActionHash>| ProposalInput {
        counterparty: bob.pubkey.clone().into(),
        amount: UnitMap::from(vec![(0, "10")]),
        note: None,
        lane_definitions: lanes,
    };
    let to_counter = alice
        .create_proposal(before_the_boundary(vec![short_lane.clone()]))
        .await?
        .result;
    let to_commit_to = alice
        .create_proposal(before_the_boundary(vec![short_lane.clone()]))
        .await?
        .result;
    let to_accept = bob
        .create_commitment(CommitmentInput {
            counterparty: alice.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-10")]),
            note: None,
            lane_definitions: vec![short_lane.clone()],
        })
        .await?
        .result;
    test_env.await_consistency().await?;

    await_lane_terms(progenitor, &replacement).await?;
    test_env.await_consistency().await?;

    bob.create_counter_proposal(&to_counter, UnitMap::from(vec![(0, "-10")]))
        .await?
        .expect();
    bob.create_commit_to_proposal(&to_commit_to).await?.expect();
    alice.create_accept(&to_accept).await?.expect();

    test_env.shutdown().await?;
    Ok(())
}

/// A lane whose first definition runs one test window from now, with the
/// definition that replaces it already written. Answers the two versions.
async fn lane_about_to_be_replaced(test_env: &TestEnv) -> Result<(ActionHash, ActionHash)> {
    let progenitor = test_env.progenitor();
    let terms = progenitor
        .get_all_lane()
        .await?
        .result
        .into_iter()
        .find_map(|lane| lane.definition)
        .expect("setup_test_lane wrote a lane to take terms from");
    let now = Timestamp::now();
    let first: ActionHash = progenitor
        .initialize_lane(LaneInit {
            basic_properties: LaneBasicProperties {
                name: "_brief".to_string(),
                abbreviation: "BRIEF".to_string(),
                description: "A lane replaced while a negotiation is open".to_string(),
                url: "https://example.com".to_string(),
                theme: "#084FA2".to_string(),
                lane_editors: vec![],
            },
            definition: LaneDefinition {
                effective_start_date: now,
                expiration_date: (now + TEST_WINDOW).expect("a window from now"),
                special_agents: terms.special_agents,
                rave_agreements: terms.rave_agreements,
                additional_special_agents: vec![],
                additional_rave_agreements: vec![],
                service_units: UnitIndexMap::new(),
            },
            unit_definitions: vec![UnitDefinition {
                unit_symbol: "BRIEF".to_string(),
                ..Default::default()
            }],
        })
        .await?
        .expect()
        .into();
    test_env.await_consistency().await?;

    let written = progenitor
        .get_all_lane()
        .await?
        .result
        .into_iter()
        .filter_map(|lane| lane.definition)
        .find(|definition| ActionHash::from(definition.definition_hash.clone()) == first)
        .expect("the lane just written");
    let replacement: ActionHash = progenitor
        .update_lane_definition(LaneDefinitionCreate {
            origin_id: written.origin_id,
            effective_start_date: now,
            expiration_date: (now + SETTLED_WINDOW).expect("a window from now"),
            rave_agreements: written.rave_agreements,
            special_agents: written.special_agents,
            additional_rave_agreements: written.additional_rave_agreements,
            additional_special_agents: written.additional_special_agents,
            service_units: written.service_units,
        })
        .await?
        .expect();
    test_env.await_consistency().await?;
    Ok((first, replacement))
}
