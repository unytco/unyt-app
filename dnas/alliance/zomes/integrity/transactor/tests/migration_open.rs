//! Validation tests for `validate_opening_state_summary`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/migration/open.rs`.
//!
//! Host-call sites:
//! 1. `must_get_agent_activity`: the actions before the open, for the
//!    first-entry rule, which reads only their types (and `zome_info` to type
//!    a link).
//! 2. `GlobalDefinition::must_get(&state.global_definition)?`: wraps
//!    `must_get_valid_record` (fetches the opening pair).
//! 3. `verify_signature(...)`: once per carried notary signature, inside
//!    `verify_notary_threshold`, over `CloseAttestation { payload, close_action }`.
//!
//! All must propagate `HostShortCircuit` per Phase 1.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::migration::close::ClosingStateSummary;
use rave_engine::types::entries::migration::open::OpeningStateSummary;
use rave_engine::types::entries::migration::v0_2::{
    AgreementCarryForward, CloseAttestation, NotarySignature, SummaryStatePayload,
};
use rave_engine::types::entries::{DeclaredEntryType, Reclaim};
use rave_engine::types::{
    Commitment, Ledger, LinkTypes, MigrationConfig, PredecessorTrust, Proposal,
};
use transactor_integrity::entries::migration::open::validate_opening_state_summary;
use transactor_integrity::prelude::{INIT_AGENT_MAX_ACTION_SEQ, MAX_CARRY_FORWARD_AGREEMENTS};

fn acf(seed: u8) -> AgreementCarryForward {
    AgreementCarryForward {
        smart_agreement_hash: action_hash_from_seed(seed),
        last_execution_action_hash: action_hash_from_seed(seed.wrapping_add(100)),
        carryover: serde_json::json!({ "n": seed }),
        locked: None,
        credit_limit: None,
    }
}

/// The GD action hash every opening fixture references.
fn gd_hash() -> ActionHash {
    action_hash_from_seed(5)
}

/// The source (predecessor) DNA every opening fixture's close came from —
/// distinct from `test_dna_hash()` (the target = the DNA being opened, which
/// the mocked `dna_info().hash` returns) and keyed into the fixture GDs'
/// `opening_predecessors`.
fn open_source() -> DnaHash {
    DnaHash::from_raw_36(vec![7; 36])
}

/// The predecessor's `CloseChain` action every opening fixture carries.
fn close_action() -> ActionHash {
    action_hash_from_seed(8)
}

fn notary_sig(seed: u8) -> NotarySignature {
    NotarySignature {
        notary: agent_pub_key_from_seed(seed),
        signature: Signature([0u8; 64]),
    }
}

/// Opening pair with one notary (seed 1), threshold 1 — for tests whose
/// subject is not the threshold.
fn single_notary_config() -> MigrationConfig {
    MigrationConfig {
        opening_predecessors: vec![PredecessorTrust {
            dna_hash: open_source(),
            notaries: vec![agent_pub_key_from_seed(1)],
            threshold: 1,
        }],
        ..Default::default()
    }
}

/// Opening pair with three notaries (seeds 1..=3), threshold 2 — the M-of-N
/// branches' config.
fn two_of_three_config() -> MigrationConfig {
    MigrationConfig {
        opening_predecessors: vec![PredecessorTrust {
            dna_hash: open_source(),
            notaries: vec![
                agent_pub_key_from_seed(1),
                agent_pub_key_from_seed(2),
                agent_pub_key_from_seed(3),
            ],
            threshold: 2,
        }],
        ..Default::default()
    }
}

/// An `OpeningStateSummary` bound to `agent`, carrying one signature per
/// `signers` seed and referencing the fixture GD.
fn opening_summary(agent: AgentPubKey, signers: &[u8]) -> OpeningStateSummary {
    OpeningStateSummary {
        payload: SummaryStatePayload {
            agent_pubkey: agent,
            source_dna_hash: open_source(),
            target_dna_hash: test_dna_hash(),
            closing_state: empty_summary_state(),
            chain_top: action_hash_from_seed(6),
        },
        close_action: close_action(),
        notary_signatures: signers.iter().map(|s| notary_sig(*s)).collect(),
        global_definition: gd_hash(),
    }
}

fn opening_summary_with(
    agent: AgentPubKey,
    section: Vec<AgreementCarryForward>,
) -> OpeningStateSummary {
    let mut open = opening_summary(agent, &[1]);
    open.payload.closing_state.agreement_carry_forward = section;
    open
}

// ---------------------------------------------------------------------------
// valid_
// ---------------------------------------------------------------------------

/// Full happy path: fresh chain, the author matches the payload's bound agent,
/// the carry-forward section is structurally valid, and two distinct listed
/// signers meet the 2-of-3 opening threshold → `Valid`.
#[test]
fn valid_when_threshold_met_two_of_three() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        two_of_three_config(),
    );
    expect_verify_signature(&mut mock, true);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(142);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_valid(validate_opening_state_summary(
        opening_summary(author, &[1, 3]),
        action,
    ));
}

/// Notaries sign the payload together with the predecessor's `CloseChain`
/// action, and a set of those signatures meets the threshold.
#[test]
fn valid_when_signatures_cover_the_payload_and_close_action() {
    let author = agent_pub_key_from_seed(182);
    let open = opening_summary(author.clone(), &[1, 3]);
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        two_of_three_config(),
    );
    expect_verify_signature_over(
        &mut mock,
        CloseAttestation {
            payload: open.payload.clone(),
            close_action: close_action(),
        },
    );
    set_hdk(mock);

    let action = entry_creation_create(author, timestamp_millis(100));
    assert_valid(validate_opening_state_summary(open, action));
}

/// Signatures over the bare payload prove nothing about a close: a notary can
/// be asked to sign one before the chain closes, or it never closes at all.
#[test]
fn invalid_when_signatures_cover_only_the_payload() {
    let author = agent_pub_key_from_seed(183);
    let open = opening_summary(author.clone(), &[1, 3]);
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        two_of_three_config(),
    );
    expect_verify_signature_over(&mut mock, open.payload.clone());
    set_hdk(mock);

    let action = entry_creation_create(author, timestamp_millis(100));
    assert_invalid_contains(
        validate_opening_state_summary(open, action),
        "does not verify over the payload and close action",
    );
}

/// Signatures attesting another `CloseChain` do not carry over to this one.
#[test]
fn invalid_when_signatures_cover_another_close_action() {
    let author = agent_pub_key_from_seed(184);
    let open = opening_summary(author.clone(), &[1, 3]);
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        two_of_three_config(),
    );
    expect_verify_signature_over(
        &mut mock,
        CloseAttestation {
            payload: open.payload.clone(),
            close_action: action_hash_from_seed(9),
        },
    );
    set_hdk(mock);

    let action = entry_creation_create(author, timestamp_millis(100));
    assert_invalid_contains(
        validate_opening_state_summary(open, action),
        "does not verify over the payload and close action",
    );
}

// ---------------------------------------------------------------------------
// invalid_
// ---------------------------------------------------------------------------

/// The agent-binding replay defense (`payload.agent_pubkey == author`): a
/// payload whose bound agent differs from the chain author is rejected before
/// any signature check. Without this, a notary-signed close would be bearer-
/// redeemable — agent B could replay agent A's notarized close onto a fresh
/// chain and inherit their balance. The chain before it is empty, so the
/// agent-mismatch branch is the one under test.
#[test]
fn invalid_when_payload_agent_pubkey_mismatches_author() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    set_hdk(mock);

    // Payload is bound to one agent; the action is authored by a different one.
    let bound_agent = agent_pub_key_from_seed(145);
    let author = agent_pub_key_from_seed(146);
    assert_ne!(bound_agent, author);
    let action = entry_creation_create(author, timestamp_millis(100));

    let res = validate_opening_state_summary(opening_summary(bound_agent, &[1]), action);
    assert_invalid_contains(res, "does not match the notarized agent");
}

/// One signature under a 2-of-3 opening pair → below threshold → `Invalid`.
#[test]
fn invalid_when_below_threshold() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        two_of_three_config(),
    );
    expect_verify_signature(&mut mock, true);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(147);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[2]), action),
        "the threshold is 2",
    );
}

/// The same notary signing twice does not reach the threshold — duplicates
/// reject the open outright. (The first signature verifies fine; the
/// duplicate fires on the second.)
#[test]
fn invalid_when_duplicate_signer() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        two_of_three_config(),
    );
    expect_verify_signature(&mut mock, true);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(148);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[2, 2]), action),
        "Duplicate notary signer",
    );
}

/// A signer absent from the GD's `opening_notaries` rejects the open. (The
/// first, listed signature verifies fine; the unlisted one fires second.)
#[test]
fn invalid_when_signer_not_listed() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        two_of_three_config(),
    );
    expect_verify_signature(&mut mock, true);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(149);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[1, 9]), action),
        "not a configured notary",
    );
}

/// The migrating agent cannot count itself among its notaries, even when the
/// GD (mis)lists it.
#[test]
fn invalid_when_self_signed() {
    let author = agent_pub_key_from_seed(135);
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        MigrationConfig {
            opening_predecessors: vec![PredecessorTrust {
                dna_hash: open_source(),
                notaries: vec![author.clone(), agent_pub_key_from_seed(1)],
                threshold: 2,
            }],
            ..Default::default()
        },
    );
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    let mut open = opening_summary(author.clone(), &[1]);
    open.notary_signatures.insert(
        0,
        NotarySignature {
            notary: author,
            signature: Signature([0u8; 64]),
        },
    );

    assert_invalid_contains(
        validate_opening_state_summary(open, action),
        "cannot notarise its own close",
    );
}

/// A carried signature that fails `verify_signature` rejects the open — a
/// forged signature never just "doesn't count".
#[test]
fn invalid_when_signature_does_not_verify() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        two_of_three_config(),
    );
    expect_verify_signature(&mut mock, false);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(136);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[1, 2]), action),
        "does not verify",
    );
}

/// Empty `opening_predecessors` means migration onto this DNA is disabled: the
/// close's `source_dna_hash` resolves to no trusted predecessor, so every open is
/// rejected rather than trivially passing (AC 5: a disabled direction never
/// passes trivially).
#[test]
fn invalid_when_opening_predecessors_empty() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        MigrationConfig::default(),
    );
    set_hdk(mock);

    let author = agent_pub_key_from_seed(137);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[1]), action),
        "is not an accepted predecessor",
    );
}

/// Single-landing (AC 2): an opening summary whose `target_dna_hash` is not this
/// DNA is rejected — the same close cannot be replayed onto another version. The
/// mocked `dna_info().hash` is `test_dna_hash()`.
#[test]
fn invalid_when_target_dna_mismatch() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(177);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    // Bind the close to a different target than the DNA being opened.
    let mut open = opening_summary(author, &[1]);
    open.payload.target_dna_hash = DnaHash::from_raw_36(vec![8; 36]);

    assert_invalid_contains(
        validate_opening_state_summary(open, action),
        "names a different target DNA",
    );
}

/// AC 1: a close whose `source_dna_hash` has no entry in the target GD's
/// `opening_predecessors` is rejected, even when the map is non-empty.
#[test]
fn invalid_when_source_not_accepted_predecessor() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    // The map trusts a *different* predecessor than this close's source.
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        MigrationConfig {
            opening_predecessors: vec![PredecessorTrust {
                dna_hash: DnaHash::from_raw_36(vec![9; 36]),
                notaries: vec![agent_pub_key_from_seed(1)],
                threshold: 1,
            }],
            ..Default::default()
        },
    );
    set_hdk(mock);

    let author = agent_pub_key_from_seed(178);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[1]), action),
        "is not an accepted predecessor",
    );
}

/// AC 1 (skip): with several accepted predecessors carrying different notary
/// sets/thresholds, the entry matching this close's `source_dna_hash` is the one
/// enforced — the source's own 2-of-3 pair is selected, not the other
/// predecessor's 1-of-1. A `Valid` result proves the correct entry was chosen
/// (the other entry's lone notary, seed 8, is absent from these signatures).
#[test]
fn valid_when_correct_predecessor_selected_among_many() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        MigrationConfig {
            opening_predecessors: vec![
                // A different predecessor (1-of-1) that must NOT be selected.
                PredecessorTrust {
                    dna_hash: DnaHash::from_raw_36(vec![9; 36]),
                    notaries: vec![agent_pub_key_from_seed(8)],
                    threshold: 1,
                },
                // This close's source — a 2-of-3 pair.
                PredecessorTrust {
                    dna_hash: open_source(),
                    notaries: vec![
                        agent_pub_key_from_seed(1),
                        agent_pub_key_from_seed(2),
                        agent_pub_key_from_seed(3),
                    ],
                    threshold: 2,
                },
            ],
            ..Default::default()
        },
    );
    expect_verify_signature(&mut mock, true);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(179);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    // Two listed signers from the SOURCE's pair meet its 2-of-3 threshold.
    assert_valid(validate_opening_state_summary(
        opening_summary(author, &[1, 3]),
        action,
    ));
}

/// Two section entries share a `smart_agreement_hash` → structural check fails
/// (ahead of the signature check) → `Invalid`. The author matches the payload's
/// bound agent so validation reaches the carry-forward structure check.
#[test]
fn invalid_when_duplicate_smart_agreement_hash() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(143);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    let res =
        validate_opening_state_summary(opening_summary_with(author, vec![acf(1), acf(1)]), action);
    assert_invalid_contains(res, "Duplicate agreement");
}

/// A section larger than the cap is rejected by the structural bound check.
#[test]
fn invalid_when_carry_forward_exceeds_bound() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(144);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    let section: Vec<_> = (0..=MAX_CARRY_FORWARD_AGREEMENTS)
        .map(|i| acf(i as u8))
        .collect();
    let res = validate_opening_state_summary(opening_summary_with(author, section), action);
    assert_invalid_contains(res, "limit is");
}

/// A chain already holding a balance cannot open a migrated one on top.
#[test]
fn invalid_when_chain_not_fresh_balance() {
    let mut mock = MockHdkT::new();
    let author = agent_pub_key_from_seed(180);
    let reclaim = Reclaim {
        rejection: action_hash_from_seed(50),
        payload: rave_engine::types::common::Payload::default(),
        timestamp: Timestamp::from_micros(1),
        ledger: Ledger::new(vec![(0, "10")], vec![], vec![], vec![]),
    };
    let entry = Entry::try_from(reclaim).expect("serialize Reclaim into Entry");
    expect_chain_with_single_app_entry::<Reclaim>(&mut mock, author.clone(), entry);
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[1]), action),
        "MIG_NON_FRESH_CHAIN",
    );
}

/// A chain already owing fees cannot open a migrated balance.
#[test]
fn invalid_when_chain_not_fresh_fees() {
    let mut mock = MockHdkT::new();
    let author = agent_pub_key_from_seed(181);
    let reclaim = Reclaim {
        rejection: action_hash_from_seed(51),
        payload: rave_engine::types::common::Payload::default(),
        timestamp: Timestamp::from_micros(1),
        ledger: Ledger::new(vec![], vec![], vec![(0, "5")], vec![]),
    };
    let entry = Entry::try_from(reclaim).expect("serialize Reclaim into Entry");
    expect_chain_with_single_app_entry::<Reclaim>(&mut mock, author.clone(), entry);
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[1]), action),
        "MIG_NON_FRESH_CHAIN",
    );
}

// ---------------------------------------------------------------------------
// the first-entry rule
// ---------------------------------------------------------------------------

/// `author`'s chain before the open, one action per `ActionData`, handed back
/// by `must_get_agent_activity`. The rule reads action types only, so no
/// record is mocked: a fetch would fail the test.
fn expect_chain_before_open(mock: &mut MockHdkT, author: &AgentPubKey, before: Vec<ActionData>) {
    let activity: Vec<AgentActivity> = before
        .into_iter()
        .enumerate()
        .map(|(seq, data)| {
            let action = Action {
                header: ActionHeader {
                    author: author.clone(),
                    timestamp: Timestamp::from_micros(seq as i64),
                    action_seq: seq as u32,
                    prev_action: (seq > 0).then(|| action_hash_from_seed(seq as u8)),
                },
                data,
            };
            AgentActivity {
                action: SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
                cached_entry: None,
            }
        })
        .collect();
    // The whole chain back to genesis, from the open's `prev_action`.
    let walk = MustGetAgentActivityInput {
        author: author.clone(),
        chain_filter: ChainFilter::new(action_hash_from_seed(0)),
    };
    mock.expect_must_get_agent_activity()
        .withf(move |input| *input == walk)
        .returning(move |_| Ok(activity.clone()));
    set_zome_info_with_link_types(mock, 24, LINK_TYPE_COUNT);
}

fn create(entry_type: EntryType) -> ActionData {
    ActionData::Create(CreateData {
        entry_type,
        entry_hash: entry_hash_from_seed(3),
    })
}

fn app(entry_index: EntryDefIndex) -> EntryType {
    EntryType::App(AppEntryDef {
        entry_index,
        zome_index: 0.into(),
        visibility: EntryVisibility::Public,
    })
}

fn link(author: &AgentPubKey, link_type: LinkTypes) -> ActionData {
    ActionData::CreateLink(CreateLinkData {
        base_address: entry_hash_from_seed(4).into(),
        target_address: author.clone().into(),
        zome_index: 0.into(),
        link_type: LinkType(link_type_index(link_type)),
        tag: LinkTag::new(""),
    })
}

/// Genesis and the init capability grant: the system actions ahead of an open.
fn system_actions() -> Vec<ActionData> {
    vec![
        ActionData::Dna(DnaData {
            dna_hash: test_dna_hash(),
        }),
        ActionData::AgentValidationPkg(AgentValidationPkgData {
            membrane_proof: None,
        }),
        create(EntryType::AgentPubKey),
        create(EntryType::CapGrant),
    ]
}

/// Everything `init` commits ahead of an open: the system actions and the
/// author's `InitAgent` link.
fn init(author: &AgentPubKey) -> Vec<ActionData> {
    let mut before = system_actions();
    before.push(link(author, LinkTypes::InitAgent));
    before
}

/// `init`'s own actions, then `extra`.
fn init_then(author: &AgentPubKey, extra: Vec<ActionData>) -> Vec<ActionData> {
    let mut before = init(author);
    before.extend(extra);
    before
}

fn assert_not_first(author: AgentPubKey, before: Vec<ActionData>) {
    let mut mock = MockHdkT::new();
    expect_chain_before_open(&mut mock, &author, before);
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[1]), action),
        "must be the first entry on its chain",
    );
}

/// Genesis, the init capability grant and the author's `InitAgent` link are
/// all `init` commits before the open, and none of them counts.
#[test]
fn valid_when_only_init_precedes_the_open() {
    let author = agent_pub_key_from_seed(185);
    let mut mock = MockHdkT::new();
    expect_chain_before_open(&mut mock, &author, init(&author));
    set_test_dna_info(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        single_notary_config(),
    );
    expect_verify_signature(&mut mock, true);
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_valid(validate_opening_state_summary(
        opening_summary(author, &[1]),
        action,
    ));
}

/// A spend before the open would be credited the migrated balance on top.
#[test]
fn invalid_when_a_spend_precedes_the_open() {
    let author = agent_pub_key_from_seed(186);
    let before = init_then(&author, vec![create(app(Commitment::ENTRY_DEF_INDEX))]);
    assert_not_first(author, before);
}

#[test]
fn invalid_when_an_invoice_precedes_the_open() {
    let author = agent_pub_key_from_seed(187);
    let before = init_then(&author, vec![create(app(Proposal::ENTRY_DEF_INDEX))]);
    assert_not_first(author, before);
}

/// The replay: open, spend back to exactly zero, open again with the same
/// package. The earlier open alone refuses the second, whatever the balance.
#[test]
fn invalid_when_an_earlier_open_precedes_the_open_with_the_balance_back_at_zero() {
    let author = agent_pub_key_from_seed(188);
    let before = init_then(
        &author,
        vec![
            create(app(OpeningStateSummary::ENTRY_DEF_INDEX)),
            ActionData::OpenChain(OpenChainData {
                prev_target: MigrationTarget::Dna(DnaHash::from_raw_36(vec![7; 36])),
                close_hash: action_hash_from_seed(8),
            }),
            create(app(Commitment::ENTRY_DEF_INDEX)),
        ],
    );
    assert_not_first(author, before);
}

#[test]
fn invalid_when_an_app_update_precedes_the_open() {
    let author = agent_pub_key_from_seed(189);
    let before = init_then(
        &author,
        vec![ActionData::Update(UpdateData {
            original_action_address: action_hash_from_seed(9),
            original_entry_address: entry_hash_from_seed(9),
            entry_type: app(Proposal::ENTRY_DEF_INDEX),
            entry_hash: entry_hash_from_seed(10),
        })],
    );
    assert_not_first(author, before);
}

/// In place of the `InitAgent` link, so only its type refuses it.
#[test]
fn invalid_when_another_link_precedes_the_open() {
    let author = agent_pub_key_from_seed(191);
    let mut before = system_actions();
    before.push(link(&author, LinkTypes::ParkedSpendBalance));
    assert_not_first(author, before);
}

#[test]
fn invalid_when_a_second_init_agent_link_precedes_the_open() {
    let author = agent_pub_key_from_seed(192);
    let before = init_then(&author, vec![link(&author, LinkTypes::InitAgent)]);
    assert_not_first(author, before);
}

#[test]
fn invalid_when_the_chain_closed_before_the_open() {
    let author = agent_pub_key_from_seed(196);
    let before = init_then(
        &author,
        vec![ActionData::CloseChain(CloseChainData { new_target: None })],
    );
    let mut mock = MockHdkT::new();
    expect_chain_before_open(&mut mock, &author, before);
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_refused_after_close(validate_opening_state_summary(
        opening_summary(author, &[1]),
        action,
    ));
}

#[test]
fn invalid_when_a_delete_precedes_the_open() {
    let author = agent_pub_key_from_seed(193);
    let before = init_then(
        &author,
        vec![ActionData::Delete(DeleteData {
            deletes_address: action_hash_from_seed(11),
            deletes_entry_address: entry_hash_from_seed(11),
        })],
    );
    assert_not_first(author, before);
}

#[test]
fn invalid_when_a_delete_link_precedes_the_open() {
    let author = agent_pub_key_from_seed(194);
    let before = init_then(
        &author,
        vec![ActionData::DeleteLink(DeleteLinkData {
            base_address: entry_hash_from_seed(4).into(),
            link_add_address: action_hash_from_seed(12),
        })],
    );
    assert_not_first(author, before);
}

// ---------------------------------------------------------------------------
// regression_
// ---------------------------------------------------------------------------

#[test]
fn regression_must_get_agent_activity_propagates_host_short_circuit() {
    // First host call: `must_get_agent_activity`, for the first-entry rule.
    // `HostShortCircuit` must propagate.
    let mut mock = MockHdkT::new();
    expect_must_get_agent_activity_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(141);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_host_short_circuit(validate_opening_state_summary(
        opening_summary(author, &[1]),
        action,
    ));
}

#[test]
fn regression_zome_info_propagates_host_short_circuit() {
    // Typing a link before the open reads `zome_info`. `HostShortCircuit`
    // must propagate.
    let author = agent_pub_key_from_seed(195);
    let mut mock = MockHdkT::new();
    let activity = AgentActivity {
        action: SignedActionHashed::new_unchecked(
            Action {
                header: ActionHeader {
                    author: author.clone(),
                    timestamp: Timestamp::from_micros(1),
                    action_seq: 4,
                    prev_action: Some(action_hash_from_seed(3)),
                },
                data: link(&author, LinkTypes::InitAgent),
            },
            Signature([0u8; 64]),
        ),
        cached_entry: None,
    };
    mock.expect_must_get_agent_activity()
        .returning(move |_| Ok(vec![activity.clone()]));
    expect_zome_info_short_circuits(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author.clone(), timestamp_millis(100));
    assert_host_short_circuit(validate_opening_state_summary(
        opening_summary(author, &[1]),
        action,
    ));
}

#[test]
fn regression_must_get_valid_record_propagates_host_short_circuit() {
    // Second host call: `must_get_valid_record` (GlobalDefinition fetch) inside
    // the validator. Activity must succeed first (fresh chain, no activities)
    // so the GD fetch is reached. `HostShortCircuit` must propagate.
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(141);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_host_short_circuit(validate_opening_state_summary(
        opening_summary(author, &[1]),
        action,
    ));
}

#[test]
fn regression_verify_signature_propagates_host_short_circuit() {
    // Third host call: `verify_signature` inside `verify_notary_threshold`.
    // Activity succeeds (fresh chain), the GD fetch returns the opening pair,
    // then verify_signature short-circuits. `HostShortCircuit` must propagate.
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    expect_must_get_valid_record_returns_global_definition(
        &mut mock,
        gd_hash(),
        single_notary_config(),
    );
    expect_verify_signature_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(141);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_host_short_circuit(validate_opening_state_summary(
        opening_summary(author, &[1]),
        action,
    ));
}

// ---------------------------------------------------------------------------
// errors_
// ---------------------------------------------------------------------------

#[test]
fn errors_when_update_attempted() {
    // Update branch returns `Err(WasmError("...not allowed"))` (not Invalid).
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(140);
    let entry_type = EntryType::App(AppEntryDef {
        entry_index: 0.into(),
        zome_index: 0.into(),
        visibility: EntryVisibility::Public,
    });
    let action = TypedAction {
        header: ActionHeader {
            author: author.clone(),
            timestamp: Timestamp::from_micros(1),
            action_seq: 2,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: UpdateData {
            original_action_address: action_hash_from_seed(1),
            original_entry_address: EntryHash::from_raw_36(vec![8; 36]),
            entry_type,
            entry_hash: EntryHash::from_raw_36(vec![9; 36]),
        },
    }
    .into();

    assert_errs_containing(
        validate_opening_state_summary(opening_summary(author, &[1]), action),
        "update is not allowed",
    );
}

// ---------------------------------------------------------------------------
// invalid_ (out-of-window global definition — B104)
// ---------------------------------------------------------------------------

/// An open referencing an expired GD is refused with a terminal
/// `MigrationError`-tagged `Invalid`, not a retryable guest `Err`.
#[test]
fn invalid_when_gd_expired() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    // Action timestamp is 100ms = 100_000µs; the GD expired at 50µs.
    expect_must_get_valid_record_returns_global_definition_with_window(
        &mut mock,
        gd_hash(),
        single_notary_config(),
        0,
        50,
    );
    set_hdk(mock);

    let author = agent_pub_key_from_seed(138);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[1]), action),
        "MIG_GD_OUT_OF_WINDOW",
    );
}

/// An open referencing a GD that is not yet in effect is likewise refused with
/// `Invalid`.
#[test]
fn invalid_when_gd_not_yet_effective() {
    let mut mock = MockHdkT::new();
    set_test_dna_info(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    // Action timestamp is 100ms = 100_000µs; the GD becomes effective at 200_000µs.
    expect_must_get_valid_record_returns_global_definition_with_window(
        &mut mock,
        gd_hash(),
        single_notary_config(),
        200_000,
        i64::MAX,
    );
    set_hdk(mock);

    let author = agent_pub_key_from_seed(139);
    let action = entry_creation_create(author.clone(), timestamp_millis(100));

    assert_invalid_contains(
        validate_opening_state_summary(opening_summary(author, &[1]), action),
        "MIG_GD_OUT_OF_WINDOW",
    );
}

/// An open's bytes decode as a close too, so they cannot say which of the two
/// a record is. The opening state is read from the slot its author committed
/// under.
#[test]
fn the_opening_state_is_not_read_from_a_closing_summary() {
    let author = agent_pub_key_from_seed(190);
    let entry = Entry::try_from(opening_summary(author.clone(), &[1]))
        .expect("serialize the opening summary");

    let as_close = record_with_app_entry::<ClosingStateSummary>(entry.clone());
    let read = OpeningStateSummary::on_chain(runs_of(author.clone(), vec![as_close]).walk())
        .expect("a walk of a chain in memory");
    println!("the opening state over a close-typed summary: {read:?}");
    assert!(read.is_none(), "a close is not this chain's opening state");

    let as_open = record_with_app_entry::<OpeningStateSummary>(entry);
    assert!(
        OpeningStateSummary::on_chain(runs_of(author, vec![as_open]).walk())
            .expect("a walk of a chain in memory")
            .is_some(),
        "the same bytes at the opening slot are still read"
    );
}

#[test]
fn an_opening_past_inits_writes_is_refused_before_any_walk() {
    let author = agent_pub_key_from_seed(191);
    let mut action = entry_creation_create(author.clone(), timestamp_millis(100));
    action.header.action_seq = INIT_AGENT_MAX_ACTION_SEQ + 1;
    assert_refused_without_a_read(
        MockHdkT::new(),
        || validate_opening_state_summary(opening_summary(author, &[1]), action),
        "must be the first entry on its chain",
    );
}

#[test]
fn an_opening_at_the_last_of_inits_writes_is_walked() {
    let author = agent_pub_key_from_seed(192);
    let mut action = entry_creation_create(author.clone(), timestamp_millis(100));
    action.header.action_seq = INIT_AGENT_MAX_ACTION_SEQ;
    let mut mock = MockHdkT::new();
    record_activity_reads(&mut mock, |_| Err(host_short_circuit()));
    set_hdk(mock);

    assert_host_short_circuit(validate_opening_state_summary(
        opening_summary(author, &[1]),
        action,
    ));
    assert_eq!(take_activity_reads().len(), 1);
}
