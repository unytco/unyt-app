//! Invalid-path coverage for the negotiation/reclaim/notification/invoice externs:
//! every correctness-bearing guard exercised on its FAILING side — asserting
//! the refusal (and, where the guard's message is deterministic, the REASON)
//! rather than just that the happy path still works. Guard locations are
//! cited at each assertion.

use anyhow::Result;
use holochain::core::workflow::call_zome_workflow::inline_validation;
use holochain_p2p::{DynHolochainP2pDna, HolochainP2pDna};
use holochain_state::host_fn_workspace::SourceChainWorkspace;
use holochain_state::source_chain::SourceChain;
use std::rc::Rc;
use std::sync::Arc;
use sweettest::prelude::*;

/// A syntactically valid ActionHash that exists on no chain anywhere.
fn nonexistent_hash() -> ActionHashB64 {
    ActionHash::from_raw_36(vec![0x5a; 36]).into()
}

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn proposal_commit_reclaim_invalid_paths(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(2, arc_mode, None, None).await?;

    let alice = &test_env.agents[0];
    let bob = &test_env.agents[1];

    // ── create_proposal invalid paths ───────────────────────────────────────

    // Zero amount must be refused at the PROPOSAL stage, not downstream at
    // the commitment that would follow it (`validate_units` →
    // `is_valid_for_zero`, crates/rave_engine/src/types/units.rs).
    let zero_proposal = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "0")]),
            note: None,
            lane_definitions: vec![],
        })
        .await;
    assert_refused(zero_proposal, "not valid for zero", "zero-amount proposal");

    // Proposing to yourself is meaningless — integrity `validate_proposal`
    // rejects it at author time (integrity/.../entries/proposal/mod.rs).
    let self_proposal = alice
        .create_proposal(ProposalInput {
            counterparty: alice.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await;
    assert_refused(
        self_proposal,
        "must not equal author",
        "self-counterparty proposal",
    );

    // Garbage lane_definitions: the ledger build must_gets each lane hash and
    // fails on the first unresolvable one (`LaneDefinition::must_get`). The
    // message is strategy-dependent, so only the refusal itself is pinned.
    let garbage_lanes = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "10")]),
            note: None,
            lane_definitions: vec![nonexistent_hash().into()],
        })
        .await;
    assert!(
        garbage_lanes.is_err(),
        "a proposal naming a nonexistent lane definition must be rejected ({})",
        arc_mode.label()
    );

    // ── create_counter_proposal invalid paths ───────────────────────────────

    // A counter names exactly the units of the proposal it counters
    // (`handle_counter_proposal`, coordinator/transactor/src/entries/proposal.rs).
    let to_bob = |amount: UnitMap| ProposalInput {
        counterparty: bob.pubkey.clone().into(),
        amount,
        note: None,
        lane_definitions: vec![],
    };
    let held = alice
        .create_proposal(to_bob(UnitMap::from(vec![(0, "-100")])))
        .await?
        .result;
    let empty = alice.create_proposal(to_bob(UnitMap::new())).await?.result;
    test_env.await_consistency().await?;
    assert_refused(
        bob.create_counter_proposal(&empty, UnitMap::from(vec![(0, "5")]))
            .await,
        "Cannot change the unit types between proposals",
        "a counter adding a unit",
    );

    // Only the coordinator holds that rule. Bob's answer past it adds a unit, and
    // Alice's counter in that unit leaves `held` reserved. Settling both gives
    // each reservation back once.
    let answer = counter_past_the_coordinator(
        bob,
        &empty,
        &alice.pubkey,
        UnitMap::from(vec![(0, "5")]),
        bob.get_ledger().await?.result,
    )
    .await?;
    test_env.await_consistency().await?;
    let counter = alice
        .create_counter_proposal(&answer, UnitMap::from(vec![(0, "-5")]))
        .await?
        .result;
    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![],
        vec![],
        vec![],
        vec![(0, "-106.05")],
    ));
    test_env.await_consistency().await?;

    for proposal in [held, counter] {
        let commitment = bob.create_commit_to_proposal(&proposal).await?.result;
        test_env.await_consistency().await?;
        alice.create_accept(&commitment).await?;
    }
    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-106.05")],
        vec![],
        vec![(0, "1.05")],
        vec![],
    ));

    // ── create_commit_to_proposal invalid paths ─────────────────────────────

    // Nonexistent proposal: `ProposalWrapper::must_get` fails in the
    // coordinator (message strategy-dependent — refusal only).
    let commit_to_nothing = bob.create_commit_to_proposal(&nonexistent_hash()).await;
    assert!(
        commit_to_nothing.is_err(),
        "committing to a nonexistent proposal must be rejected ({})",
        arc_mode.label()
    );

    // Already-rejected proposal: alice proposes, bob rejects, then bob's commit
    // to the dead proposal is refused. The first-line guard is the coordinator's
    // notification cleanup, not the integrity backstop: committing removes the
    // proposal's actionable notification link, which the reject already consumed,
    // so `remove_link` fails with "Link does not exist" before the integrity
    // "already used elsewhere" check is reached.
    let proposal_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;
    test_env.await_consistency().await?;

    bob.create_reject_proposal(&proposal_hash).await?;
    test_env.await_consistency().await?;

    let commit_to_rejected = bob.create_commit_to_proposal(&proposal_hash).await;
    assert_refused(
        commit_to_rejected,
        "Link does not exist",
        "commit to an already-rejected proposal",
    );

    // ── create_reclaim_balance invalid paths ────────────────────────────────

    // Nonexistent rejection: `Reject::must_get` fails in the coordinator
    // (message strategy-dependent — refusal only).
    let reclaim_nothing = alice.create_reclaim_balance(&nonexistent_hash()).await;
    assert!(
        reclaim_nothing.is_err(),
        "reclaiming a nonexistent rejection must be rejected ({})",
        arc_mode.label()
    );

    // Double-reclaim: a fresh propose -> reject -> reclaim succeeds once; the
    // SAME rejection cannot be reclaimed twice. As with commit-to-rejected, the
    // coordinator's notification cleanup is the first-line guard — the first
    // reclaim removes the reject's actionable link, so the second reclaim's
    // `remove_link` fails with "Link does not exist" before the integrity
    // "already reclaimed" backstop. A separate proposal from the case above: a
    // refused commit and a successful reclaim cannot both consume one rejection.
    let proposal2_hash = alice
        .create_proposal(ProposalInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;
    test_env.await_consistency().await?;

    let reject2_hash = bob.create_reject_proposal(&proposal2_hash).await?.result;
    test_env.await_consistency().await?;

    // First reclaim must succeed — it sets up the double-reclaim refusal below.
    alice.create_reclaim_balance(&reject2_hash).await?;
    test_env.await_consistency().await?;

    let second_reclaim = alice.create_reclaim_balance(&reject2_hash).await;
    assert_refused(
        second_reclaim,
        "Link does not exist",
        "second reclaim of the same rejection",
    );

    // ── accept_paying_parked_invoice invalid paths ──────────────────────────

    // Bob invoices alice on an agreement he executes. The payer's copy of an
    // invoice arrives by signal, so the coordinator refetches the invoice and
    // refuses a copy naming another agreement or executor than bob set
    // (`invoices_to_pay`, coordinator/transactor/src/entries/rave/parked_spend.rs).
    let invoiced = setup_aggregate_requests(bob, alice).await?;
    let elsewhere = setup_aggregate_requests(bob, alice).await?;
    test_env.await_consistency().await?;
    bob.create_parked_link(CreateParkedLinkInput {
        ea_id: invoiced.clone(),
        executor: Some(bob.pubkey.clone()),
        parked_link_type: ParkedLinkType::ParkedData((
            ParkedData {
                ct_role_id: "requestor".to_string(),
                amount: Some(UnitMap::from(vec![(0, "100")])),
                payload: json!({ "receiver": bob.pubkey.to_string() }),
            },
            true,
        )),
    })
    .await?;
    test_env.await_consistency().await?;

    let invoices_to_pay = || async {
        let invoices = alice.get_sorted_requests_to_spend().await?.result;
        Ok::<Vec<Transaction>, anyhow::Error>(match invoices.as_slice() {
            [] => vec![],
            [group] => expect_grouped_parked(group).to_vec(),
            _ => panic!("alice is sent invoices on one agreement only: {invoices:?}"),
        })
    };
    let ids = |invoices: Vec<Transaction>| invoices.into_iter().map(|tx| tx.id).collect::<Vec<_>>();
    let invoice = await_value_visible(
        "alice sees bob's invoice",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            match invoices_to_pay().await?.as_slice() {
                [invoice] => Ok(invoice.clone()),
                other => Err(anyhow::anyhow!("{} invoices", other.len())),
            }
        },
    )
    .await?;
    let copy_naming = |agreement: &ActionHash, executor: &AgentPubKey| {
        let mut copy = invoice.clone();
        let TransactionDetails::Parked {
            ea_id,
            executor: named,
            ..
        } = &mut copy.details
        else {
            panic!("an invoice is a parked data link");
        };
        *ea_id = agreement.clone().into();
        *named = executor.clone().into();
        copy
    };
    let pay = |copy: Transaction| {
        alice.accept_paying_parked_invoice(json!({ "payload": [copy], "spender_payload": null }))
    };

    assert_refused(
        pay(copy_naming(&elsewhere, &bob.pubkey)).await,
        "names a different agreement than the one its author set",
        "an invoice copy naming another agreement",
    );
    assert_refused(
        pay(copy_naming(&invoiced, &test_env.progenitor().pubkey)).await,
        "names a different executor than the one its author set",
        "an invoice copy naming another executor",
    );
    assert_eq!(
        ids(invoices_to_pay().await?),
        vec![invoice.id.clone()],
        "a refused copy pays nothing, so the invoice is still to pay ({})",
        arc_mode.label()
    );

    pay(invoice.clone()).await?;
    test_env.await_consistency().await?;
    let paid = await_value_visible(
        "bob sees alice's payment",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            match bob
                .zome_calls()
                .get_parked_links_by_ea(invoiced.clone())
                .await?
                .result
                .into_iter()
                .find(|tx| matches!(tx.details, TransactionDetails::ParkedSpend { .. }))
            {
                Some(spend) => Ok(spend),
                None => Err(anyhow::anyhow!("no spend parked on the invoiced agreement")),
            }
        },
    )
    .await?;
    assert_eq!(paid.creator, AgentPubKeyB64::from(alice.pubkey.clone()));
    assert_eq!(paid.amount, UnitMap::from(vec![(0, "100")]));
    await_value_visible(
        "the paid invoice leaves alice's list",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            match ids(invoices_to_pay().await?).as_slice() {
                [] => Ok(()),
                listed => Err(anyhow::anyhow!("alice still lists {listed:?}")),
            }
        },
    )
    .await?;

    // Sanity: none of the refusals above poisoned either chain — both agents
    // still answer ledger queries.
    alice.get_ledger().await?;
    bob.get_ledger().await?;

    test_env.shutdown().await?;
    Ok(())
}

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn commitment_accept_invalid_paths(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    let alice = &test_env.agents[0];
    let bob = &test_env.agents[1];
    let carol = &test_env.agents[2];

    // Nonexistent commitment: `CommitmentWrapper::must_get` fails in the
    // coordinator before any ledger work (message strategy-dependent, so only the
    // refusal itself is pinned).
    let accept_nothing = bob.create_accept(&nonexistent_hash()).await;
    assert!(
        accept_nothing.is_err(),
        "accepting a nonexistent commitment must be rejected ({})",
        arc_mode.label()
    );

    let commitment_hash = alice
        .create_commitment(CommitmentInput {
            counterparty: bob.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-10")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?
        .result;
    test_env.await_consistency().await?;

    // Only the named counterparty may accept (`handle_accept`,
    // coordinator/transactor/src/entries/accept.rs).
    let accept_by_stranger = carol.create_accept(&commitment_hash).await;
    assert_refused(
        accept_by_stranger,
        "Accept can only be created by the counterparty",
        "accept by an agent who is not the counterparty",
    );

    let accept_hash = bob.create_accept(&commitment_hash).await?.result;
    test_env.await_consistency().await?;

    // The safety property the UI's accept control rests on: one commitment cannot
    // be accepted twice. The first accept consumed the commitment's notification
    // link, so the coordinator's cleanup `remove_link` refuses before the integrity
    // "already used" backstop is reached (accept_notification in
    // coordinator/transactor/src/entries/accept.rs; the backstop is in
    // integrity/transactor/src/entries/accept/mod.rs).
    let second_accept = bob.create_accept(&commitment_hash).await;
    assert_refused(
        second_accept,
        "Link does not exist",
        "second accept of one commitment",
    );

    // The refusal moved nothing: bob holds exactly the one accepted amount, and
    // alice still carries only the single spend and its fee.
    bob.get_ledger()
        .await?
        .expect_param(Ledger::new(vec![(0, "10")], vec![], vec![], vec![]));
    alice.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-10.1")],
        vec![],
        vec![(0, "0.1")],
        vec![],
    ));

    // A zero-arc node is no authority, so it takes one peer's answer for the
    // fork's activity.
    if arc_mode == ArcMode::Full {
        forks_of_a_commitment_are_answered_only_once_their_activity_is_held(
            &test_env,
            &commitment_hash,
            &accept_hash,
        )
        .await?;
    }

    test_env.shutdown().await?;
    Ok(())
}

/// Alice forks her commitment to Bob into two commitments to Carol, signed with
/// her key and handed straight to Carol's full-arc node: one as its record ops,
/// the other only as a cached get answer. Carol's coordinator refuses to accept
/// from Alice, whom she warrants; past it, integrity lets Carol accept or reject
/// the first only once she holds its activity op, and never holds the second's.
async fn forks_of_a_commitment_are_answered_only_once_their_activity_is_held(
    test_env: &TestEnv,
    original: &ActionHashB64,
    accepted: &ActionHashB64,
) -> Result<()> {
    let [alice, bob, carol] = &test_env.agents[..] else {
        anyhow::bail!("the scenario runs Alice, Bob and Carol");
    };
    let store = carol.cell().dht_store();
    let held_by_carol = async |hash: &ActionHashB64, what: &str| {
        store
            .as_read()
            .retrieve_record(&hash.clone().into(), None)
            .await?
            .ok_or_else(|| anyhow::anyhow!("Carol holds {what}"))
    };
    let original = held_by_carol(original, "Alice's commitment to Bob").await?;
    let accepted = held_by_carol(accepted, "Bob's accept of it").await?;
    let awaiting_alice = format!(
        "DepMissingFromDht([{:?}])",
        AnyDhtHash::from(alice.pubkey.clone())
    );

    let forked = fork_paying(alice, &original, &carol.pubkey, 0).await?;
    let forked_hash: ActionHashB64 = forked.commitment.action_address().clone().into();
    let mut held = ops_of(
        &forked.commitment,
        &[ChainOpType::CreateRecord, ChainOpType::CreateEntry],
    );
    held.extend(ops_of(
        &forked.link,
        &[ChainOpType::CreateRecord, ChainOpType::CreateLink],
    ));
    store.record_incoming_ops(held).await?;
    validate_held_ops(carol).await?;
    await_value_visible(
        "Carol validates the fork and its notification",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            for record in [&forked.commitment, &forked.link] {
                let hash = record.action_address();
                let status = store
                    .as_read()
                    .get_record_details(hash, None)
                    .await?
                    .map(|details| details.validation_status);
                if status != Some(ValidationStatus::Valid) {
                    anyhow::bail!("{hash} is {status:?}");
                }
            }
            Ok(())
        },
    )
    .await?;
    await_value_visible(
        "Carol warrants Alice for the fork",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            let warrants = store
                .as_read()
                .get_warrants_by_warrantee(alice.pubkey.clone())
                .await?;
            let pair = [
                forked.commitment.action_address(),
                original.action_address(),
            ];
            if warrants.iter().any(|warrant| {
                matches!(
                    &warrant.proof,
                    WarrantProof::ChainIntegrity(ChainIntegrityWarrant::ChainFork {
                        action_pair: ((first, _), (second, _)),
                        ..
                    }) if pair.contains(&first) && pair.contains(&second)
                )
            }) {
                Ok(())
            } else {
                Err(anyhow::anyhow!("no fork warrant against Alice"))
            }
        },
    )
    .await?;

    assert_refused(
        carol.create_accept(&forked_hash).await,
        "carries a ChainFork warrant; nothing is transacted with it",
        "an accept of a commitment whose author Carol warrants",
    );
    assert_refused(
        accept_past_the_coordinator(carol, &accepted, forked.commitment.action_address()).await,
        &awaiting_alice,
        "an accept of a fork whose activity op Carol does not hold",
    );
    assert_refused(
        carol.create_reject_proposal(&forked_hash).await,
        &awaiting_alice,
        "a reject of a fork whose activity op Carol does not hold",
    );

    store
        .record_incoming_ops(ops_of(&forked.commitment, &[ChainOpType::AgentActivity]))
        .await?;
    validate_held_ops(carol).await?;
    // Carol's peers hold the fork too, so the consistency wait after her accept
    // can settle: gossip does not bring it to them within one.
    let peers: Vec<&UnytAgent> = [test_env.progenitor(), test_env.fee_collector(), bob]
        .into_iter()
        .chain(&test_env.notaries)
        .collect();
    for peer in &peers {
        let mut fork = ops_of(
            &forked.commitment,
            &[
                ChainOpType::CreateRecord,
                ChainOpType::CreateEntry,
                ChainOpType::AgentActivity,
            ],
        );
        fork.extend(ops_of(
            &forked.link,
            &[ChainOpType::CreateRecord, ChainOpType::CreateLink],
        ));
        peer.cell().dht_store().record_incoming_ops(fork).await?;
        validate_held_ops(peer).await?;
    }
    let fork_at_alice = ChainFilter::until_hash(
        forked.commitment.action_address().clone(),
        forked.commitment.action_address().clone(),
    );
    await_value_visible(
        "Carol holds the fork's activity",
        AWAIT_VISIBLE_DEFAULT_TIMEOUT,
        || async {
            match store
                .as_read()
                .must_get_agent_activity(&alice.pubkey, &fork_at_alice)
                .await?
            {
                MustGetAgentActivityResponse::Activity { .. } => Ok(()),
                other => Err(anyhow::anyhow!("{other:?}")),
            }
        },
    )
    .await?;
    // A peer that validates Alice's warrant blocks her, so the wait leaves her
    // node out.
    let honest = Rc::new(TopologyLists {
        full_arc_nodes: peers
            .iter()
            .chain([&carol])
            .map(|agent| Rc::new(agent.cell().clone()))
            .collect(),
        zero_arc_nodes: Vec::new(),
    });
    accept_past_the_coordinator(carol, &accepted, forked.commitment.action_address()).await?;
    ZomeCallManager::new(carol.cell(), &carol.conductor, honest)
        .await_consistency()
        .await?;

    // Cached only once the fork's activity op is held: held before it, it can be
    // the sibling Carol's warrant names, which no peer can fetch to validate.
    let cached = fork_paying(alice, &original, &carol.pubkey, 1).await?;
    store
        .cache_chain_ops(&cached_ops_of(
            &cached.commitment,
            &[ChainOpType::CreateRecord],
        )?)
        .await?;
    store
        .cache_chain_ops(&cached_ops_of(
            &cached.link,
            &[ChainOpType::CreateRecord, ChainOpType::CreateLink],
        )?)
        .await?;
    let cached_hash: ActionHashB64 = cached.commitment.action_address().clone().into();
    // Bob's ledger is stale for Carol now, so the source read has to refuse this
    // before the ledger rule does.
    assert_refused(
        accept_past_the_coordinator(carol, &accepted, cached.commitment.action_address()).await,
        &awaiting_alice,
        "an accept of a fork Carol holds only as a cached record",
    );
    assert_refused(
        carol.create_reject_proposal(&cached_hash).await,
        &awaiting_alice,
        "a reject of a fork Carol holds only as a cached record",
    );
    Ok(())
}

/// A commitment on a fork of Alice's chain, and the notification of it to its
/// counterparty that follows it there.
struct Fork {
    commitment: Record,
    link: Record,
}

/// `original`, Alice's commitment, at the same place on her chain and signed by
/// her, but paying `counterparty`. `nudge` sets two such forks apart.
async fn fork_paying(
    alice: &UnytAgent,
    original: &Record,
    counterparty: &AgentPubKey,
    nudge: i64,
) -> Result<Fork> {
    let Some(Entry::App(bytes)) = original.entry().as_option() else {
        anyhow::bail!("a commitment carries an app entry");
    };
    let mut commitment = Commitment::try_from(bytes.0.clone())?;
    commitment.counterparty = counterparty.clone();
    commitment.timestamp = Timestamp::from_micros(commitment.timestamp.as_micros() - nudge);
    let entry = Entry::App(AppEntryBytes(SerializedBytes::try_from(commitment)?));
    let mut action = original.action().clone();
    let ActionData::Create(create) = &mut action.data else {
        anyhow::bail!("a commitment is a Create");
    };
    create.entry_hash = EntryHash::with_data_sync(&entry);
    let commitment = Record::new(signed_by(alice, action).await?, RecordEntry::Present(entry));

    let link = Action {
        header: ActionHeader {
            author: alice.pubkey.clone(),
            timestamp: Timestamp::from_micros(commitment.action().timestamp().as_micros() + 1),
            action_seq: commitment.action().action_seq() + 1,
            prev_action: Some(commitment.action_address().clone()),
        },
        data: ActionData::CreateLink(CreateLinkData {
            base_address: counterparty.clone().into(),
            target_address: commitment.action_address().clone().into(),
            zome_index: ZomeIndex(0),
            link_type: link_type_of(Commitment::link_type()),
            tag: Commitment::link_tag(),
        }),
    };
    let link = Record::new(signed_by(alice, link).await?, RecordEntry::NA);
    Ok(Fork { commitment, link })
}

/// Carol commits `accepted`, Bob's accept of the original, naming `commitment`
/// instead, past the coordinator. Bob's ledger is hers only while her chain holds
/// no transaction.
async fn accept_past_the_coordinator(
    carol: &UnytAgent,
    accepted: &Record,
    commitment: &ActionHash,
) -> Result<()> {
    let Some(Entry::App(bytes)) = accepted.entry().as_option() else {
        anyhow::bail!("an accept carries an app entry");
    };
    let mut accept = Accept::try_from(bytes.0.clone())?;
    accept.commitment = commitment.clone();
    accept.timestamp = Timestamp::now();
    let entry = Entry::App(AppEntryBytes(SerializedBytes::try_from(accept)?));
    let ActionData::Create(mut create) = accepted.action().data.clone() else {
        anyhow::bail!("an accept is a Create");
    };
    create.entry_hash = EntryHash::with_data_sync(&entry);
    past_the_coordinator(carol, async |chain| {
        chain
            .put(
                ActionData::Create(create),
                Some(entry),
                ChainTopOrdering::Strict,
            )
            .await?;
        Ok(())
    })
    .await
}

/// `author`'s counter to `proposal` and its notification to `proposer`, written
/// past the coordinator. It declares no fee, so `amount` must spend nothing.
async fn counter_past_the_coordinator(
    author: &UnytAgent,
    proposal: &ActionHashB64,
    proposer: &AgentPubKey,
    amount: UnitMap,
    ledger: Ledger,
) -> Result<ActionHashB64> {
    let counter = Proposal {
        proposed_amount: amount,
        counterparty: proposer.clone(),
        payload: Payload::None,
        timestamp: Timestamp::now(),
        previous_proposal_hash: Some(proposal.clone().into()),
        ledger,
        fee: UnitMap::new(),
        global_definition: author
            .zome_calls()
            .get_current_global_definition()
            .await?
            .result
            .id
            .into(),
        lane_definitions: vec![],
    };
    let entry = Entry::App(AppEntryBytes(SerializedBytes::try_from(counter)?));
    let create = ActionData::Create(CreateData {
        entry_type: EntryType::App(AppEntryDef {
            entry_index: Proposal::ENTRY_DEF_INDEX,
            zome_index: ZomeIndex(0),
            visibility: EntryVisibility::Public,
        }),
        entry_hash: EntryHash::with_data_sync(&entry),
    });
    past_the_coordinator(author, async |chain| {
        let counter = chain
            .put(create, Some(entry), ChainTopOrdering::Strict)
            .await?;
        let notification = ActionData::CreateLink(CreateLinkData {
            base_address: proposer.clone().into(),
            target_address: counter.clone().into(),
            zome_index: ZomeIndex(0),
            link_type: link_type_of(Proposal::link_type()),
            tag: Proposal::link_tag(),
        });
        chain
            .put(notification, None, ChainTopOrdering::Strict)
            .await?;
        Ok(counter.into())
    })
    .await
}

/// Commits what `write` puts on `agent`'s chain with no coordinator, as a
/// replaced one could: only integrity stands between it and the chain.
async fn past_the_coordinator<T>(
    agent: &UnytAgent,
    write: impl AsyncFnOnce(&SourceChain) -> Result<T>,
) -> Result<T> {
    let conductor = agent.conductor.raw_handle();
    let cell = agent.cell();
    let workspace = SourceChainWorkspace::new(
        cell.dht_store().clone(),
        agent.conductor.keystore(),
        agent.pubkey.clone(),
    )
    .await?;
    let written = write(workspace.source_chain()).await?;
    let network: DynHolochainP2pDna = Arc::new(HolochainP2pDna::new(
        conductor.holochain_p2p().clone(),
        cell.dna_hash().clone(),
    ));
    let ribosome = conductor.test_get_ribosome(cell.cell_id())?;
    inline_validation(workspace.clone(), network.clone(), conductor, ribosome).await?;
    workspace
        .source_chain()
        .flush(network.target_arcs().await?)
        .await?;
    agent
        .conductor
        .get_cell_triggers(cell.cell_id())
        .await?
        .publish_dht_ops
        .trigger(&"past the coordinator");
    Ok(written)
}

fn link_type_of(link_type: LinkTypes) -> LinkType {
    let index = LinkTypes::iter()
        .position(|each| each == link_type)
        .expect("LinkTypes::iter() yields every variant");
    LinkType(index as u8)
}

async fn signed_by(agent: &UnytAgent, action: Action) -> Result<SignedActionHashed> {
    let bytes = holochain_serialized_bytes::encode(&action)?;
    let signature = agent
        .conductor
        .keystore()
        .sign(agent.pubkey.clone(), bytes.into())
        .await?;
    Ok(SignedActionHashed::with_presigned(
        ActionHashed::from_content_sync(action),
        signature,
    ))
}

/// `record`'s ops of `op_types`, as a peer publishes them.
fn ops_of(record: &Record, op_types: &[ChainOpType]) -> Vec<(DhtOpHashed, bool)> {
    let signed = SignedAction::new(record.action().clone(), record.signature().clone());
    let entry = match record.entry().as_option() {
        Some(entry) => OpEntry::Present(entry.clone()),
        None => OpEntry::ActionOnly,
    };
    op_types
        .iter()
        .map(|op_type| {
            let op = ChainOp::from_type(*op_type, signed.clone(), entry.clone());
            (DhtOpHashed::from_content_sync(DhtOp::from(op)), false)
        })
        .collect()
}

/// `record`'s ops of `op_types`, as a peer answers a get with them.
fn cached_ops_of(record: &Record, op_types: &[ChainOpType]) -> Result<RenderedOps> {
    Ok(RenderedOps {
        entry: record
            .entry()
            .as_option()
            .cloned()
            .map(EntryHashed::from_content_sync),
        ops: op_types
            .iter()
            .map(|op_type| {
                RenderedOp::new(
                    record.action().clone(),
                    record.signature().clone(),
                    Some(ValidationStatus::Valid),
                    *op_type,
                )
            })
            .collect::<Result<_, _>>()?,
        warrant: None,
    })
}

/// Ops written straight into a node's store wait there until its validation
/// runs.
async fn validate_held_ops(agent: &UnytAgent) -> Result<()> {
    agent
        .conductor
        .get_cell_triggers(agent.cell().cell_id())
        .await?
        .sys_validation
        .trigger(&"held ops");
    Ok(())
}

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn ignore_notification_lifecycle(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(3, arc_mode, None, None).await?;

    let spender = &test_env.agents[0];
    let executor = &test_env.agents[1];
    let receiver = &test_env.agents[2];

    // A parked spend puts an execution-request notification link on the
    // executor's pubkey (SendExecutorParkedLinkNotification).
    let smart_agreement_id = create_verify_signature_rave(executor, "").await?;
    test_env.await_consistency().await?;

    spender
        .create_parked_spend(CreateParkedSpendInput {
            ea_id: smart_agreement_id,
            executor: Some(executor.pubkey.clone()),
            ct_role_id: None,
            amount: UnitMap::from(vec![(0, "1")]),
            spender_payload: serde_json::json!({
                "receiver": receiver.pubkey.to_string(),
            }),
            lane_definitions: vec![],
        })
        .await?;
    test_env.await_consistency().await?;

    // List-before-ignore mirrors the UI and is load-bearing: ignore's
    // ParkedSpend arm removes the link with a LOCAL query, which only sees the
    // spender-authored link after these network reads have run.
    let links = executor.get_all_notification_links().await?.result;
    assert_eq!(
        links.requests_to_execute_agreements.len(),
        1,
        "executor ({}) should see the parked-spend notification link",
        arc_mode.label()
    );
    let requests = executor.get_requests_to_execute_agreements().await?.result;
    assert_eq!(requests.len(), 1, "one execution request expected");

    // The extern returns a GroupedParked envelope per agreement; the inner
    // ParkedSpend transaction (id = the parked link the notification link
    // targets) is what ignore_notification expects — same shape the UI's
    // transaction rows hold.
    let attached = expect_grouped_parked(&requests[0]);
    assert_eq!(attached.len(), 1);

    // Ignore it — then settle the DeleteLink before the re-fetch, so the
    // network reads below observe it at the link-base authority.
    executor.ignore_notification(&attached[0]).await?;
    test_env.await_consistency().await?;

    let links_after = executor.get_all_notification_links().await?.result;
    assert_eq!(
        links_after.requests_to_execute_agreements.len(),
        0,
        "the ignored notification link must be gone ({})",
        arc_mode.label()
    );
    let requests_after = executor.get_requests_to_execute_agreements().await?.result;
    assert!(
        requests_after.is_empty(),
        "the ignored request must stay gone on re-fetch ({})",
        arc_mode.label()
    );

    // Transaction types without a notification link are refused explicitly
    // (the catch-all arm in coordinator externs/core/actions.rs).
    spender
        .create_commitment(CommitmentInput {
            counterparty: executor.pubkey.clone().into(),
            amount: UnitMap::from(vec![(0, "-1")]),
            note: None,
            lane_definitions: vec![],
        })
        .await?;
    test_env.await_consistency().await?;

    let actionable = executor.get_actionable_transactions().await?.result;
    assert_eq!(actionable.commitment_actionable.len(), 1);
    let ignore_commitment = executor
        .ignore_notification(&actionable.commitment_actionable[0])
        .await;
    assert_refused(
        ignore_commitment,
        "not expected to have a notification link",
        "ignore_notification on a commitment",
    );

    test_env.shutdown().await?;
    Ok(())
}
