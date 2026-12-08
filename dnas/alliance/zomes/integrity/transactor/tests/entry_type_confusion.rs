//! Does the commit path stop an entry whose bytes decode as more than one type?
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/validation.rs` and
//! `dnas/alliance/zomes/integrity/transactor/src/entries/doc_def/create.rs`.
//!
//! `crates/rave_engine/tests/entry_type_confusion.rs` shows one byte string
//! decoding as both `DocDef` and `Reclaim`, and `Ledger::calculate_from`
//! returning the `Reclaim` reading. This file closes the other half: whether
//! `validate` lets those bytes onto a chain in the first place.
//!
//! `Op::flattened` resolves the declared entry-def index to an `EntryTypes`
//! variant and decodes the bytes into *that* variant's type, so a record
//! committed under `DocDef` is validated by `validate_create_doc_def`, which
//! checks only its content schema. The commit is not where this is stopped: extra
//! keys are what lets an entry gain a field between versions, so the defence is
//! that every reader binds a record to the slot its author declared. These
//! tests hold that binding, and hold the slots `rave_engine` declares to the
//! `EntryTypes` enum they mirror.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::migration::v0_2::{
    carry_forward_of, expected_agreement_carry_forward,
};
use rave_engine::types::entries::migration::{
    close::ClosingStateSummary, open::OpeningStateSummary,
};
use rave_engine::types::entries::{find_interaction, TxSource};
use rave_engine::types::{
    Accept, CarryForwardUnits, CodeTemplate, Commitment, ConversionTable, DataBlob,
    DeclaredEntryType, DocDef, GlobalDefinition, GlobalUnits, LaneBasicProperties, LaneDefinition,
    Ledger, Payload, Proposal, Receipt, Reclaim, Reject, SmartAgreement, TagFilter, UnitDefinition,
    UnitMap, RAVE,
};
use transactor_integrity::prelude::{EntryTypes, EntryTypesUnit};
use transactor_integrity::validation::validate;

/// One entry carrying `DocDef`'s fields and `Reclaim`'s together.
#[hdk_entry_helper]
#[derive(Clone)]
pub struct TestDocDefAsReclaim {
    pub content_schema: Vec<u8>,
    pub ui_schema: Vec<u8>,
    pub tags: Vec<TagFilter>,
    pub rejection: ActionHash,
    pub payload: Payload,
    pub timestamp: Timestamp,
    pub ledger: Ledger,
}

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

/// The `DocDef` half of [`forged_entry`]: what the declared slot names, and so
/// what a reader bound to the slot gets back.
fn honest_doc_def_fields() -> DocDef {
    DocDef {
        content_schema: content_schema(),
        ui_schema: vec![4, 5],
        tags: vec![],
    }
}

fn forged_entry() -> Entry {
    Entry::try_from(TestDocDefAsReclaim {
        content_schema: content_schema(),
        ui_schema: vec![4, 5],
        tags: vec![],
        rejection: action_hash_from_seed(9),
        payload: Payload::None,
        timestamp: timestamp_millis(0),
        ledger: forged_ledger(),
    })
    .expect("serialize the union")
}

fn mock_zome_info() {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, EntryTypes::ENUM_LEN, LINK_TYPE_COUNT);
    set_hdk(mock);
}

/// A create record whose action declares the `DocDef` entry-def slot.
fn doc_def_record(entry: Entry) -> Record {
    let entry_type: EntryType = EntryTypesUnit::DocDef
        .try_into()
        .expect("resolve the DocDef entry-def index");
    let action = Action {
        header: ActionHeader {
            author: agent_pub_key_from_seed(42),
            timestamp: timestamp_millis(100),
            action_seq: 3,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: ActionData::Create(CreateData {
            entry_type,
            entry_hash: entry_hash_from_seed(7),
        }),
    };
    Record::new(
        SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
        RecordEntry::Present(entry),
    )
}

/// `rave_engine` cannot see `EntryTypes`, so it writes the slots out itself and
/// every reader binds records with them. A variant inserted, removed or reordered
/// here silently moves what those readers accept, so the whole table is pinned,
/// in enum order and by count.
#[test]
fn every_entry_type_pins_the_slot_rave_engine_declares() {
    mock_zome_info();
    let declared: Vec<(EntryTypesUnit, EntryDefIndex)> = vec![
        (EntryTypesUnit::Proposal, Proposal::ENTRY_DEF_INDEX),
        (EntryTypesUnit::Commitment, Commitment::ENTRY_DEF_INDEX),
        (EntryTypesUnit::Accept, Accept::ENTRY_DEF_INDEX),
        (EntryTypesUnit::Receipt, Receipt::ENTRY_DEF_INDEX),
        (EntryTypesUnit::Reject, Reject::ENTRY_DEF_INDEX),
        (EntryTypesUnit::Reclaim, Reclaim::ENTRY_DEF_INDEX),
        (EntryTypesUnit::CodeTemplate, CodeTemplate::ENTRY_DEF_INDEX),
        (
            EntryTypesUnit::SmartAgreement,
            SmartAgreement::ENTRY_DEF_INDEX,
        ),
        (EntryTypesUnit::RAVE, RAVE::ENTRY_DEF_INDEX),
        (
            EntryTypesUnit::GlobalDefinition,
            GlobalDefinition::ENTRY_DEF_INDEX,
        ),
        (EntryTypesUnit::GlobalUnits, GlobalUnits::ENTRY_DEF_INDEX),
        (
            EntryTypesUnit::UnitDefinition,
            UnitDefinition::ENTRY_DEF_INDEX,
        ),
        (
            EntryTypesUnit::LaneBasicProperties,
            LaneBasicProperties::ENTRY_DEF_INDEX,
        ),
        (
            EntryTypesUnit::LaneDefinition,
            LaneDefinition::ENTRY_DEF_INDEX,
        ),
        (EntryTypesUnit::DataBlob, DataBlob::ENTRY_DEF_INDEX),
        (
            EntryTypesUnit::ConversionTable,
            ConversionTable::ENTRY_DEF_INDEX,
        ),
        (EntryTypesUnit::DocDef, DocDef::ENTRY_DEF_INDEX),
        (
            EntryTypesUnit::ClosingStateSummary,
            ClosingStateSummary::ENTRY_DEF_INDEX,
        ),
        (
            EntryTypesUnit::OpeningStateSummary,
            OpeningStateSummary::ENTRY_DEF_INDEX,
        ),
    ];

    assert_eq!(
        declared.iter().map(|(unit, _)| *unit).collect::<Vec<_>>(),
        <EntryTypes as UnitEnum>::unit_iter().collect::<Vec<_>>(),
        "every EntryTypes variant declares a slot, in enum order"
    );

    for (unit, declared_index) in declared {
        let scoped: ScopedEntryDefIndex = unit
            .try_into()
            .expect("resolve the variant's entry-def index");
        println!("{unit:?} -> {scoped:?}");
        assert_eq!(scoped.zome_type, declared_index, "{unit:?}");
    }
}

/// The slot written as a number, so the table above cannot drift as a whole
/// without a test naming the one it drifted from.
#[test]
fn doc_def_occupies_entry_def_index_16() {
    mock_zome_info();
    let scoped: ScopedEntryDefIndex = EntryTypesUnit::DocDef
        .try_into()
        .expect("resolve the DocDef entry-def index");
    println!("DocDef scoped entry def index: {scoped:?}");
    assert_eq!(scoped.zome_type, EntryDefIndex(16));
}

/// The record commits, and then carries nothing: `Ledger::calculate_from` reads
/// the chain top as the `DocDef` its author declared, so the `Reclaim` its bytes
/// also decode as never becomes a balance.
#[test]
fn the_ledger_passes_over_a_doc_def_record_whose_bytes_are_also_a_reclaim() {
    mock_zome_info();
    let record = doc_def_record(forged_entry());

    let verdict = validate(Op::CreateRecord(hdi::prelude::CreateRecord {
        record: record.clone(),
    }));
    println!("validate(CreateRecord) over the forged DocDef: {verdict:?}");
    assert_valid(verdict);

    // The bytes still decode as a Reclaim. The slot they were committed under is
    // what keeps them out of the ledger.
    let as_reclaim = Reclaim::try_from(&record).expect("the accepted record is also a Reclaim");
    assert_eq!(as_reclaim.ledger, forged_ledger());
    assert_eq!(Ledger::calculate_from(&[record]), Ok(Ledger::empty()));
}

/// The replay scan reads by declared slot for the same reason the ledger does.
/// The forged record's bytes name a rejection, so a scan that tried `Reclaim`
/// first would call that rejection answered and refuse the honest reclaim of it.
#[test]
fn the_replay_scan_passes_over_a_doc_def_record_whose_bytes_are_also_a_reclaim() {
    mock_zome_info();
    let record = doc_def_record(forged_entry());
    assert!(
        Reclaim::try_from(&record).is_ok(),
        "the bytes are a Reclaim"
    );

    assert!(find_interaction(
        std::slice::from_ref(&record),
        &TxSource::Reject(action_hash_from_seed(9)),
    )
    .is_none());
}

/// The control: the same rejection, named by a record actually committed as a
/// `Reclaim`, is the interaction the scan is looking for.
#[test]
fn the_replay_scan_finds_a_reclaim_committed_as_a_reclaim() {
    mock_zome_info();
    let record = record_with_app_entry::<Reclaim>(
        Entry::try_from(Reclaim {
            rejection: action_hash_from_seed(9),
            payload: Payload::None,
            timestamp: timestamp_millis(0),
            ledger: forged_ledger(),
        })
        .expect("serialize the reclaim"),
    );

    assert!(find_interaction(
        std::slice::from_ref(&record),
        &TxSource::Reject(action_hash_from_seed(9)),
    )
    .is_some());
}

/// `DeclaredEntryType::is_declared_by` binds every typed record read and every
/// replay scan to `ZomeIndex(0)`. That is the transactor's index only while it
/// is the sole integrity zome: another one listed ahead of it moves every slot,
/// and each scan then answers "no interaction" for every record on every chain.
#[test]
fn the_dna_declares_the_transactor_as_its_only_integrity_zome() {
    let manifest = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../workdir/dna.yaml"
    ))
    .expect("read the alliance DNA manifest");
    let integrity = manifest
        .split("coordinator:")
        .next()
        .expect("the manifest names an integrity section");
    let zomes: Vec<&str> = integrity
        .lines()
        .filter_map(|line| line.trim().strip_prefix("- name: "))
        .collect();

    assert_eq!(zomes, vec!["transactor_integrity"]);
}

/// Both entry ops behave the same, which is the point: unknown keys are what
/// carries a field added between DNA versions, so neither op refuses them.
#[test]
fn validate_accepts_the_create_entry_op_for_the_same_bytes() {
    mock_zome_info();
    let record = doc_def_record(forged_entry());

    let verdict = validate(Op::CreateEntry(hdi::prelude::CreateEntry {
        action: record.signed_action().clone(),
        entry: forged_entry(),
    }));
    println!("validate(CreateEntry) over the forged DocDef: {verdict:?}");
    assert_valid(verdict);
}

/// The coordinator's `EntryTypes::try_from(record)`
/// (`dnas/alliance/zomes/integrity/transactor/src/entries/mod.rs`) dispatches on
/// the slot the author declared, so the record that validated as a `DocDef` is
/// reported as a `DocDef`. It used to read the bytes alone and report a
/// `Reclaim` carrying the forged ledger, which is what `get_status` then acted
/// on.
#[test]
fn entry_types_try_from_reports_the_test_doc_def_as_a_doc_def() {
    let record = {
        mock_zome_info();
        doc_def_record(forged_entry())
    };

    let reported = EntryTypes::try_from(record).expect("decodes into the variant its slot names");
    println!("EntryTypes::try_from over the forged DocDef: {reported:?}");

    match reported {
        EntryTypes::DocDef(doc_def) => {
            assert_eq!(doc_def, honest_doc_def_fields());
        }
        EntryTypes::Reclaim(reclaim) => panic!(
            "the forged record is still read as a Reclaim carrying {:?}",
            reclaim.ledger
        ),
        other => panic!("expected the declared slot to name DocDef, got {other:?}"),
    }
}

/// A parked link is a `CreateLink`, so it declares no entry-def slot at all.
/// The dispatcher refuses it and `get_status` goes on to its parked-link
/// branch, which is what it did when the dispatcher read bytes: a create link
/// carries no entry either.
#[test]
fn entry_types_try_from_refuses_a_create_link_record() {
    mock_zome_info();
    let record = parked_link_record(parked_link_create(
        agent_pub_key_from_seed(42),
        timestamp_millis(100),
        rave_engine::types::LinkTypes::ParkedData,
        action_hash_from_seed(1),
        agent_pub_key_from_seed(43),
        parked_data_tag("role", None, serde_json::json!({})),
    ));

    let refused = EntryTypes::try_from(record);
    println!("EntryTypes::try_from over a create link: {refused:?}");
    refused.expect_err("a create link declares no entry-def slot");
}

/// The control: an honest `DocDef` is rejected by every strict reader, so the
/// confusion comes from the extra keys, not from the types being interchangeable.
#[test]
fn an_honest_doc_def_record_is_not_a_reclaim() {
    mock_zome_info();
    let honest = Entry::try_from(honest_doc_def_fields()).expect("serialize a DocDef");
    let record = doc_def_record(honest);

    assert_valid(validate(Op::CreateRecord(hdi::prelude::CreateRecord {
        record: record.clone(),
    })));
    assert!(Reclaim::try_from(&record).is_err());
    assert_eq!(Ledger::calculate_from(&[record]), Ok(Ledger::empty()));
}

/// The lock a later run carries forward comes from the newest RAVE on the
/// author's own chain, so a record committed under another type carrying a
/// RAVE's bytes must not enter that walk.
#[test]
fn the_latest_run_passes_over_a_rave_committed_as_a_doc_def() {
    let agreement = action_hash_from_seed(61);
    let entry = credit_limit_rave_entry(
        agreement.clone(),
        action_hash_from_seed(62),
        UnitMap::from(vec![(0u32, "100")]),
    );

    let author = agent_pub_key_from_seed(60);
    let forged = runs_of(
        author.clone(),
        vec![record_with_app_entry::<DocDef>(entry.clone())],
    )
    .latest(&agreement)
    .expect("a walk of a chain in memory");
    println!("the latest run over a DocDef-typed RAVE: {forged:?}");
    assert!(forged.is_none(), "a DocDef carries no RAVE");

    let honest = runs_of(author, vec![record_with_app_entry::<RAVE>(entry)])
        .latest(&agreement)
        .expect("a walk of a chain in memory");
    assert!(
        honest.is_some(),
        "the same bytes at the RAVE slot are still read"
    );
}

/// The same walk, per agreement, for what a close carries into the successor
/// DNA: a credit limit and a lock.
#[test]
fn agreement_carry_forward_passes_over_a_rave_committed_as_a_doc_def() {
    let agreement = action_hash_from_seed(61);
    let entry = credit_limit_rave_entry(
        agreement.clone(),
        action_hash_from_seed(62),
        UnitMap::from(vec![(0u32, "100")]),
    );

    let author = agent_pub_key_from_seed(60);
    let newest_runs = |record: Record| {
        runs_of(author.clone(), vec![record])
            .latest_of_each()
            .expect("a walk of a chain in memory")
            .into_iter()
            .map(|(run, rave)| carry_forward_of(run, rave))
    };
    let forged = expected_agreement_carry_forward(newest_runs(record_with_app_entry::<DocDef>(
        entry.clone(),
    )));
    println!("carry forward over a DocDef-typed RAVE: {forged:?}");
    assert!(forged.is_empty(), "a DocDef carries nothing forward");

    let honest =
        expected_agreement_carry_forward(newest_runs(record_with_app_entry::<RAVE>(entry)));
    assert_eq!(honest.len(), 1, "the same bytes at the RAVE slot are read");
    assert_eq!(honest[0].smart_agreement_hash, agreement);
}
