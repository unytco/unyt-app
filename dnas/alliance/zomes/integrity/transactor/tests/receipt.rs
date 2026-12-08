//! Validation tests for `validate_receipt`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/receipt/mod.rs`.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::bounded::MAX_DETAIL_BYTES;
use rave_engine::types::entries::{Accept, PaymentSource, Receipt};
use rave_engine::types::{
    Allocation, Ledger, LinkTypes, MigrationConfig, RAVEInput, RAVEInputHandler,
    RAVEInputStdPayload, RAVEInputStdPayloadInner, RAVEOutput, UnitDefinition, UnitMap, RAVE,
};
use transactor_integrity::entries::receipt::validate_receipt;

fn dummy_receipt(source: PaymentSource) -> Receipt {
    Receipt {
        source,
        receipt_amount: UnitMap::new(),
        counterparty: vec![agent_pub_key_from_seed(34)],
        payload: rave_engine::types::common::Payload::default(),
        ledger: Ledger::empty(),
        timestamp: Timestamp::from_micros(1),
    }
}

/// A RAVE allocating `amounts` to `receiver` out of one parked spend per
/// spender, paired with those sources' own link records. Between them they are
/// every record the `ExecutionInstance` branch may fetch.
fn rave_and_sources(
    receiver: &AgentPubKey,
    spenders: Vec<AgentPubKey>,
    amounts: UnitMap,
) -> (Record, Vec<Record>) {
    rave_and_sources_holding(
        receiver,
        spenders,
        amounts,
        RAVEInput::new(RAVEInputHandler::default(), RAVEInputHandler::default()),
    )
}

/// [`rave_and_sources`] with the inputs the RAVE records.
fn rave_and_sources_holding(
    receiver: &AgentPubKey,
    spenders: Vec<AgentPubKey>,
    amounts: UnitMap,
    required_inputs: RAVEInput,
) -> (Record, Vec<Record>) {
    let sources: Vec<Record> = spenders
        .into_iter()
        .enumerate()
        .map(|(index, spender)| {
            parked_link_record(parked_link_create(
                spender,
                timestamp_millis(index as i64 + 1),
                LinkTypes::ParkedSpendBalance,
                action_hash_from_seed(60),
                agent_pub_key_from_seed_32(61),
                parked_spend_tag(
                    amounts.clone(),
                    UnitMap::new(),
                    Ledger::empty(),
                    action_hash_from_seed(62),
                ),
            ))
        })
        .collect();
    let ran_at = timestamp_millis(1);
    let rave = RAVE {
        code_template: action_hash_from_seed(63),
        smart_agreement: action_hash_from_seed(60),
        required_inputs: Box::new(required_inputs),
        output: Box::new(RAVEOutput {
            unyt_allocation: Some(vec![Allocation {
                receiver: receiver.clone().into(),
                amounts,
                sources: sources
                    .iter()
                    .map(|source| source.action_address().clone().into())
                    .collect(),
            }]),
            ..Default::default()
        }),
        global_definition: action_hash_from_seed(62),
        lane_definitions: vec![],
        executed_timestamp: ran_at,
    };
    let rave_record = record_with_app_entry_at::<RAVE>(
        agent_pub_key_from_seed_32(61),
        ran_at,
        1,
        Entry::try_from(rave).expect("serialize RAVE into Entry"),
    );
    (rave_record, sources)
}

/// Serve the RAVE and its sources by hash, and nothing else: an unlisted hash
/// short-circuits, so any further fetch shows up as an `Err` verdict.
fn serving(rave_record: &Record, sources: Vec<Record>) -> MockHdkT {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let mut records = vec![(rave_record.action_address().clone(), rave_record.clone())];
    records.extend(
        sources
            .into_iter()
            .map(|source| (source.action_address().clone(), source)),
    );
    expect_records_by_hash(&mut mock, records);
    mock
}

/// A receipt for `rave_record`, collected after it and amounting to `amount`.
fn rave_receipt(rave_record: &Record, counterparty: Vec<AgentPubKey>, amount: UnitMap) -> Receipt {
    let mut receipt = dummy_receipt(PaymentSource::ExecutionInstance(
        rave_record.action_address().clone().into(),
    ));
    receipt.counterparty = counterparty;
    receipt.receipt_amount = amount;
    receipt.timestamp = timestamp_millis(2);
    receipt
}

#[test]
fn invalid_when_rave_receipt_amount_is_not_the_authors_allocation() {
    // Only the RAVE and its one source are served, so a re-validation of the RAVE
    // would reach for the agreement and turn this verdict into an `Err`.
    let author = agent_pub_key_from_seed_32(90);
    let spender = agent_pub_key_from_seed_32(91);
    let (rave_record, sources) = rave_and_sources(
        &author,
        vec![spender.clone()],
        UnitMap::from(vec![(0u32, "5")]),
    );
    set_hdk(serving(&rave_record, sources));

    assert_invalid_bounded(
        validate_receipt(
            rave_receipt(&rave_record, vec![spender], bulky_unit_map()),
            entry_creation_create(author, timestamp_millis(100)),
        ),
        "Invalid receipt amount",
    );
}

#[test]
fn invalid_when_rave_receipt_names_a_payer_the_rave_does_not_pay_from() {
    // A receipt may name only the agents whose parked spends fund this author's
    // allocation.
    let author = agent_pub_key_from_seed_32(92);
    let spender = agent_pub_key_from_seed_32(93);
    let (rave_record, sources) =
        rave_and_sources(&author, vec![spender], UnitMap::from(vec![(0u32, "5")]));
    set_hdk(serving(&rave_record, sources));

    let receipt = rave_receipt(
        &rave_record,
        vec![agent_pub_key_from_seed_32(94)],
        UnitMap::from(vec![(0u32, "5")]),
    );

    assert_invalid_contains(
        validate_receipt(
            receipt,
            entry_creation_create(author, timestamp_millis(100)),
        ),
        "Invalid receipt counterparty",
    );
}

#[test]
fn invalid_when_rave_receipt_leaves_out_one_of_its_payers() {
    // The rule is the whole set of payers, so a second funding spender cannot be
    // dropped from the receipt.
    let author = agent_pub_key_from_seed_32(95);
    let first = agent_pub_key_from_seed_32(96);
    let second = agent_pub_key_from_seed_32(97);
    let (rave_record, sources) = rave_and_sources(
        &author,
        vec![first.clone(), second],
        UnitMap::from(vec![(0u32, "5")]),
    );
    set_hdk(serving(&rave_record, sources));

    let receipt = rave_receipt(&rave_record, vec![first], UnitMap::from(vec![(0u32, "5")]));

    assert_invalid_contains(
        validate_receipt(
            receipt,
            entry_creation_create(author, timestamp_millis(100)),
        ),
        "Invalid receipt counterparty",
    );
}

#[test]
fn invalid_on_the_amount_alone_when_the_rave_receipt_names_every_payer_in_any_order() {
    // Naming the payers is a set, not a sequence: order and repetition do not
    // decide it. Reaching the amount verdict is the counterparty rule passing.
    let author = agent_pub_key_from_seed_32(98);
    let first = agent_pub_key_from_seed_32(99);
    let second = agent_pub_key_from_seed_32(100);
    let (rave_record, sources) = rave_and_sources(
        &author,
        vec![first.clone(), second.clone()],
        UnitMap::from(vec![(0u32, "5")]),
    );
    set_hdk(serving(&rave_record, sources));

    let receipt = rave_receipt(
        &rave_record,
        vec![second.clone(), first, second],
        UnitMap::from(vec![(0u32, "9")]),
    );

    assert_invalid_contains(
        validate_receipt(
            receipt,
            entry_creation_create(author, timestamp_millis(100)),
        ),
        "Invalid receipt amount",
    );
}

#[test]
fn invalid_when_a_rave_receipt_names_a_stranger_alongside_its_real_payers() {
    // Naming every real payer does not buy room for one more name: the set is
    // exactly the payers, so a superset is as invalid as a wrong name alone.
    let author = agent_pub_key_from_seed_32(101);
    let first = agent_pub_key_from_seed_32(102);
    let second = agent_pub_key_from_seed_32(103);
    let (rave_record, sources) = rave_and_sources(
        &author,
        vec![first.clone(), second.clone()],
        UnitMap::from(vec![(0u32, "5")]),
    );
    set_hdk(serving(&rave_record, sources));

    let receipt = rave_receipt(
        &rave_record,
        vec![first, second, agent_pub_key_from_seed_32(104)],
        UnitMap::from(vec![(0u32, "5")]),
    );

    assert_invalid_contains(
        validate_receipt(
            receipt,
            entry_creation_create(author, timestamp_millis(100)),
        ),
        "Invalid receipt counterparty",
    );
}

#[test]
fn checking_a_rave_receipts_ledger_logs_nothing_the_size_of_the_raves_inputs() {
    // The receipt's ledger state holds the whole RAVE, inputs and all. Served
    // nothing past the RAVE and its source, so the run ends at the first fetch
    // the ledger check makes, after the line this is about.
    let author = agent_pub_key_from_seed_32(90);
    let spender = agent_pub_key_from_seed_32(91);
    let amounts = UnitMap::from(vec![(0u32, "5")]);
    let (rave_record, sources) = rave_and_sources_holding(
        &author,
        vec![spender.clone()],
        amounts.clone(),
        bulky_inputs(),
    );
    let validate = || {
        let mut mock = serving(&rave_record, sources.clone());
        expect_must_get_agent_activity_at_genesis(&mut mock);
        expect_log_lines(&mut mock);
        set_hdk(mock);
        validate_receipt(
            rave_receipt(&rave_record, vec![spender.clone()], amounts.clone()),
            entry_creation_create(author.clone(), timestamp_millis(100)),
        )
    };
    let _guest = log_as_the_guest(|| assert_host_short_circuit(validate()));
    take_longest_log_line();
    assert_host_short_circuit(validate());
    let longest = take_longest_log_line();
    assert!(longest > 0, "the guest subscriber handed the host no line");
    assert!(
        longest < 4 * MAX_DETAIL_BYTES,
        "a log line copied the RAVE: {longest} bytes"
    );
}

#[test]
fn a_rave_receipt_naming_strangers_is_refused_bounded() {
    let author = agent_pub_key_from_seed_32(105);
    let spender = agent_pub_key_from_seed_32(106);
    let amounts = UnitMap::from(vec![(0u32, "5")]);
    let (rave_record, sources) = rave_and_sources(&author, vec![spender], amounts.clone());
    set_hdk(serving(&rave_record, sources));
    let strangers: Vec<AgentPubKey> = (0..20_000u32)
        .map(|stranger| AgentPubKey::from_raw_32(stranger.to_le_bytes().repeat(8)))
        .collect();

    assert_invalid_bounded(
        validate_receipt(
            rave_receipt(&rave_record, strangers, amounts),
            entry_creation_create(author, timestamp_millis(100)),
        ),
        "Invalid receipt counterparty",
    );
}

/// Inputs far larger than any bound on a line.
fn bulky_inputs() -> RAVEInput {
    let mut inputs = RAVEInputHandler::new();
    inputs.insert(
        "bulk".to_string(),
        RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
            data: Box::new(serde_json::Value::Array(
                (0..20_000u64).map(serde_json::Value::from).collect(),
            )),
            link_hash: None,
        }),
    );
    RAVEInput::new(RAVEInputHandler::new(), inputs)
}

#[test]
fn invalid_when_payload_timestamp_in_future() {
    // `validate_receipt` rejects receipts whose payload `timestamp` is
    // later than the action's timestamp — a deterministic check that
    // runs before any `must_get_*` host call.
    set_hdk(MockHdkT::new());

    let author = agent_pub_key_from_seed(33);
    let mut receipt = dummy_receipt(PaymentSource::Accept(action_hash_from_seed(50).into()));
    receipt.timestamp = Timestamp::from_micros(2_000);
    let action = entry_creation_create(author, timestamp_millis(1));

    assert_invalid_contains(validate_receipt(receipt, action), "invalid attached time");
}

#[test]
fn regression_must_get_accept_propagates_host_short_circuit() {
    // `PaymentSource::Accept` branch: first host call is
    // `AcceptWrapper::must_get(&accept_hash...)?`. Phase 1 contract:
    // `HostShortCircuit` must propagate as `Err(_)`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(80);
    let receipt = dummy_receipt(PaymentSource::Accept(action_hash_from_seed(81).into()));
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_receipt(receipt, action));
}

#[test]
fn regression_must_get_rave_propagates_host_short_circuit() {
    // `PaymentSource::ExecutionInstance` branch: first host call is
    // `RAVE::must_get(...)?`. Phase 1 contract: `HostShortCircuit` must
    // propagate as `Err(_)`.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(82);
    let receipt = dummy_receipt(PaymentSource::ExecutionInstance(
        action_hash_from_seed(83).into(),
    ));
    let action = entry_creation_create(author, timestamp_millis(100));

    assert_host_short_circuit(validate_receipt(receipt, action));
}

/// `accepter`'s accept of 100 from `committer`.
fn accept_record_by(accepter: AgentPubKey, committer: AgentPubKey) -> Record {
    record_with_app_entry_at::<Accept>(
        accepter,
        timestamp_millis(20),
        3,
        Entry::try_from(Accept {
            commitment: action_hash_from_seed(84),
            accepted_amount: UnitMap::from(vec![(0u32, "100")]),
            counterparty: committer,
            payload: rave_engine::types::common::Payload::default(),
            ledger: Ledger::empty(),
            fee: UnitMap::new(),
            timestamp: timestamp_millis(20),
            global_definition: one_service_unit_global_definition(),
            lane_definitions: Vec::new(),
        })
        .expect("serialize the accept"),
    )
}

/// A receipt of `accept`, by `accepter`, that passes every rule before the
/// chain reads.
fn receipt_of(accept: &Record, accepter: AgentPubKey) -> Receipt {
    let mut receipt = dummy_receipt(PaymentSource::Accept(
        accept.action_address().clone().into(),
    ));
    receipt.counterparty = vec![accepter];
    receipt.receipt_amount = UnitMap::from(vec![(0u32, "-100")]);
    receipt
}

#[test]
fn a_receipt_reads_its_accept_at_the_accepter_before_its_own_chain() {
    let accepter = agent_pub_key_from_seed_32(107);
    let committer = agent_pub_key_from_seed_32(108);
    let accept = accept_record_by(accepter.clone(), committer.clone());
    let receipt = receipt_of(&accept, accepter.clone());

    assert_reads_its_source_first(
        || serving_one_service_unit(&accept, one_service_unit_global_definition()),
        || {
            validate_receipt(
                receipt.clone(),
                entry_creation_create(committer.clone(), timestamp_millis(100)),
            )
        },
        accepter.clone(),
        accept.action_address().clone(),
        committer.clone(),
    );
}

/// Refused by its last rule on data in hand.
#[test]
fn a_receipt_written_as_an_update_is_refused_without_a_read() {
    let accepter = agent_pub_key_from_seed_32(114);
    let committer = agent_pub_key_from_seed_32(115);
    let accept = accept_record_by(accepter.clone(), committer.clone());

    assert_refused_without_a_read(
        serving_one_service_unit(&accept, one_service_unit_global_definition()),
        || {
            validate_receipt(
                receipt_of(&accept, accepter),
                entry_creation_update(
                    committer,
                    timestamp_millis(100),
                    4,
                    accept.action_address().clone(),
                ),
            )
        },
        "Receipt update is not allowed",
    );
}

#[test]
fn a_receipt_by_a_stranger_to_its_accept_is_refused_without_a_read() {
    let accepter = agent_pub_key_from_seed_32(121);
    let committer = agent_pub_key_from_seed_32(122);
    let stranger = agent_pub_key_from_seed_32(123);
    let accept = accept_record_by(accepter.clone(), committer);

    assert_refused_without_a_read(
        serving_one_service_unit(&accept, one_service_unit_global_definition()),
        || {
            validate_receipt(
                receipt_of(&accept, accepter),
                entry_creation_create(stranger, timestamp_millis(100)),
            )
        },
        "Receipt must be created by the counterparty",
    );
}

/// The RAVE read at its executor, then each of `spends` at its spender.
fn rave_and_spend_reads(rave_record: &Record, spends: &[Record]) -> Vec<MustGetAgentActivityInput> {
    std::iter::once(rave_record)
        .chain(spends)
        .map(|source| {
            source_read(
                source.action().author().clone(),
                source.action_address().clone(),
            )
        })
        .collect()
}

/// `author`'s `receipt` judged with `rave_record` and `sources` served, every
/// activity read of `stopped` failing and any other reading as nothing, and
/// the reads it made.
fn judging_rave_receipt(
    rave_record: &Record,
    sources: Vec<Record>,
    receipt: Receipt,
    author: AgentPubKey,
    stopped: AgentPubKey,
) -> (
    ExternResult<ValidateCallbackResult>,
    Vec<MustGetAgentActivityInput>,
) {
    let mut mock = serving(rave_record, sources);
    record_activity_reads(&mut mock, move |input| {
        if input.author == stopped {
            Err(host_short_circuit())
        } else {
            Ok(Vec::new())
        }
    });
    set_hdk(mock);
    let verdict = validate_receipt(
        receipt,
        entry_creation_create(author, timestamp_millis(100)),
    );
    (verdict, take_activity_reads())
}

#[test]
fn a_receipt_reads_its_rave_and_each_spend_paying_it_before_its_own_chain() {
    let author = agent_pub_key_from_seed_32(109);
    let spenders = vec![
        agent_pub_key_from_seed_32(110),
        agent_pub_key_from_seed_32(116),
    ];
    let amounts = UnitMap::from(vec![(0u32, "5")]);
    let (rave_record, sources) = rave_and_sources(&author, spenders.clone(), amounts.clone());
    let receipt = rave_receipt(&rave_record, spenders.clone(), amounts);
    let source_reads = rave_and_spend_reads(&rave_record, &sources);

    let (verdict, reads) = judging_rave_receipt(
        &rave_record,
        sources.clone(),
        receipt.clone(),
        author.clone(),
        author.clone(),
    );
    assert_host_short_circuit(verdict);
    let (walk, read) = reads.split_last().expect("the walk");
    assert_eq!(read, source_reads.as_slice());
    assert_eq!(walk.author, author, "the last read is the walk");

    let (verdict, reads) =
        judging_rave_receipt(&rave_record, sources, receipt, author, spenders[1].clone());
    assert_host_short_circuit(verdict);
    assert_eq!(reads, source_reads);
}

/// A spend two of the author's sources name is read once, and one paying only
/// another receiver is neither fetched nor read.
#[test]
fn a_receipt_reads_once_only_the_spends_paying_its_author() {
    let author = agent_pub_key_from_seed_32(117);
    let spender = agent_pub_key_from_seed_32(118);
    let amounts = UnitMap::from(vec![(0u32, "5")]);
    let (rave_record, sources) = rave_and_sources(&author, vec![spender.clone()], amounts.clone());
    let mut rave = RAVE::try_from(&rave_record).expect("decode the RAVE");
    let allocations = rave
        .output
        .unyt_allocation
        .as_mut()
        .expect("the RAVE allocates");
    let named_twice = allocations[0].sources[0].clone();
    allocations[0].sources.push(named_twice);
    allocations.push(Allocation {
        receiver: agent_pub_key_from_seed_32(119).into(),
        amounts: amounts.clone(),
        sources: vec![ActionHash::from_raw_32(vec![120; 32]).into()],
    });
    let rave_record = record_with_app_entry_at::<RAVE>(
        rave_record.action().author().clone(),
        rave_record.action().timestamp(),
        1,
        Entry::try_from(rave).expect("serialize RAVE into Entry"),
    );

    let (verdict, reads) = judging_rave_receipt(
        &rave_record,
        sources.clone(),
        rave_receipt(&rave_record, vec![spender], amounts),
        author.clone(),
        author,
    );
    assert_host_short_circuit(verdict);
    assert_eq!(
        reads[..reads.len() - 1],
        rave_and_spend_reads(&rave_record, &sources)[..]
    );
}

#[test]
fn a_receipt_naming_a_stranger_is_refused_without_reading_the_executors_chain() {
    let author = agent_pub_key_from_seed_32(111);
    let amounts = UnitMap::from(vec![(0u32, "5")]);
    let (rave_record, sources) = rave_and_sources(
        &author,
        vec![agent_pub_key_from_seed_32(112)],
        amounts.clone(),
    );

    assert_refused_without_a_read(
        serving(&rave_record, sources),
        || {
            validate_receipt(
                rave_receipt(&rave_record, vec![agent_pub_key_from_seed_32(113)], amounts),
                entry_creation_create(author, timestamp_millis(100)),
            )
        },
        "Invalid receipt counterparty",
    );
}

/// `author`'s receipt of `rave_record` at 100, collected as `receipt`, on a
/// chain holding `earlier` receipts at 50, with the RAVE and its sources
/// served.
fn receipting_on_a_chain_holding(
    author: &AgentPubKey,
    rave_record: &Record,
    sources: Vec<Record>,
    earlier: Vec<Receipt>,
    receipt: Receipt,
) -> ExternResult<ValidateCallbackResult> {
    let mut chain = TestChain::new(author.clone());
    for earlier in earlier {
        chain.push_entry::<Receipt>(
            timestamp_millis(50),
            Entry::try_from(earlier).expect("serialize the earlier receipt"),
        );
    }
    let action = creation_on(&chain, timestamp_millis(100));
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    let unit = ActionHash::from_raw_32(vec![119; 32]);
    let mut definition =
        test_global_definition_with_window(MigrationConfig::default(), 0, i64::MAX);
    definition
        .lane_def
        .service_units
        .0
        .insert("0".to_string(), unit.clone().into());
    let mut records = vec![
        (rave_record.action_address().clone(), rave_record.clone()),
        (
            action_hash_from_seed(62),
            global_definition_record(definition),
        ),
        (unit, unit_definition_record(UnitDefinition::default())),
    ];
    records.extend(
        sources
            .into_iter()
            .map(|source| (source.action_address().clone(), source)),
    );
    serve(&mut mock, vec![chain], records);
    set_hdk(mock);
    validate_receipt(receipt, action)
}

/// The walk for an earlier receipt of a RAVE stops at the RAVE's own time, so a
/// second receipt cannot hide the first by the time it states for itself.
#[test]
fn a_second_receipt_of_one_rave_is_invalid_however_it_dates_itself() {
    let author = agent_pub_key_from_seed_32(116);
    let spender = agent_pub_key_from_seed_32(117);
    let amounts = UnitMap::from(vec![(0u32, "5")]);
    let (rave_record, sources) = rave_and_sources(&author, vec![spender.clone()], amounts.clone());
    let receipt_at = |ms: i64| Receipt {
        timestamp: timestamp_millis(ms),
        ledger: Ledger::new(vec![(0, "5")], vec![], vec![], vec![]),
        ..rave_receipt(&rave_record, vec![spender.clone()], amounts.clone())
    };
    for dated in [2, 99] {
        assert_invalid_contains(
            receipting_on_a_chain_holding(
                &author,
                &rave_record,
                sources.clone(),
                vec![receipt_at(50)],
                receipt_at(dated),
            ),
            "is already used",
        );
    }

    let of_another_rave = Receipt {
        source: PaymentSource::ExecutionInstance(action_hash_from_seed(118).into()),
        ledger: Ledger::empty(),
        ..receipt_at(50)
    };
    assert_valid(receipting_on_a_chain_holding(
        &author,
        &rave_record,
        sources,
        vec![of_another_rave],
        receipt_at(99),
    ));
}
