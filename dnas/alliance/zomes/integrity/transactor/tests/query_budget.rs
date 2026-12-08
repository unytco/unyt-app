//! What an agreement's `Query` inputs may cost a validator judging a RAVE.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/rave/create.rs`,
//! and the budget in `crates/rave_engine/src/rhai_engine/host_calls.rs`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::prelude::host_calls::{MAX_HOST_CALLS, WALK_ACTIONS_PER_CHARGE};
use rave_engine::prelude::{CountingAllocator, MAX_RUN_BYTES};
use rave_engine::types::entries::smart_agreement::{
    DataFetchInstruction, HdiCall, InputRules, Instruction, ReturnType, TransformInput,
};
use rave_engine::types::{PermissionSpace, RAVEOutput, RAVE};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use transactor_integrity::prelude::validate_create_rave;

/// The wasm build's allocator: without it no read is refused for its size.
#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

fn executor() -> AgentPubKey {
    agent_pub_key_from_seed(20)
}

/// The agent whose chain [`records_from`] reads.
fn queried() -> AgentPubKey {
    agent_pub_key_from_seed(30)
}

fn agreement_hash() -> ActionHash {
    action_hash_from_seed(13)
}

fn code_template_hash() -> ActionHash {
    action_hash_from_seed(11)
}

/// [`queried`]'s chain of `len` actions, oldest first: its genesis, then an app
/// entry at every later position.
fn queried_chain(len: u32) -> Vec<SignedActionHashed> {
    let mut chain: Vec<SignedActionHashed> = Vec::new();
    for seq in 0..len {
        let data = match seq {
            0 => ActionData::Dna(DnaData {
                dna_hash: test_dna_hash(),
            }),
            _ => ActionData::Create(CreateData {
                entry_type: EntryType::App(AppEntryDef {
                    entry_index: 0.into(),
                    zome_index: 0.into(),
                    visibility: EntryVisibility::Public,
                }),
                entry_hash: EntryHash::from_raw_36(vec![seq as u8; 36]),
            }),
        };
        let action = Action {
            header: ActionHeader {
                author: queried(),
                timestamp: Timestamp::from_micros(seq as i64),
                action_seq: seq,
                prev_action: chain.last().map(|top| top.action_address().clone()),
            },
            data,
        };
        chain.push(SignedActionHashed::new_unchecked(
            action,
            Signature([0; 64]),
        ));
    }
    chain
}

fn record_of(action: &SignedActionHashed, entry_bytes: usize) -> Record {
    let entry = Entry::App(AppEntryBytes(SerializedBytes::from(UnsafeBytes::from(
        vec![7u8; entry_bytes],
    ))));
    Record::new(action.clone(), RecordEntry::Present(entry))
}

/// A count of the author's own chain to genesis: the walk the dynamic credit
/// check makes.
fn own_chain_counted() -> HdiCall {
    HdiCall::MustGetSelfActivity(
        serde_json::from_value(json!({
            "chain_top": null,
            "limit_conditions": "ToGenesis",
            "transformer": {
                "hdk_queries": [],
                "filter_entry_type": [],
                "return_type": "Count",
            },
        }))
        .expect("a query of the author's own chain"),
    )
}

fn records_from(top: &SignedActionHashed) -> HdiCall {
    HdiCall::MustGetAgentActivity(
        queried(),
        ChainFilter::new(top.action_address().clone()),
        TransformInput {
            hdk_queries: Vec::new(),
            filter_entry_type: Vec::new(),
            return_type: ReturnType::Record,
        },
    )
}

/// The executor's RAVE, its author's chain `len` actions long before it.
fn judged_after(len: u32) -> Action {
    let mut action = create_app_action(executor());
    action.header.action_seq = len;
    action
}

/// How many walks the host was asked for, and how many of [`queried`]'s records.
struct Asked {
    walks: Arc<AtomicUsize>,
    reads: Arc<AtomicUsize>,
}

/// Judges a RAVE recording `recorded` for its agreement's one input, a `query`
/// named `walk`. The host serves `chain` as [`queried`]'s, each of its records
/// carrying an entry of `entry_bytes`, and the executor's own chain as its
/// genesis alone.
fn judge(
    action: Action,
    query: HdiCall,
    recorded: Value,
    chain: &[SignedActionHashed],
    entry_bytes: usize,
) -> (ExternResult<ValidateCallbackResult>, Asked) {
    let mut agreement = dummy_smart_agreement(code_template_hash());
    agreement.input_rules = InputRules(vec![DataFetchInstruction {
        name: "walk".to_string(),
        instruction: Instruction::Query(query),
    }]);
    let mut template = dummy_code_template(PermissionSpace::Default);
    template.execution_code = rmp_serde::to_vec("#{}").expect("encode the script");
    template.runtime_input_signature = json!({ "type": "object", "properties": {} });
    let named = [
        (agreement_hash(), smart_agreement_record_from(agreement)),
        (code_template_hash(), code_template_record(template)),
        rave_global_definition_in_effect(),
    ];
    let chain: Arc<BTreeMap<ActionHash, SignedActionHashed>> = Arc::new(
        chain
            .iter()
            .map(|action| (action.action_address().clone(), action.clone()))
            .collect(),
    );
    let asked = Asked {
        walks: Arc::new(AtomicUsize::new(0)),
        reads: Arc::new(AtomicUsize::new(0)),
    };

    let mut mock = MockHdkT::new();
    let (walks, actions) = (asked.walks.clone(), chain.clone());
    let below_the_run = action.action_seq() - 1;
    let below_top = action
        .prev_action()
        .cloned()
        .expect("the run follows an action");
    mock.expect_must_get_agent_activity()
        .returning(move |input| {
            walks.fetch_add(1, Ordering::Relaxed);
            if input.author != queried() {
                return Ok(filler_chain(&input, &below_top, below_the_run));
            }
            let mut walk = Vec::new();
            let mut at = Some(input.chain_filter.chain_top.clone());
            while let Some(action) = at.take().and_then(|hash| actions.get(&hash)) {
                walk.push(AgentActivity {
                    action: action.clone(),
                    cached_entry: None,
                });
                at = action.action().prev_action().cloned();
            }
            Ok(walk)
        });
    let actions = chain.clone();
    mock.expect_must_get_action().returning(move |input| {
        actions
            .get(&input.0)
            .cloned()
            .ok_or_else(host_short_circuit)
    });
    let reads = asked.reads.clone();
    mock.expect_must_get_valid_record().returning(move |input| {
        if let Some((_, record)) = named.iter().find(|(hash, _)| *hash == input.0) {
            return Ok(record.clone());
        }
        let action = chain.get(&input.0).ok_or_else(host_short_circuit)?;
        reads.fetch_add(1, Ordering::Relaxed);
        Ok(record_of(action, entry_bytes))
    });
    set_hdk(mock);

    let rave = RAVE {
        code_template: code_template_hash(),
        smart_agreement: agreement_hash(),
        required_inputs: Box::new(
            serde_json::from_value(json!({
                "consumed_inputs": {},
                "inputs": { "walk": recorded },
            }))
            .expect("RAVEInput from raw maps"),
        ),
        output: Box::new(RAVEOutput::default()),
        global_definition: rave_global_definition(),
        lane_definitions: Vec::new(),
        executed_timestamp: Timestamp::from_micros(1),
    };
    (validate_create_rave(action, rave), asked)
}

#[test]
fn a_rave_whose_query_walks_past_the_budget_is_invalid() {
    let budget = (MAX_HOST_CALLS * WALK_ACTIONS_PER_CHARGE) as u32;

    let (verdict, past) = judge(
        judged_after(budget + 1),
        own_chain_counted(),
        json!({ "data": 1 }),
        &[],
        0,
    );
    assert_invalid_contains(verdict, "a query walking a chain is host calls");

    // At the budget the walk is paid for and read. A chain this long then
    // holds more than a run's memory budget, which refuses it next.
    let (verdict, at) = judge(
        judged_after(budget),
        own_chain_counted(),
        json!({ "data": 1 }),
        &[],
        0,
    );
    assert_invalid_contains(verdict, "Memory limit exceeded");
    assert_eq!(
        past.walks.load(Ordering::Relaxed) + 1,
        at.walks.load(Ordering::Relaxed),
        "the query past the budget is refused before the host walks"
    );
}

#[test]
fn a_rave_whose_query_reads_records_past_the_memory_budget_is_invalid_mid_walk() {
    let chain = queried_chain(48);
    let top = chain.last().expect("a chain");
    let app_entries = chain.len() - 1;
    let large = 1 << 20;

    let (verdict, asked) = judge(
        create_app_action(executor()),
        records_from(top),
        json!({ "data": [] }),
        &chain,
        large,
    );
    assert_invalid_contains(verdict, "a query walking a chain: Memory limit exceeded");
    let read = asked.reads.load(Ordering::Relaxed);
    assert!(
        (MAX_RUN_BYTES / large..app_entries).contains(&read),
        "refused after {read} of {app_entries} records"
    );

    let small = 16;
    let records: Vec<Value> = chain
        .iter()
        .rev()
        .take(app_entries)
        .map(|action| serde_json::to_value(record_of(action, small)).expect("a record as JSON"))
        .collect();
    let (verdict, asked) = judge(
        create_app_action(executor()),
        records_from(top),
        json!({ "data": records }),
        &chain,
        small,
    );
    assert_valid(verdict);
    assert_eq!(asked.reads.load(Ordering::Relaxed), app_entries);
}
