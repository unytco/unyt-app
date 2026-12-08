use sweettest::prelude::*;

fn commitment_to(counterparty: &AgentPubKey, amount: &str) -> CommitmentInput {
    CommitmentInput {
        counterparty: counterparty.clone().into(),
        amount: UnitMap::from(vec![(0, amount)]),
        note: None,
        lane_definitions: vec![],
    }
}

async fn running(
    agent: &UnytAgent,
    recovery: &UnitRecovery,
    method: &str,
    evidence: &Value,
) -> Result<Zcr<(RAVE, ActionHash)>> {
    agent
        .execute_rave(RAVEExecuteInputs {
            executor_inputs: json!({ "call_method": method, "evidence": evidence }),
            ea_id: recovery.agreement.clone().into(),
            links: vec![],
            global_definition: definition_in_force(agent).await?,
            lane_definitions: vec![],
            strategy: GetStrategy::Network,
        })
        .await
}

/// Retried until the network holds what the run reads.
async fn recovered(
    agent: &UnytAgent,
    recovery: &UnitRecovery,
    method: &str,
    evidence: Value,
) -> Result<(RAVE, ActionHash)> {
    await_value_visible(
        "a unit recovery run",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async { Ok(running(agent, recovery, method, &evidence).await?.result) },
    )
    .await
}

async fn assert_recovered_once(
    agent: &UnytAgent,
    recovery: &UnitRecovery,
    method: &str,
    evidence: &Value,
) -> Result<()> {
    let second_run = await_value_visible(
        "a second run on the commitment",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            match running(agent, recovery, method, evidence).await {
                Err(e) if format!("{e:?}").contains("is already recovered") => Ok(None),
                Err(e) => Err(e),
                Ok(again) => Ok(Some(again.result)),
            }
        },
    )
    .await?;
    assert_eq!(second_run, None, "a second recovery of the commitment ran");
    Ok(())
}

async fn held_valid(validator: &UnytAgent, hash: &ActionHashB64) -> Result<Transaction> {
    await_value_visible(
        "a record another agent holds valid",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async { Ok(validator.get_transaction(hash).await?.result) },
    )
    .await
}

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn a_stranded_commitment_and_one_to_a_key_nobody_holds_are_recovered_and_paid_back(
    #[case] arc_mode: ArcMode,
) -> Result<()> {
    let mut test_env = TestEnv::new()
        .await
        .with_definition_window(TEST_WINDOW)
        .with_notary_count(1);
    test_env.setup_test_env(4, arc_mode, None, None).await?;
    let progenitor = test_env.progenitor();
    let [alice, bob, recovery_agent, next_agent] = &test_env.agents[..] else {
        unreachable!("four agents");
    };
    let target = DnaHash::from_raw_36(vec![9; 36]);
    let migration = MigrationConfig {
        closing_notaries: vec![test_env.notaries[0].pubkey.clone()],
        closing_threshold: 1,
        upgrade_targets: vec![target.clone()],
        ..Default::default()
    };
    let recovery = name_unit_recovery(progenitor, recovery_agent, migration.clone()).await?;
    test_env.await_consistency().await?;
    assert_eq!(
        recovery_agent
            .get_my_current_applied_credit_limit(vec![])
            .await?
            .result,
        UnitMap::from(vec![(0, "10000")])
    );

    let commitment = alice
        .create_commitment(commitment_to(&bob.pubkey, "-10"))
        .await?
        .result;
    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-10.1")],
        vec![],
        vec![(0, "0.1")],
        vec![],
    ));
    test_env.await_consistency().await?;
    bob.close_after_notary_checks(target).await?;
    let close = bob.get_migration_close_state().await?.result.close_action;
    test_env.await_consistency().await?;
    let alices = progenitor.get_chain_standing(&alice.pubkey).await?.result;
    let bobs = progenitor.get_chain_standing(&bob.pubkey).await?.result;
    assert!(matches!(alices.status, ChainStatus::Valid(_)), "{alices:?}");
    assert!(matches!(bobs.status, ChainStatus::Closed(_)), "{bobs:?}");
    for standing in [alices, bobs] {
        assert!(
            standing.warrants.is_empty() && standing.rejected.is_empty(),
            "{standing:?}"
        );
    }

    let evidence = json!({
        "commitment": commitment.to_string(),
        "close": ActionHashB64::from(close).to_string(),
    });
    let (run, run_hash) = recovered(
        recovery_agent,
        &recovery,
        "stranded_commitment",
        evidence.clone(),
    )
    .await?;
    let computed = run.output.computed_values.clone().expect("computed values");
    assert_eq!(computed["victim"], json!(alice.pubkey.to_string()));
    assert_eq!(
        computed["recovered"],
        json!({ "0": "10" }),
        "what the commitment debited, not its fee"
    );
    assert_eq!(
        run.output.credit_limit,
        Some(UnitMap::from(vec![(0, "10")]))
    );
    assert_eq!(
        recovery_agent
            .get_my_current_applied_credit_limit(vec![])
            .await?
            .result,
        UnitMap::from(vec![(0, "10010")]),
        "the run raises the agent's credit by what it recovered"
    );
    assert_recovered_once(recovery_agent, &recovery, "stranded_commitment", &evidence).await?;

    let payout = recovery_agent
        .create_commitment(commitment_to(&alice.pubkey, "-10"))
        .await?
        .result;
    recovery_agent.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-10")],
        vec![],
        vec![],
        vec![],
    ));
    recovery_agent
        .create_commitment(commitment_to(&alice.pubkey, "-10000"))
        .await?;
    assert_refused(
        recovery_agent
            .create_commitment(commitment_to(&alice.pubkey, "-1"))
            .await,
        "exceeds credit limit",
        "a spend past the base credit and what the run recovered",
    );
    test_env.await_consistency().await?;
    alice.create_accept(&payout).await?;
    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-0.1")],
        vec![],
        vec![(0, "0.1")],
        vec![],
    ));
    test_env.await_consistency().await?;

    let validator = test_env.fee_collector();
    let held = held_valid(validator, &ActionHashB64::from(run_hash)).await?;
    let TransactionDetails::RAVE {
        smart_agreement,
        output,
        ..
    } = held.details
    else {
        panic!("the run is a RAVE: {:?}", held.details);
    };
    assert_eq!(smart_agreement, recovery.agreement);
    assert_eq!(output.credit_limit, Some(UnitMap::from(vec![(0, "10")])));
    let held = held_valid(validator, &payout).await?;
    assert_eq!(held.amount, UnitMap::from(vec![(0, "-10")]));
    assert_eq!(held.fee, UnitMap::new());

    let action = recovery.agreement.clone();
    let mut off_curve = vec![0; 32];
    off_curve[0] = 2;
    let off_curve = AgentPubKey::from_raw_32(off_curve);
    let commit_to = |counterparty: AgentPubKey, amount: &'static str| {
        alice.create_commitment(commitment_to(&counterparty, amount))
    };
    let to_an_action = commit_to(key_of(&ActionHash::from(action.clone())), "-10")
        .await?
        .result;
    let off_the_curve = commit_to(off_curve.clone(), "-5").await?.result;
    let to_the_base_point = commit_to(on_curve(), "-2").await?.result;
    let to_bob = commit_to(bob.pubkey.clone(), "-1").await?.result;
    let blob = DataBlob::new(b"an app entry".to_vec(), None, vec![]);
    let blobs_entry = EntryHash::with_data_sync(&Entry::try_from(blob.clone())?);
    let blobs_action = alice.create_data_blob(blob).await?.result;
    let to_an_entry = commit_to(key_of(&blobs_entry), "-3").await?.result;
    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-21.31")],
        vec![],
        vec![(0, "0.31")],
        vec![],
    ));
    test_env.await_consistency().await?;

    let by_record = naming(&to_an_action, Some(action.to_string()));
    let (run, _) = recovered(
        recovery_agent,
        &recovery,
        "not_an_agent_key",
        by_record.clone(),
    )
    .await?;
    let computed = run.output.computed_values.expect("computed values");
    assert_eq!(computed["victim"], json!(alice.pubkey.to_string()));
    assert_eq!(computed["recovered"], json!({ "0": "10" }));
    assert_eq!(computed["record"], json!(action.to_string()));
    assert_eq!(
        run.output.credit_limit,
        Some(UnitMap::from(vec![(0, "20")]))
    );

    let bobs_agent_entry = EntryHash::from(bob.pubkey.clone());
    let bob_joined = bob
        .source_chain()
        .await?
        .into_iter()
        .find(|record| record.action.entry_hash() == Some(&bobs_agent_entry))
        .expect("Bob's chain holds his Agent entry")
        .action_address;
    for (evidence, refusal) in [
        (
            naming(&to_the_base_point, None),
            "is a point of Ed25519's curve",
        ),
        (naming(&to_bob, None), "is a point of Ed25519's curve"),
        (
            naming(&to_bob, Some(bobs_agent_entry.to_string())),
            "Not an action's hash",
        ),
        (
            naming(&to_bob, Some(bob_joined.to_string())),
            "creates no public app entry",
        ),
    ] {
        assert_refused(
            running(recovery_agent, &recovery, "not_an_agent_key", &evidence).await,
            refusal,
            "a counterparty a private key may match",
        );
    }

    let (run, _) = recovered(
        recovery_agent,
        &recovery,
        "not_an_agent_key",
        naming(&off_the_curve, None),
    )
    .await?;
    let computed = run.output.computed_values.expect("computed values");
    assert_eq!(computed["counterparty"], json!(off_curve.to_string()));
    assert_eq!(computed["recovered"], json!({ "0": "5" }));
    assert_eq!(
        run.output.credit_limit,
        Some(UnitMap::from(vec![(0, "25")]))
    );

    let (run, latest_run) = recovered(
        recovery_agent,
        &recovery,
        "not_an_agent_key",
        naming(&to_an_entry, Some(blobs_action.to_string())),
    )
    .await?;
    let computed = run.output.computed_values.expect("computed values");
    assert_eq!(computed["record"], json!(blobs_action.to_string()));
    assert_eq!(
        run.output.credit_limit,
        Some(UnitMap::from(vec![(0, "28")]))
    );

    assert_recovered_once(recovery_agent, &recovery, "not_an_agent_key", &by_record).await?;

    for amount in ["-10", "-5", "-3"] {
        let payout = recovery_agent
            .create_commitment(commitment_to(&alice.pubkey, amount))
            .await?
            .result;
        test_env.await_consistency().await?;
        alice.create_accept(&payout).await?;
    }
    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-3.31")],
        vec![],
        vec![(0, "0.31")],
        vec![],
    ));

    let next_recovery = name_unit_recovery(progenitor, next_agent, migration).await?;
    assert_ne!(next_recovery.agreement, recovery.agreement);
    let mut listed = await_value_visible(
        "every recovered commitment",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async { Ok(progenitor.get_recovered_commitments().await?.result) },
    )
    .await?;
    let row = |commitment: &ActionHashB64, method: &str| RecoveredCommitment {
        commitment: commitment.clone(),
        method: method.to_string(),
        agent: recovery.agent.clone(),
        agreement: recovery.agreement.clone(),
        run: latest_run.clone().into(),
    };
    let mut expected = vec![
        row(&commitment, "stranded_commitment"),
        row(&to_an_action, "not_an_agent_key"),
        row(&off_the_curve, "not_an_agent_key"),
        row(&to_an_entry, "not_an_agent_key"),
    ];
    listed.sort_by_key(|row| row.commitment.to_string());
    expected.sort_by_key(|row| row.commitment.to_string());
    assert_eq!(listed, expected);

    test_env.shutdown().await?;
    Ok(())
}

fn key_of<T: HashType>(hash: &HoloHash<T>) -> AgentPubKey {
    AgentPubKey::from_raw_32(hash.get_raw_32().to_vec())
}

/// Ed25519's base point, a key nobody in the test holds.
fn on_curve() -> AgentPubKey {
    let mut core = vec![0x66; 32];
    core[0] = 0x58;
    AgentPubKey::from_raw_32(core)
}

fn naming(commitment: &ActionHashB64, record: Option<String>) -> Value {
    let mut evidence = json!({ "commitment": commitment.to_string() });
    if let Some(record) = record {
        evidence["record"] = json!(record);
    }
    evidence
}
