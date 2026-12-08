//! Does a record's declared entry type bind what its bytes are allowed to decode as?
//!
//! Sources under test:
//! - `crates/rave_engine/src/types/entries/declared_entry_type.rs`: `DeclaredEntryType`
//! - `crates/rave_engine/src/types/ledger/mod.rs`: `Ledger::calculate_from`
//! - `crates/rave_engine/src/types/entries/blob/doc_def.rs`: `DocDef`
//! - `crates/rave_engine/src/types/entries/reclaim.rs`: `Reclaim`
//! - `crates/rave_engine/src/types/entries/global/global_definition.rs`: `GlobalDefinition::must_get`
//! - `crates/rave_engine/src/types/ext_types/transaction.rs`: `Transaction::try_from(&Record)`
//! - `crates/rave_engine/src/types/entries/rave/runs.rs`: `Runs::latest`
//! - `crates/rave_engine/src/types/entries/accept.rs`: `AcceptWrapper::is_interacted_with`
//! - `crates/rave_engine/src/types/entries/commitment.rs`: `CommitmentWrapper::is_interacted_with`
//! - `crates/rave_engine/src/types/entries/proposal.rs`: `ProposalWrapper::is_interacted_with`
//!
//! `holochain_serialized_bytes::encode` builds its msgpack serializer with
//! `.with_struct_map()`, so every app entry is a named map, and serde's derived
//! `Deserialize` skips unknown keys unless the type opts into
//! `deny_unknown_fields`. Nothing in this repo does. These tests pin what that
//! combination actually permits against the pinned stack, rather than against a
//! standalone rmp-serde reproduction, and then pin what the reader does about
//! it: a fetch and a chain scan read a record as the type its author committed
//! it under, so bytes that decode as two types are only ever read as one.
//!
//! Every entry here is built through `#[hdk_entry_helper]` and
//! `Entry::try_from`, the same path a zome commit takes: no hand-rolled msgpack.

use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use hdk::prelude::*;
use rave_engine::helper_fn::{
    get_links_and_load_type, get_links_and_load_type_all_versions, load_type_from_links,
    CustomLoadedLinks, LoadedLinks,
};
use rave_engine::test_support::chain::TestChain;
use rave_engine::types::entries::global::lanes::{
    AddressBook, CommonRAVEAgreements, CommonSpecialAgents, LaneDefinition, UnitIssuerMap,
};
use rave_engine::types::entries::migration::close::ClosingStateSummary;
use rave_engine::types::entries::migration::open::OpeningStateSummary;
use rave_engine::types::entries::migration::v0_2::{SummaryState, SummaryStatePayload, SummaryTx};
use rave_engine::types::{
    Accept, AcceptWrapper, CarryForwardUnits, Commitment, CommitmentWrapper, DeclaredEntryType,
    DocDef, GlobalDefinition, Ledger, MigrationConfig, Oracles, Payload, PaymentSource, Proposal,
    ProposalWrapper, RAVEInput, RAVEInputHandler, RAVEOutput, Receipt, ReceiptWrapper, Reclaim,
    Reject, RejectHash, RejectWrapper, Runs, SystemRAVEAgreements, TagFilter, Transaction,
    TransactionFeeCompute, TransactionType, UnitIndexMap, UnitMap, RAVE,
};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

// ---------------------------------------------------------------------------
// The bytes a hostile peer commits.
// ---------------------------------------------------------------------------

/// One entry carrying `DocDef`'s fields and `Reclaim`'s together.
///
/// `DocDef` is the permissive end: `validate_create_doc_def` checks only its
/// content schema. `Reclaim` is the strict end: it carries the
/// author's `ledger`, which `Ledger::calculate_from` reads as the running
/// balance.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct TestDocDefAsReclaim {
    // `DocDef`
    pub content_schema: Vec<u8>,
    pub ui_schema: Vec<u8>,
    pub tags: Vec<TagFilter>,
    // `Reclaim`
    pub rejection: ActionHash,
    pub payload: Payload,
    pub timestamp: Timestamp,
    pub ledger: Ledger,
}

/// The same trick aimed at the entry that carries the fee schedule and the
/// notary list.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct TestDocDefAsGlobalDefinition {
    // `DocDef`
    pub content_schema: Vec<u8>,
    pub ui_schema: Vec<u8>,
    pub tags: Vec<TagFilter>,
    // `GlobalDefinition`
    pub lane_def: LaneDefinition,
    pub oracles: Oracles,
    pub system_rave_agreements: SystemRAVEAgreements,
    pub migration: MigrationConfig,
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

fn hash(seed: u8) -> ActionHash {
    ActionHash::from_raw_32(vec![seed; 32])
}

fn agent(seed: u8) -> AgentPubKey {
    AgentPubKey::from_raw_32(vec![seed; 32])
}

/// A balance no honest transaction could have produced.
fn forged_ledger() -> Ledger {
    Ledger {
        balance: UnitMap::from(vec![(0, "999999999999")]),
        carry_forward_units: CarryForwardUnits::new(),
        fees_owed: UnitMap::new(),
        proposed_balance: UnitMap::new(),
    }
}

fn content_schema() -> Vec<u8> {
    rmp_serde::to_vec(&serde_json::json!({ "type": "string" })).expect("encode the schema")
}

fn honest_doc_def() -> DocDef {
    DocDef {
        content_schema: content_schema(),
        ui_schema: vec![4, 5],
        tags: vec![TagFilter::Public("schemas".to_string())],
    }
}

fn test_doc_def_as_reclaim() -> TestDocDefAsReclaim {
    TestDocDefAsReclaim {
        content_schema: content_schema(),
        ui_schema: vec![4, 5],
        tags: vec![TagFilter::Public("schemas".to_string())],
        rejection: hash(9),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(0),
        ledger: forged_ledger(),
    }
}

fn attacker_global_definition() -> GlobalDefinition {
    GlobalDefinition {
        lane_def: LaneDefinition {
            effective_start_date: Timestamp::from_micros(0),
            expiration_date: Timestamp::from_micros(i64::MAX),
            special_agents: CommonSpecialAgents {
                bridging_agent: AddressBook {
                    pub_key: agent(60).into(),
                    address_book_data: serde_json::Value::Null,
                },
                reserver: None,
                ops_accounts: vec![],
                service_infrastructure_account: None,
                unit_issuers: UnitIssuerMap::new(),
            },
            rave_agreements: CommonRAVEAgreements {
                credit_limit_adjustment: Some(hash(61).into()),
                bridging_agreement: None,
                proof_of_service: hash(62).into(),
            },
            additional_special_agents: vec![],
            additional_rave_agreements: vec![],
            service_units: UnitIndexMap::new(),
        },
        oracles: Oracles {
            // The attacker names themselves the price oracle.
            pricing_oracle: Some(agent(66)),
        },
        system_rave_agreements: SystemRAVEAgreements {
            compute_credit_limit: hash(63).into(),
            compute_transaction_fee: TransactionFeeCompute {
                agreement: hash(64).into(),
                // An empty schedule charges nothing.
                unit_fees: vec![],
            },
        },
        migration: MigrationConfig {
            // The attacker names themselves the only closing notary.
            closing_notaries: vec![agent(67)],
            closing_threshold: 1,
            upgrade_targets: vec![],
            opening_predecessors: vec![],
        },
        unit_recovery: None,
    }
}

fn test_doc_def_as_global_definition() -> TestDocDefAsGlobalDefinition {
    let gd = attacker_global_definition();
    TestDocDefAsGlobalDefinition {
        content_schema: content_schema(),
        ui_schema: vec![4, 5],
        tags: vec![],
        lane_def: gd.lane_def,
        oracles: gd.oracles,
        system_rave_agreements: gd.system_rave_agreements,
        migration: gd.migration,
    }
}

/// A closing state whose balance is a number of its own.
fn summary_payload() -> SummaryStatePayload {
    SummaryStatePayload {
        agent_pubkey: agent(42),
        source_dna_hash: DnaHash::from_raw_36(vec![1; 36]),
        target_dna_hash: DnaHash::from_raw_36(vec![2; 36]),
        closing_state: SummaryState {
            opening_balance: UnitMap::new(),
            opening_carry_forward_units: CarryForwardUnits::new(),
            closing_balance: UnitMap::from(vec![(0, "7")]),
            closing_carry_forward_units: CarryForwardUnits::new(),
            summary_tx: SummaryTx {
                proposals: vec![],
                commitments: vec![],
                accepts: vec![],
                receipts: vec![],
                rejects: vec![],
                reclaims: vec![],
                spend_links: vec![],
            },
            agreement_carry_forward: vec![],
        },
        chain_top: hash(31),
    }
}

fn entry_bytes(entry: &Entry) -> Vec<u8> {
    match entry {
        Entry::App(bytes) => bytes.bytes().to_vec(),
        other => panic!("expected an app entry, got {other:?}"),
    }
}

/// The msgpack keys the pinned encoder actually wrote.
fn msgpack_keys(entry: &Entry) -> Vec<String> {
    let map: BTreeMap<String, serde::de::IgnoredAny> =
        rmp_serde::from_slice(&entry_bytes(entry)).expect("app entry bytes are a msgpack map");
    map.into_keys().collect()
}

/// A `Record` whose action declares an app entry, carrying `entry` verbatim.
/// `entry_index` is the entry-def slot the author committed under.
fn app_entry_record(
    author: AgentPubKey,
    entry_index: EntryDefIndex,
    entry: Entry,
    action_seq: u32,
) -> Record {
    zomed_app_entry_record(author, ZomeIndex(0), entry_index, entry, action_seq)
}

/// [`app_entry_record`] with the zome the slot is scoped to spelled out.
fn zomed_app_entry_record(
    author: AgentPubKey,
    zome_index: ZomeIndex,
    entry_index: EntryDefIndex,
    entry: Entry,
    action_seq: u32,
) -> Record {
    let action = Action {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(action_seq as i64),
            action_seq,
            prev_action: Some(hash(0)),
        },
        data: ActionData::Create(CreateData {
            entry_type: EntryType::App(AppEntryDef {
                entry_index,
                zome_index,
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![7; 36]),
        }),
    };
    Record::new(
        SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
        RecordEntry::Present(entry),
    )
}

/// Answer every `must_get_valid_record` with `record`.
fn set_must_get_valid_record(record: Record) {
    let mut mock = MockHdkT::new();
    mock.expect_must_get_valid_record()
        .returning(move |_| Ok(record.clone()));
    set_hdk(mock);
}

// ---------------------------------------------------------------------------
// 1. The encoding: named maps, unknown keys skipped.
// ---------------------------------------------------------------------------

#[test]
fn the_pinned_encoder_writes_a_named_map() {
    let entry = Entry::try_from(honest_doc_def()).expect("serialize a DocDef");
    let bytes = entry_bytes(&entry);

    // msgpack fixmap of 3 pairs, one per `DocDef` field.
    assert_eq!(
        bytes[0], 0x83,
        "expected a msgpack fixmap-of-3 marker, got {:#04x}; bytes {:?}",
        bytes[0], bytes
    );
    assert_eq!(
        msgpack_keys(&entry),
        vec!["content_schema", "tags", "ui_schema"],
        "an app entry is keyed by field name, not positional"
    );
}

#[test]
fn the_pinned_decoder_skips_unknown_keys() {
    let entry = Entry::try_from(test_doc_def_as_reclaim()).expect("serialize the union");
    let bytes = entry_bytes(&entry);

    assert_eq!(
        bytes[0], 0x87,
        "expected a msgpack fixmap-of-7 marker, got {:#04x}",
        bytes[0]
    );
    assert_eq!(
        msgpack_keys(&entry),
        vec![
            "content_schema",
            "ledger",
            "payload",
            "rejection",
            "tags",
            "timestamp",
            "ui_schema",
        ]
    );

    let doc_def = DocDef::try_from(&entry).expect("the union decodes as DocDef");
    assert_eq!(doc_def, honest_doc_def());
}

// ---------------------------------------------------------------------------
// 2. One byte string, two types.
// ---------------------------------------------------------------------------

#[test]
fn one_byte_string_decodes_as_both_doc_def_and_reclaim() {
    let entry = Entry::try_from(test_doc_def_as_reclaim()).expect("serialize the union");
    let bytes = entry_bytes(&entry);

    let as_doc_def = DocDef::try_from(&entry);
    let as_reclaim = Reclaim::try_from(&entry);

    println!(
        "union entry: {} bytes, first marker {:#04x}",
        bytes.len(),
        bytes[0]
    );
    println!("  as DocDef : {as_doc_def:?}");
    println!("  as Reclaim: {as_reclaim:?}");

    let as_doc_def = as_doc_def.expect("decodes as DocDef");
    let as_reclaim = as_reclaim.expect("decodes as Reclaim");

    assert_eq!(as_doc_def, honest_doc_def());
    assert_eq!(as_reclaim.ledger, forged_ledger());
    assert_eq!(
        entry_bytes(&Entry::try_from(test_doc_def_as_reclaim()).unwrap()),
        bytes,
        "both decodes read the very same bytes"
    );
}

/// The control: the confusion needs the union, it is not that anything decodes
/// as anything. A plain `DocDef` is missing every `Reclaim` field, and none of
/// them carries `#[serde(default)]`.
#[test]
fn a_plain_doc_def_does_not_decode_as_reclaim() {
    let entry = Entry::try_from(honest_doc_def()).expect("serialize a DocDef");
    let as_reclaim = Reclaim::try_from(&entry);
    println!("plain DocDef as Reclaim: {as_reclaim:?}");
    assert!(as_reclaim.is_err(), "a plain DocDef is not a Reclaim");
}

// ---------------------------------------------------------------------------
// 3. What `Ledger::calculate_from` returns for a chain holding that record.
// ---------------------------------------------------------------------------

#[test]
fn calculate_from_passes_over_a_doc_def_record_whose_bytes_are_a_reclaim() {
    let author = agent(42);
    let entry = Entry::try_from(test_doc_def_as_reclaim()).expect("serialize the union");
    let chain = vec![app_entry_record(author, DocDef::ENTRY_DEF_INDEX, entry, 3)];

    let ledger = Ledger::calculate_from(&chain).expect("no link to resolve");
    println!("calculate_from over a DocDef-typed record: {ledger:?}");

    assert_eq!(
        ledger,
        Ledger::empty(),
        "an entry committed under DocDef carries no balance, whatever its bytes decode as"
    );
    assert_ne!(ledger, forged_ledger());
}

/// The control for the scan: a `Reclaim` committed as a `Reclaim` is still what
/// the chain resolves to, so the filter refuses the forgery rather than
/// everything.
#[test]
fn calculate_from_reads_a_reclaim_committed_as_a_reclaim() {
    let entry = Entry::try_from(Reclaim {
        rejection: hash(9),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(0),
        ledger: forged_ledger(),
    })
    .expect("serialize a Reclaim");
    let chain = vec![app_entry_record(
        agent(42),
        Reclaim::ENTRY_DEF_INDEX,
        entry,
        3,
    )];

    assert_eq!(
        Ledger::calculate_from(&chain).expect("no link to resolve"),
        forged_ledger()
    );
}

/// Newest first, so the forged record is the author's chain top and still loses
/// to the honest `Reclaim` under it. The honest balance is its own number, so
/// this says the scan read that record rather than reaching the end of the
/// chain and returning nothing.
#[test]
fn the_older_honest_reclaim_wins_over_the_forged_doc_def() {
    let author = agent(42);
    let honest_ledger = Ledger {
        balance: UnitMap::from(vec![(0, "12")]),
        carry_forward_units: CarryForwardUnits::new(),
        fees_owed: UnitMap::new(),
        proposed_balance: UnitMap::new(),
    };
    let honest = app_entry_record(
        author.clone(),
        Reclaim::ENTRY_DEF_INDEX,
        Entry::try_from(Reclaim {
            rejection: hash(9),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            ledger: honest_ledger.clone(),
        })
        .expect("serialize an honest Reclaim"),
        1,
    );
    let forged = app_entry_record(
        author,
        DocDef::ENTRY_DEF_INDEX,
        Entry::try_from(test_doc_def_as_reclaim()).expect("serialize the union"),
        2,
    );

    assert_eq!(
        Ledger::calculate_from(&[honest, forged]).expect("no link to resolve"),
        honest_ledger
    );
}

/// The close's fields are a subset of the open's, so an open's bytes decode as
/// either and cannot say which one a record is. Before the slot was consulted a
/// chain top committed as the close read as an opening ledger.
#[test]
fn calculate_from_does_not_read_a_closing_summary_as_an_opening_one() {
    let entry = Entry::try_from(OpeningStateSummary {
        payload: summary_payload(),
        close_action: hash(31),
        notary_signatures: vec![],
        global_definition: hash(30),
    })
    .expect("serialize the summary");
    ClosingStateSummary::try_from(&entry).expect("an open's bytes decode as a close");

    let as_close = app_entry_record(
        agent(42),
        ClosingStateSummary::ENTRY_DEF_INDEX,
        entry.clone(),
        3,
    );
    assert_eq!(
        Ledger::calculate_from(&[as_close]).expect("no link to resolve"),
        Ledger::empty()
    );

    let as_open = app_entry_record(agent(42), OpeningStateSummary::ENTRY_DEF_INDEX, entry, 3);
    assert_eq!(
        Ledger::calculate_from(&[as_open])
            .expect("no link to resolve")
            .balance,
        UnitMap::from(vec![(0, "7")]),
        "the same bytes at the opening slot are still read"
    );
}

// ---------------------------------------------------------------------------
// 4. The same trick against `GlobalDefinition::must_get`.
// ---------------------------------------------------------------------------

#[test]
fn one_byte_string_decodes_as_both_doc_def_and_global_definition() {
    let entry = Entry::try_from(test_doc_def_as_global_definition()).expect("serialize the union");

    let as_doc_def = DocDef::try_from(&entry);
    let as_gd = GlobalDefinition::try_from(&entry);
    println!("  as DocDef          : {as_doc_def:?}");
    println!("  as GlobalDefinition: {as_gd:?}");

    as_doc_def.expect("decodes as DocDef");
    let as_gd = as_gd.expect("decodes as GlobalDefinition");
    assert_eq!(as_gd.migration, attacker_global_definition().migration);
}

#[test]
fn must_get_refuses_a_global_definition_read_out_of_a_doc_def_record() {
    set_must_get_valid_record(app_entry_record(
        agent(42),
        DocDef::ENTRY_DEF_INDEX,
        Entry::try_from(test_doc_def_as_global_definition()).expect("serialize the union"),
        4,
    ));

    let refused = GlobalDefinition::must_get(&hash(200));
    println!("GlobalDefinition::must_get over a DocDef-typed record: {refused:?}");

    let error = refused.expect_err("must_get refuses a record committed as a DocDef");
    let message = error.to_string();
    assert!(
        message.contains("GlobalDefinition") && message.contains("EntryDefIndex(16)"),
        "the refusal names the type asked for and the slot found: {message}"
    );
}

/// The control for the fetch: a `GlobalDefinition` committed as one is still
/// handed back.
#[test]
fn must_get_accepts_a_global_definition_committed_as_a_global_definition() {
    set_must_get_valid_record(app_entry_record(
        agent(42),
        GlobalDefinition::ENTRY_DEF_INDEX,
        Entry::try_from(attacker_global_definition()).expect("serialize a GlobalDefinition"),
        4,
    ));

    let gd = GlobalDefinition::must_get(&hash(200)).expect("must_get accepts its own type");
    let expected = attacker_global_definition();
    assert_eq!(gd.migration, expected.migration);
    assert_eq!(gd.oracles, expected.oracles);
}

/// The slot is scoped to the zome that declares it, so the same index in
/// another zome is another type.
#[test]
fn must_get_refuses_the_same_slot_in_another_zome() {
    set_must_get_valid_record(zomed_app_entry_record(
        agent(42),
        ZomeIndex(1),
        GlobalDefinition::ENTRY_DEF_INDEX,
        Entry::try_from(attacker_global_definition()).expect("serialize a GlobalDefinition"),
        4,
    ));

    let refused = GlobalDefinition::must_get(&hash(200));
    println!("GlobalDefinition::must_get over another zome's slot: {refused:?}");
    refused.expect_err("must_get refuses a slot scoped to another zome");
}

// ---------------------------------------------------------------------------
// 6. The coordinator readers: which transaction a record is, and which RAVE
//    the chain's latest is.
// ---------------------------------------------------------------------------

/// One entry carrying `DocDef`'s fields and `Proposal`'s together.
///
/// `Proposal` is the arm of `Transaction::try_from` that reaches no host when
/// `previous_proposal_hash` is `None`, so a record's bytes alone decided what
/// the UI was handed.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct TestDocDefAsProposal {
    // `DocDef`
    pub content_schema: Vec<u8>,
    pub ui_schema: Vec<u8>,
    pub tags: Vec<TagFilter>,
    // `Proposal`
    pub proposed_amount: UnitMap,
    pub counterparty: AgentPubKey,
    pub payload: Payload,
    pub timestamp: Timestamp,
    pub previous_proposal_hash: Option<ActionHash>,
    pub ledger: Ledger,
    pub fee: UnitMap,
    pub global_definition: ActionHash,
    pub lane_definitions: Vec<ActionHash>,
}

/// The same trick aimed at the chain scan that finds an agreement's last run.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct TestDocDefAsRave {
    // `DocDef`
    pub content_schema: Vec<u8>,
    pub ui_schema: Vec<u8>,
    pub tags: Vec<TagFilter>,
    // `RAVE`
    pub code_template: ActionHash,
    pub smart_agreement: ActionHash,
    pub required_inputs: Box<RAVEInput>,
    pub output: Box<RAVEOutput>,
    pub global_definition: ActionHash,
    pub lane_definitions: Vec<ActionHash>,
    pub executed_timestamp: Timestamp,
}

/// The agreement every RAVE fixture below runs under.
const AGREEMENT: u8 = 21;

fn proposal_amount() -> UnitMap {
    UnitMap::from(vec![(0, "424242")])
}

fn honest_proposal() -> Proposal {
    Proposal {
        proposed_amount: proposal_amount(),
        counterparty: agent(43),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(0),
        previous_proposal_hash: None,
        ledger: Ledger::empty(),
        fee: UnitMap::new(),
        global_definition: hash(22),
        lane_definitions: vec![],
    }
}

fn test_doc_def_as_proposal() -> TestDocDefAsProposal {
    let proposal = honest_proposal();
    TestDocDefAsProposal {
        content_schema: content_schema(),
        ui_schema: vec![4, 5],
        tags: vec![],
        proposed_amount: proposal.proposed_amount,
        counterparty: proposal.counterparty,
        payload: proposal.payload,
        timestamp: proposal.timestamp,
        previous_proposal_hash: proposal.previous_proposal_hash,
        ledger: proposal.ledger,
        fee: proposal.fee,
        global_definition: proposal.global_definition,
        lane_definitions: proposal.lane_definitions,
    }
}

fn honest_rave(credit_limit: UnitMap) -> RAVE {
    RAVE {
        code_template: hash(20),
        smart_agreement: hash(AGREEMENT),
        required_inputs: Box::new(RAVEInput::new(
            RAVEInputHandler::default(),
            RAVEInputHandler::default(),
        )),
        output: Box::new(RAVEOutput {
            credit_limit: Some(credit_limit),
            ..RAVEOutput::default()
        }),
        global_definition: hash(22),
        lane_definitions: vec![],
        executed_timestamp: Timestamp::from_micros(0),
    }
}

/// A credit limit no adjustment run would have granted.
fn forged_credit_limit() -> UnitMap {
    UnitMap::from(vec![(0, "888888888888")])
}

fn test_doc_def_as_rave() -> TestDocDefAsRave {
    let rave = honest_rave(forged_credit_limit());
    TestDocDefAsRave {
        content_schema: content_schema(),
        ui_schema: vec![4, 5],
        tags: vec![],
        code_template: rave.code_template,
        smart_agreement: rave.smart_agreement,
        required_inputs: rave.required_inputs,
        output: rave.output,
        global_definition: rave.global_definition,
        lane_definitions: rave.lane_definitions,
        executed_timestamp: rave.executed_timestamp,
    }
}

#[test]
fn transaction_try_from_refuses_a_proposal_read_out_of_a_doc_def_record() {
    let entry = Entry::try_from(test_doc_def_as_proposal()).expect("serialize the union");
    Proposal::try_from(&entry).expect("the union decodes as a Proposal");
    let record = app_entry_record(agent(42), DocDef::ENTRY_DEF_INDEX, entry, 3);

    let refused = Transaction::try_from(&record);
    println!("Transaction::try_from over a DocDef-typed record: {refused:?}");

    refused.expect_err("a record committed as a DocDef is no transaction");
}

/// The control for the conversion: a `Proposal` committed as one is still the
/// transaction the UI is handed.
#[test]
fn transaction_try_from_reads_a_proposal_committed_as_a_proposal() {
    let entry = Entry::try_from(honest_proposal()).expect("serialize a Proposal");
    let record = app_entry_record(agent(42), Proposal::ENTRY_DEF_INDEX, entry, 3);

    let tx = Transaction::try_from(&record).expect("a Proposal record is a Proposal transaction");
    assert_eq!(tx.tx_type, TransactionType::Proposal);
    assert_eq!(tx.amount, proposal_amount());
}

/// Which type an entry decodes as, among the ones `Transaction::try_from`
/// handles.
fn transaction_types_decoding(entry: &Entry) -> Vec<&'static str> {
    let mut decodes = Vec::new();
    if Proposal::try_from(entry).is_ok() {
        decodes.push("Proposal");
    }
    if Commitment::try_from(entry).is_ok() {
        decodes.push("Commitment");
    }
    if Accept::try_from(entry).is_ok() {
        decodes.push("Accept");
    }
    if Reject::try_from(entry).is_ok() {
        decodes.push("Reject");
    }
    if Reclaim::try_from(entry).is_ok() {
        decodes.push("Reclaim");
    }
    if Receipt::try_from(entry).is_ok() {
        decodes.push("Receipt");
    }
    if RAVE::try_from(entry).is_ok() {
        decodes.push("RAVE");
    }
    decodes
}

/// What binding the conversion costs an honest chain: nothing. No entry the
/// conversion handles decodes as another one, and no entry it does not handle
/// decodes as one at all, so every honest record takes the arm it took before
/// and `post_commit` signals the same set.
///
/// The six negotiation entries each require a `ledger` and `RAVE` requires
/// `required_inputs` and `output`; no other entry type in the zome declares a
/// field of those names, which is what keeps the second half true.
#[test]
fn no_honest_transaction_entry_decodes_as_another() {
    let counterparty = agent(43);
    let honest: Vec<(&str, Entry)> = vec![
        (
            "Proposal",
            Entry::try_from(honest_proposal()).expect("serialize a Proposal"),
        ),
        (
            "Commitment",
            Entry::try_from(Commitment {
                proposal: None,
                committed_amount: UnitMap::from(vec![(0, "1")]),
                fee: UnitMap::new(),
                counterparty: counterparty.clone(),
                payload: Payload::None,
                ledger: Ledger::empty(),
                timestamp: Timestamp::from_micros(0),
                global_definition: hash(22),
                lane_definitions: vec![],
            })
            .expect("serialize a Commitment"),
        ),
        (
            "Accept",
            Entry::try_from(Accept {
                commitment: hash(11),
                accepted_amount: UnitMap::from(vec![(0, "1")]),
                fee: UnitMap::new(),
                counterparty: counterparty.clone(),
                payload: Payload::None,
                ledger: Ledger::empty(),
                timestamp: Timestamp::from_micros(0),
                global_definition: hash(22),
                lane_definitions: vec![],
            })
            .expect("serialize an Accept"),
        ),
        (
            "Reject",
            Entry::try_from(honest_reject()).expect("serialize a Reject"),
        ),
        (
            "Reclaim",
            Entry::try_from(Reclaim {
                rejection: hash(13),
                payload: Payload::None,
                timestamp: Timestamp::from_micros(0),
                ledger: Ledger::empty(),
            })
            .expect("serialize a Reclaim"),
        ),
        (
            "Receipt",
            Entry::try_from(Receipt {
                source: PaymentSource::Accept(hash(14).into()),
                receipt_amount: UnitMap::from(vec![(0, "1")]),
                counterparty: vec![counterparty],
                payload: Payload::None,
                ledger: Ledger::empty(),
                timestamp: Timestamp::from_micros(0),
            })
            .expect("serialize a Receipt"),
        ),
        (
            "RAVE",
            Entry::try_from(honest_rave(UnitMap::from(vec![(0, "12")]))).expect("serialize a RAVE"),
        ),
    ];

    for (name, entry) in honest {
        assert_eq!(
            transaction_types_decoding(&entry),
            vec![name],
            "{name}'s bytes decode as something else too, so binding the \
             conversion moves which arm it takes"
        );
    }

    let not_transactions: Vec<(&str, Entry)> = vec![
        (
            "DocDef",
            Entry::try_from(honest_doc_def()).expect("serialize a DocDef"),
        ),
        (
            "GlobalDefinition",
            Entry::try_from(attacker_global_definition()).expect("serialize a GlobalDefinition"),
        ),
        (
            "LaneDefinition",
            Entry::try_from(attacker_global_definition().lane_def)
                .expect("serialize a LaneDefinition"),
        ),
        (
            "ClosingStateSummary",
            Entry::try_from(ClosingStateSummary {
                payload: summary_payload(),
                global_definition: hash(30),
            })
            .expect("serialize a ClosingStateSummary"),
        ),
        (
            "OpeningStateSummary",
            Entry::try_from(OpeningStateSummary {
                payload: summary_payload(),
                close_action: hash(31),
                notary_signatures: vec![],
                global_definition: hash(30),
            })
            .expect("serialize an OpeningStateSummary"),
        ),
    ];

    for (name, entry) in not_transactions {
        assert_eq!(
            transaction_types_decoding(&entry),
            Vec::<&str>::new(),
            "{name} decodes as a transaction, so a signal that fires for it today \
             stops firing once the conversion is bound"
        );
    }
}

/// The last run of an agreement is what a lock baseline and every `Custom`
/// input are derived from, so a record committed under another type carrying a
/// RAVE's bytes must not enter that scan.
#[test]
fn the_latest_run_passes_over_a_doc_def_record_whose_bytes_are_a_rave() {
    let entry = Entry::try_from(test_doc_def_as_rave()).expect("serialize the union");
    RAVE::try_from(&entry).expect("the union decodes as a RAVE");
    let chain = vec![app_entry_record(
        agent(42),
        DocDef::ENTRY_DEF_INDEX,
        entry,
        5,
    )];

    let latest = Runs::new(TestChain::of(agent(42), chain).walk())
        .latest(&hash(AGREEMENT))
        .expect("a walk of a chain in memory");
    println!("latest run over a DocDef-typed record: {latest:?}");

    assert!(
        latest.is_none(),
        "an entry committed under DocDef is no execution, whatever its bytes decode as"
    );
}

/// The control for the scan: the forged record is the chain top and still loses
/// to the honest RAVE under it, so the filter refuses the forgery rather than
/// everything. The honest run under it also has to win over an older honest
/// one, which is what makes the scan a "latest" rather than a "first".
#[test]
fn the_latest_run_reads_the_newest_rave_committed_as_a_rave() {
    let stale_limit = UnitMap::from(vec![(0, "3")]);
    let honest_limit = UnitMap::from(vec![(0, "12")]);
    let stale = app_entry_record(
        agent(42),
        RAVE::ENTRY_DEF_INDEX,
        Entry::try_from(honest_rave(stale_limit)).expect("serialize the older RAVE"),
        1,
    );
    let honest = app_entry_record(
        agent(42),
        RAVE::ENTRY_DEF_INDEX,
        Entry::try_from(honest_rave(honest_limit.clone())).expect("serialize an honest RAVE"),
        3,
    );
    let forged = app_entry_record(
        agent(42),
        DocDef::ENTRY_DEF_INDEX,
        Entry::try_from(test_doc_def_as_rave()).expect("serialize the union"),
        5,
    );
    let chain = TestChain::of(agent(42), vec![forged, honest, stale]);
    let honest = chain.records()[2].clone();

    let (id, rave) = Runs::new(chain.walk())
        .latest(&hash(AGREEMENT))
        .expect("a walk of a chain in memory")
        .expect("the honest RAVE is still found");

    assert_eq!(&id, honest.action_address());
    assert_eq!(rave.get_credit_limit(), Some(honest_limit));
}

// ---------------------------------------------------------------------------
// 7. The wrappers the status externs hand to the UI.
// ---------------------------------------------------------------------------

/// One entry carrying `DocDef`'s fields and `Reject`'s together.
///
/// `RejectWrapper` is written out rather than generated by `tx_wrapper!`
/// because `Reject` has no amount field, so it needs the same guard of its own.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct TestDocDefAsReject {
    // `DocDef`
    pub content_schema: Vec<u8>,
    pub ui_schema: Vec<u8>,
    pub tags: Vec<TagFilter>,
    // `Reject`
    pub hash: RejectHash,
    pub payload: Payload,
    pub timestamp: Timestamp,
    pub ledger: Ledger,
}

fn honest_reject() -> Reject {
    Reject {
        hash: RejectHash::Proposal(hash(12)),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(0),
        ledger: Ledger::empty(),
    }
}

fn test_doc_def_as_reject() -> TestDocDefAsReject {
    let reject = honest_reject();
    TestDocDefAsReject {
        content_schema: content_schema(),
        ui_schema: vec![4, 5],
        tags: vec![],
        hash: reject.hash,
        payload: reject.payload,
        timestamp: reject.timestamp,
        ledger: reject.ledger,
    }
}

/// `tx_wrapper!`'s four-argument shape. Its guard is the one expansion the
/// three-argument shape below also produces, so the two tests cover all four
/// wrappers the macro builds.
#[test]
fn proposal_wrapper_refuses_a_record_committed_as_a_doc_def() {
    let entry = Entry::try_from(test_doc_def_as_proposal()).expect("serialize the union");
    Proposal::try_from(&entry).expect("the union decodes as a Proposal");

    let refused = ProposalWrapper::try_from(&app_entry_record(
        agent(42),
        DocDef::ENTRY_DEF_INDEX,
        entry.clone(),
        3,
    ));
    println!("ProposalWrapper over a DocDef-typed record: {refused:?}");
    let error = refused.expect_err("a record committed as a DocDef is no proposal");
    let message = error.to_string();
    assert!(
        message.contains("Proposal") && message.contains("EntryDefIndex(16)"),
        "the refusal names the type asked for and the slot found: {message}"
    );

    let accepted = ProposalWrapper::try_from(&app_entry_record(
        agent(42),
        Proposal::ENTRY_DEF_INDEX,
        Entry::try_from(honest_proposal()).expect("serialize a Proposal"),
        3,
    ))
    .expect("a Proposal record is still a ProposalWrapper");
    assert_eq!(accepted.amount(), proposal_amount());
}

/// The hand-written arm, which sits in the same two `get_status_of_*` chains as
/// the generated ones and so needs the guard the macro cannot give it.
#[test]
fn reject_wrapper_refuses_a_record_committed_as_a_doc_def() {
    let entry = Entry::try_from(test_doc_def_as_reject()).expect("serialize the union");
    Reject::try_from(&entry).expect("the union decodes as a Reject");

    let refused = RejectWrapper::try_from(&app_entry_record(
        agent(42),
        DocDef::ENTRY_DEF_INDEX,
        entry,
        3,
    ));
    println!("RejectWrapper over a DocDef-typed record: {refused:?}");
    refused.expect_err("a record committed as a DocDef is no rejection");

    let accepted = RejectWrapper::try_from(&app_entry_record(
        agent(42),
        Reject::ENTRY_DEF_INDEX,
        Entry::try_from(honest_reject()).expect("serialize a Reject"),
        3,
    ))
    .expect("a Reject record is still a RejectWrapper");
    assert_eq!(accepted.data, honest_reject());
}

/// One entry carrying `DocDef`'s fields and `Receipt`'s together.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct ForgedDocDefAsReceipt {
    // `DocDef`
    pub content_schema: Vec<u8>,
    pub ui_schema: Vec<u8>,
    pub tags: Vec<TagFilter>,
    // `Receipt`
    pub source: PaymentSource,
    pub receipt_amount: UnitMap,
    pub counterparty: Vec<AgentPubKey>,
    pub payload: Payload,
    pub ledger: Ledger,
    pub timestamp: Timestamp,
}

fn receipt_amount() -> UnitMap {
    UnitMap::from(vec![(0, "777")])
}

fn honest_receipt() -> Receipt {
    Receipt {
        source: PaymentSource::Accept(hash(12).into()),
        receipt_amount: receipt_amount(),
        counterparty: vec![agent(43)],
        payload: Payload::None,
        ledger: Ledger::empty(),
        timestamp: Timestamp::from_micros(0),
    }
}

fn forged_doc_def_as_receipt() -> ForgedDocDefAsReceipt {
    let receipt = honest_receipt();
    ForgedDocDefAsReceipt {
        content_schema: content_schema(),
        ui_schema: vec![4, 5],
        tags: vec![],
        source: receipt.source,
        receipt_amount: receipt.receipt_amount,
        counterparty: receipt.counterparty,
        payload: receipt.payload,
        ledger: receipt.ledger,
        timestamp: receipt.timestamp,
    }
}

/// `get_status_of_accept` reads the counterparty's settling receipt through
/// this. `ReceiptWrapper` comes from `tx_wrapper!`'s arm without a `Transaction`
/// conversion, which is why it had no `TryFrom<&Record>` to guard at all.
#[test]
fn receipt_wrapper_refuses_a_record_committed_as_a_doc_def() {
    let entry = Entry::try_from(forged_doc_def_as_receipt()).expect("serialize the union");
    Receipt::try_from(&entry).expect("the union decodes as a Receipt");
    DocDef::try_from(&entry).expect("and as the DocDef it was committed as");

    let refused = ReceiptWrapper::try_from(&app_entry_record(
        agent(42),
        DocDef::ENTRY_DEF_INDEX,
        entry,
        3,
    ));
    println!("ReceiptWrapper over a DocDef-typed record: {refused:?}");
    let error = refused.expect_err("a record committed as a DocDef is no receipt");
    let message = error.to_string();
    assert!(
        message.contains("Receipt") && message.contains("EntryDefIndex(16)"),
        "the refusal names the type asked for and the slot found: {message}"
    );

    let accepted = ReceiptWrapper::try_from(&app_entry_record(
        agent(42),
        Receipt::ENTRY_DEF_INDEX,
        Entry::try_from(honest_receipt()).expect("serialize a Receipt"),
        3,
    ))
    .expect("a Receipt record is still a ReceiptWrapper");
    assert_eq!(accepted.amount(), receipt_amount());
}

// ---------------------------------------------------------------------------
// 8. The loaders that materialize linked records for the UI.
// ---------------------------------------------------------------------------

/// A link whose target is `record`'s action hash, which is what the loaders
/// match a fetched detail back against.
fn link_to(record: &Record) -> Link {
    Link {
        author: agent(42),
        base: hash(50).into(),
        target: record.action_address().clone().into(),
        timestamp: Timestamp::from_micros(0),
        zome_index: ZomeIndex(0),
        link_type: LinkType(0),
        tag: LinkTag::new(vec![]),
        create_link_hash: hash(51),
    }
}

/// Answer `get_links` with one link per record, and `get_details` with the
/// record each input names, so a loader walks exactly `records`. Driven by the
/// inputs rather than by call order, because the loaders batch their fetches.
/// The returned vec collects the strategy each detail fetch asked for.
fn set_links_over(records: Vec<Record>) -> Arc<Mutex<Vec<GetStrategy>>> {
    let links: Vec<Link> = records.iter().map(link_to).collect();
    let by_hash: BTreeMap<AnyDhtHash, Details> = records
        .iter()
        .map(|record| {
            (
                record.action_address().clone().into(),
                Details::Record(RecordDetails {
                    record: record.clone(),
                    validation_status: ValidationStatus::Valid,
                    deletes: vec![],
                    updates: vec![],
                }),
            )
        })
        .collect();

    let strategies: Arc<Mutex<Vec<GetStrategy>>> = Arc::default();
    let recorded = strategies.clone();

    let mut mock = MockHdkT::new();
    mock.expect_get_links()
        .returning(move |inputs| Ok(inputs.iter().map(|_| links.clone()).collect()));
    mock.expect_get_details()
        .returning(move |inputs: Vec<GetInput>| {
            let mut recorded = recorded.lock().expect("the recorder is not poisoned");
            Ok(inputs
                .iter()
                .map(|input| {
                    recorded.push(input.get_options.strategy());
                    by_hash.get(&input.any_dht_hash).cloned()
                })
                .collect())
        });
    set_hdk(mock);
    strategies
}

/// A `Reclaim` committed as a `Reclaim`, carrying a balance of its own so the
/// tests can say which record a loader actually read.
fn honest_reclaim_record(balance: &str, action_seq: u32) -> Record {
    let ledger = Ledger {
        balance: UnitMap::from(vec![(0, balance)]),
        carry_forward_units: CarryForwardUnits::new(),
        fees_owed: UnitMap::new(),
        proposed_balance: UnitMap::new(),
    };
    app_entry_record(
        agent(42),
        Reclaim::ENTRY_DEF_INDEX,
        Entry::try_from(Reclaim {
            rejection: hash(9),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            ledger,
        })
        .expect("serialize an honest Reclaim"),
        action_seq,
    )
}

/// The forged target: bytes that decode as a `Reclaim`, committed as a
/// `DocDef`, which a link can point at just as easily as an honest one.
fn forged_reclaim_record(action_seq: u32) -> Record {
    app_entry_record(
        agent(42),
        DocDef::ENTRY_DEF_INDEX,
        Entry::try_from(test_doc_def_as_reclaim()).expect("serialize the union"),
        action_seq,
    )
}

fn link_query() -> LinkQuery {
    LinkQuery::new(hash(50), LinkTypeFilter::Dependencies(vec![ZomeIndex(0)]))
}

#[test]
fn get_links_and_load_type_drops_a_target_that_declares_another_slot() {
    let honest = honest_reclaim_record("12", 3);
    set_links_over(vec![forged_reclaim_record(5), honest.clone()]);

    let loaded: Vec<LoadedLinks<Reclaim>> =
        get_links_and_load_type(link_query(), GetStrategy::Local).expect("the loader runs");
    println!(
        "get_links_and_load_type::<Reclaim> over a forged and an honest target: {:?}",
        loaded.iter().map(|l| &l.entry.ledger).collect::<Vec<_>>()
    );

    assert_eq!(loaded.len(), 1, "only the honest target is a Reclaim");
    assert_eq!(
        loaded[0].entry.ledger.balance,
        UnitMap::from(vec![(0, "12")])
    );
    assert_eq!(loaded[0].record.action_address(), honest.action_address());
    assert_eq!(&loaded[0].original_record_hash, honest.action_address());
    assert_eq!(
        loaded[0].found_link.target,
        honest.action_address().clone().into()
    );
}

/// The same loader over links the caller already holds, which is the branch
/// `get_actionable_accepts` and its three siblings take when a notification
/// hands them the links.
#[test]
fn load_type_from_links_drops_a_target_that_declares_another_slot() {
    let honest = honest_reclaim_record("12", 3);
    let forged = forged_reclaim_record(5);
    set_links_over(vec![forged.clone(), honest.clone()]);

    let loaded: Vec<LoadedLinks<Reclaim>> =
        load_type_from_links(vec![link_to(&forged), link_to(&honest)], GetStrategy::Local)
            .expect("the loader runs");
    println!(
        "load_type_from_links::<Reclaim> over a forged and an honest target: {:?}",
        loaded.iter().map(|l| &l.entry.ledger).collect::<Vec<_>>()
    );

    assert_eq!(loaded.len(), 1, "only the honest target is a Reclaim");
    assert_eq!(
        loaded[0].entry.ledger.balance,
        UnitMap::from(vec![(0, "12")])
    );
    assert_eq!(loaded[0].record.action_address(), honest.action_address());
    assert_eq!(&loaded[0].original_record_hash, honest.action_address());
    assert_eq!(
        loaded[0].found_link.target,
        honest.action_address().clone().into()
    );
}

/// The two loaders reach the network differently, which is why they are two
/// functions and not one: `get_actionable_accepts` and its siblings read from
/// the local databases, the query loader from the network.
#[test]
fn each_loader_fetches_its_targets_under_the_get_options_it_declares() {
    let honest = honest_reclaim_record("12", 3);

    let strategies = set_links_over(vec![honest.clone()]);
    load_type_from_links::<Reclaim>(vec![link_to(&honest)], GetStrategy::Local)
        .expect("the loader runs");
    assert_eq!(
        *strategies.lock().expect("the recorder is not poisoned"),
        vec![GetStrategy::Local],
        "load_type_from_links fetches under the caller's strategy"
    );

    let strategies = set_links_over(vec![honest]);
    get_links_and_load_type::<Reclaim>(link_query(), GetStrategy::Local).expect("the loader runs");
    assert_eq!(
        *strategies.lock().expect("the recorder is not poisoned"),
        vec![GetStrategy::Network],
        "get_links_and_load_type fetches under the default get options"
    );
}

/// The all-versions loader behind `Tags::search_payloads` and
/// `get_all_payloads`, which is how the UI lists documents and agreements.
#[test]
fn get_links_and_load_type_all_versions_drops_a_target_that_declares_another_slot() {
    set_links_over(vec![
        forged_reclaim_record(5),
        honest_reclaim_record("12", 3),
    ]);

    let loaded: Vec<Vec<CustomLoadedLinks<Reclaim>>> =
        get_links_and_load_type_all_versions(vec![GetLinksInput {
            base_address: hash(50).into(),
            link_type: LinkTypeFilter::Dependencies(vec![ZomeIndex(0)]),
            tag_prefix: None,
            get_options: GetOptions::default(),
            after: None,
            before: None,
            author: None,
        }])
        .expect("the loader runs");

    let entries: Vec<&Reclaim> = loaded.iter().flatten().map(|l| &l.entry).collect();
    println!("all-versions loader returned {} entries", entries.len());

    assert_eq!(entries.len(), 1, "only the honest target is a Reclaim");
    assert_eq!(entries[0].ledger.balance, UnitMap::from(vec![(0, "12")]));
}

/// `get_doc_def` reads through this, so a hash naming a record committed under
/// another slot is refused rather than decoded as a document.
#[test]
fn doc_def_must_get_refuses_a_record_committed_under_another_slot() {
    set_must_get_valid_record(app_entry_record(
        agent(42),
        Reclaim::ENTRY_DEF_INDEX,
        Entry::try_from(test_doc_def_as_reclaim()).expect("serialize the union"),
        4,
    ));

    let refused = DocDef::must_get(&hash(200));
    println!("DocDef::must_get over a Reclaim-typed record: {refused:?}");
    let error = refused.expect_err("a record committed as a Reclaim is no document");
    assert!(
        error.to_string().contains("DocDef"),
        "the refusal names the type asked for: {error}"
    );
}

/// The control: the same bytes at the document's own slot are still read.
#[test]
fn doc_def_must_get_accepts_a_document_committed_as_a_document() {
    set_must_get_valid_record(app_entry_record(
        agent(42),
        DocDef::ENTRY_DEF_INDEX,
        Entry::try_from(test_doc_def_as_reclaim()).expect("serialize the union"),
        4,
    ));

    let (doc_def, _) = DocDef::must_get(&hash(200)).expect("must_get accepts its own type");
    assert_eq!(doc_def, honest_doc_def());
}

// ---------------------------------------------------------------------------
// The settling record behind an accept's `Completed` verdict.
// ---------------------------------------------------------------------------

/// One entry carrying `Reject`'s fields and `Receipt`'s together.
///
/// `Reject` and `Receipt` share `payload`, `timestamp` and `ledger` at identical
/// types, so the impersonation costs three keys `Reject` never looks at.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct ForgedRejectAsReceipt {
    // `Reject`
    pub hash: RejectHash,
    // `Reject` and `Receipt`
    pub payload: Payload,
    pub timestamp: Timestamp,
    pub ledger: Ledger,
    // `Receipt`
    pub source: PaymentSource,
    pub receipt_amount: UnitMap,
    pub counterparty: Vec<AgentPubKey>,
}

fn spending_accept(id: ActionHash) -> AcceptWrapper {
    AcceptWrapper {
        id: id.into(),
        author: agent(41).into(),
        timestamp: Timestamp::from_micros(0),
        data: Accept {
            commitment: hash(8),
            accepted_amount: UnitMap::from(vec![(0, "-5")]),
            fee: UnitMap::new(),
            counterparty: agent(42),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            ledger: forged_ledger(),
            global_definition: hash(11),
            lane_definitions: vec![],
        },
    }
}

/// Committed under `Reject`'s slot, naming the accept as a receipt's source.
fn forged_settling_record(accept_id: &ActionHash, action_seq: u32) -> Record {
    app_entry_record(
        agent(42),
        Reject::ENTRY_DEF_INDEX,
        Entry::try_from(ForgedRejectAsReceipt {
            hash: RejectHash::Commitment(hash(8)),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            ledger: forged_ledger(),
            source: PaymentSource::Accept(accept_id.clone().into()),
            receipt_amount: UnitMap::from(vec![(0, "5")]),
            counterparty: vec![agent(41)],
        })
        .expect("serialize the union"),
        action_seq,
    )
}

/// `get_filters_for_history` admits `Reject`, so a record at that slot reaches
/// the accept's settling check on the counterparty's chain.
#[test]
fn a_wrong_slot_record_does_not_settle_an_accept() {
    let accept_id = hash(70);
    let accept = spending_accept(accept_id.clone());
    let forged = forged_settling_record(&accept_id, 5);

    assert!(
        Reject::try_from(&forged).is_ok(),
        "the counterparty could commit these bytes under Reject's own slot"
    );
    assert!(
        Receipt::try_from(&forged).is_ok(),
        "the bytes decode as a Receipt, so the slot is the only thing separating them"
    );
    assert!(
        ReceiptWrapper::try_from(&forged).is_err(),
        "the record declares Reject's slot, not Receipt's"
    );

    assert!(
        accept.is_interacted_with(&[forged]).is_none(),
        "a record committed under another slot must not settle the accept"
    );
}

/// The control: an honest `Receipt` naming the accept still settles it.
#[test]
fn a_declared_receipt_settles_an_accept() {
    let accept_id = hash(70);
    let accept = spending_accept(accept_id.clone());
    let honest = declared_receipt_of(PaymentSource::Accept(accept_id.into()), 5);

    assert!(
        accept.is_interacted_with(&[honest]).is_some(),
        "the accept is settled by a receipt committed as a receipt"
    );
}
// ---------------------------------------------------------------------------
// The record behind a commitment's and a proposal's answered verdict.
// ---------------------------------------------------------------------------

/// One entry carrying `Reject`'s fields and `Accept`'s together.
///
/// `Reject` and `Accept` share `payload`, `timestamp` and `ledger` at identical
/// types, so the impersonation costs six keys `Reject` never looks at.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct TestRejectAsAccept {
    // `Reject`
    pub hash: RejectHash,
    // `Reject` and `Accept`
    pub payload: Payload,
    pub timestamp: Timestamp,
    pub ledger: Ledger,
    // `Accept`
    pub commitment: ActionHash,
    pub accepted_amount: UnitMap,
    pub fee: UnitMap,
    pub counterparty: AgentPubKey,
    pub global_definition: ActionHash,
    pub lane_definitions: Vec<ActionHash>,
}

#[hdk_entry_helper]
#[derive(Clone)]
pub struct TestRejectAsCommitment {
    // `Reject`
    pub hash: RejectHash,
    // `Reject` and `Commitment`
    pub payload: Payload,
    pub timestamp: Timestamp,
    pub ledger: Ledger,
    // `Commitment`
    pub proposal: Option<ActionHash>,
    pub committed_amount: UnitMap,
    pub fee: UnitMap,
    pub counterparty: AgentPubKey,
    pub global_definition: ActionHash,
    pub lane_definitions: Vec<ActionHash>,
}

fn unrelated_transaction() -> ActionHash {
    hash(90)
}

fn open_commitment(id: ActionHash) -> CommitmentWrapper {
    CommitmentWrapper {
        id: id.into(),
        author: agent(41).into(),
        timestamp: Timestamp::from_micros(0),
        data: Commitment {
            proposal: Some(hash(8)),
            committed_amount: UnitMap::from(vec![(0, "-5")]),
            fee: UnitMap::new(),
            counterparty: agent(42),
            payload: Payload::None,
            ledger: forged_ledger(),
            timestamp: Timestamp::from_micros(0),
            global_definition: hash(11),
            lane_definitions: vec![],
        },
    }
}

fn open_proposal(id: ActionHash) -> ProposalWrapper {
    ProposalWrapper {
        id: id.into(),
        author: agent(41).into(),
        timestamp: Timestamp::from_micros(0),
        data: Proposal {
            proposed_amount: UnitMap::from(vec![(0, "-5")]),
            counterparty: agent(42),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            previous_proposal_hash: None,
            ledger: forged_ledger(),
            fee: UnitMap::new(),
            global_definition: hash(11),
            lane_definitions: vec![],
        },
    }
}

/// Committed under `Reject`'s slot, rejecting `rejecting` while its bytes also
/// read as an accept of `commitment_id`.
fn reject_shaped_as_an_accept(
    rejecting: RejectHash,
    commitment_id: &ActionHash,
    action_seq: u32,
) -> Record {
    app_entry_record(
        agent(42),
        Reject::ENTRY_DEF_INDEX,
        Entry::try_from(TestRejectAsAccept {
            hash: rejecting,
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            ledger: forged_ledger(),
            commitment: commitment_id.clone(),
            accepted_amount: UnitMap::from(vec![(0, "5")]),
            fee: UnitMap::new(),
            counterparty: agent(41),
            global_definition: hash(11),
            lane_definitions: vec![],
        })
        .expect("serialize the union"),
        action_seq,
    )
}

/// The same shape against a proposal rather than a commitment.
fn reject_shaped_as_a_commitment(
    rejecting: RejectHash,
    proposal_id: &ActionHash,
    action_seq: u32,
) -> Record {
    app_entry_record(
        agent(42),
        Reject::ENTRY_DEF_INDEX,
        Entry::try_from(TestRejectAsCommitment {
            hash: rejecting,
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            ledger: forged_ledger(),
            proposal: Some(proposal_id.clone()),
            committed_amount: UnitMap::from(vec![(0, "5")]),
            fee: UnitMap::new(),
            counterparty: agent(41),
            global_definition: hash(11),
            lane_definitions: vec![],
        })
        .expect("serialize the union"),
        action_seq,
    )
}

fn declared_accept_of(commitment_id: &ActionHash, action_seq: u32) -> Record {
    app_entry_record(
        agent(42),
        Accept::ENTRY_DEF_INDEX,
        Entry::try_from(Accept {
            commitment: commitment_id.clone(),
            accepted_amount: UnitMap::from(vec![(0, "5")]),
            fee: UnitMap::new(),
            counterparty: agent(41),
            payload: Payload::None,
            ledger: forged_ledger(),
            timestamp: Timestamp::from_micros(0),
            global_definition: hash(11),
            lane_definitions: vec![],
        })
        .expect("serialize an honest Accept"),
        action_seq,
    )
}

fn declared_commitment_to(proposal_id: &ActionHash, action_seq: u32) -> Record {
    app_entry_record(
        agent(42),
        Commitment::ENTRY_DEF_INDEX,
        Entry::try_from(Commitment {
            proposal: Some(proposal_id.clone()),
            committed_amount: UnitMap::from(vec![(0, "5")]),
            fee: UnitMap::new(),
            counterparty: agent(41),
            payload: Payload::None,
            ledger: forged_ledger(),
            timestamp: Timestamp::from_micros(0),
            global_definition: hash(11),
            lane_definitions: vec![],
        })
        .expect("serialize an honest Commitment"),
        action_seq,
    )
}

fn declared_counter_proposal_to(proposal_id: &ActionHash, action_seq: u32) -> Record {
    app_entry_record(
        agent(42),
        Proposal::ENTRY_DEF_INDEX,
        Entry::try_from(Proposal {
            proposed_amount: UnitMap::from(vec![(0, "5")]),
            counterparty: agent(41),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            previous_proposal_hash: Some(proposal_id.clone()),
            ledger: forged_ledger(),
            fee: UnitMap::new(),
            global_definition: hash(11),
            lane_definitions: vec![],
        })
        .expect("serialize an honest Proposal"),
        action_seq,
    )
}

fn declared_receipt_of(source: PaymentSource, action_seq: u32) -> Record {
    app_entry_record(
        agent(42),
        Receipt::ENTRY_DEF_INDEX,
        Entry::try_from(Receipt {
            source,
            receipt_amount: UnitMap::from(vec![(0, "5")]),
            counterparty: vec![agent(41)],
            payload: Payload::None,
            ledger: forged_ledger(),
            timestamp: Timestamp::from_micros(0),
        })
        .expect("serialize an honest Receipt"),
        action_seq,
    )
}

fn declared_reclaim_of(rejection: &ActionHash, action_seq: u32) -> Record {
    app_entry_record(
        agent(42),
        Reclaim::ENTRY_DEF_INDEX,
        Entry::try_from(Reclaim {
            rejection: rejection.clone(),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            ledger: forged_ledger(),
        })
        .expect("serialize an honest Reclaim"),
        action_seq,
    )
}

fn declared_reject_of(rejected: RejectHash, action_seq: u32) -> Record {
    app_entry_record(
        agent(42),
        Reject::ENTRY_DEF_INDEX,
        Entry::try_from(Reject {
            hash: rejected,
            payload: Payload::None,
            timestamp: Timestamp::from_micros(0),
            ledger: forged_ledger(),
        })
        .expect("serialize an honest Reject"),
        action_seq,
    )
}

/// `get_filters_for_history` admits `Reject`, so a record at that slot reaches
/// the commitment's answered check on the counterparty's chain. Read as an
/// `Accept` it answers this commitment; read as the `Reject` it declares itself
/// to be, it rejects something else, and `get_status_of_commitment` hands it to
/// `get_status_of_reject`, whose verdict is `Completed`.
#[test]
fn a_wrong_slot_record_does_not_answer_a_commitment() {
    let commitment_id = hash(70);
    let commitment = open_commitment(commitment_id.clone());
    let forged = reject_shaped_as_an_accept(
        RejectHash::Proposal(unrelated_transaction()),
        &commitment_id,
        5,
    );

    assert!(
        Reject::try_from(&forged).is_ok(),
        "the counterparty could commit these bytes under Reject's own slot"
    );
    assert!(
        Accept::try_from(&forged).is_ok(),
        "the bytes decode as an Accept, so the slot is the only thing separating them"
    );
    assert!(
        AcceptWrapper::try_from(&forged).is_err(),
        "the record declares Reject's slot, not Accept's"
    );
    assert!(
        RejectWrapper::try_from(&forged).is_ok(),
        "the caller reads it as the reject it is, which is why the verdict was Completed"
    );

    assert!(
        commitment.is_interacted_with(&[forged]).is_none(),
        "a reject aimed at another transaction must not answer this commitment"
    );
}

#[test]
fn a_declared_accept_answers_a_commitment() {
    let commitment_id = hash(70);
    let commitment = open_commitment(commitment_id.clone());

    assert!(
        commitment
            .is_interacted_with(&[declared_accept_of(&commitment_id, 5)])
            .is_some(),
        "the commitment is answered by an accept committed as an accept"
    );
}

#[test]
fn a_declared_reject_answers_a_commitment() {
    let commitment_id = hash(70);
    let commitment = open_commitment(commitment_id.clone());

    assert!(
        commitment
            .is_interacted_with(&[declared_reject_of(RejectHash::Commitment(commitment_id), 5)])
            .is_some(),
        "the commitment is answered by a reject committed as a reject"
    );
}

/// The same record class one step earlier in the negotiation: a `Reject` whose
/// bytes also read as a commitment to the proposal under test.
#[test]
fn a_wrong_slot_record_does_not_answer_a_proposal() {
    let proposal_id = hash(70);
    let proposal = open_proposal(proposal_id.clone());
    let forged = reject_shaped_as_a_commitment(
        RejectHash::Commitment(unrelated_transaction()),
        &proposal_id,
        5,
    );

    assert!(
        Reject::try_from(&forged).is_ok(),
        "the counterparty could commit these bytes under Reject's own slot"
    );
    assert!(
        Commitment::try_from(&forged).is_ok(),
        "the bytes decode as a Commitment, so the slot is the only thing separating them"
    );
    assert!(
        CommitmentWrapper::try_from(&forged).is_err(),
        "the record declares Reject's slot, not Commitment's"
    );
    assert!(
        RejectWrapper::try_from(&forged).is_ok(),
        "the caller reads it as the reject it is, which is why the verdict was Completed"
    );

    assert!(
        proposal.is_interacted_with(&[forged]).is_none(),
        "a reject aimed at another transaction must not answer this proposal"
    );
}

#[test]
fn a_declared_commitment_answers_a_proposal() {
    let proposal_id = hash(70);
    let proposal = open_proposal(proposal_id.clone());

    assert!(
        proposal
            .is_interacted_with(&[declared_commitment_to(&proposal_id, 5)])
            .is_some(),
        "the proposal is answered by a commitment committed as a commitment"
    );
}

#[test]
fn a_declared_counter_proposal_answers_a_proposal() {
    let proposal_id = hash(70);
    let proposal = open_proposal(proposal_id.clone());

    assert!(
        proposal
            .is_interacted_with(&[declared_counter_proposal_to(&proposal_id, 5)])
            .is_some(),
        "the proposal is answered by a counter-proposal committed as a proposal"
    );
}

#[test]
fn a_declared_reject_answers_a_proposal() {
    let proposal_id = hash(70);
    let proposal = open_proposal(proposal_id.clone());

    assert!(
        proposal
            .is_interacted_with(&[declared_reject_of(RejectHash::Proposal(proposal_id), 5)])
            .is_some(),
        "the proposal is answered by a reject committed as a reject"
    );
}

/// One entry carrying `Reclaim`'s fields and those of every type a commitment's
/// or a proposal's answered check reads, so one record exercises every branch.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct TestReclaimAsEveryTransaction {
    // `Reclaim`
    pub rejection: ActionHash,
    // `Reject`
    pub hash: RejectHash,
    // shared by all five
    pub payload: Payload,
    pub timestamp: Timestamp,
    pub ledger: Ledger,
    // `Accept`
    pub commitment: ActionHash,
    pub accepted_amount: UnitMap,
    // `Commitment`
    pub proposal: Option<ActionHash>,
    pub committed_amount: UnitMap,
    // `Proposal`
    pub proposed_amount: UnitMap,
    pub previous_proposal_hash: Option<ActionHash>,
    // `Accept`, `Commitment` and `Proposal`
    pub fee: UnitMap,
    pub counterparty: AgentPubKey,
    pub global_definition: ActionHash,
    pub lane_definitions: Vec<ActionHash>,
}

/// Committed at `Reclaim`'s slot, which `get_filters_for_history` also admits,
/// naming `tx_id` in every field an answered check matches on.
fn reclaim_naming(tx_id: &ActionHash, rejecting: RejectHash, action_seq: u32) -> Record {
    app_entry_record(
        agent(42),
        Reclaim::ENTRY_DEF_INDEX,
        every_transaction_entry(tx_id, rejecting),
        action_seq,
    )
}

fn every_transaction_entry(tx_id: &ActionHash, rejecting: RejectHash) -> Entry {
    Entry::try_from(TestReclaimAsEveryTransaction {
        rejection: hash(9),
        hash: rejecting,
        payload: Payload::None,
        timestamp: Timestamp::from_micros(0),
        ledger: forged_ledger(),
        commitment: tx_id.clone(),
        accepted_amount: UnitMap::from(vec![(0, "5")]),
        proposal: Some(tx_id.clone()),
        committed_amount: UnitMap::from(vec![(0, "5")]),
        proposed_amount: UnitMap::from(vec![(0, "5")]),
        previous_proposal_hash: Some(tx_id.clone()),
        fee: UnitMap::new(),
        counterparty: agent(41),
        global_definition: hash(11),
        lane_definitions: vec![],
    })
    .expect("serialize the union")
}

#[test]
fn a_reclaim_slot_record_answers_no_branch_of_a_commitment() {
    let commitment_id = hash(70);
    let commitment = open_commitment(commitment_id.clone());
    let forged = reclaim_naming(
        &commitment_id,
        RejectHash::Commitment(commitment_id.clone()),
        5,
    );

    assert!(
        Accept::try_from(&forged).is_ok(),
        "the bytes read as the accept branch"
    );
    assert!(
        Reject::try_from(&forged).is_ok(),
        "and as the reject branch"
    );

    assert!(
        commitment.is_interacted_with(&[forged]).is_none(),
        "neither branch may read a record committed at another slot"
    );
}

#[test]
fn a_reclaim_slot_record_answers_no_branch_of_a_proposal() {
    let proposal_id = hash(70);
    let proposal = open_proposal(proposal_id.clone());
    let forged = reclaim_naming(&proposal_id, RejectHash::Proposal(proposal_id.clone()), 5);

    assert!(
        Commitment::try_from(&forged).is_ok(),
        "the bytes read as the commitment branch"
    );
    assert!(
        Proposal::try_from(&forged).is_ok(),
        "and as the counter-proposal branch"
    );
    assert!(
        Reject::try_from(&forged).is_ok(),
        "and as the reject branch"
    );

    assert!(
        proposal.is_interacted_with(&[forged]).is_none(),
        "no branch may read a record committed at another slot"
    );
}
/// A record answers this transaction only if it is at the right slot and names
/// it as the kind of transaction it is. Matched on the hash alone, an answer to
/// a different transaction settles this one.
#[test]
fn no_declared_record_naming_another_transaction_answers_a_commitment() {
    let commitment_id = hash(70);
    let commitment = open_commitment(commitment_id.clone());
    let other = hash(71);

    assert!(
        commitment
            .is_interacted_with(&[declared_accept_of(&other, 5)])
            .is_none(),
        "an accept of another commitment"
    );
    assert!(
        commitment
            .is_interacted_with(&[declared_reject_of(RejectHash::Commitment(other), 5)])
            .is_none(),
        "a reject of another commitment"
    );
    assert!(
        commitment
            .is_interacted_with(&[declared_reject_of(
                RejectHash::Proposal(commitment_id.clone()),
                5
            )])
            .is_none(),
        "a reject of the proposal whose hash matches: the variant says what was rejected"
    );
    assert!(
        commitment
            .is_interacted_with(&[declared_commitment_to(&commitment_id, 5)])
            .is_none(),
        "a commitment to the proposal whose hash matches"
    );
    assert!(
        commitment
            .is_interacted_with(&[declared_counter_proposal_to(&commitment_id, 5)])
            .is_none(),
        "a counter-proposal over the proposal whose hash matches"
    );
    assert!(
        commitment
            .is_interacted_with(&[declared_receipt_of(
                PaymentSource::Accept(commitment_id.clone().into()),
                5
            )])
            .is_none(),
        "a receipt for the accept whose hash matches"
    );
    assert!(
        commitment
            .is_interacted_with(&[declared_reclaim_of(&commitment_id, 5)])
            .is_none(),
        "a reclaim of the rejection whose hash matches"
    );
}

#[test]
fn no_declared_record_naming_another_transaction_answers_a_proposal() {
    let proposal_id = hash(70);
    let proposal = open_proposal(proposal_id.clone());
    let other = hash(71);

    assert!(
        proposal
            .is_interacted_with(&[declared_commitment_to(&other, 5)])
            .is_none(),
        "a commitment to another proposal"
    );
    assert!(
        proposal
            .is_interacted_with(&[declared_counter_proposal_to(&other, 5)])
            .is_none(),
        "a counter-proposal to another proposal"
    );
    assert!(
        proposal
            .is_interacted_with(&[declared_reject_of(RejectHash::Proposal(other), 5)])
            .is_none(),
        "a reject of another proposal"
    );
    assert!(
        proposal
            .is_interacted_with(&[declared_reject_of(
                RejectHash::Commitment(proposal_id.clone()),
                5
            )])
            .is_none(),
        "a reject of the commitment whose hash matches: the variant says what was rejected"
    );
    assert!(
        proposal
            .is_interacted_with(&[declared_accept_of(&proposal_id, 5)])
            .is_none(),
        "an accept of the commitment whose hash matches"
    );
    assert!(
        proposal
            .is_interacted_with(&[declared_receipt_of(
                PaymentSource::Accept(proposal_id.clone().into()),
                5
            )])
            .is_none(),
        "a receipt for the accept whose hash matches"
    );
    assert!(
        proposal
            .is_interacted_with(&[declared_reclaim_of(&proposal_id, 5)])
            .is_none(),
        "a reclaim of the rejection whose hash matches"
    );
}

#[test]
fn no_declared_receipt_for_another_accept_settles_this_one() {
    let accept_id = hash(70);
    let accept = spending_accept(accept_id.clone());

    assert!(
        accept
            .is_interacted_with(&[declared_receipt_of(
                PaymentSource::Accept(hash(71).into()),
                5
            )])
            .is_none(),
        "a receipt for another accept"
    );
    assert!(
        accept
            .is_interacted_with(&[declared_receipt_of(
                PaymentSource::ExecutionInstance(accept_id.clone().into()),
                5
            )])
            .is_none(),
        "a receipt for the execution instance whose hash matches"
    );
    assert!(
        accept
            .is_interacted_with(&[declared_accept_of(&accept_id, 5)])
            .is_none(),
        "an accept of the commitment whose hash matches"
    );
    assert!(
        accept
            .is_interacted_with(&[declared_reject_of(RejectHash::Commitment(accept_id), 5)])
            .is_none(),
        "a reject of the commitment whose hash matches"
    );
}

/// The scan must skip a wrong-slot record rather than stop at it, or a forgery
/// above the real answer hides it. `get_filters_for_history` is descending, so
/// that is the order the counterparty controls.
#[test]
fn a_wrong_slot_record_does_not_hide_the_accept_beneath_it() {
    let commitment_id = hash(70);
    let commitment = open_commitment(commitment_id.clone());
    let honest = declared_accept_of(&commitment_id, 3);

    let chain = [
        reject_shaped_as_an_accept(
            RejectHash::Proposal(unrelated_transaction()),
            &commitment_id,
            5,
        ),
        honest.clone(),
    ];

    let found = commitment
        .is_interacted_with(&chain)
        .expect("the honest accept is still found behind the forgery");

    assert_eq!(found.action_address(), honest.action_address());
}

/// The same hazard a slot cannot catch: a record at a slot that does answer a
/// commitment, naming this hash as a proposal.
#[test]
fn a_wrong_kind_record_does_not_hide_the_accept_beneath_it() {
    let commitment_id = hash(70);
    let commitment = open_commitment(commitment_id.clone());
    let honest = declared_accept_of(&commitment_id, 3);

    let chain = [
        declared_reject_of(RejectHash::Proposal(commitment_id), 5),
        honest.clone(),
    ];

    let found = commitment
        .is_interacted_with(&chain)
        .expect("the honest accept is still found behind the wrong-kind reject");

    assert_eq!(found.action_address(), honest.action_address());
}

#[test]
fn a_wrong_slot_record_does_not_hide_the_commitment_beneath_it() {
    let proposal_id = hash(70);
    let proposal = open_proposal(proposal_id.clone());
    let honest = declared_commitment_to(&proposal_id, 3);

    let chain = [
        reject_shaped_as_a_commitment(
            RejectHash::Commitment(unrelated_transaction()),
            &proposal_id,
            5,
        ),
        honest.clone(),
    ];

    let found = proposal
        .is_interacted_with(&chain)
        .expect("the honest commitment is still found behind the forgery");

    assert_eq!(found.action_address(), honest.action_address());
}

/// `get_status_of_proposal` re-classifies the record `is_interacted_with` found,
/// and tries the wrappers in a different order from the one that found it. That
/// is safe only while no record satisfies two of them.
#[test]
fn exactly_one_wrapper_accepts_the_union_at_each_negotiation_slot() {
    let tx_id = hash(70);
    let entry = every_transaction_entry(&tx_id, RejectHash::Proposal(tx_id.clone()));

    for (slot, declared) in [
        (Proposal::ENTRY_DEF_INDEX, "Proposal"),
        (Commitment::ENTRY_DEF_INDEX, "Commitment"),
        (Accept::ENTRY_DEF_INDEX, "Accept"),
        (Reject::ENTRY_DEF_INDEX, "Reject"),
    ] {
        let record = app_entry_record(agent(42), slot, entry.clone(), 5);
        let accepted: Vec<&str> = [
            ProposalWrapper::try_from(&record)
                .is_ok()
                .then_some("Proposal"),
            CommitmentWrapper::try_from(&record)
                .is_ok()
                .then_some("Commitment"),
            AcceptWrapper::try_from(&record).is_ok().then_some("Accept"),
            RejectWrapper::try_from(&record).is_ok().then_some("Reject"),
        ]
        .into_iter()
        .flatten()
        .collect();

        assert_eq!(
            accepted,
            vec![declared],
            "one entry decoding as four types, committed at {declared}'s slot"
        );
    }
}

/// The other direction the wrappers close. `or_else` runs on `Err`, not on
/// `Ok(false)`: a record whose bytes also decode as an accept of another
/// commitment must still read as a reject of this one.
#[test]
fn a_reject_of_this_commitment_answers_it_however_its_bytes_also_read() {
    let commitment_id = hash(70);
    let commitment = open_commitment(commitment_id.clone());
    let padded = reject_shaped_as_an_accept(
        RejectHash::Commitment(commitment_id),
        &unrelated_transaction(),
        5,
    );

    assert!(
        Accept::try_from(&padded).is_ok(),
        "the bytes read as an accept of another commitment, which is what used to stop the scan"
    );
    assert!(
        commitment.is_interacted_with(&[padded]).is_some(),
        "the reject is at Reject's slot and names this commitment, so it answers it"
    );
}

#[test]
fn a_reject_of_this_proposal_answers_it_however_its_bytes_also_read() {
    let proposal_id = hash(70);
    let proposal = open_proposal(proposal_id.clone());
    let padded = reject_shaped_as_a_commitment(
        RejectHash::Proposal(proposal_id),
        &unrelated_transaction(),
        5,
    );

    assert!(
        Commitment::try_from(&padded).is_ok(),
        "the bytes read as a commitment to another proposal"
    );
    assert!(
        proposal.is_interacted_with(&[padded]).is_some(),
        "the reject is at Reject's slot and names this proposal, so it answers it"
    );
}
