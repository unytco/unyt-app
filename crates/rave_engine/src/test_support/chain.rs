//! Source chains a mocked host answers walks over the way Holochain does, and
//! counts of what a walk reads from them.

use crate::helper_fn::{ChainSource, ChainWalk, Next};
use crate::types::entries::DeclaredEntryType;
use hdi::prelude::*;
use hdk::prelude::{AgentInfo, ChainQueryFilter, MockHdkT};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// One author's chain, linked by hash from its `Dna` action up.
#[derive(Clone)]
pub struct TestChain {
    author: AgentPubKey,
    records: Vec<Record>,
}

impl TestChain {
    /// A chain holding only its `Dna` action, at time zero.
    pub fn new(author: AgentPubKey) -> Self {
        let dna = Action {
            header: ActionHeader {
                author: author.clone(),
                timestamp: Timestamp::from_micros(0),
                action_seq: 0,
                prev_action: None,
            },
            data: ActionData::Dna(DnaData {
                dna_hash: DnaHash::from_raw_36(vec![0xdd; 36]),
            }),
        };
        Self {
            author,
            records: vec![Record::new(signed(dna), RecordEntry::NA)],
        }
    }

    /// `records` on `author`'s chain in sequence order, each at its own time and
    /// with its own action data and entry. A record that already follows the
    /// top keeps its hash; any other is linked anew, so its hash changes.
    pub fn of(author: AgentPubKey, records: impl IntoIterator<Item = Record>) -> Self {
        let mut chain = Self::new(author);
        chain.extend(records);
        chain
    }

    /// [`Self::of`], on top of this chain.
    pub fn extend(&mut self, records: impl IntoIterator<Item = Record>) {
        let mut records: Vec<Record> = records.into_iter().collect();
        records.sort_by_key(|record| record.action().action_seq());
        for record in records {
            let header = self.next_header(record.action().timestamp());
            if record.action().header == header {
                self.records.push(record);
                continue;
            }
            let (signed, entry) = record.into_inner();
            self.push(header.timestamp, signed.action().data.clone(), entry);
        }
    }

    pub fn author(&self) -> &AgentPubKey {
        &self.author
    }

    pub fn len(&self) -> usize {
        self.records.len()
    }

    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }

    pub fn top(&self) -> &Record {
        self.records.last().expect("a chain holds its Dna action")
    }

    pub fn records(&self) -> &[Record] {
        &self.records
    }

    /// The header of the action that would follow the top, at `timestamp`.
    pub fn next_header(&self, timestamp: Timestamp) -> ActionHeader {
        let top = self.top();
        ActionHeader {
            author: self.author.clone(),
            timestamp,
            action_seq: top.action().action_seq() + 1,
            prev_action: Some(top.action_address().clone()),
        }
    }

    /// The action that would follow the top, at `timestamp`.
    pub fn next(&self, timestamp: Timestamp, data: ActionData) -> Action {
        Action {
            header: self.next_header(timestamp),
            data,
        }
    }

    pub fn push(&mut self, timestamp: Timestamp, data: ActionData, entry: RecordEntry) -> Record {
        let record = Record::new(signed(self.next(timestamp, data)), entry);
        self.records.push(record.clone());
        record
    }

    pub fn push_entry<T: DeclaredEntryType>(
        &mut self,
        timestamp: Timestamp,
        entry: Entry,
    ) -> Record {
        let create = create_of::<T>(&entry);
        self.push(
            timestamp,
            ActionData::Create(create),
            RecordEntry::Present(entry),
        )
    }

    /// `count` data blob creates at `timestamp`, whose records no walk fetches.
    pub fn fill(&mut self, count: usize, timestamp: Timestamp) {
        for _ in 0..count {
            let blob = ActionData::Create(CreateData {
                entry_type: EntryType::App(AppEntryDef {
                    entry_index: crate::types::entries::DataBlob::ENTRY_DEF_INDEX,
                    zome_index: 0.into(),
                    visibility: EntryVisibility::Public,
                }),
                entry_hash: EntryHash::from_raw_36(vec![0xbb; 36]),
            });
            let record = Record::new(signed(self.next(timestamp, blob)), RecordEntry::NA);
            self.records.push(record);
        }
    }

    /// What Holochain answers `filter` with: the chain from its top down,
    /// newest first, cut where the filter says.
    pub fn answer(&self, filter: &ChainFilter) -> Option<Vec<AgentActivity>> {
        let top = self
            .records
            .iter()
            .position(|record| record.action_address() == &filter.chain_top)?;
        let mut walk = self.records[..=top].iter().rev();
        let activity = |record: &Record| AgentActivity {
            action: record.signed_action().clone(),
            cached_entry: None,
        };
        Some(match &filter.limit_conditions {
            LimitConditions::ToGenesis => walk.map(activity).collect(),
            LimitConditions::Take(n) => walk.take(*n as usize).map(activity).collect(),
            LimitConditions::UntilHash(until) => {
                let mut answered = Vec::new();
                for record in walk.by_ref() {
                    answered.push(activity(record));
                    if record.action_address() == until {
                        return Some(answered);
                    }
                }
                return None;
            }
            LimitConditions::UntilTimestamp(until) => walk
                .take_while(|record| record.action().timestamp() >= *until)
                .map(activity)
                .collect(),
        })
    }
}

/// A chain read straight from memory, every record in it valid.
impl ChainSource for TestChain {
    fn actions(
        &mut self,
        top: &ActionHash,
        _top_seq: u32,
        take: u32,
    ) -> ExternResult<Vec<SignedActionHashed>> {
        Ok(self
            .answer(&ChainFilter::take(top.clone(), take))
            .unwrap_or_default()
            .into_iter()
            .map(|activity| activity.action)
            .collect())
    }

    fn actions_down_to(
        &mut self,
        top: &ActionHash,
        _top_seq: u32,
        bottom: &ActionHash,
        _bottom_seq: u32,
    ) -> ExternResult<Vec<SignedActionHashed>> {
        self.answer(&ChainFilter::until_hash(top.clone(), bottom.clone()))
            .map(|activity| {
                activity
                    .into_iter()
                    .map(|activity| activity.action)
                    .collect()
            })
            .ok_or_else(|| {
                wasm_error!(WasmErrorInner::HostShortCircuit(
                    b"the chain holds no such action".to_vec()
                ))
            })
    }

    fn record(&mut self, action: &SignedActionHashed) -> ExternResult<Record> {
        self.records
            .iter()
            .find(|record| record.action_address() == action.action_address())
            .cloned()
            .ok_or_else(|| wasm_error!(WasmErrorInner::Host("not on the chain".to_string())))
    }
}

impl TestChain {
    pub fn walk(&self) -> ChainWalk<TestChain> {
        let top = self.top();
        ChainWalk::new(
            self.clone(),
            self.author.clone(),
            true,
            Some(Next {
                hash: top.action_address().clone(),
                seq: top.action().action_seq(),
                no_later_than: None,
            }),
        )
    }
}

/// `action` with `change` made to it, keeping its hash.
pub fn altered(
    action: &SignedActionHashed,
    change: impl FnOnce(&mut ActionHeader),
) -> SignedActionHashed {
    let mut changed = action.action().clone();
    change(&mut changed.header);
    SignedActionHashed::with_presigned(
        ActionHashed::with_pre_hashed(changed, action.action_address().clone()),
        action.signature().clone(),
    )
}

fn signed(action: Action) -> SignedActionHashed {
    SignedActionHashed::new_unchecked(action, Signature([0; 64]))
}

fn create_of<T: DeclaredEntryType>(entry: &Entry) -> CreateData {
    CreateData {
        entry_type: EntryType::App(AppEntryDef {
            entry_index: T::ENTRY_DEF_INDEX,
            zome_index: 0.into(),
            visibility: EntryVisibility::Public,
        }),
        entry_hash: EntryHash::with_data_sync(entry),
    }
}

/// How many times each read the walks make reached the host.
#[derive(Clone, Default)]
pub struct Reads {
    activity: Arc<AtomicUsize>,
    records: Arc<AtomicUsize>,
    actions: Arc<AtomicUsize>,
    queries: Arc<AtomicUsize>,
    rows: Arc<AtomicUsize>,
}

impl Reads {
    /// Activity reads, record reads and action reads, in that order.
    pub fn counts(&self) -> (usize, usize, usize) {
        (
            self.activity.load(Ordering::SeqCst),
            self.records.load(Ordering::SeqCst),
            self.actions.load(Ordering::SeqCst),
        )
    }

    /// Queries of the calling agent's own chain, and the records they answered
    /// with, in that order.
    pub fn queries(&self) -> (usize, usize) {
        (
            self.queries.load(Ordering::SeqCst),
            self.rows.load(Ordering::SeqCst),
        )
    }
}

/// Serves `chain` as the calling agent's own: `agent_info` names its top as
/// the chain head, and `query` reads it the way the host does before the call
/// writes anything.
pub fn serve_own_chain(mock: &mut MockHdkT, chain: TestChain) -> Reads {
    serve_own_chain_mid_call(mock, chain, 0)
}

/// [`serve_own_chain`] during a zome call that wrote the last `written` records
/// of `chain`, which `query` answers after the committed ones and oldest first,
/// as Holochain does, whatever order its filter asks for.
pub fn serve_own_chain_mid_call(mock: &mut MockHdkT, chain: TestChain, written: usize) -> Reads {
    let reads = Reads::default();
    let top = chain.top().signed_action().clone();
    let author = chain.author().clone();
    mock.expect_agent_info().returning(move |_| {
        Ok(AgentInfo::new(
            author.clone(),
            (
                top.action_address().clone(),
                top.action().action_seq(),
                top.action().timestamp(),
            ),
        ))
    });
    let (counted, rows) = (reads.queries.clone(), reads.rows.clone());
    mock.expect_query()
        .returning(move |filter: ChainQueryFilter| {
            counted.fetch_add(1, Ordering::SeqCst);
            let (committed, wrote) = chain.records().split_at(chain.len() - written);
            let mut records = committed.to_vec();
            if filter.order_descending {
                records.reverse();
            }
            records.extend_from_slice(wrote);
            let mut records = filter.filter_records(records);
            if !filter.include_entries {
                records = records
                    .into_iter()
                    .map(|record| Record::new(record.signed_action().clone(), RecordEntry::NA))
                    .collect();
            }
            rows.fetch_add(records.len(), Ordering::SeqCst);
            Ok(records)
        });
    reads
}

/// Answers activity reads of `chains` the way Holochain does, and record and
/// action reads of their records and of `others`. A read of a single action
/// in `others`, the read a validator makes of a source it consumes, is
/// answered with that action. Anything else is a dependency the host cannot
/// resolve.
pub fn serve_chains(
    mock: &mut MockHdkT,
    chains: Vec<TestChain>,
    others: Vec<(ActionHash, Record)>,
) -> Reads {
    let reads = Reads::default();
    let mut records: HashMap<ActionHash, Record> = others.into_iter().collect();
    for chain in &chains {
        for record in chain.records() {
            records.insert(record.action_address().clone(), record.clone());
        }
    }
    let records = Arc::new(records);
    let unresolved = || {
        wasm_error!(WasmErrorInner::HostShortCircuit(
            b"an unresolved dependency".to_vec()
        ))
    };

    let counted = reads.activity.clone();
    let sources = records.clone();
    mock.expect_must_get_agent_activity()
        .returning(move |input: MustGetAgentActivityInput| {
            counted.fetch_add(1, Ordering::SeqCst);
            if let Some(chain) = chains.iter().find(|chain| chain.author() == &input.author) {
                return chain.answer(&input.chain_filter).ok_or_else(unresolved);
            }
            let filter = &input.chain_filter;
            match (&filter.limit_conditions, sources.get(&filter.chain_top)) {
                (LimitConditions::UntilHash(until), Some(source))
                    if until == &filter.chain_top && source.action().author() == &input.author =>
                {
                    Ok(vec![AgentActivity {
                        action: source.signed_action().clone(),
                        cached_entry: None,
                    }])
                }
                _ => Err(unresolved()),
            }
        });
    let counted = reads.records.clone();
    let held = records.clone();
    mock.expect_must_get_valid_record()
        .returning(move |input: MustGetValidRecordInput| {
            counted.fetch_add(1, Ordering::SeqCst);
            held.get(&input.0).cloned().ok_or_else(unresolved)
        });
    let counted = reads.actions.clone();
    mock.expect_must_get_action()
        .returning(move |input: MustGetActionInput| {
            counted.fetch_add(1, Ordering::SeqCst);
            records
                .get(&input.0)
                .map(|record| record.signed_action().clone())
                .ok_or_else(unresolved)
        });
    reads
}
