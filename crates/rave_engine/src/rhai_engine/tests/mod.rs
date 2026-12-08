//! Fixtures the suites share. Each one is here because more than one of them
//! needs it.

use crate::rhai_engine::{RhaiEngine, RhaiEngineOutput};
use crate::types::entries::blob::DataBlob;
use crate::types::entries::rave::parked_link::ParkedSpendData;
use crate::types::{CarryForwardUnits, LinkTypes, UnitMap};
use crate::utils::{invalid_or_host_error, is_deferrable_host_error};
use ::hdk::hdk::set_hdk;
use ::hdk::prelude::MockHdkT;
use hdi::prelude::*;
use serde_json::{json, Value};
use std::cell::Cell;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

pub mod cool_down;
pub mod credit_limit_adjustment;
pub mod evidence;
pub mod fee_collection;
pub mod host_error_propagation;
pub mod hot_bridge;
pub mod input_optionality;
pub mod numeric_reads;
pub mod security;
pub mod test_parser;
pub mod unit_recovery;

thread_local! {
    static LONGEST_LOG_LINE: Cell<usize> = const { Cell::new(0) };
}

/// Under the validator's engine configuration, with no preset variables.
pub(crate) fn run_with_input(input: &Value, script: &str) -> ExternResult<RhaiEngineOutput> {
    RhaiEngine::new().execute(
        input,
        rmp_serde::to_vec(script).expect("encode the script"),
        None,
    )
}

pub(crate) fn run(script: &str) -> ExternResult<RhaiEngineOutput> {
    run_with_input(&json!({}), script)
}

pub(crate) fn assert_defers_as(result: ExternResult<RhaiEngineOutput>, expected: WasmErrorInner) {
    match result {
        Err(e) => {
            assert!(
                is_deferrable_host_error(&e),
                "must defer and retry rather than judge the RAVE, got {e:?}"
            );
            assert_eq!(
                std::mem::discriminant(&e.error),
                std::mem::discriminant(&expected),
                "the error must arrive as the variant the host produced, got {e:?}"
            );
        }
        Ok(output) => {
            panic!("a host fetch that could not complete must not produce output, got {output:?}")
        }
    }
}

pub(crate) fn assert_judges_invalid(result: ExternResult<RhaiEngineOutput>, substring: &str) {
    let error = result.expect_err("the script must fail");
    assert!(
        !is_deferrable_host_error(&error),
        "a deterministic failure must not defer, or a real rejection retries forever: {error:?}"
    );
    match invalid_or_host_error(error) {
        Ok(ValidateCallbackResult::Invalid(msg)) => assert!(
            msg.contains(substring),
            "expected Invalid naming {substring:?}, got {msg:?}"
        ),
        other => panic!("expected Ok(Invalid), got {other:?}"),
    }
}

/// The longest line the guest's log subscriber has handed the host on this
/// thread since the last call.
pub(crate) fn take_longest_log_line() -> usize {
    LONGEST_LOG_LINE.with(|longest| longest.replace(0))
}

/// Every `must_get_valid_record` answers with `contents` as a data blob,
/// counting the reads.
pub(crate) fn blob_answers_every_read(contents: &Value) -> Arc<AtomicUsize> {
    blob_bytes_answer_every_read(rmp_serde::to_vec(contents).expect("encode the blob"))
}

/// [`blob_answers_every_read`] over the stored bytes themselves, for a blob
/// nothing encoded.
pub(crate) fn blob_bytes_answer_every_read(data: Vec<u8>) -> Arc<AtomicUsize> {
    let record = blob_record(data);
    let reads = Arc::new(AtomicUsize::new(0));
    let counted = reads.clone();
    let mut mock = MockHdkT::new();
    mock.expect_must_get_valid_record().returning(move |_| {
        counted.fetch_add(1, Ordering::Relaxed);
        Ok(record.clone())
    });
    mock.expect_trace().returning(|line| {
        LONGEST_LOG_LINE.with(|longest| longest.set(longest.get().max(line.msg.len())));
        Ok(())
    });
    set_hdk(mock);
    reads
}

pub(crate) fn blob_record(data: Vec<u8>) -> Record {
    blob_record_as(data, EntryVisibility::Public)
}

pub(crate) fn blob_record_as(data: Vec<u8>, visibility: EntryVisibility) -> Record {
    let blob = DataBlob::new(data, None, vec![]);
    let entry = Entry::App(
        AppEntryBytes::try_from(SerializedBytes::try_from(blob).expect("the blob as bytes"))
            .expect("the blob fits an app entry"),
    );
    let action: Action = TypedAction {
        header: ActionHeader {
            author: AgentPubKey::from_raw_36(vec![71; 36]),
            timestamp: Timestamp::from_micros(1),
            action_seq: 1,
            prev_action: Some(ActionHash::from_raw_36(vec![72; 36])),
        },
        data: CreateData {
            // The entry def slot `DataBlob` is declared at, which
            // `DeclaredEntryType` refuses a record without.
            entry_type: EntryType::App(AppEntryDef {
                entry_index: 14.into(),
                zome_index: 0.into(),
                visibility,
            }),
            entry_hash: EntryHash::from_raw_36(vec![73; 36]),
        },
    }
    .into();
    Record::new(
        SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
        RecordEntry::Present(entry),
    )
}

/// What `zome_info` answers a test with: the scoped link types
/// `ParkedLinkType::declared_by` resolves a parked link's type through.
pub(crate) fn zome_info() -> ZomeInfo {
    ZomeInfo {
        name: "test".to_string().into(),
        id: 0u8.into(),
        properties: SerializedBytes::default(),
        entry_defs: EntryDefs(Default::default()),
        extern_fns: Default::default(),
        zome_types: ScopedZomeTypesSet {
            entries: ScopedZomeTypes(vec![(ZomeIndex(0), vec![EntryDefIndex(0)])]),
            links: ScopedZomeTypes(vec![(
                ZomeIndex(0),
                (0..LinkTypes::len()).map(LinkType).collect::<Vec<_>>(),
            )]),
        },
    }
}

pub(crate) fn shipped_template_file(template: &str, file: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../smart_agreement_library/library")
        .join(template)
        .join(file);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

pub(crate) fn shipped_template(template: &str) -> String {
    shipped_template_file(template, "execution_code.rhai")
}

/// `check_cool_down_period` parses this back with `Timestamp::try_from`, which
/// reads RFC3339, the form `PresetVariables` hands the script.
pub(crate) fn timestamp_string(micros: i64) -> String {
    Timestamp::from_micros(micros).to_string()
}

/// A spend `spender` parked to `agreement` at `seq` on its chain, after
/// `prev`: `amount` moved, leaving `new_balance`.
pub(crate) fn parked_spend(
    spender: u8,
    seq: u32,
    prev: ActionHash,
    timestamp: Timestamp,
    amount: UnitMap,
    new_balance: UnitMap,
    agreement: ActionHash,
) -> Record {
    let tag = rmp_serde::to_vec_named(&ParkedSpendData {
        ct_role_id: "spender".to_string(),
        amount,
        fee: UnitMap::new(),
        payload: serde_json::Value::Null,
        global_definition: ActionHash::from_raw_36(vec![90; 36]),
        lane_definitions: Vec::new(),
        new_balance,
        carry_forward_units: CarryForwardUnits::default(),
        fees_owed: UnitMap::new(),
        proposed_balance: UnitMap::new(),
    })
    .expect("encode ParkedSpendData");
    let link_type = LinkTypes::iter()
        .position(|variant| variant == LinkTypes::ParkedSpendBalance)
        .expect("LinkTypes::iter() yields every variant") as u8;
    let action: Action = TypedAction {
        header: ActionHeader {
            author: AgentPubKey::from_raw_36(vec![spender; 36]),
            timestamp,
            action_seq: seq,
            prev_action: Some(prev),
        },
        data: CreateLinkData {
            base_address: agreement.into(),
            target_address: AgentPubKey::from_raw_36(vec![94; 36]).into(),
            zome_index: 0.into(),
            link_type: link_type.into(),
            tag: LinkTag(tag),
        },
    }
    .into();
    Record::new(
        SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
        RecordEntry::NA,
    )
}

/// A script that holds most of a run's memory budget, and nothing else: map
/// keys of a megabyte, each of which holds about 1.4 MiB once the map has it.
pub(crate) fn holding_most_of_the_budget() -> String {
    let keys = crate::rhai_engine::MAX_RUN_BYTES * 9 / 16 / 1_000_000;
    format!(
        r#"let s = ""; s.pad(1048000, "x"); let m = #{{}}; for i in 0..{keys} {{ m[s + i] = i; }}"#
    )
}
