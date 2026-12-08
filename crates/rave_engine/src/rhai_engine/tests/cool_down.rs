//! What `check_cool_down_period` reads of an agent's chain, and what reading
//! it costs a run. Every chain here runs from its `Dna` action, hash-linked,
//! and a walk of it is handed over newest first, as Holochain serves one.

use crate::rhai_engine::host_calls::{
    entry_bytes, last_run, ENTRY_BYTES_PER_CHARGE, MAX_HOST_CALLS, WALK_ACTIONS_PER_CHARGE,
};
use crate::rhai_engine::tests::{
    assert_judges_invalid, holding_most_of_the_budget, parked_spend, run, timestamp_string,
    zome_info,
};
use crate::test_errors::host_error;
use crate::test_support::chain::TestChain;
use crate::types::entries::{Commitment, DataBlob, DeclaredEntryType};
use crate::types::{Ledger, LinkTypes, Payload, UnitMap};
use crate::utils::is_deferrable_host_error;
use ::hdk::hdk::set_hdk;
use ::hdk::prelude::MockHdkT;
use hdi::prelude::*;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

const SPENDER: u8 = 91;

fn agreement() -> ActionHash {
    ActionHash::from_raw_32(vec![80; 32])
}

fn units(amount: &str) -> UnitMap {
    UnitMap::from(vec![(1u32, amount)])
}

fn seconds(second: i64) -> Timestamp {
    Timestamp::from_micros(second * 1_000_000)
}

/// A record on a test chain, before it is placed on one.
enum Step {
    /// `amount` parked to `to` at `second`, leaving `balance`.
    Spend {
        second: i64,
        amount: &'static str,
        balance: &'static str,
        to: ActionHash,
    },
    /// A commitment at `second` leaving `balance`, noting `note_bytes` bytes.
    Commitment {
        second: i64,
        balance: &'static str,
        note_bytes: usize,
    },
    /// An empty data blob at `second`.
    Blob { second: i64 },
    /// A link at `second` in the zome's scope, of a link type past the last it
    /// declares.
    UnplacedLink { second: i64 },
}

fn spend(second: i64, amount: &'static str, balance: &'static str) -> Step {
    Step::Spend {
        second,
        amount,
        balance,
        to: agreement(),
    }
}

fn blobs(seconds: impl IntoIterator<Item = i64>) -> impl Iterator<Item = Step> {
    seconds.into_iter().map(|second| Step::Blob { second })
}

/// `steps` on `spender`'s chain, the first at `seq` after `prev`, each after
/// the one before it.
fn chain_from(spender: u8, seq: u32, prev: ActionHash, steps: Vec<Step>) -> Vec<Record> {
    let mut prev = prev;
    let mut records = Vec::new();
    for (offset, step) in steps.into_iter().enumerate() {
        let seq = seq + offset as u32;
        let record = match step {
            Step::Spend {
                second,
                amount,
                balance,
                to,
            } => parked_spend(
                spender,
                seq,
                prev.clone(),
                seconds(second),
                units(amount),
                units(balance),
                to,
            ),
            Step::Commitment {
                second,
                balance,
                note_bytes,
            } => {
                let mut ledger = Ledger::empty();
                ledger.balance = units(balance);
                let commitment = Commitment {
                    proposal: None,
                    committed_amount: UnitMap::new(),
                    fee: UnitMap::new(),
                    counterparty: AgentPubKey::from_raw_36(vec![95; 36]),
                    payload: Payload::SimpleNote("n".repeat(note_bytes)),
                    ledger,
                    timestamp: seconds(second),
                    global_definition: ActionHash::from_raw_36(vec![90; 36]),
                    lane_definitions: Vec::new(),
                };
                entry_record::<Commitment>(
                    spender,
                    seq,
                    prev.clone(),
                    second,
                    Entry::try_from(commitment).expect("the commitment as an entry"),
                )
            }
            Step::Blob { second } => entry_record::<DataBlob>(
                spender,
                seq,
                prev.clone(),
                second,
                Entry::App(
                    AppEntryBytes::try_from(
                        SerializedBytes::try_from(DataBlob::new(Vec::new(), None, vec![]))
                            .expect("the blob as bytes"),
                    )
                    .expect("the blob fits an app entry"),
                ),
            ),
            Step::UnplacedLink { second } => unplaced_link(spender, seq, prev.clone(), second),
        };
        prev = record.action_address().clone();
        records.push(record);
    }
    records
}

/// `spender`'s chain: its `Dna` action at time zero, then `steps`.
fn chain_of(spender: u8, steps: Vec<Step>) -> Vec<Record> {
    let genesis = TestChain::new(AgentPubKey::from_raw_36(vec![spender; 36]))
        .top()
        .clone();
    let first = genesis.action_address().clone();
    [vec![genesis], chain_from(spender, 1, first, steps)].concat()
}

/// `record` with its entry committed the way a countersigning session commits
/// one, which the session data is all that sets apart.
fn countersigned(record: Record) -> Record {
    let (action, entry) = record.into_inner();
    let RecordEntry::Present(Entry::App(bytes)) = entry else {
        return Record::new(action, entry);
    };
    let session = CounterSigningSessionData {
        preflight_request: PreflightRequest {
            app_entry_hash: EntryHash::from_raw_36(vec![3; 36]),
            signing_agents: Vec::new(),
            optional_signing_agents: Vec::new(),
            minimum_optional_signing_agents: 0,
            enzymatic: false,
            session_times: CounterSigningSessionTimes {
                start: seconds(1),
                end: seconds(2),
            },
            action_base: ActionBase::Create(CreateBase::new(EntryType::AgentPubKey)),
            preflight_bytes: PreflightBytes(Vec::new()),
        },
        responses: Vec::new(),
        optional_responses: Vec::new(),
    };
    Record::new(
        action,
        RecordEntry::Present(Entry::CounterSign(Box::new(session), bytes)),
    )
}

fn unplaced_link(author: u8, seq: u32, prev: ActionHash, second: i64) -> Record {
    let action: Action = TypedAction {
        header: ActionHeader {
            author: AgentPubKey::from_raw_36(vec![author; 36]),
            timestamp: seconds(second),
            action_seq: seq,
            prev_action: Some(prev),
        },
        data: CreateLinkData {
            base_address: agreement().into(),
            target_address: AgentPubKey::from_raw_36(vec![94; 36]).into(),
            zome_index: 0.into(),
            link_type: LinkType(LinkTypes::len()),
            tag: LinkTag(Vec::new()),
        },
    }
    .into();
    Record::new(
        SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
        RecordEntry::NA,
    )
}

fn entry_record<T: DeclaredEntryType>(
    author: u8,
    seq: u32,
    prev: ActionHash,
    second: i64,
    entry: Entry,
) -> Record {
    let action: Action = TypedAction {
        header: ActionHeader {
            author: AgentPubKey::from_raw_36(vec![author; 36]),
            timestamp: seconds(second),
            action_seq: seq,
            prev_action: Some(prev),
        },
        data: CreateData {
            entry_type: EntryType::App(AppEntryDef {
                entry_index: T::ENTRY_DEF_INDEX,
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![seq as u8; 36]),
        },
    }
    .into();
    Record::new(
        SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
        RecordEntry::Present(entry),
    )
}

/// What serving chains cost: the actions each read of a chain asked for, and
/// the records read.
struct Served {
    asked: Arc<Mutex<Vec<u32>>>,
    reads: Arc<AtomicUsize>,
}

impl Served {
    fn asked(&self) -> Vec<u32> {
        self.asked
            .lock()
            .expect("no read panicked holding the count")
            .clone()
    }

    fn walks(&self) -> usize {
        self.asked().len()
    }

    fn reads(&self) -> usize {
        self.reads.load(Ordering::Relaxed)
    }
}

/// Serves `records` by hash, and a read of a chain from any of them back along
/// the chain it is on, as far as its filter takes it.
fn serve(records: Vec<Record>) -> Served {
    serve_as(records, usize::MAX, None)
}

/// [`serve`], with every read of a chain past the first `walks`, and every
/// read of `unreadable`, failing as a fetch this node could not complete.
fn serve_as(records: Vec<Record>, walks: usize, unreadable: Option<ActionHash>) -> Served {
    let served = Served {
        asked: Arc::new(Mutex::new(Vec::new())),
        reads: Arc::new(AtomicUsize::new(0)),
    };
    let by_hash: Arc<BTreeMap<ActionHash, Record>> = Arc::new(
        records
            .into_iter()
            .map(|record| (record.action_address().clone(), record))
            .collect(),
    );
    let mut mock = MockHdkT::new();
    mock.expect_zome_info().returning(|_| Ok(zome_info()));
    let (reads, records) = (served.reads.clone(), by_hash.clone());
    mock.expect_must_get_valid_record().returning(move |input| {
        reads.fetch_add(1, Ordering::Relaxed);
        if unreadable.as_ref() == Some(&input.0) {
            return Err(host_error());
        }
        records
            .get(&input.0)
            .cloned()
            .ok_or_else(|| wasm_error!(WasmErrorInner::Guest("no such record".to_string())))
    });
    let (asked, records) = (served.asked.clone(), by_hash);
    mock.expect_must_get_agent_activity()
        .returning(move |input| {
            let LimitConditions::Take(take) = input.chain_filter.limit_conditions else {
                panic!("a cool-down reads a chain a batch at a time");
            };
            let mut asked = asked.lock().expect("no read panicked holding the count");
            if asked.len() >= walks {
                return Err(host_error());
            }
            asked.push(take);
            let mut activity = Vec::new();
            let mut at = Some(input.chain_filter.chain_top.clone());
            while let Some(hash) = at.take() {
                let Some(record) = records.get(&hash) else {
                    break;
                };
                activity.push(AgentActivity {
                    action: record.signed_action().clone(),
                    cached_entry: None,
                });
                if activity.len() < take as usize {
                    at = record.action().prev_action().cloned();
                }
            }
            Ok(activity)
        });
    set_hdk(mock);
    served
}

/// The script line checking the cool-down from `top` at `executed_second`.
fn check(top: &ActionHash, executed_second: i64, cool_down: i64) -> String {
    format!(
        r#"check_cool_down_period("{top}", "{}", "{}", "{cool_down}", "1")"#,
        agreement(),
        timestamp_string(executed_second * 1_000_000)
    )
}

fn newest(chain: &[Record]) -> ActionHash {
    chain.last().expect("a chain").action_address().clone()
}

/// Whether each of `checks` passes, run in one script.
fn passes(checks: &[String]) -> Vec<bool> {
    let output = run(&format!(
        r#"#{{ "output": #{{ "computed_values": #{{ "passes": [{}] }} }} }}"#,
        checks.join(", ")
    ))
    .expect("the cool-downs run");
    serde_json::from_value(
        output.output.computed_values.expect("the script reports")["passes"].clone(),
    )
    .expect("each cool-down answers yes or no")
}

/// Checks from the newest of `chain` at 50 seconds, for each
/// `(cool-down, whether it passes)`.
fn assert_cool_downs(chain: Vec<Record>, expected: &[(i64, bool)]) {
    let top = newest(&chain);
    serve(chain);
    let checks: Vec<String> = expected
        .iter()
        .map(|(cool_down, _)| check(&top, 50, *cool_down))
        .collect();
    let answers: Vec<bool> = expected.iter().map(|(_, passes)| *passes).collect();
    assert_eq!(passes(&checks), answers, "for cool-downs {expected:?}");
}

/// What a walk charges for reads asking for `asked` actions.
fn walking(asked: &[u32]) -> usize {
    asked
        .iter()
        .map(|&take| (take as usize).div_ceil(WALK_ACTIONS_PER_CHARGE))
        .sum()
}

// ---------------------------------------------------------------------------
// What the cool-down reads.
// ---------------------------------------------------------------------------

#[test]
fn the_balance_is_the_one_the_newest_record_before_the_window_leaves() {
    // Every record but the one at 30 seconds leaves a balance the cool-down
    // fails on, the one exactly where the window starts included.
    assert_cool_downs(
        chain_of(
            SPENDER,
            vec![
                spend(10, "0", "-500"),
                spend(20, "0", "-1000"),
                spend(30, "0", "700"),
                spend(40, "0", "-9999"),
            ],
        ),
        &[(15, true), (10, true)],
    );
}

#[test]
fn the_window_counts_what_is_parked_to_the_agreement_after_it_starts() {
    // 5000 parked to another agreement inside the window, and 200 parked
    // exactly where it starts, would each take the balance of 100 below zero.
    assert_cool_downs(
        chain_of(
            SPENDER,
            vec![
                spend(10, "0", "100"),
                spend(20, "200", "100"),
                Step::Spend {
                    second: 30,
                    amount: "5000",
                    balance: "100",
                    to: ActionHash::from_raw_32(vec![81; 32]),
                },
                spend(40, "50", "100"),
            ],
        ),
        &[(30, true), (5, true), (45, false)],
    );
}

#[test]
fn with_nothing_before_the_window_the_balance_is_zero() {
    // A balance read from inside the window would pass on money received there.
    assert_cool_downs(
        chain_of(SPENDER, vec![spend(40, "10", "1000")]),
        &[(45, false)],
    );
}

#[test]
fn an_entry_carrying_a_ledger_is_a_balance_and_not_a_spend() {
    // The commitment at 20 leaves 100 of the 1000 the spend at 10 did.
    assert_cool_downs(
        chain_of(
            SPENDER,
            vec![
                spend(10, "0", "1000"),
                Step::Commitment {
                    second: 20,
                    balance: "100",
                    note_bytes: 0,
                },
                spend(40, "500", "100"),
            ],
        ),
        &[(20, false), (35, true)],
    );
}

#[test]
fn a_link_is_judged_on_the_fork_it_is_on() {
    // Both forks spend 10 at 40 seconds, from 5 on one and 500 on the other.
    let main = chain_of(
        SPENDER,
        vec![
            spend(10, "0", "1000"),
            spend(20, "0", "5"),
            spend(40, "10", "5"),
        ],
    );
    let fork = chain_from(
        SPENDER,
        2,
        main[1].action_address().clone(),
        vec![spend(20, "0", "500"), spend(40, "10", "500")],
    );
    let checks = [check(&newest(&main), 50, 25), check(&newest(&fork), 50, 25)];
    serve([main, fork].concat());
    assert_eq!(passes(&checks), [false, true]);
}

#[test]
fn a_chain_whose_time_runs_back_fails_its_own_check_alone() {
    // Read as it stands, the spend at 40 sits below the one at 30 and outside
    // the window a walk stopping at the first older record reads. Another
    // agent's check in the same run still passes.
    let back = chain_of(
        SPENDER,
        vec![
            spend(10, "0", "100"),
            spend(40, "100", "0"),
            spend(30, "1", "100"),
        ],
    );
    let honest = chain_of(
        SPENDER + 1,
        vec![spend(10, "0", "100"), spend(40, "1", "99")],
    );
    let checks = [
        check(&newest(&back), 50, 15),
        check(&newest(&honest), 50, 15),
    ];
    serve([back, honest].concat());
    assert_eq!(passes(&checks), [false, true]);
}

#[test]
fn a_link_whose_type_the_zome_cannot_place_ends_the_run_as_it_ends_the_ledger() {
    // A cool-down of 60 reads the link as a spend in its window, one of 25 as
    // the newest record before it. Read as no parked link, it would be passed
    // over, and the spend at 10 would pay for the one at 40.
    let chain = chain_of(
        SPENDER,
        vec![
            spend(10, "0", "1000"),
            Step::UnplacedLink { second: 20 },
            spend(40, "1", "999"),
        ],
    );
    let top = newest(&chain);
    serve(chain.clone());
    let refusal = Ledger::calculate_from(&chain[1..3]).expect_err("the ledger reads the link");
    assert!(!is_deferrable_host_error(&refusal), "{refusal:?}");
    assert!(
        format!("{refusal:?}").contains("out of range"),
        "{refusal:?}"
    );
    for cool_down in [60, 25] {
        assert_judges_invalid(
            run(&format!("{}; #{{}}", check(&top, 50, cool_down))),
            "out of range",
        );
    }
}

#[test]
fn a_cool_down_from_a_record_that_is_not_a_parked_link_is_refused() {
    let chain = chain_of(SPENDER, vec![Step::Blob { second: 1 }]);
    let top = newest(&chain);
    let served = serve(chain);
    assert_judges_invalid(
        run(&format!("{}; #{{}}", check(&top, 100, 60))),
        "not of type ParkedLink",
    );
    assert_eq!(served.walks(), 0);
}

// ---------------------------------------------------------------------------
// What reading it costs.
// ---------------------------------------------------------------------------

#[test]
fn a_cool_down_reads_as_much_however_long_the_history_before_its_period() {
    // Three spends in the window, the balance at 5 seconds, and the history
    // below it ten actions long, then ten thousand.
    let cost = |history: i64| {
        let mut steps: Vec<Step> = blobs((0..history).map(|_| 1)).collect();
        steps.push(spend(5, "0", "1000"));
        steps.extend((100..103).map(|second| spend(second, "1", "999")));
        let chain = chain_of(SPENDER, steps);
        let top = newest(&chain);
        let served = serve(chain);
        assert_eq!(passes(&[check(&top, 200, 150)]), [true]);
        (served.asked(), served.reads(), last_run::calls())
    };
    let (short, long) = (cost(10), cost(10_000));
    assert_eq!(
        short,
        (vec![15], 2, 4),
        "one read of all the short chain holds, the link and the balance's records, and their charges with the call's"
    );
    assert_eq!((long.1, long.2), (short.1, short.2));
    assert_eq!(long.0, vec![64]);
}

#[test]
fn a_walk_is_charged_for_the_actions_its_reads_return() {
    // The link, `in_window - 1` blobs beside it and the balance below them, on
    // a chain holding nothing else: a read asks for no more than is left.
    for (in_window, asked) in [(63, vec![64]), (64, vec![64, 2]), (200, vec![64, 128, 10])] {
        let mut steps = vec![spend(10, "0", "1000")];
        steps.extend(blobs((1..in_window).map(|_| 100)));
        steps.push(spend(101, "1", "999"));
        let chain = chain_of(SPENDER, steps);
        let top = newest(&chain);
        let served = serve(chain);
        assert_eq!(passes(&[check(&top, 200, 150)]), [true]);
        assert_eq!(served.asked(), asked, "{in_window} actions in the window");
        assert_eq!(
            last_run::calls(),
            1 + 2 + walking(&asked),
            "the call, the link and the balance's records, and the walk"
        );
    }
}

/// The balance `depth` actions below the link, with history below it, on a
/// chain longer than any read: the walk is charged as it was when every read
/// asked for at most 4,096 actions.
#[test]
fn a_deep_walk_is_charged_no_more_than_reads_of_4096_charged() {
    for (depth, charged) in [(32_000, 511), (32_800, 575), (40_000, 639), (61_000, 959)] {
        let mut steps: Vec<Step> = blobs((0..4_096).map(|_| 1)).collect();
        steps.push(spend(5, "0", "1000"));
        steps.extend(blobs((1..depth).map(|_| 100)));
        steps.push(spend(101, "1", "999"));
        let chain = chain_of(SPENDER, steps);
        let top = newest(&chain);
        serve(chain);
        assert_eq!(passes(&[check(&top, 200, 150)]), [true], "at {depth}");
        assert_eq!(
            last_run::calls() - 3,
            charged,
            "the walk to a balance {depth} actions down"
        );
    }
}

#[test]
fn a_balance_is_charged_for_the_entry_it_carries() {
    // A commitment noting 3.9 MB leaves the balance, which the memo is too
    // small to keep, so the second check reads and pays for it again,
    // countersigned or not.
    let chain = chain_of(
        SPENDER,
        vec![
            Step::Commitment {
                second: 20,
                balance: "1000",
                note_bytes: 3_900_000,
            },
            spend(100, "1", "999"),
        ],
    );
    for chain in [
        chain.clone(),
        chain.into_iter().map(countersigned).collect(),
    ] {
        let balance = entry_bytes(&chain[1]).div_ceil(ENTRY_BYTES_PER_CHARGE);
        assert!(balance > 1, "{balance} charges");
        let top = newest(&chain);
        let served = serve(chain);
        assert_eq!(
            passes(&[check(&top, 200, 150), check(&top, 200, 150)]),
            [true, true]
        );
        assert_eq!(served.reads(), 3, "the link once, and the balance twice");
        assert_eq!(
            last_run::calls(),
            2 + 1 + 2 * (walking(&[64]) + balance),
            "two calls, the link, and two walks reading the balance"
        );
    }
}

#[test]
fn each_check_walks_its_own_period() {
    // Nothing of one walk is kept for the next, so a loop of checks pays for
    // every one. The records it reads are read once.
    let mut steps = vec![spend(10, "0", "1000")];
    steps.extend((100..105).map(|second| spend(second, "1", "999")));
    let chain = chain_of(SPENDER, steps);
    let top = newest(&chain);
    let served = serve(chain);
    run(&format!(
        "for i in 0..32 {{ {}; }} #{{}}",
        check(&top, 200, 150)
    ))
    .expect("the cool-downs run");
    assert_eq!(served.walks(), 32);
    assert_eq!(served.reads(), 2, "the link and the balance");
    assert_eq!(last_run::calls(), 32 + 2 + 32 * walking(&[64]));
}

/// The reads of a chain a run of checks makes before the budget refuses it,
/// when every check walks the same `asked` reads after a link read once.
fn reads_the_budget_reaches(asked: &[u32]) -> usize {
    let mut spent = 1;
    let mut reads = 0;
    loop {
        spent += 1;
        for take in asked {
            spent += walking(&[*take]);
            if spent > MAX_HOST_CALLS {
                return reads;
            }
            reads += 1;
        }
    }
}

/// A chain of a thousand blobs inside the window these checks read and a spend
/// on top, which a check walks to its `Dna` action in five reads.
fn a_long_period() -> (Vec<Record>, Vec<u32>) {
    let mut steps: Vec<Step> = blobs((1..=1000).map(|_| 500)).collect();
    steps.push(spend(501, "1", "1"));
    (chain_of(SPENDER, steps), vec![64, 128, 256, 512, 42])
}

#[test]
fn a_run_walking_long_periods_is_refused_by_their_length() {
    let (chain, asked) = a_long_period();
    let top = newest(&chain);
    let served = serve(chain);
    assert_judges_invalid(
        run(&format!(
            "for i in 0..64 {{ {}; }} #{{}}",
            check(&top, 2000, 1800)
        )),
        "which may make",
    );
    assert_eq!(served.walks(), reads_the_budget_reaches(&asked));
    assert_eq!(&served.asked()[..5], asked);
}

#[test]
fn a_walk_refused_inside_a_sort_is_the_last_one() {
    // Rhai's `sort` drops its comparator's error, so a refused walk that let a
    // smaller charge through after it would read the chain again on every
    // comparison left. A sorted array of a hundred takes 99 comparisons, more
    // than the budget pays for.
    let (chain, asked) = a_long_period();
    let script = format!(
        "let a = []; for i in 0..100 {{ a.push(i); }} a.sort(|x, y| {{ {}; 0 }}); #{{}}",
        check(&newest(&chain), 2000, 1800)
    );
    let served = serve(chain);
    assert_judges_invalid(run(&script), "which may make");
    assert_eq!(served.walks(), reads_the_budget_reaches(&asked));
}

#[test]
fn the_actions_a_walk_holds_count_against_the_run() {
    // Nine thousand actions in the window are past what the script leaves of
    // the memory budget; ten are not.
    let hold = holding_most_of_the_budget();
    for (in_window, refused) in [(10, false), (9_000, true)] {
        let mut steps = vec![spend(10, "0", "1000")];
        steps.extend(blobs((1..in_window).map(|_| 100)));
        steps.push(spend(101, "1", "999"));
        let chain = chain_of(SPENDER, steps);
        let script = format!("{hold} {}; #{{}}", check(&newest(&chain), 200, 150));
        serve(chain);
        let result = run(&script);
        if refused {
            assert_judges_invalid(result, "Memory limit exceeded");
        } else {
            result.expect("a short walk fits beside the script");
        }
    }
}

#[test]
fn a_balance_whose_read_could_not_complete_defers_whatever_the_run_spends_after() {
    // Rhai's `sort` drops that error, so the run walks the chain anew on every
    // comparison, and the run still ends deferred.
    let chain = chain_of(
        SPENDER,
        vec![spend(10, "0", "1000"), spend(100, "1", "999")],
    );
    let (balance, top) = (chain[1].action_address().clone(), newest(&chain));
    let served = serve_as(chain, usize::MAX, Some(balance));
    let script = format!(
        "let a = []; for i in 0..50 {{ a.push(i); }} a.sort(|x, y| {{ {}; 0 }}); #{{}}",
        check(&top, 200, 150)
    );
    let error = run(&script).expect_err("the balance could not be read");
    assert!(
        is_deferrable_host_error(&error),
        "a fetch this node could not complete is not a verdict: {error:?}"
    );
    assert!(served.walks() > 1, "{} walks", served.walks());
}

#[test]
fn a_read_of_the_chain_that_could_not_complete_defers() {
    // The second read, which the walk needs to reach the balance below the
    // window's hundred spends.
    let mut steps = vec![spend(10, "0", "1000")];
    steps.extend((100..200).map(|second| spend(second, "1", "1000")));
    let chain = chain_of(SPENDER, steps);
    let top = newest(&chain);
    serve_as(chain, 1, None);
    let error = run(&format!("{}; #{{}}", check(&top, 300, 250)))
        .expect_err("the second read could not complete");
    assert!(
        is_deferrable_host_error(&error),
        "a fetch this node could not complete is not a verdict: {error:?}"
    );
}
