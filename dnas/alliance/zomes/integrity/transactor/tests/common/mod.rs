//! Shared helpers for integration tests of the integrity zome.
//!
//! These tests run via `cargo test -p transactor_integrity --tests
//! --features test-utils` and never touch a real Holochain conductor. Host
//! calls (`must_get_*`, `verify_signature`, `dna_info`) are intercepted by
//! `MockHdkT` from `hdk::prelude` (with the `mock` feature enabled in
//! `[dev-dependencies]`). `set_hdk` writes the same `Rc` into both
//! `hdk::hdk::HDK` and `hdi::hdi::HDI`, so calls made through
//! `hdi::prelude::*` route through the mock too.
//!
//! ## Conventions
//!
//! - `host_error()` builds a `WasmErrorInner::Host(_)`, what a real wasm guest
//!   is handed when a `must_get_*` cascade cannot complete. It must propagate
//!   verbatim out of validation, never become a verdict.
//! - `host_short_circuit()` builds a `WasmErrorInner::HostShortCircuit(_)`. The
//!   ribosome traps that one above the guest, so only this mocked host-target
//!   path produces it; it must propagate too.
//! - `guest_error(...)` builds a `WasmErrorInner::Guest(_)`, the variant that
//!   should collapse to `ValidateCallbackResult::Invalid`.
//! - `*_from_seed(byte)` factories produce deterministic hashes for readable
//!   test setup.
//! - `set_progenitor_dna_info` wires `expect_dna_info` so
//!   `AllianceDnaProps::new()` resolves a known progenitor inside the
//!   validator; `set_test_dna_info` is the no-progenitor variant for
//!   validators that only read `dna_info().hash`. The migration notary pairs
//!   come from `GlobalDefinition` — see
//!   `expect_must_get_valid_record_returns_global_definition`.
//! - `expect_*_short_circuits` helpers configure the mock to fail a host
//!   call with `HostShortCircuit`; the `*_missing` forms take the error to
//!   fail with, so a test can use the production variant; `expect_*` helpers
//!   configure it to succeed.
//! - `assert_defers_as` and its `assert_host_short_circuit` /
//!   `assert_host_error` forms, and `assert_invalid_contains`, wrap the noisy
//!   `match` blocks tests would otherwise need.

#![allow(dead_code)]

mod credit_check;
#[allow(
    unused_imports,
    reason = "every test binary compiles this module, and only some run the credit check"
)]
pub use credit_check::*;

use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
pub use rave_engine::test_support::chain::{serve_chains, Reads, TestChain};
use rave_engine::types::entries::conversion_table::ReferenceUnit;
use rave_engine::types::entries::migration::v0_2::{SummaryState, SummaryTx};
use rave_engine::types::entries::rave::parked_link::{ParkedData, ParkedSpendData};
use rave_engine::types::entries::{Commitment, DeclaredEntryType, Proposal, UnitDefinition};
use rave_engine::types::LinkTypes;
use rave_engine::types::{
    AddressBook, AgreementDefInput, Allocation, CarryForwardUnits, CodeTemplate,
    CommonRAVEAgreements, CommonSpecialAgents, ConversionTable, DataBlob, DocDef, EARole,
    ExecutionEngine, ExecutorRules, ExpectedRole, GlobalDefinition, GlobalUnits, InputRules,
    LaneBasicProperties, LaneDefinition, Ledger, MigrationConfig, Oracles, Payload,
    PermissionSpace, PossibleParkedLinks, RAVEInput, RAVEInputHandler, RAVEOutput,
    RoleQualification, Runs, SmartAgreement, SystemRAVEAgreements, TransactionFeeCompute,
    UnitIndexMap, UnitMap, RAVE,
};
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};
use transactor_integrity::prelude::AllianceDnaProps;

// -----------------------------------------------------------------------------
// Error builders
// -----------------------------------------------------------------------------

/// Build a `WasmError` carrying `WasmErrorInner::HostShortCircuit`.
///
/// This matches what the host returns when a `must_get_*` call cannot
/// resolve its dependency yet. Phase 1's validation fixes guarantee this
/// flows through `?` without being collapsed to `Invalid`.
pub fn host_short_circuit() -> WasmError {
    WasmError {
        module_path: module_path!().to_string(),
        line: line!(),
        error: WasmErrorInner::HostShortCircuit(Vec::new()),
    }
}

/// Build a `WasmError` carrying `WasmErrorInner::Host(...)`: what a real wasm
/// guest is handed when a `must_get_*` cascade, network or db read cannot
/// complete. `HostShortCircuit` never reaches a wasm guest, so this is the
/// variant production actually has to survive.
pub fn host_error() -> WasmError {
    WasmError {
        module_path: module_path!().to_string(),
        line: line!(),
        error: WasmErrorInner::Host("cascade failed".to_string()),
    }
}

/// Build a `WasmError` carrying `WasmErrorInner::Guest(...)`. Validators
/// should map this kind of error to `ValidateCallbackResult::Invalid`
/// (via `invalid_or_host_error`), or surface it via `?` without changing
/// its variant.
pub fn guest_error<S: Into<String>>(msg: S) -> WasmError {
    WasmError {
        module_path: module_path!().to_string(),
        line: line!(),
        error: WasmErrorInner::Guest(msg.into()),
    }
}

// -----------------------------------------------------------------------------
// Hash factories
// -----------------------------------------------------------------------------

pub fn agent_pub_key_from_seed(byte: u8) -> AgentPubKey {
    AgentPubKey::from_raw_36(vec![byte; 36])
}

pub fn action_hash_from_seed(byte: u8) -> ActionHash {
    ActionHash::from_raw_36(vec![byte; 36])
}

pub fn entry_hash_from_seed(byte: u8) -> EntryHash {
    EntryHash::from_raw_36(vec![byte; 36])
}

/// Build a `Timestamp` for a fixed millis offset; no system time involved.
pub fn timestamp_millis(ms: i64) -> Timestamp {
    Timestamp::from_micros(ms * 1_000)
}

// -----------------------------------------------------------------------------
// Action builders
// -----------------------------------------------------------------------------

/// Construct a minimal create action whose author + timestamp are deterministic.
pub fn create_action(
    author: AgentPubKey,
    timestamp: Timestamp,
    entry_hash: EntryHash,
    entry_type: EntryType,
) -> TypedAction<CreateData> {
    TypedAction {
        header: ActionHeader {
            author,
            timestamp,
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateData {
            entry_type,
            entry_hash,
        },
    }
}

/// Widen [`create_action`] to the entry-creation form validators take.
pub fn entry_creation_create(
    author: AgentPubKey,
    timestamp: Timestamp,
) -> TypedAction<EntryCreationData> {
    let entry_type = EntryType::App(AppEntryDef {
        entry_index: 0.into(),
        zome_index: 0.into(),
        visibility: EntryVisibility::Public,
    });
    create_action(
        author,
        timestamp,
        EntryHash::from_raw_36(vec![9; 36]),
        entry_type,
    )
    .into()
}

/// An update of `original_action_address` at `action_seq` on `author`'s chain,
/// in the shape [`entry_creation_create`] creates.
pub fn entry_creation_update(
    author: AgentPubKey,
    timestamp: Timestamp,
    action_seq: u32,
    original_action_address: ActionHash,
) -> TypedAction<EntryCreationData> {
    TypedAction {
        header: ActionHeader {
            author,
            timestamp,
            action_seq,
            prev_action: Some(action_hash_from_seed(1)),
        },
        data: UpdateData {
            original_action_address,
            original_entry_address: EntryHash::from_raw_36(vec![8; 36]),
            entry_type: EntryType::App(AppEntryDef {
                entry_index: 0.into(),
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![9; 36]),
        },
    }
    .into()
}

/// Widen [`create_action`] to a full `Action`.
pub fn create_app_action(author: AgentPubKey) -> Action {
    create_app_action_at(author, Timestamp::from_micros(1))
}

/// [`create_app_action`] at a chosen time, for the rules that compare the
/// action's own timestamp against one the entry carries.
pub fn create_app_action_at(author: AgentPubKey, timestamp: Timestamp) -> Action {
    let entry_type = EntryType::App(AppEntryDef {
        entry_index: 0.into(),
        zome_index: 0.into(),
        visibility: EntryVisibility::Public,
    });
    create_action(
        author,
        timestamp,
        EntryHash::from_raw_36(vec![9; 36]),
        entry_type,
    )
    .into()
}

/// The agreement a spend is parked against is the base, the executor is the target.
pub fn parked_link_create(
    author: AgentPubKey,
    timestamp: Timestamp,
    link_type: LinkTypes,
    base: ActionHash,
    target: AgentPubKey,
    tag_bytes: Vec<u8>,
) -> TypedAction<CreateLinkData> {
    TypedAction {
        header: ActionHeader {
            author,
            timestamp,
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: base.into(),
            target_address: target.into(),
            zome_index: 0.into(),
            link_type: link_type_index(link_type).into(),
            tag: LinkTag(tag_bytes),
        },
    }
}

pub fn parked_data_tag(
    ct_role_id: &str,
    amount: Option<UnitMap>,
    payload: serde_json::Value,
) -> Vec<u8> {
    parked_data_tag_consumed(ct_role_id, amount, payload, false)
}

/// [`parked_data_tag`] with the link's own `consumed` flag.
pub fn parked_data_tag_consumed(
    ct_role_id: &str,
    amount: Option<UnitMap>,
    payload: serde_json::Value,
    consumed: bool,
) -> Vec<u8> {
    rmp_serde::to_vec_named(&(
        ParkedData {
            ct_role_id: ct_role_id.to_string(),
            amount,
            payload,
        },
        consumed,
    ))
    .expect("encode ParkedData")
}

/// Wrap a parked-link `CreateLink` in a `Record`, so `must_get_valid_record` can
/// hand one back for the hash a consumed input names. A create link carries no
/// entry, and `ParkedLink::try_from` reads only the action.
pub fn parked_link_record(action: TypedAction<CreateLinkData>) -> Record {
    let signed = SignedActionHashed::new_unchecked(action.into(), Signature([0u8; 64]));
    Record::new(signed, RecordEntry::NA)
}

/// The role is arbitrary: no validator reached through this helper resolves an
/// agreement far enough to check one.
pub fn parked_spend_tag(
    amount: UnitMap,
    fee: UnitMap,
    ledger: Ledger,
    global_definition: ActionHash,
) -> Vec<u8> {
    rmp_serde::to_vec_named(&ParkedSpendData {
        ct_role_id: "spender".to_string(),
        amount,
        fee,
        payload: serde_json::Value::Null,
        global_definition,
        lane_definitions: Vec::new(),
        new_balance: ledger.balance,
        carry_forward_units: ledger.carry_forward_units,
        fees_owed: ledger.fees_owed,
        proposed_balance: ledger.proposed_balance,
    })
    .expect("encode ParkedSpendData")
}

/// `author`'s chain, ending on a parked spend that leaves `ledger`.
pub fn chain_ending_on(author: AgentPubKey, ledger: Ledger) -> TestChain {
    TestChain::of(
        author.clone(),
        [parked_link_record(parked_link_create(
            author,
            Timestamp::from_micros(1),
            LinkTypes::ParkedSpendBalance,
            action_hash_from_seed(233),
            fee_collector(),
            parked_spend_tag(
                UnitMap::new(),
                UnitMap::new(),
                ledger,
                action_hash_from_seed(230),
            ),
        ))],
    )
}

// -----------------------------------------------------------------------------
// MockHdkT setup helpers
// -----------------------------------------------------------------------------

/// Configure a `MockHdkT` so `hdi::prelude::dna_info()` returns a `DnaInfo`
/// whose `modifiers.properties` deserializes into an `AllianceDnaProps`
/// with the supplied progenitor (and no notary agents).
///
/// Validators that call `created_by_progenitor` (and therefore
/// `AllianceDnaProps::new()` -> `dna_info()`) must have this expectation
/// installed even when they otherwise don't reach `must_get_*`.
pub fn set_progenitor_dna_info(mock: &mut MockHdkT, progenitor: AgentPubKey) {
    set_dna_info(mock, AllianceDnaProps::for_test(Some(progenitor)));
}

/// Configure `dna_info()` with no progenitor — for validators that only read
/// `dna_info().hash` (e.g. the close validator's payload-DNA binding). The
/// mocked hash is [`test_dna_hash`].
pub fn set_test_dna_info(mock: &mut MockHdkT) {
    set_dna_info(mock, AllianceDnaProps::for_test(None));
}

/// Configure `dna_info()` so `AllianceDnaProps::new()` resolves the given joining-server
/// signer (and no progenitor): the "signer configured" branch `check_membrane_proof`
/// needs active before any of its other checks run.
pub fn set_joining_server_signer_dna_info(mock: &mut MockHdkT, signer: AgentPubKey) {
    set_dna_info(
        mock,
        AllianceDnaProps {
            joining_server_signer: Some(signer),
            progenitor_pubkey: None,
        },
    );
}

/// The `DnaHash` every `set_*_dna_info` helper installs — what a payload's
/// `dna_hash` must carry to pass the close validator's DNA binding.
pub fn test_dna_hash() -> DnaHash {
    DnaHash::from_raw_36(vec![0; 36])
}

fn set_dna_info(mock: &mut MockHdkT, props: AllianceDnaProps) {
    set_dna_properties(mock, props.try_into().expect("serialize AllianceDnaProps"));
}

/// Properties carrying a progenitor key that is not one, the shape a mistyped
/// deployment produces. `AllianceDnaProps::new()` must refuse these.
pub fn set_unreadable_dna_info(mock: &mut MockHdkT) {
    set_dna_properties(
        mock,
        msgpack_properties(serde_json::json!({ "progenitor_pubkey": "not a key" })),
    );
}

/// The msgpack map a DNA packed from YAML properties carries, which is how
/// every real deployment supplies them.
pub fn msgpack_properties(value: serde_json::Value) -> SerializedBytes {
    SerializedBytes::from(UnsafeBytes::from(
        rmp_serde::to_vec_named(&value).expect("encode properties"),
    ))
}

pub fn set_dna_properties(mock: &mut MockHdkT, properties: SerializedBytes) {
    mock.expect_dna_info().returning(move |_| {
        Ok(DnaInfo {
            name: "test-dna".to_string(),
            hash: DnaHash::from_raw_36(vec![0; 36]),
            modifiers: DnaModifiers {
                network_seed: "test-seed".to_string(),
                properties: properties.clone(),
            },
            zome_names: Vec::new(),
        })
    });
}

/// Convenience: configure `must_get_valid_record` to fail with
/// `HostShortCircuit` for any input. Use this when you only need ONE host
/// call to short-circuit; `mockall`'s default `returning` matches all
/// inputs, which is the common case in regression tests.
pub fn expect_must_get_valid_record_short_circuits(mock: &mut MockHdkT) {
    expect_must_get_valid_record_missing(mock, host_short_circuit);
}

/// [`expect_must_get_valid_record_short_circuits`] with the error to fail with,
/// for tests that need the production variant ([`host_error`]).
pub fn expect_must_get_valid_record_missing(mock: &mut MockHdkT, missing: fn() -> WasmError) {
    mock.expect_must_get_valid_record()
        .returning(move |_| Err(missing()));
}

/// Configure `must_get_valid_record` to return a valid record that is **not** a
/// `ParkedLink` (a `GlobalDefinition` entry), so `ParkedLink::must_get` resolves
/// the record but fails to parse it — the deterministic "not a parked spend /
/// not the predecessor" path, distinct from a `HostShortCircuit`.
pub fn expect_must_get_valid_record_not_parked_link(mock: &mut MockHdkT) {
    let record = global_definition_record(global_definition_with_service_unit(
        "0",
        ActionHash::from_raw_32(vec![52; 32]),
    ));
    mock.expect_must_get_valid_record()
        .returning(move |_| Ok(record.clone()));
}

/// Convenience: configure `must_get_action` to fail with `HostShortCircuit`.
pub fn expect_must_get_action_short_circuits(mock: &mut MockHdkT) {
    mock.expect_must_get_action()
        .returning(|_| Err(host_short_circuit()));
}

/// Convenience: configure `must_get_agent_activity` to fail with
/// `HostShortCircuit`. Used by tests that exercise validators that walk a
/// chain.
pub fn expect_must_get_agent_activity_short_circuits(mock: &mut MockHdkT) {
    mock.expect_must_get_agent_activity()
        .returning(|_| Err(host_short_circuit()));
}

/// Configure `must_get_agent_activity` to succeed with an empty chain (no
/// Create/Update/CreateLink actions). Used by migration tests so the
/// fresh-chain / recompute checks pass over an empty record set and the
/// validator proceeds to its later branches.
pub fn expect_must_get_agent_activity_empty(mock: &mut MockHdkT) {
    mock.expect_must_get_agent_activity()
        .returning(|_| Ok(vec![]));
}

/// The genesis action a walk ends at. A walk that reads to the chain's start
/// ends here, so it is never empty and always has a floor; the rules that read
/// the predecessor's timestamp have nothing to read without one. No rule reads
/// its author, only that the walk reaches bottom.
pub fn genesis_activity() -> AgentActivity {
    let genesis: Action = Action {
        header: ActionHeader {
            author: agent_pub_key_from_seed(200),
            timestamp: Timestamp::from_micros(0),
            action_seq: 0,
            prev_action: None,
        },
        data: ActionData::Dna(DnaData {
            dna_hash: test_dna_hash(),
        }),
    };
    AgentActivity {
        action: SignedActionHashed::new_unchecked(genesis, Signature([0u8; 64])),
        cached_entry: None,
    }
}

/// The genesis action a walk from an action at sequence 1 reaches, under the
/// hash the read names. An action [`create_action`] builds sits at sequence 1,
/// so the action below it is at sequence 0.
pub fn genesis_at(input: &MustGetAgentActivityInput) -> AgentActivity {
    filler_action(&input.author, input.chain_filter.chain_top.clone(), 0)
}

/// The hash of the filler action at `seq` on a chain [`filler_chain`] serves.
fn filler_hash(seq: u32) -> ActionHash {
    let mut bytes = vec![0xf1; 36];
    bytes[..4].copy_from_slice(&seq.to_be_bytes());
    ActionHash::from_raw_36(bytes)
}

/// The sequence of the filler action `hash` names, if it names one.
fn filler_seq(hash: &ActionHash) -> Option<u32> {
    let raw = hash.get_raw_36();
    raw[4..]
        .iter()
        .all(|byte| *byte == 0xf1)
        .then(|| u32::from_be_bytes(raw[..4].try_into().expect("four bytes")))
}

/// `author`'s action at `seq` under `hash`: its `Dna` action at sequence 0,
/// and above it an action carrying nothing a rule reads, naming the filler
/// below it.
fn filler_action(author: &AgentPubKey, hash: ActionHash, seq: u32) -> AgentActivity {
    let header = ActionHeader {
        author: author.clone(),
        timestamp: Timestamp::from_micros(0),
        action_seq: seq,
        prev_action: seq.checked_sub(1).map(filler_hash),
    };
    let data = if seq == 0 {
        ActionData::Dna(DnaData {
            dna_hash: test_dna_hash(),
        })
    } else {
        ActionData::Create(CreateData {
            entry_type: EntryType::AgentPubKey,
            entry_hash: EntryHash::from_raw_36(vec![0xf2; 36]),
        })
    };
    AgentActivity {
        action: SignedActionHashed::with_presigned(
            ActionHashed::with_pre_hashed(Action { header, data }, hash),
            Signature([0u8; 64]),
        ),
        cached_entry: None,
    }
}

/// What the host answers `input` with on `author`'s chain whose action at
/// `top_seq` is `top`, every action below it a filler down to its `Dna`
/// action. A read from a filler starts at that filler's sequence.
pub fn filler_chain(
    input: &MustGetAgentActivityInput,
    top: &ActionHash,
    top_seq: u32,
) -> Vec<AgentActivity> {
    let filter = &input.chain_filter;
    let from = if filter.chain_top == *top {
        top_seq
    } else {
        filler_seq(&filter.chain_top).expect("a read from the chain's top or a filler")
    };
    let to = match &filter.limit_conditions {
        LimitConditions::Take(take) => (from + 1).saturating_sub(*take),
        LimitConditions::UntilHash(until) => filler_seq(until).unwrap_or(top_seq),
        _ => 0,
    };
    (to..=from)
        .rev()
        .map(|seq| {
            let hash = if seq == top_seq {
                top.clone()
            } else {
                filler_hash(seq)
            };
            filler_action(&input.author, hash, seq)
        })
        .collect()
}

/// [`expect_must_get_agent_activity_empty`] for a chain that carries no app
/// entry but is still a chain: the walk reaches genesis and stops.
pub fn expect_must_get_agent_activity_at_genesis(mock: &mut MockHdkT) {
    mock.expect_must_get_agent_activity()
        .returning(|input| Ok(vec![genesis_at(&input)]));
}

/// The runs on a chain that has none.
pub fn no_runs() -> Runs<TestChain> {
    Runs::new(TestChain::new(agent_pub_key_from_seed(20)).walk())
}

/// The runs on `author`'s chain holding `records`, relinked in sequence order.
pub fn runs_of(author: AgentPubKey, records: Vec<Record>) -> Runs<TestChain> {
    Runs::new(TestChain::of(author, records).walk())
}

/// [`creation_on`] as a full `Action`.
pub fn create_app_action_on(chain: &TestChain, timestamp: Timestamp) -> Action {
    creation_on(chain, timestamp).into()
}

/// An entry creation at `timestamp` on top of `chain`.
pub fn creation_on(chain: &TestChain, timestamp: Timestamp) -> TypedAction<EntryCreationData> {
    TypedAction {
        header: chain.next_header(timestamp),
        data: CreateData {
            entry_type: EntryType::App(AppEntryDef {
                entry_index: 0.into(),
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![9; 36]),
        },
    }
    .into()
}

/// Configure `must_get_agent_activity` + `must_get_valid_record` so the
/// validator's walk recovers a one-record chain whose single App entry is
/// `entry`. Used to drive validators that recompute the ledger from chain
/// records (e.g. the close validator's fees/balance checks). The mock returns
/// `entry` for any `must_get_valid_record` input, so the action hashes need not
/// line up.
pub fn expect_chain_with_single_app_entry<T: DeclaredEntryType>(
    mock: &mut MockHdkT,
    author: AgentPubKey,
    entry: Entry,
) {
    expect_chain_with_single_app_entry_returning_hash::<T>(mock, author, entry);
}

/// `author`'s app entry declared as `entry_index`, as the chain's first action
/// directly below the action [`create_action`] builds, which a walk from that
/// action reads and stops at.
fn the_one_app_entry_below(author: AgentPubKey, entry_index: EntryDefIndex) -> SignedActionHashed {
    let create: Action = TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(1),
            action_seq: 0,
            prev_action: None,
        },
        data: CreateData {
            entry_type: EntryType::App(AppEntryDef {
                entry_index,
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![7; 36]),
        },
    }
    .into();
    SignedActionHashed::with_presigned(
        ActionHashed::with_pre_hashed(create, action_hash_from_seed(0)),
        Signature([0u8; 64]),
    )
}

/// Configure ONLY `must_get_agent_activity` to return one Create activity (no
/// record mock installed), for tests that need the subsequent chain-record
/// fetch to behave differently (e.g. short-circuit). Returns the activity's
/// action hash.
pub fn expect_agent_activity_single_create(mock: &mut MockHdkT, author: AgentPubKey) -> ActionHash {
    let signed = the_one_app_entry_below(author, 0.into());
    let action_hash = signed.as_hash().clone();
    let activity = AgentActivity {
        action: signed,
        cached_entry: None,
    };
    mock.expect_must_get_agent_activity()
        .returning(move |_| Ok(vec![activity.clone()]));
    action_hash
}

/// Same as [`expect_chain_with_single_app_entry`] but returns the `ActionHash`
/// of the one chain record it installs. Lets a test reference the chain action
/// by hash — e.g. seed a `SummaryTx` category with an action hash that genuinely
/// is on the agent's chain, exercising the close validator's `Valid` path
/// through `validate_summary_tx_refs`.
pub fn expect_chain_with_single_app_entry_returning_hash<T: DeclaredEntryType>(
    mock: &mut MockHdkT,
    author: AgentPubKey,
    entry: Entry,
) -> ActionHash {
    let signed = the_one_app_entry_below(author, T::ENTRY_DEF_INDEX);
    let action_hash = signed.as_hash().clone();
    let activity = AgentActivity {
        action: signed.clone(),
        cached_entry: None,
    };
    let record = Record::new(signed, RecordEntry::Present(entry));
    mock.expect_must_get_agent_activity()
        .returning(move |_| Ok(vec![activity.clone()]));
    mock.expect_must_get_valid_record()
        .returning(move |_| Ok(record.clone()));
    action_hash
}

/// Build a minimal valid `GlobalDefinition` carrying the given migration
/// config and validity window. All other fields use deterministic
/// placeholders — only `migration` and the window matter to the migration
/// validators.
pub fn test_global_definition_with_window(
    migration: MigrationConfig,
    effective_start_us: i64,
    expiration_us: i64,
) -> GlobalDefinition {
    let ah = |b: u8| -> ActionHash { ActionHash::from_raw_32(vec![b; 32]) };
    GlobalDefinition {
        lane_def: test_lane_definition_with_window(effective_start_us, expiration_us),
        oracles: Oracles {
            pricing_oracle: None,
        },
        system_rave_agreements: SystemRAVEAgreements {
            compute_credit_limit: ah(203).into(),
            compute_transaction_fee: TransactionFeeCompute {
                agreement: fee_collection_agreement_hash().into(),
                unit_fees: Vec::new(),
            },
        },
        migration,
        unit_recovery: None,
    }
}

/// A `SummaryState` with every section empty: the base a migration fixture
/// fills in only the part it is about.
pub fn empty_summary_state() -> SummaryState {
    SummaryState {
        opening_balance: UnitMap::new(),
        opening_carry_forward_units: CarryForwardUnits::new(),
        closing_balance: UnitMap::new(),
        closing_carry_forward_units: CarryForwardUnits::new(),
        summary_tx: SummaryTx {
            proposals: Vec::new(),
            commitments: Vec::new(),
            accepts: Vec::new(),
            receipts: Vec::new(),
            rejects: Vec::new(),
            reclaims: Vec::new(),
            spend_links: Vec::new(),
        },
        agreement_carry_forward: Vec::new(),
    }
}

/// A minimal valid `LaneDefinition` carrying nothing but its validity window.
pub fn test_lane_definition_with_window(
    effective_start_us: i64,
    expiration_us: i64,
) -> LaneDefinition {
    // B64 hash fields validate their checksum on deserialize, so use
    // `from_raw_32` (which computes a valid location/checksum), not the
    // `from_raw_36` seed factories whose location bytes are arbitrary.
    let agent_b64 = AgentPubKey::from_raw_32(vec![200u8; 32]);
    let ah = |b: u8| -> ActionHash { ActionHash::from_raw_32(vec![b; 32]) };
    LaneDefinition {
        effective_start_date: Timestamp::from_micros(effective_start_us),
        expiration_date: Timestamp::from_micros(expiration_us),
        special_agents: CommonSpecialAgents {
            bridging_agent: AddressBook {
                pub_key: agent_b64.into(),
                address_book_data: serde_json::Value::Null,
            },
            reserver: None,
            ops_accounts: Vec::new(),
            service_infrastructure_account: None,
            unit_issuers: BTreeMap::new(),
        },
        rave_agreements: CommonRAVEAgreements {
            credit_limit_adjustment: Some(credit_limit_adjustment_hash().into()),
            bridging_agreement: None,
            proof_of_service: ah(202).into(),
        },
        additional_special_agents: Vec::new(),
        additional_rave_agreements: Vec::new(),
        service_units: UnitIndexMap::new(),
    }
}

/// Wrap an App `Entry` in a `Record` whose `Create` action declares `T`'s
/// entry-def slot, which is what a reader binds the bytes to. Naming a `T` the
/// entry is not builds the record a forged union commits as.
pub fn record_with_app_entry<T: DeclaredEntryType>(entry: Entry) -> Record {
    record_with_app_entry_at::<T>(
        agent_pub_key_from_seed(200),
        Timestamp::from_micros(1),
        1,
        entry,
    )
}

/// [`record_with_app_entry`] with the author, action timestamp and sequence a
/// test needs. A chain of records from several agents is built from this, and
/// it is the only way to place a record either side of a dedup cutoff.
pub fn record_with_app_entry_at<T: DeclaredEntryType>(
    author: AgentPubKey,
    timestamp: Timestamp,
    action_seq: u32,
    entry: Entry,
) -> Record {
    let create: Action = TypedAction {
        header: ActionHeader {
            author,
            timestamp,
            action_seq,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateData {
            entry_type: EntryType::App(AppEntryDef {
                entry_index: T::ENTRY_DEF_INDEX,
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![7; 36]),
        },
    }
    .into();
    let signed = SignedActionHashed::new_unchecked(create, Signature([0u8; 64]));
    Record::new(signed, RecordEntry::Present(entry))
}

/// `author`'s `CloseChain` at chain position `seq`.
pub fn close_chain_record(author: AgentPubKey, seq: u32) -> Record {
    let close = Action {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(seq as i64),
            action_seq: seq,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: ActionData::CloseChain(CloseChainData { new_target: None }),
    };
    Record::new(
        SignedActionHashed::new_unchecked(close, Signature([0u8; 64])),
        RecordEntry::NA,
    )
}

/// Every walk of `author`'s chain reaches its `CloseChain` first, at the top
/// it asked for. No record is served, so a refusal that fetched one would fail.
pub fn expect_walk_after_close(mock: &mut MockHdkT, author: AgentPubKey) {
    mock.expect_must_get_agent_activity()
        .returning(move |input| {
            let close = Action {
                header: ActionHeader {
                    author: author.clone(),
                    timestamp: Timestamp::from_micros(0),
                    action_seq: 0,
                    prev_action: None,
                },
                data: ActionData::CloseChain(CloseChainData { new_target: None }),
            };
            Ok(vec![AgentActivity {
                action: SignedActionHashed::with_presigned(
                    ActionHashed::with_pre_hashed(close, input.chain_filter.chain_top.clone()),
                    Signature([0u8; 64]),
                ),
                cached_entry: None,
            }])
        });
}

/// Holochain reads a guest error from a validate callback as `Invalid`.
pub fn assert_refused_after_close(result: ExternResult<ValidateCallbackResult>) {
    assert_invalid_contains(
        result.or_else(rave_engine::prelude::invalid_or_host_error),
        "nothing may follow its CloseChain",
    );
}

/// Serves `author`'s chain holding `chain` in sequence order, rebuilt as a
/// linked chain, and resolves its records plus `extra` by hash. Anything
/// unlisted short circuits, so an unexpected fetch surfaces. Answers the entry
/// creation at `timestamp` on top of it.
pub fn expect_chain_and_records(
    mock: &mut MockHdkT,
    author: AgentPubKey,
    chain: Vec<Record>,
    extra: Vec<(ActionHash, Record)>,
    timestamp: Timestamp,
) -> TypedAction<EntryCreationData> {
    let chain = TestChain::of(author, chain);
    let creation = creation_on(&chain, timestamp);
    serve(mock, vec![chain], extra);
    creation
}

/// Serves `author`'s chain holding `chain` in sequence order, and resolves its
/// records plus `extra` by hash. Answers the chain, for the action judged to
/// be built on top of it.
pub fn expect_walk_and_records(
    mock: &mut MockHdkT,
    author: AgentPubKey,
    chain: Vec<Record>,
    extra: Vec<(ActionHash, Record)>,
) -> TestChain {
    let chain = TestChain::of(author, chain);
    serve(mock, vec![chain.clone()], extra);
    chain
}

/// A validation to run on a chain, once its mock is in place.
pub type Judge = Box<dyn FnOnce() -> ExternResult<ValidateCallbackResult>>;

/// What a scenario serves and judges: the chains a walk may read, the other
/// records it resolves by hash, and the validation.
pub type Judging = (Vec<TestChain>, Vec<(ActionHash, Record)>, Judge);

/// Actions of history a chain holds before what a scenario adds to it: few,
/// and many.
pub const SHORT_HISTORY: usize = 10;
pub const LONG_HISTORY: usize = 10_000;

/// The verdict `scenario` reaches on `author`'s chain after `history` old
/// actions no walk should read, and the activity, record and action reads it
/// made.
pub fn judged_after(
    history: usize,
    author: &AgentPubKey,
    scenario: &impl Fn(TestChain, &mut MockHdkT) -> Judging,
) -> (ExternResult<ValidateCallbackResult>, (usize, usize, usize)) {
    let mut chain = TestChain::new(author.clone());
    chain.fill(history, Timestamp::from_micros(1));
    let mut mock = MockHdkT::new();
    let (chains, extra, judge) = scenario(chain, &mut mock);
    let reads = serve(&mut mock, chains, extra);
    set_hdk(mock);
    (judge(), reads.counts())
}

/// `scenario` is valid after a short history and after a long one, and reads
/// as much from the host after either. Returns what it read.
pub fn assert_reads_do_not_grow_with_history(
    author: AgentPubKey,
    scenario: impl Fn(TestChain, &mut MockHdkT) -> Judging,
) -> (usize, usize, usize) {
    let (short_verdict, short) = judged_after(SHORT_HISTORY, &author, &scenario);
    let (long_verdict, long) = judged_after(LONG_HISTORY, &author, &scenario);
    assert_eq!(short_verdict, Ok(ValidateCallbackResult::Valid));
    assert_eq!(long_verdict, Ok(ValidateCallbackResult::Valid));
    assert_eq!(
        short, long,
        "reads after {SHORT_HISTORY} and {LONG_HISTORY} actions of history"
    );
    println!("reads after {SHORT_HISTORY} and {LONG_HISTORY} actions of history: {short:?}");
    short
}

/// [`serve_chains`] with the records every network here resolves too.
pub fn serve(
    mock: &mut MockHdkT,
    chains: Vec<TestChain>,
    extra: Vec<(ActionHash, Record)>,
) -> Reads {
    let records = extra
        .into_iter()
        .chain([(
            credit_limit_adjustment_hash(),
            credit_limit_adjustment_record(listed_oracle()),
        )])
        .collect();
    serve_chains(mock, chains, records)
}

/// Wrap a `GlobalDefinition` in a `Record` (the validator only reads the entry).
pub fn global_definition_record(gd: GlobalDefinition) -> Record {
    record_with_app_entry::<GlobalDefinition>(
        Entry::try_from(gd).expect("serialize GlobalDefinition into Entry"),
    )
}

pub fn rave_global_definition() -> ActionHash {
    action_hash_from_seed(12)
}

/// [`rave_global_definition`], in effect at every positive timestamp.
pub fn rave_global_definition_in_effect() -> (ActionHash, Record) {
    (
        rave_global_definition(),
        global_definition_record(test_global_definition_with_window(
            MigrationConfig::default(),
            0,
            i64::MAX,
        )),
    )
}

/// Wrap a `LaneDefinition` in a `Record` (the validator only reads the entry).
pub fn lane_definition_record(lane: LaneDefinition) -> Record {
    record_with_app_entry::<LaneDefinition>(
        Entry::try_from(lane).expect("serialize LaneDefinition into Entry"),
    )
}

/// Wrap a `UnitDefinition` in a `Record` (the validator only reads the entry).
pub fn unit_definition_record(unit_def: UnitDefinition) -> Record {
    record_with_app_entry::<UnitDefinition>(
        Entry::try_from(unit_def).expect("serialize UnitDefinition into Entry"),
    )
}

/// A `GlobalDefinition` whose lane resolves `service_units[index] = unit_def_hash`
/// (always-valid window, default migration config). For driving the RAVE
/// conservation check, whose `get_unit_definitions` walks the global service units.
pub fn global_definition_with_service_unit(
    index: &str,
    unit_def_hash: ActionHash,
) -> GlobalDefinition {
    let mut gd = test_global_definition_with_window(MigrationConfig::default(), 0, i64::MAX);
    gd.lane_def
        .service_units
        .0
        .insert(index.to_string(), unit_def_hash.into());
    gd
}

/// Serves `predecessor`, and at `global_definition` a global definition whose
/// one service unit, index `"0"`, has a default definition.
pub fn serving_one_service_unit(predecessor: &Record, global_definition: ActionHash) -> MockHdkT {
    let mut mock = MockHdkT::new();
    let mut records = one_service_unit(global_definition);
    records.push((predecessor.action_address().clone(), predecessor.clone()));
    expect_records_by_hash(&mut mock, records);
    mock
}

/// Serves each of `records`, and the one service unit of
/// [`one_service_unit_global_definition`] they are priced in.
pub fn serving_priced(records: &[&Record]) -> MockHdkT {
    let mut mock = MockHdkT::new();
    let mut served = one_service_unit(one_service_unit_global_definition());
    served.extend(
        records
            .iter()
            .map(|record| (record.action_address().clone(), (*record).clone())),
    );
    expect_records_by_hash(&mut mock, served);
    mock
}

/// At `global_definition` a global definition whose one service unit, index
/// `"0"`, has a default definition, and that definition.
pub fn one_service_unit(global_definition: ActionHash) -> Vec<(ActionHash, Record)> {
    let unit_hash = ActionHash::from_raw_32(vec![41; 32]);
    vec![
        (
            global_definition,
            global_definition_record(global_definition_with_service_unit("0", unit_hash.clone())),
        ),
        (unit_hash, unit_definition_record(UnitDefinition::default())),
    ]
}

/// Answers each of `records` by hash, and the credit limit adjustment the
/// fixtures' definitions name unless `records` holds another at its hash.
/// Anything else short circuits, so an unexpected fetch surfaces rather than
/// silently resolving.
pub fn expect_records_by_hash(mock: &mut MockHdkT, records: Vec<(ActionHash, Record)>) {
    expect_records_by_hash_missing(mock, records, host_short_circuit);
}

pub fn credit_limit_adjustment_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![201; 32])
}

/// A credit limit adjustment whose `oracle` role is qualified by `oracle`.
pub fn credit_limit_adjustment_record(oracle: RoleQualification) -> Record {
    smart_agreement_record_with_roles(ExecutorRules::Any, vec![ea_role("oracle", oracle)])
}

fn listed_oracle() -> RoleQualification {
    RoleQualification::Authorized(vec![agent_pub_key_from_seed_32(202).into()])
}

/// [`expect_records_by_hash`] with the error an unlisted hash fails with, for
/// tests that need the production variant ([`host_error`]) rather than the
/// mock-only [`host_short_circuit`].
pub fn expect_records_by_hash_missing(
    mock: &mut MockHdkT,
    records: Vec<(ActionHash, Record)>,
    missing: fn() -> WasmError,
) {
    let records: Vec<(ActionHash, Record)> = records
        .into_iter()
        .chain([(
            credit_limit_adjustment_hash(),
            credit_limit_adjustment_record(listed_oracle()),
        )])
        .collect();
    let actions = records.clone();
    mock.expect_must_get_valid_record().returning(move |input| {
        records
            .iter()
            .find(|(hash, _)| *hash == input.0)
            .map(|(_, record)| record.clone())
            .ok_or_else(missing)
    });
    mock.expect_must_get_action().returning(move |input| {
        actions
            .iter()
            .find(|(hash, _)| *hash == input.0)
            .map(|(_, record)| record.signed_action().clone())
            .ok_or_else(missing)
    });
}

pub fn expect_gd_and_unit_definition(
    mock: &mut MockHdkT,
    gd_hash: ActionHash,
    gd: GlobalDefinition,
    unit_def_hash: ActionHash,
    unit_def: UnitDefinition,
) {
    expect_records_by_hash(
        mock,
        vec![
            (gd_hash, global_definition_record(gd)),
            (unit_def_hash, unit_definition_record(unit_def)),
        ],
    );
}

/// Also resolves the fee collection agreement, which every global definition is
/// validated against.
pub fn expect_unit_definitions(mock: &mut MockHdkT, unit_defs: Vec<(ActionHash, UnitDefinition)>) {
    expect_unit_definitions_and_fee_agreement(
        mock,
        unit_defs,
        Some(smart_agreement_record(ExecutorRules::AuthorizedExecutor(
            fee_collector().into(),
        ))),
    )
}

pub fn fee_collector() -> AgentPubKey {
    agent_pub_key_from_seed_32(77)
}

/// The hash `test_global_definition_with_window` names as the fee collection
/// agreement, which every global definition is validated against.
pub fn fee_collection_agreement_hash() -> ActionHash {
    ActionHash::from_raw_32(vec![204; 32])
}

pub fn ea_role(ct_role_id: &str, qualification: RoleQualification) -> EARole {
    EARole {
        ct_role_id: ct_role_id.to_string(),
        display_name: ct_role_id.to_string(),
        description: ct_role_id.to_string(),
        qualification,
    }
}

/// A `CodeTemplate` whose two signatures are the same trivially valid schema.
pub fn dummy_code_template(permissions: PermissionSpace) -> CodeTemplate {
    let valid_schema = serde_json::json!({ "type": "string" });
    CodeTemplate {
        version: semver::Version::parse("0.0.0").unwrap(),
        title: "test".to_string(),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: Vec::new(),
        agreement_definition_input: AgreementDefInput(serde_json::json!({})),
        runtime_input_signature: valid_schema.clone(),
        output_signature: valid_schema,
        one_time_run: false,
        aggregate_execution: false,
        tags: Vec::new(),
        permissions,
    }
}

/// A RAVE carrying nothing but a `credit_limit`, the shape a credit-limit
/// adjustment leaves on an agent's chain.
pub fn credit_limit_rave(
    agreement: ActionHash,
    global_definition: ActionHash,
    credit_limit: UnitMap,
) -> RAVE {
    RAVE {
        code_template: action_hash_from_seed(60),
        smart_agreement: agreement,
        required_inputs: Box::new(RAVEInput::new(
            RAVEInputHandler::default(),
            RAVEInputHandler::default(),
        )),
        output: Box::new(RAVEOutput {
            unyt_allocation: None,
            credit_limit: Some(credit_limit),
            locked: None,
            carryover: None,
            computed_values: None,
        }),
        global_definition,
        lane_definitions: vec![],
        executed_timestamp: Timestamp::from_micros(1),
    }
}

pub fn credit_limit_rave_entry(
    agreement: ActionHash,
    global_definition: ActionHash,
    credit_limit: UnitMap,
) -> Entry {
    credit_limit_rave_entry_over(agreement, global_definition, credit_limit, vec![])
}

/// [`credit_limit_rave_entry`] over the lanes the run covered, which a spend's
/// own lane set is compared against.
pub fn credit_limit_rave_entry_over(
    agreement: ActionHash,
    global_definition: ActionHash,
    credit_limit: UnitMap,
    lane_definitions: Vec<ActionHash>,
) -> Entry {
    let mut rave = credit_limit_rave(agreement, global_definition, credit_limit);
    rave.lane_definitions = lane_definitions;
    Entry::try_from(rave).expect("serialize RAVE into Entry")
}

/// Wrap a `CodeTemplate` in a `Record` (the validator only reads the entry).
pub fn code_template_record(ct: CodeTemplate) -> Record {
    record_with_app_entry::<CodeTemplate>(
        Entry::try_from(ct).expect("serialize CodeTemplate into Entry"),
    )
}

pub fn dummy_smart_agreement(code_template_id: ActionHash) -> SmartAgreement {
    SmartAgreement {
        title: "test".to_string(),
        version: semver::Version::new(0, 0, 0),
        code_template_id,
        input_rules: InputRules(Vec::new()),
        roles: Vec::new(),
        executor_rules: ExecutorRules::Any,
        tags: Vec::new(),
        permissions: PermissionSpace::default(),
    }
}

pub fn smart_agreement_record(executor_rules: ExecutorRules) -> Record {
    smart_agreement_record_with_roles(executor_rules, Vec::new())
}

pub fn smart_agreement_record_with_roles(
    executor_rules: ExecutorRules,
    roles: Vec<EARole>,
) -> Record {
    let mut agreement = dummy_smart_agreement(smart_agreement_code_template_hash());
    agreement.roles = roles;
    agreement.executor_rules = executor_rules;
    smart_agreement_record_from(agreement)
}

pub fn smart_agreement_record_from(agreement: SmartAgreement) -> Record {
    record_with_app_entry::<SmartAgreement>(
        Entry::try_from(agreement).expect("serialize SmartAgreement into Entry"),
    )
}

/// `None` leaves the fee collection agreement unresolvable, which short circuits.
pub fn expect_unit_definitions_and_fee_agreement(
    mock: &mut MockHdkT,
    unit_defs: Vec<(ActionHash, UnitDefinition)>,
    fee_agreement: Option<Record>,
) {
    expect_unit_definitions_and_fee_agreement_under(
        mock,
        unit_defs,
        fee_agreement,
        Some(code_template_record(dummy_code_template(
            PermissionSpace::default(),
        ))),
    )
}

/// [`expect_unit_definitions_and_fee_agreement`] with the fee collection
/// agreement's code template. `None` leaves it unresolvable, which short
/// circuits.
pub fn expect_unit_definitions_and_fee_agreement_under(
    mock: &mut MockHdkT,
    unit_defs: Vec<(ActionHash, UnitDefinition)>,
    fee_agreement: Option<Record>,
    code_template: Option<Record>,
) {
    let records: Vec<(ActionHash, Record)> = unit_defs
        .into_iter()
        .map(|(hash, def)| (hash, unit_definition_record(def)))
        .chain(fee_agreement.map(|record| (fee_collection_agreement_hash(), record)))
        .chain(code_template.map(|record| (smart_agreement_code_template_hash(), record)))
        .collect();
    expect_records_by_hash(mock, records);
}

/// The code template every agreement these fixtures build names, unless the
/// caller names one.
pub fn smart_agreement_code_template_hash() -> ActionHash {
    action_hash_from_seed(210)
}

/// A code template declaring each role's parked link kind.
pub fn code_template_declaring(roles: &[(&str, PossibleParkedLinks)]) -> Record {
    let items: Vec<serde_json::Value> = roles
        .iter()
        .map(|(id, kind)| {
            serde_json::json!({ "const": ExpectedRole {
                id: id.to_string(),
                parked_link_type: kind.clone(),
            } })
        })
        .collect();
    let mut template = dummy_code_template(PermissionSpace::default());
    template.agreement_definition_input = AgreementDefInput(serde_json::json!({
        "properties": { "expected_roles": { "items": items } }
    }));
    code_template_record(template)
}

pub fn expect_fee_collection_agreement(mock: &mut MockHdkT) {
    expect_unit_definitions(mock, Vec::new())
}

/// Build a deterministic `AgentPubKey` whose location bytes are computed, so it
/// round-trips through `AgentPubKeyB64`'s checksum on deserialize.
pub fn agent_pub_key_from_seed_32(byte: u8) -> AgentPubKey {
    AgentPubKey::from_raw_32(vec![byte; 32])
}

/// The agent [`test_global_definition_with_window`] names as special.
pub fn global_special_agent() -> AgentPubKey {
    agent_pub_key_from_seed_32(200)
}

/// Like [`expect_gd_and_unit_definition`] but only the `GlobalDefinition`
/// resolves — the differing unit's definition fetch short-circuits. Drives the
/// `regression_*_propagates_host_short_circuit` case for the conservation
/// check's `invalid_or_host_error` wrap.
pub fn expect_gd_then_unit_definition_short_circuits(
    mock: &mut MockHdkT,
    gd_hash: ActionHash,
    gd: GlobalDefinition,
) {
    expect_records_by_hash(mock, vec![(gd_hash, global_definition_record(gd))]);
}

/// Configure `must_get_valid_record` to return a `GlobalDefinition` record
/// carrying `migration` (always-valid window) — but ONLY for the request
/// matching `gd_hash`. Scoping by hash keeps this expectation disjoint from
/// the chain-record mocks (`expect_chain_with_single_app_entry*`), so a test
/// can install both regardless of mockall's matching order.
pub fn expect_must_get_valid_record_returns_global_definition(
    mock: &mut MockHdkT,
    gd_hash: ActionHash,
    migration: MigrationConfig,
) {
    expect_must_get_valid_record_returns_global_definition_with_window(
        mock,
        gd_hash,
        migration,
        0,
        i64::MAX,
    );
}

/// Same as [`expect_must_get_valid_record_returns_global_definition`] but with
/// an explicit GD validity window — for `is_valid_timestamp` branches (a GD
/// that is expired or not yet effective relative to the action timestamp).
pub fn expect_must_get_valid_record_returns_global_definition_with_window(
    mock: &mut MockHdkT,
    gd_hash: ActionHash,
    migration: MigrationConfig,
    effective_start_us: i64,
    expiration_us: i64,
) {
    let record = global_definition_record(test_global_definition_with_window(
        migration,
        effective_start_us,
        expiration_us,
    ));
    mock.expect_must_get_valid_record()
        .withf(move |input| input.0 == gd_hash)
        .returning(move |_| Ok(record.clone()));
}

/// Convenience: configure `verify_signature` to fail with
/// `HostShortCircuit`. Used by migration tests where
/// `verify_notary_threshold` calls `verify_signature` on every carried
/// notary signature.
pub fn expect_verify_signature_short_circuits(mock: &mut MockHdkT) {
    mock.expect_verify_signature()
        .returning(|_| Err(host_short_circuit()));
}

/// Convenience: configure `verify_signature` to return `Ok(result)` for any
/// input. Use `result = false` to drive the "no notary signed" Invalid
/// branch in migration-open.
pub fn expect_verify_signature(mock: &mut MockHdkT, result: bool) {
    mock.expect_verify_signature()
        .returning(move |_| Ok(result));
}

/// Configure `verify_signature` to accept a signature only over `signed`'s
/// bytes, encoded the way the validator's own call encodes its data.
pub fn expect_verify_signature_over<D: serde::Serialize + std::fmt::Debug>(
    mock: &mut MockHdkT,
    signed: D,
) {
    let bytes = VerifySignature::new(agent_pub_key_from_seed(0), Signature([0u8; 64]), signed)
        .expect("encode the signed data")
        .data;
    mock.expect_verify_signature()
        .returning(move |input| Ok(input.data == bytes));
}

/// Configure `zome_info()` to return a `ZomeInfo` declaring `link_count`
/// link types in zome index 0 and `entry_count` entry defs in zome
/// index 0. Call this whenever a validator under test invokes
/// `LinkTypes::from_type(...)` (the link-type discriminator generated by
/// `hdk_link_types`), since that helper queries `zome_info().zome_types`.
///
/// `entry_count` and `link_count` should be at least the number of
/// variants in the integrity zome's `EntryTypes` / `LinkTypes` enum, so
/// the integer indices map cleanly. Excess slots are harmless.
pub fn set_zome_info_with_link_types(mock: &mut MockHdkT, entry_count: u8, link_count: u8) {
    use hdi::prelude::ScopedZomeTypes;
    let entries = vec![(
        ZomeIndex(0),
        (0..entry_count).map(EntryDefIndex).collect::<Vec<_>>(),
    )];
    let links = vec![(
        ZomeIndex(0),
        (0..link_count).map(LinkType).collect::<Vec<_>>(),
    )];
    let zome_types = ScopedZomeTypesSet {
        entries: ScopedZomeTypes(entries),
        links: ScopedZomeTypes(links),
    };
    mock.expect_zome_info().returning(move |_| {
        Ok(ZomeInfo {
            name: "test".to_string().into(),
            id: 0u8.into(),
            properties: SerializedBytes::default(),
            entry_defs: EntryDefs(Default::default()),
            extern_fns: Default::default(),
            zome_types: zome_types.clone(),
        })
    });
}

/// Configure `zome_info` to fail with `HostShortCircuit`. Resolving a link type
/// from its integer index reads the zome's types, so a validator that parses a
/// link it fetched has a second deferrable call after `must_get_valid_record`.
pub fn expect_zome_info_short_circuits(mock: &mut MockHdkT) {
    mock.expect_zome_info()
        .returning(|_| Err(host_short_circuit()));
}

// -----------------------------------------------------------------------------
// Activity reads, recorded
// -----------------------------------------------------------------------------

thread_local! {
    static ACTIVITY_READS: RefCell<Vec<MustGetAgentActivityInput>> =
        const { RefCell::new(Vec::new()) };
}

/// Answers each activity read with `answer`, and records it on this thread.
pub fn record_activity_reads(
    mock: &mut MockHdkT,
    answer: impl Fn(&MustGetAgentActivityInput) -> ExternResult<Vec<AgentActivity>> + Send + 'static,
) {
    mock.expect_must_get_agent_activity()
        .returning(move |input| {
            ACTIVITY_READS.with(|reads| reads.borrow_mut().push(input.clone()));
            answer(&input)
        });
}

/// The activity reads recorded on this thread since the last call, in order.
pub fn take_activity_reads() -> Vec<MustGetAgentActivityInput> {
    ACTIVITY_READS.with(|reads| reads.take())
}

/// The read a validator makes of a source it consumes.
pub fn source_read(author: AgentPubKey, source: ActionHash) -> MustGetAgentActivityInput {
    MustGetAgentActivityInput {
        author,
        chain_filter: ChainFilter::until_hash(source.clone(), source),
    }
}

/// Records every activity read, answers `source_author`'s with `source`, and
/// stops every other one, which is the consumer's own walk.
pub fn record_reads_stopping_the_walk(
    mock: &mut MockHdkT,
    source_author: AgentPubKey,
    source: impl Fn() -> ExternResult<Vec<AgentActivity>> + Send + 'static,
) {
    record_activity_reads(mock, move |input| {
        if input.author == source_author {
            source()
        } else {
            Err(host_short_circuit())
        }
    });
}

/// A validator that consumes `source`, authored by `source_author`, reads it
/// there before `consumer`'s own walk, and defers while that read cannot
/// complete. `serve` answers every fetch `validate` makes but activity reads.
pub fn assert_reads_its_source_first(
    serve: impl Fn() -> MockHdkT,
    validate: impl Fn() -> ExternResult<ValidateCallbackResult>,
    source_author: AgentPubKey,
    source: ActionHash,
    consumer: AgentPubKey,
) {
    let mut mock = serve();
    record_reads_stopping_the_walk(&mut mock, source_author.clone(), || Ok(Vec::new()));
    set_hdk(mock);
    assert_host_short_circuit(validate());
    match take_activity_reads().as_slice() {
        [read, walk] => {
            assert_eq!(*read, source_read(source_author.clone(), source.clone()));
            assert_eq!(walk.author, consumer, "the second read is the walk");
        }
        reads => panic!("expected the source's read then the walk, got {reads:?}"),
    }

    for missing in [host_short_circuit as fn() -> WasmError, host_error] {
        let mut mock = serve();
        record_reads_stopping_the_walk(&mut mock, source_author.clone(), move || Err(missing()));
        set_hdk(mock);
        assert_defers_as(validate(), missing().error);
        assert_eq!(
            take_activity_reads(),
            vec![source_read(source_author.clone(), source.clone())]
        );
    }
}

/// `validate`, served by `mock` and `author`'s chain at genesis, reaches a
/// verdict reading no chain but `author`'s own.
pub fn assert_reads_only_its_own_chain(
    mut mock: MockHdkT,
    validate: impl FnOnce() -> ExternResult<ValidateCallbackResult>,
    author: &AgentPubKey,
) {
    let walked = author.clone();
    record_activity_reads(&mut mock, move |input| {
        if input.author == walked {
            Ok(vec![genesis_at(input)])
        } else {
            Err(host_short_circuit())
        }
    });
    set_hdk(mock);
    let verdict = validate();
    assert!(verdict.is_ok(), "expected a verdict, got {verdict:?}");
    let authors: Vec<AgentPubKey> = take_activity_reads()
        .into_iter()
        .map(|read| read.author)
        .collect();
    assert_eq!(authors, vec![author.clone()]);
}

/// The refusal of an entry crediting its author back for a debit its walk lacks.
pub const UNWALKED_DEBIT: &str = "is not on the chain this action extends";

/// `validate`, served by `serve`, credits `author` back for `debit` only when
/// `author`'s walk holds it: refused naming `debit` with the action it judges
/// on a chain below which `debit` is not, and valid with that action directly
/// on top of `debit`. Any other agent's activity reads as nothing.
pub fn assert_credits_back_only_a_walked_debit(
    serve: impl Fn() -> MockHdkT,
    validate: impl Fn(TypedAction<EntryCreationData>) -> ExternResult<ValidateCallbackResult>,
    author: AgentPubKey,
    debit: &Record,
) {
    let refusal = format!("{:?} {UNWALKED_DEBIT}", debit.action_address());
    let debit_seq = debit.action().action_seq();
    let below_debit = debit
        .action()
        .prev_action()
        .cloned()
        .expect("a debit follows an action");
    let off_walk = entry_creation_create(author.clone(), timestamp_millis(100));
    let mut on_walk = off_walk.clone();
    on_walk.header.action_seq = debit_seq + 1;
    on_walk.header.prev_action = Some(debit.action_address().clone());
    for action in [off_walk, on_walk] {
        let on_walk = action.header.action_seq > 1;
        let walker = author.clone();
        let debit = debit.clone();
        let below_debit = below_debit.clone();
        let mut mock = serve();
        record_activity_reads(&mut mock, move |input| {
            if input.author != walker {
                return Ok(Vec::new());
            }
            if input.chain_filter.chain_top == *debit.action_address() {
                let mut walk = vec![AgentActivity {
                    action: debit.signed_action().clone(),
                    cached_entry: None,
                }];
                walk.extend(filler_chain(
                    &MustGetAgentActivityInput {
                        author: walker.clone(),
                        chain_filter: ChainFilter::new(below_debit.clone()),
                    },
                    &below_debit,
                    debit_seq - 1,
                ));
                return Ok(walk);
            }
            if filler_seq(&input.chain_filter.chain_top).is_some() {
                return Ok(filler_chain(input, &below_debit, debit_seq - 1));
            }
            Ok(vec![genesis_at(input)])
        });
        set_hdk(mock);
        let verdict = validate(action);
        take_activity_reads();
        if on_walk {
            assert_eq!(verdict, Ok(ValidateCallbackResult::Valid));
        } else {
            assert!(
                matches!(&verdict, Ok(ValidateCallbackResult::Invalid(message)) if message.contains(&refusal)),
                "the debit off the walk, got {verdict:?}"
            );
        }
    }
}

/// `validate`, served by `mock`, is refused for `refusal` without reading any
/// agent's activity.
pub fn assert_refused_without_a_read(
    mut mock: MockHdkT,
    validate: impl FnOnce() -> ExternResult<ValidateCallbackResult>,
    refusal: &str,
) {
    record_activity_reads(&mut mock, |_| Ok(Vec::new()));
    set_hdk(mock);
    assert_invalid_contains(validate(), refusal);
    assert_eq!(take_activity_reads(), Vec::new());
}

// -----------------------------------------------------------------------------
// Assertions
// -----------------------------------------------------------------------------

/// Assert the result is `Err(WasmError)` carrying exactly `expected`'s variant.
/// Anything else (a different error, or `Ok(_)` of any kind) means validation
/// reached a verdict on a fetch it could not complete, and panics.
pub fn assert_defers_as<T: std::fmt::Debug>(result: ExternResult<T>, expected: WasmErrorInner) {
    match result {
        Err(e) => assert_eq!(
            std::mem::discriminant(&e.error),
            std::mem::discriminant(&expected),
            "expected Err({:?}), got Err({:?})",
            expected,
            e
        ),
        Ok(other) => panic!(
            "expected Err({:?}), which must NOT collapse to Ok(Invalid) or any \
             other Ok, got Ok({:?})",
            expected, other
        ),
    }
}

/// Assert the result carries `WasmErrorInner::HostShortCircuit`.
pub fn assert_host_short_circuit<T: std::fmt::Debug>(result: ExternResult<T>) {
    assert_defers_as(result, WasmErrorInner::HostShortCircuit(Vec::new()));
}

/// Assert the result carries `WasmErrorInner::Host`. See [`host_error`].
pub fn assert_host_error<T: std::fmt::Debug>(result: ExternResult<T>) {
    assert_defers_as(result, WasmErrorInner::Host(String::new()));
}

/// Assert the given `ExternResult<ValidateCallbackResult>` is
/// `Ok(ValidateCallbackResult::Invalid(msg))` and `msg` contains the given
/// substring. The substring must be specific enough to fail if a different
/// `Invalid` branch is hit by accident.
pub fn assert_invalid_contains(result: ExternResult<ValidateCallbackResult>, substring: &str) {
    match result {
        Ok(ValidateCallbackResult::Invalid(msg)) => assert!(
            msg.contains(substring),
            "expected Invalid containing {:?}, got Invalid({:?})",
            substring,
            msg
        ),
        Ok(other) => panic!("expected Invalid({:?}), got Ok({:?})", substring, other),
        Err(e) => panic!("expected Invalid({:?}), got Err({:?})", substring, e),
    }
}

/// Assert the given `ExternResult<ValidateCallbackResult>` is
/// `Ok(ValidateCallbackResult::Valid)`. Anything else (Invalid,
/// UnresolvedDependencies, or any Err) panics with a useful message.
pub fn assert_valid(result: ExternResult<ValidateCallbackResult>) {
    match result {
        Ok(ValidateCallbackResult::Valid) => {}
        Ok(other) => panic!("expected Valid, got Ok({:?})", other),
        Err(e) => panic!("expected Valid, got Err({:?})", e),
    }
}

/// Assert the given `ExternResult<ValidateCallbackResult>` is `Err(_)` whose
/// debug rendering contains the given substring — for validator branches that
/// surface as guest errors rather than `Invalid` (e.g. the update-not-allowed
/// guard).
pub fn assert_errs_containing<T: std::fmt::Debug>(result: ExternResult<T>, substring: &str) {
    match result {
        Err(e) => assert!(
            format!("{e:?}").contains(substring),
            "expected Err containing {:?}, got Err({:?})",
            substring,
            e
        ),
        Ok(other) => panic!("expected Err({:?}), got Ok({:?})", substring, other),
    }
}

// -----------------------------------------------------------------------------
// Link type indices
// -----------------------------------------------------------------------------

/// `LinkTypes::from_type` resolves links by their positional ordinal, which is what a
/// link carries on the wire — so tests that build a raw `CreateLinkData` must supply the
/// ordinal, not the variant. Read off `LinkTypes::iter()`, which yields the variants in
/// declaration order, so inserting a variant can never silently point a test at a
/// different link type.
pub fn link_type_index(lt: LinkTypes) -> u8 {
    LinkTypes::iter()
        .position(|v| v == lt)
        .expect("LinkTypes::iter() yields every variant") as u8
}

/// Number of variants in `rave_engine::types::LinkTypes`, for the scoped
/// zome-types range a mocked `zome_info` must cover.
pub const LINK_TYPE_COUNT: u8 = LinkTypes::len();

// -----------------------------------------------------------------------------
// Records with a chosen author, for the link base-binding rules
// -----------------------------------------------------------------------------
//
// The rules bind a link's base to a hash its target entry names, and its author
// to the target's author, so a test needs to set both. The `*_record` builders
// above fix the author at `agent_pub_key_from_seed(200)`.

/// The global definition the transaction fixtures name, for
/// [`serving_one_service_unit`] to serve.
pub fn one_service_unit_global_definition() -> ActionHash {
    ActionHash::from_raw_32(vec![40; 32])
}

/// `proposer`'s proposal paying `counterparty` 100 under
/// [`one_service_unit_global_definition`].
pub fn proposal_record_by(proposer: AgentPubKey, counterparty: AgentPubKey) -> Record {
    proposal_record_at(proposer, counterparty, None, 2, timestamp_millis(10))
}

/// [`proposal_record_by`] countering `previous`, a step further along
/// `proposer`'s chain.
pub fn counter_proposal_record_by(
    proposer: AgentPubKey,
    counterparty: AgentPubKey,
    previous: &Record,
) -> Record {
    proposal_record_at(
        proposer,
        counterparty,
        Some(previous.action_address().clone()),
        3,
        timestamp_millis(20),
    )
}

fn proposal_record_at(
    proposer: AgentPubKey,
    counterparty: AgentPubKey,
    previous_proposal_hash: Option<ActionHash>,
    action_seq: u32,
    timestamp: Timestamp,
) -> Record {
    record_with_app_entry_at::<Proposal>(
        proposer,
        timestamp,
        action_seq,
        Entry::try_from(Proposal {
            proposed_amount: UnitMap::from(vec![(0, "-100")]),
            counterparty,
            payload: Payload::None,
            timestamp,
            previous_proposal_hash,
            ledger: Ledger::empty(),
            fee: UnitMap::new(),
            global_definition: one_service_unit_global_definition(),
            lane_definitions: Vec::new(),
        })
        .expect("serialize the proposal"),
    )
}

/// The ledger an answer leaves when it reverts [`proposal_record_by`]'s 100 on a
/// chain whose newest snapshot, the proposal's own, holds nothing.
pub fn proposal_reverted() -> Ledger {
    Ledger::new(vec![], vec![], vec![], vec![(0, "100")])
}

/// `committer`'s commitment paying `counterparty` 100, answering `proposal`
/// when one is named, under [`one_service_unit_global_definition`].
pub fn commitment_record_by(
    committer: AgentPubKey,
    counterparty: AgentPubKey,
    proposal: Option<ActionHash>,
) -> Record {
    record_with_app_entry_at::<Commitment>(
        committer,
        timestamp_millis(30),
        4,
        Entry::try_from(Commitment {
            proposal,
            committed_amount: UnitMap::from(vec![(0, "-100")]),
            counterparty,
            payload: Payload::None,
            ledger: Ledger::empty(),
            fee: UnitMap::new(),
            timestamp: timestamp_millis(30),
            global_definition: one_service_unit_global_definition(),
            lane_definitions: Vec::new(),
        })
        .expect("serialize the commitment"),
    )
}

/// A `CodeTemplate` record authored by `author`.
pub fn code_template_record_by(author: AgentPubKey) -> Record {
    record_with_app_entry_at::<CodeTemplate>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(dummy_code_template(PermissionSpace::default()))
            .expect("serialize CodeTemplate into Entry"),
    )
}

/// A `SmartAgreement` record authored by `author` and naming `code_template`.
pub fn smart_agreement_record_by(author: AgentPubKey, code_template: ActionHash) -> Record {
    record_with_app_entry_at::<SmartAgreement>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(dummy_smart_agreement(code_template))
            .expect("serialize SmartAgreement into Entry"),
    )
}

/// A `RAVE` record authored by `author` and naming `agreement`.
pub fn rave_record_by(author: AgentPubKey, agreement: ActionHash) -> Record {
    record_with_app_entry_at::<RAVE>(
        author,
        Timestamp::from_micros(1),
        1,
        credit_limit_rave_entry(agreement, action_hash_from_seed(61), UnitMap::new()),
    )
}

/// A `DataBlob` record authored by `author`. `doc_def` is `None` for the blob
/// shape the coordinator writes no `DocDefToDataBlob` link for at all.
pub fn data_blob_record_by(author: AgentPubKey, doc_def: Option<ActionHash>) -> Record {
    record_with_app_entry_at::<DataBlob>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(DataBlob::new(Vec::new(), doc_def, Vec::new()))
            .expect("serialize DataBlob into Entry"),
    )
}

/// A `RAVE` authored by `author` whose output pays `receivers`, the set
/// `SendReceiverDepositNotification` is written at.
pub fn rave_record_paying(author: AgentPubKey, receivers: Vec<AgentPubKey>) -> Record {
    let rave = RAVE {
        code_template: action_hash_from_seed(60),
        smart_agreement: action_hash_from_seed(61),
        required_inputs: Box::new(RAVEInput::new(
            RAVEInputHandler::default(),
            RAVEInputHandler::default(),
        )),
        output: Box::new(RAVEOutput {
            unyt_allocation: Some(
                receivers
                    .into_iter()
                    .map(|receiver| Allocation {
                        receiver: receiver.into(),
                        amounts: UnitMap::from(vec![(0u32, "10")]),
                        sources: vec![],
                    })
                    .collect(),
            ),
            credit_limit: None,
            locked: None,
            carryover: None,
            computed_values: None,
        }),
        global_definition: action_hash_from_seed(62),
        lane_definitions: vec![],
        executed_timestamp: Timestamp::from_micros(1),
    };
    record_with_app_entry_at::<RAVE>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(rave).expect("serialize RAVE into Entry"),
    )
}

/// A record whose action is the `CreateLink` a parked link is: based on the
/// agreement, targeting the executor. The two `Send*` parked notifications both
/// point at one of these rather than at an entry, and each accepts only the
/// parked variants its producer writes, so the tag has to decode as one.
pub fn parked_link_record_by(
    author: AgentPubKey,
    agreement: AnyLinkableHash,
    executor: AgentPubKey,
    link_type: LinkTypes,
) -> Record {
    let tag = match link_type {
        LinkTypes::ParkedData => parked_data_tag("spender", None, serde_json::Value::Null),
        _ => parked_spend_tag(
            UnitMap::new(),
            UnitMap::new(),
            Ledger::empty(),
            action_hash_from_seed(40),
        ),
    };
    let create_link: Action = TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(1),
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: agreement,
            target_address: executor.into(),
            zome_index: 0.into(),
            link_type: LinkType(link_type_index(link_type)),
            tag: LinkTag(tag),
        },
    }
    .into();
    Record::new(
        SignedActionHashed::new_unchecked(create_link, Signature([0u8; 64])),
        RecordEntry::NA,
    )
}

/// A `SmartAgreement` authored by `author` carrying `roles`.
pub fn smart_agreement_record_with_roles_by(author: AgentPubKey, roles: Vec<EARole>) -> Record {
    let mut agreement = dummy_smart_agreement(smart_agreement_code_template_hash());
    agreement.roles = roles;
    record_with_app_entry_at::<SmartAgreement>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(agreement).expect("serialize SmartAgreement into Entry"),
    )
}

/// The role name `handle_create_parked_link` matches when it notifies.
pub fn authorized_role(ct_role_id: &str, agents: Vec<AgentPubKey>) -> EARole {
    ea_role(
        ct_role_id,
        RoleQualification::Authorized(agents.into_iter().map(Into::into).collect()),
    )
}

/// A `SmartAgreement` authored by `author` whose spender role authorises
/// `spenders`, the set `SendSpenderParkedInvoiceNotification` is written at.
pub fn smart_agreement_record_with_spenders(
    author: AgentPubKey,
    spenders: Vec<AgentPubKey>,
) -> Record {
    smart_agreement_record_with_roles_by(author, vec![authorized_role("spender", spenders)])
}

/// A `DocDef` record authored by `author`. `PathToDocDef` is the one tag link
/// whose target entry carries no permission space, so its links stay on the
/// target-author rule.
pub fn doc_def_record_by(author: AgentPubKey) -> Record {
    record_with_app_entry_at::<DocDef>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(DocDef {
            content_schema: Vec::new(),
            ui_schema: Vec::new(),
            tags: Vec::new(),
        })
        .expect("serialize DocDef into Entry"),
    )
}

// -----------------------------------------------------------------------------
// The entry types the shared anchors are for
// -----------------------------------------------------------------------------
//
// A rule at these anchors reads no field of the entry, only the slot its author
// declared and whether the bytes decode as that type.

pub fn lane_basic_properties_entry() -> Entry {
    Entry::try_from(LaneBasicProperties {
        name: "lane".to_string(),
        abbreviation: "ln".to_string(),
        description: String::new(),
        url: String::new(),
        theme: String::new(),
        lane_editors: Vec::new(),
    })
    .expect("serialize LaneBasicProperties into Entry")
}

pub fn lane_basic_properties_record_by(author: AgentPubKey) -> Record {
    record_with_app_entry_at::<LaneBasicProperties>(
        author,
        Timestamp::from_micros(1),
        1,
        lane_basic_properties_entry(),
    )
}

/// The `lanes` anchor's own type, committed as an update of one rather than as
/// a creation. A lane's editors may author these as well as the progenitor.
pub fn lane_basic_properties_update_record_by(author: AgentPubKey) -> Record {
    let update: Action = TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(1),
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: UpdateData {
            original_action_address: action_hash_from_seed(41),
            original_entry_address: entry_hash_from_seed(42),
            entry_type: EntryType::App(AppEntryDef {
                entry_index: LaneBasicProperties::ENTRY_DEF_INDEX,
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: entry_hash_from_seed(7),
        },
    }
    .into();
    Record::new(
        SignedActionHashed::new_unchecked(update, Signature([0u8; 64])),
        RecordEntry::Present(lane_basic_properties_entry()),
    )
}

pub fn conversion_table_record_by(author: AgentPubKey) -> Record {
    record_with_app_entry_at::<ConversionTable>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(ConversionTable {
            reference_unit: ReferenceUnit {
                symbol: "USD".to_string(),
                name: "US Dollar".to_string(),
            },
            data: HashMap::new(),
            forex_rates: Vec::new(),
            additional_data: None,
            global_definition: action_hash_from_seed(62),
        })
        .expect("serialize ConversionTable into Entry"),
    )
}

pub fn global_definition_record_by(author: AgentPubKey) -> Record {
    record_with_app_entry_at::<GlobalDefinition>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(test_global_definition_with_window(
            MigrationConfig::default(),
            0,
            i64::MAX,
        ))
        .expect("serialize GlobalDefinition into Entry"),
    )
}

pub fn global_units_record_by(author: AgentPubKey) -> Record {
    record_with_app_entry_at::<GlobalUnits>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(GlobalUnits(Vec::new())).expect("serialize GlobalUnits into Entry"),
    )
}

pub fn lane_definition_record_by(author: AgentPubKey) -> Record {
    record_with_app_entry_at::<LaneDefinition>(
        author,
        Timestamp::from_micros(1),
        1,
        Entry::try_from(test_lane_definition_with_window(0, i64::MAX))
            .expect("serialize LaneDefinition into Entry"),
    )
}

// ---------------------------------------------------------------------------
// Logging as the wasm guest does.
// ---------------------------------------------------------------------------

thread_local! {
    static LONGEST_LOG_LINE: Cell<usize> = const { Cell::new(0) };
}

/// Takes the lines the guest's subscriber hands the host, keeping the longest.
pub fn expect_log_lines(mock: &mut MockHdkT) {
    mock.expect_trace().returning(|line| {
        LONGEST_LOG_LINE.with(|longest| longest.set(longest.get().max(line.msg.len())));
        Ok(())
    });
}

/// The longest line handed to the host on this thread since the last call.
pub fn take_longest_log_line() -> usize {
    LONGEST_LOG_LINE.with(|longest| longest.replace(0))
}

/// Installs the guest's own subscriber on this thread until the guard drops,
/// with every log line `path` reaches turned on for it.
///
/// A line caches whether it is wanted when it is first reached, asking the
/// thread that reaches it, and another test's thread wants nothing. So `path`
/// runs once under the subscriber, which reaches every line on it, and the
/// cache is then rebuilt from this thread.
pub fn log_as_the_guest(path: impl FnOnce()) -> tracing::subscriber::DefaultGuard {
    let guest = tracing::subscriber::set_default(hdi::trace::WasmSubscriber::default());
    path();
    tracing::callsite::rebuild_interest_cache();
    guest
}

// ---------------------------------------------------------------------------
// Values their author sizes, far past what a verdict or a line may carry.
// ---------------------------------------------------------------------------

/// A unit map of 20,000 units, whose written form runs to hundreds of
/// kilobytes.
pub fn bulky_unit_map() -> UnitMap {
    UnitMap::from((0..20_000u32).map(|index| (index, "1")).collect::<Vec<_>>())
}

/// 20,000 carried-forward values of one unit, whose written form runs to
/// hundreds of kilobytes.
pub fn bulky_carry_forward() -> CarryForwardUnits {
    CarryForwardUnits::from(vec![(0u32, vec!["1"; 20_000])])
}

/// `result` is `Invalid` for a reason naming `substring`, and the reason
/// carries no value whole.
pub fn assert_invalid_bounded(result: ExternResult<ValidateCallbackResult>, substring: &str) {
    match result {
        Ok(ValidateCallbackResult::Invalid(reason)) => {
            let opening: String = reason.chars().take(300).collect();
            assert!(
                reason.contains(substring),
                "expected {substring:?} in {opening}"
            );
            assert_bounded(&reason);
        }
        Ok(valid) => panic!("expected Ok(Invalid(..)) containing {substring:?}, got {valid:?}"),
        Err(error) => {
            let opening: String = error.to_string().chars().take(300).collect();
            panic!("expected Ok(Invalid(..)) containing {substring:?}, got {opening}")
        }
    }
}

/// `message` carries no author-sized value whole.
pub fn assert_bounded(message: &str) {
    assert!(
        message.len() < 4 * rave_engine::bounded::MAX_DETAIL_BYTES,
        "the message copied a value whole: {} bytes",
        message.len()
    );
}
