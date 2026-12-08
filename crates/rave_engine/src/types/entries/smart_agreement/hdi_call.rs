use crate::helper_fn::{is_app_entry_or_link, read_chain, walk_authors_chain};
use crate::rhai_engine::host_calls::{self, Walk};
use crate::types::entries::parked_link::ParkedLink;
use crate::types::entries::{Accept, Commitment, DeclaredEntryType};
use crate::utils::deterministic_error;
use hdi::prelude::*;
use hdk::prelude::QueryFilter;
use serde_json::Value;

/// The most queries one walk runs: each passes over the whole walk, whose charge
/// covers its length once.
pub const MAX_HDK_QUERIES: usize = 8;

/// The most entry types, and the most action types, one query names: each action
/// it passes over is compared with every one.
pub const MAX_QUERY_TYPES: usize = 16;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum HdiCall {
    MustGetEntry(EntryHash),
    MustGetAction(ActionHash),
    MustGetValidRecord(ActionHash),
    MustGetAgentActivity(AgentPubKey, hdk::prelude::ChainFilter, TransformInput),
    MustGetSelfActivity(MustGetSelfActivity),
}

impl HdiCall {
    /// Why the walk this call makes takes no actions, runs more queries than
    /// [`MAX_HDK_QUERIES`], or names more types in one than [`MAX_QUERY_TYPES`],
    /// if it does.
    pub fn exceeds_bounds(&self) -> Option<String> {
        let (limit, transformer) = match self {
            HdiCall::MustGetAgentActivity(_, filter, transformer) => {
                (&filter.limit_conditions, transformer)
            }
            HdiCall::MustGetSelfActivity(input) => (&input.limit_conditions, &input.transformer),
            HdiCall::MustGetEntry(_)
            | HdiCall::MustGetAction(_)
            | HdiCall::MustGetValidRecord(_) => return None,
        };
        takes_nothing(limit).or_else(|| transformer.exceeds_bounds())
    }

    /// What this call reads, charged to the budget [`host_calls::budgeted`]
    /// runs it under: by a validator judging `action`, or by the executor when
    /// there is none.
    pub(crate) fn collect(&self, action: Option<&Action>) -> ExternResult<Value> {
        match self {
            HdiCall::MustGetEntry(hash) => weighed(&host_calls::entry(hash)?),
            HdiCall::MustGetAction(hash) => weighed(&host_calls::action(hash)?),
            HdiCall::MustGetValidRecord(hash) => weighed(&host_calls::record(hash)?),
            HdiCall::MustGetAgentActivity(agent, filter, transformer) => {
                let top = host_calls::action(&filter.chain_top)?;
                // The host waits for a chain top it cannot find on the chain
                // it walks, and validation would wait with it.
                if top.action().author() != agent {
                    return Err(deterministic_error!(
                        "A query names a chain top another agent wrote"
                    ));
                }
                let filter = walk_filter(filter.chain_top.clone(), filter.limit_conditions.clone());
                let (walk, activity) = host_calls::query_walk(top.action().action_seq(), || {
                    read_chain(agent.clone(), filter)
                })?;
                transformer.transform(walk, activity)
            }
            HdiCall::MustGetSelfActivity(input) => match action {
                Some(action) => input.collect_in_integrity(action),
                None => input.collect_in_coordinator(),
            },
        }
    }
}

/// `Take(0)` is documented invalid, and the host answers it with an error
/// validation reads as a fetch to retry. An `UntilHash` or an `UntilTimestamp`
/// past the chain head is too, and is not refused: it still leaves a RAVE
/// retrying rather than warranting its executor.
fn takes_nothing(limit: &LimitConditions) -> Option<String> {
    matches!(limit, LimitConditions::Take(0))
        .then(|| "takes no actions, which the host refuses to walk".to_string())
}

/// A walk carries no cached entries: what it is charged covers its actions,
/// and a cached entry can be megabytes the charge never sees.
fn walk_filter(chain_top: ActionHash, limit_conditions: LimitConditions) -> ChainFilter {
    ChainFilter {
        chain_top,
        limit_conditions,
        include_cached_entries: false,
    }
}

/// `value` as JSON, refused once the budget's memory is spent.
fn weighed(value: &impl Serialize) -> ExternResult<Value> {
    let value = serde_json::to_value(value).map_err(|e| deterministic_error!("{e}"))?;
    host_calls::hold("a query's answer")?;
    Ok(value)
}

fn values_of<T: Serialize>(items: &[T]) -> ExternResult<Value> {
    items
        .iter()
        .map(weighed)
        .collect::<ExternResult<_>>()
        .map(Value::Array)
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct MustGetSelfActivity {
    pub chain_top: Option<ActionHash>,
    pub limit_conditions: LimitConditions,
    transformer: TransformInput,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum ReturnType {
    RegisterAgentActivity,
    // Converts RegisterAgentActivity to Record
    Record,
    // Count the number of actions
    Count,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum UnitEntryType {
    Commitment,
    Accept,
    ParkedSpend,
}

impl UnitEntryType {
    /// `ParkedSpend` last: telling one asks the host.
    const ALL: [UnitEntryType; 3] = [
        UnitEntryType::Commitment,
        UnitEntryType::Accept,
        UnitEntryType::ParkedSpend,
    ];

    /// Telling a parked link asks the host, whose failure is returned rather
    /// than read as a mismatch.
    fn matches(&self, activity: &AgentActivity) -> ExternResult<bool> {
        let action = activity.action.action();
        Ok(match self {
            UnitEntryType::ParkedSpend => ParkedLink::from_action(action)?.is_some(),
            UnitEntryType::Commitment => Commitment::is_declared_by(action),
            UnitEntryType::Accept => Accept::is_declared_by(action),
        })
    }

    /// The activity matching any of `filter_types`, or all of it when there are
    /// none. Each type is tried once, however often the list names it.
    fn filter_multiple(
        filter_types: &[UnitEntryType],
        activity: Vec<AgentActivity>,
    ) -> ExternResult<Vec<AgentActivity>> {
        if filter_types.is_empty() {
            return Ok(activity);
        }
        let named: Vec<UnitEntryType> = Self::ALL
            .into_iter()
            .filter(|kind| filter_types.contains(kind))
            .collect();
        let mut matching = Vec::new();
        for a in activity {
            for kind in &named {
                if kind.matches(&a)? {
                    matching.push(a);
                    break;
                }
            }
        }
        Ok(matching)
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct TransformInput {
    /// An action is kept when any of these keeps it, or always when there are
    /// none, once and in the walk's order.
    pub hdk_queries: Vec<QueryFilter>,
    pub filter_entry_type: Vec<UnitEntryType>,
    pub return_type: ReturnType,
}

impl TransformInput {
    fn exceeds_bounds(&self) -> Option<String> {
        if self.hdk_queries.len() > MAX_HDK_QUERIES {
            return Some(format!(
                "runs {} queries over its walk, and a walk runs at most {MAX_HDK_QUERIES}",
                self.hdk_queries.len()
            ));
        }
        self.hdk_queries.iter().find_map(|query| {
            let named = [
                query.entry_type.as_ref().map(Vec::len),
                query.action_type.as_ref().map(Vec::len),
            ]
            .into_iter()
            .flatten()
            .max()
            .unwrap_or(0);
            (named > MAX_QUERY_TYPES).then(|| {
                format!(
                    "names {named} types in one query, and a query names at most {MAX_QUERY_TYPES}"
                )
            })
        })
    }

    fn transform(&self, mut walk: Walk, activity: Vec<AgentActivity>) -> ExternResult<Value> {
        let activity = self.queried(activity);
        let activity = UnitEntryType::filter_multiple(&self.filter_entry_type, activity)?;
        match self.return_type {
            ReturnType::Record => values_of(&walk.records(&activity, is_app_entry_or_link)?),
            ReturnType::Count => Ok(Value::Number(activity.len().into())),
            ReturnType::RegisterAgentActivity => values_of(&activity),
        }
    }

    fn queried(&self, activity: Vec<AgentActivity>) -> Vec<AgentActivity> {
        if self.hdk_queries.is_empty() {
            return activity;
        }
        let mut kept = vec![false; activity.len()];
        let listed: Vec<Listed> = activity
            .iter()
            .enumerate()
            .map(|(at, activity)| Listed { at, activity })
            .collect();
        for query in &self.hdk_queries {
            for listed in query.filter_actions(listed.clone()) {
                kept[listed.at] = true;
            }
        }
        activity
            .into_iter()
            .zip(kept)
            .filter_map(|(activity, kept)| kept.then_some(activity))
            .collect()
    }
}

impl MustGetSelfActivity {
    fn collect_in_integrity(&self, action: &Action) -> ExternResult<Value> {
        let chain_top = action
            .prev_action()
            .ok_or(deterministic_error!(
                "MustGetSelfActivity: prev_action is None"
            ))?
            .clone();
        let filter = walk_filter(chain_top, self.limit_conditions.clone());
        let (walk, activity) =
            host_calls::query_walk(action.action_seq().saturating_sub(1), || {
                walk_authors_chain(action.author(), filter)
            })?;
        self.transformer.transform(walk, activity)
    }

    fn collect_in_coordinator(&self) -> ExternResult<Value> {
        let (chain_top, top_seq) = match &self.chain_top {
            Some(chain_top) => (
                chain_top.clone(),
                host_calls::action(chain_top)?.action().action_seq(),
            ),
            None => {
                let query = hdk::prelude::query(QueryFilter::new().descending())?;
                let head = query
                    .first()
                    .ok_or(wasm_error!("unable to get chain top"))?;
                (head.action_address().clone(), head.action().action_seq())
            }
        };
        let filter = walk_filter(chain_top, self.limit_conditions.clone());
        let (walk, activity) = host_calls::query_walk(top_seq, || {
            read_chain(hdk::prelude::agent_info()?.agent_initial_pubkey, filter)
        })?;
        self.transformer.transform(walk, activity)
    }
}

/// One action of a walk, borrowed, for a query to keep or pass over.
#[derive(Clone)]
struct Listed<'a> {
    at: usize,
    activity: &'a AgentActivity,
}

impl ActionHashedContainer for Listed<'_> {
    fn action(&self) -> &Action {
        self.activity.action.action()
    }

    fn action_hash(&self) -> &ActionHash {
        self.activity.action.action_address()
    }
}

impl ActionSequenceAndHash for Listed<'_> {
    fn action_seq(&self) -> u32 {
        self.activity.action.action().action_seq()
    }

    fn address(&self) -> &ActionHash {
        self.activity.action.action_address()
    }
}

#[cfg(test)]
mod must_get_self_activity_tests {
    use super::*;

    #[test]
    fn a_host_that_cannot_tell_a_parked_spend_is_a_host_error() {
        let mut mock = ::hdk::prelude::MockHdkT::new();
        mock.expect_zome_info()
            .returning(|_| Err(crate::test_errors::host_error()));
        ::hdk::hdk::set_hdk(mock);
        let create_link = Action {
            header: ActionHeader {
                author: AgentPubKey::from_raw_36(vec![7; 36]),
                timestamp: Timestamp::from_micros(0),
                action_seq: 3,
                prev_action: Some(ActionHash::from_raw_36(vec![9; 36])),
            },
            data: ActionData::CreateLink(CreateLinkData {
                base_address: ActionHash::from_raw_36(vec![1; 36]).into(),
                target_address: AgentPubKey::from_raw_36(vec![2; 36]).into(),
                zome_index: ZomeIndex(0),
                link_type: LinkType(0),
                tag: LinkTag::new([]),
            }),
        };
        let activity = AgentActivity {
            action: SignedHashed::with_presigned(
                ActionHashed::from_content_sync(create_link),
                Signature([0; 64]),
            ),
            cached_entry: None,
        };

        let error = UnitEntryType::filter_multiple(&[UnitEntryType::ParkedSpend], vec![activity])
            .expect_err("the link type could not be resolved");

        assert!(crate::utils::is_deferrable_host_error(&error), "{error:?}");
    }
}

#[cfg(test)]
mod query_budget_tests {
    use super::*;
    use crate::rhai_engine::host_calls::{
        last_run, ENTRY_BYTES_PER_CHARGE, MAX_HOST_CALLS, WALK_ACTIONS_PER_CHARGE,
    };
    use crate::rhai_engine::memory::{self, peak};
    use crate::rhai_engine::tests::zome_info;
    use crate::rhai_engine::MAX_RUN_BYTES;
    use crate::types::entries::smart_agreement::{DataFetchInstruction, InputRules, Instruction};
    use crate::utils::{invalid_or_host_error, is_deferrable_host_error};
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    fn author() -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![40; 36])
    }

    fn signed(seq: u32, prev: Option<ActionHash>, data: ActionData) -> SignedActionHashed {
        signed_as(author(), seq, prev, data)
    }

    fn signed_by(author: u8, seq: u32, prev: Option<ActionHash>) -> SignedActionHashed {
        signed_as(
            AgentPubKey::from_raw_36(vec![author; 36]),
            seq,
            prev,
            app_entry(seq),
        )
    }

    fn signed_as(
        author: AgentPubKey,
        seq: u32,
        prev: Option<ActionHash>,
        data: ActionData,
    ) -> SignedActionHashed {
        SignedActionHashed::new_unchecked(
            Action {
                header: ActionHeader {
                    author,
                    timestamp: Timestamp::from_micros(seq as i64),
                    action_seq: seq,
                    prev_action: prev,
                },
                data,
            },
            Signature([0; 64]),
        )
    }

    fn app_entry(seq: u32) -> ActionData {
        ActionData::Create(CreateData {
            entry_type: EntryType::App(AppEntryDef {
                entry_index: 0.into(),
                zome_index: 0.into(),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::from_raw_36(vec![seq as u8; 36]),
        })
    }

    fn unparked_link(_: u32) -> ActionData {
        ActionData::CreateLink(CreateLinkData {
            base_address: ActionHash::from_raw_36(vec![1; 36]).into(),
            target_address: AgentPubKey::from_raw_36(vec![2; 36]).into(),
            zome_index: ZomeIndex(0),
            link_type: LinkType(0),
            tag: LinkTag::new([]),
        })
    }

    /// A chain of `len` actions, oldest first: its first action, then one of
    /// `each` for every later one.
    fn chain(len: u32, each: fn(u32) -> ActionData) -> Vec<SignedActionHashed> {
        let mut chain: Vec<SignedActionHashed> = Vec::new();
        for seq in 0..len {
            let prev = chain.last().map(|top| top.action_address().clone());
            let data = if seq == 0 {
                ActionData::Dna(DnaData {
                    dna_hash: DnaHash::from_raw_36(vec![0; 36]),
                })
            } else {
                each(seq)
            };
            chain.push(signed(seq, prev, data));
        }
        chain
    }

    /// An action at `seq` whose predecessors are not served, so a walk from it
    /// hands back only itself however long it is charged as.
    fn lone_top(seq: u32) -> SignedActionHashed {
        signed(
            seq,
            Some(ActionHash::from_raw_36(vec![9; 36])),
            app_entry(seq),
        )
    }

    fn top(chain: &[SignedActionHashed]) -> ActionHash {
        chain.last().expect("a chain").action_address().clone()
    }

    /// What serving costs: the walks asked for and the filters they named, the
    /// records read, and the links whose type was asked of the zome.
    struct Served {
        walks: Arc<Mutex<Vec<ChainFilter>>>,
        reads: Arc<AtomicUsize>,
        typed: Arc<AtomicUsize>,
    }

    /// Serves `actions` by hash, a walk from any of them back as far as its
    /// `Take` and the served actions reach, newest first, and each one's record
    /// with an entry of `entry_bytes`.
    fn serve(actions: Vec<SignedActionHashed>, entry_bytes: usize) -> Served {
        let served = Served {
            walks: Arc::new(Mutex::new(Vec::new())),
            reads: Arc::new(AtomicUsize::new(0)),
            typed: Arc::new(AtomicUsize::new(0)),
        };
        let by_hash: Arc<BTreeMap<ActionHash, SignedActionHashed>> = Arc::new(
            actions
                .into_iter()
                .map(|action| (action.action_address().clone(), action))
                .collect(),
        );
        let mut mock = MockHdkT::new();
        let actions = by_hash.clone();
        mock.expect_must_get_action().returning(move |input| {
            actions
                .get(&input.0)
                .cloned()
                .ok_or_else(|| wasm_error!("no such action"))
        });
        let (walks, actions) = (served.walks.clone(), by_hash.clone());
        mock.expect_must_get_agent_activity()
            .returning(move |input| {
                walks
                    .lock()
                    .expect("no walk panicked")
                    .push(input.chain_filter.clone());
                let limit = match input.chain_filter.limit_conditions {
                    LimitConditions::Take(n) => n as usize,
                    _ => usize::MAX,
                };
                let mut activity = Vec::new();
                let mut at = Some(input.chain_filter.chain_top.clone());
                while let Some(action) = at.take().and_then(|hash| actions.get(&hash)) {
                    activity.push(AgentActivity {
                        action: action.clone(),
                        cached_entry: None,
                    });
                    if activity.len() < limit {
                        at = action.action().prev_action().cloned();
                    }
                }
                Ok(activity)
            });
        let (reads, actions) = (served.reads.clone(), by_hash);
        mock.expect_must_get_valid_record().returning(move |input| {
            reads.fetch_add(1, Ordering::Relaxed);
            let action = actions
                .get(&input.0)
                .cloned()
                .ok_or_else(|| wasm_error!("no such record"))?;
            let entry = Entry::App(AppEntryBytes(SerializedBytes::from(UnsafeBytes::from(
                vec![7u8; entry_bytes],
            ))));
            Ok(Record::new(action, RecordEntry::Present(entry)))
        });
        mock.expect_must_get_entry().returning(move |_| {
            Ok(EntryHashed::from_content_sync(Entry::App(AppEntryBytes(
                SerializedBytes::from(UnsafeBytes::from(vec![7u8; entry_bytes])),
            ))))
        });
        let typed = served.typed.clone();
        mock.expect_zome_info().returning(move |_| {
            typed.fetch_add(1, Ordering::Relaxed);
            Ok(zome_info())
        });
        set_hdk(mock);
        served
    }

    fn walks(served: &Served) -> Vec<ChainFilter> {
        served.walks.lock().expect("no walk panicked").clone()
    }

    fn transform(hdk_queries: Vec<QueryFilter>, return_type: ReturnType) -> TransformInput {
        TransformInput {
            hdk_queries,
            filter_entry_type: Vec::new(),
            return_type,
        }
    }

    fn walk_from(chain_top: ActionHash, transformer: TransformInput) -> HdiCall {
        HdiCall::MustGetAgentActivity(
            author(),
            ChainFilter::new(chain_top).include_cached_entries(),
            transformer,
        )
    }

    fn counting_from(chain_top: ActionHash) -> HdiCall {
        walk_from(chain_top, transform(Vec::new(), ReturnType::Count))
    }

    fn rules(calls: Vec<HdiCall>) -> InputRules {
        InputRules(
            calls
                .into_iter()
                .enumerate()
                .map(|(at, call)| DataFetchInstruction {
                    name: format!("query_{at}"),
                    instruction: Instruction::Query(call),
                })
                .collect(),
        )
    }

    fn read(calls: Vec<HdiCall>) -> ExternResult<BTreeMap<String, Value>> {
        rules(calls).query_inputs_in_coordinator()
    }

    /// What a walk to the action at `seq` is charged for its actions.
    fn walking_to(seq: u32) -> usize {
        (seq as usize + 1).div_ceil(WALK_ACTIONS_PER_CHARGE)
    }

    fn assert_refused(result: ExternResult<BTreeMap<String, Value>>, reason: &str) {
        let error = result.expect_err("the budget refuses it");
        assert!(!is_deferrable_host_error(&error), "{error:?}");
        match invalid_or_host_error(error) {
            Ok(ValidateCallbackResult::Invalid(refusal)) => {
                assert!(refusal.contains(reason), "{refusal}")
            }
            other => panic!("expected Invalid, got {other:?}"),
        }
    }

    #[test]
    fn a_walk_is_charged_for_its_chain_top_and_its_length() {
        let top = lone_top(199);
        serve(vec![top.clone()], 0);

        read(vec![counting_from(top.action_address().clone())]).expect("inside the budget");

        assert_eq!(last_run::calls(), 1 + walking_to(199));
    }

    #[test]
    fn a_walk_past_the_budget_is_refused_before_the_host_walks_it() {
        let top = lone_top((MAX_HOST_CALLS * WALK_ACTIONS_PER_CHARGE) as u32);
        let served = serve(vec![top.clone()], 0);

        assert_refused(
            read(vec![counting_from(top.action_address().clone())]),
            "a query walking a chain",
        );
        assert!(walks(&served).is_empty());
    }

    #[test]
    fn an_agreements_queries_share_one_budget() {
        let seq = (600 * WALK_ACTIONS_PER_CHARGE - 1) as u32;
        let top = lone_top(seq);
        serve(vec![top.clone()], 0);
        read(vec![counting_from(top.action_address().clone())]).expect("one walk fits");

        let served = serve(vec![top.clone()], 0);
        assert_refused(
            read(vec![
                counting_from(top.action_address().clone()),
                counting_from(top.action_address().clone()),
            ]),
            "a query walking a chain",
        );
        assert_eq!(
            walks(&served).len(),
            1,
            "the second is refused before it walks"
        );
    }

    #[test]
    fn an_agreements_queries_are_refused_inside_a_run() {
        let top = lone_top(199);
        let served = serve(vec![top.clone()], 0);
        host_calls::reset();
        memory::start_run();
        host_calls::charge_call("a script's call").expect("inside the budget");

        let refused = read(vec![counting_from(top.action_address().clone())]);
        let still_running = memory::running();
        memory::end_run();
        host_calls::reset();

        assert_refused(refused, "cannot be read inside a run");
        assert!(walks(&served).is_empty());
        assert_eq!(last_run::calls(), 1, "the run's budget was cleared");
        assert!(still_running, "the run was ended");
    }

    #[test]
    fn a_validator_charges_the_walk_to_the_action_before_the_one_it_judges() {
        serve(Vec::new(), 0);
        let judged = lone_top(64);
        let own_chain = HdiCall::MustGetSelfActivity(MustGetSelfActivity {
            chain_top: None,
            limit_conditions: LimitConditions::ToGenesis,
            transformer: transform(Vec::new(), ReturnType::Count),
        });

        rules(vec![own_chain])
            .query_inputs_in_integrity(judged.action(), |_| true)
            .expect("inside the budget");

        assert_eq!(last_run::calls(), walking_to(63));
    }

    #[test]
    fn a_walk_carries_no_cached_entries_whatever_its_filter_asks() {
        let chain = chain(3, app_entry);
        let served = serve(chain.clone(), 0);

        read(vec![counting_from(top(&chain))]).expect("a short walk");

        let walks = walks(&served);
        assert_eq!(walks.len(), 1);
        assert!(!walks[0].include_cached_entries);
    }

    #[test]
    fn queries_that_overlap_keep_each_action_once_in_the_walks_order() {
        let chain = chain(6, app_entry);
        let from = |start, end| {
            QueryFilter::new().sequence_range(
                ::hdk::prelude::ChainQueryFilterRange::ActionSeqRange(start, end),
            )
        };
        let queries = vec![from(1, 2), from(2, 4)];
        serve(chain.clone(), 0);

        let read = read(vec![
            walk_from(top(&chain), transform(queries.clone(), ReturnType::Count)),
            walk_from(
                top(&chain),
                transform(queries, ReturnType::RegisterAgentActivity),
            ),
        ])
        .expect("a short walk");

        assert_eq!(read["query_0"], Value::from(4));
        let newest_first: Vec<AgentActivity> = chain[1..=4]
            .iter()
            .cloned()
            .rev()
            .map(|action| AgentActivity {
                action,
                cached_entry: None,
            })
            .collect();
        assert_eq!(
            read["query_1"],
            serde_json::to_value(newest_first).expect("activity as JSON")
        );
    }

    #[test]
    fn a_record_answer_is_charged_for_the_entries_it_fetches() {
        let chain = chain(4, app_entry);
        let bytes = ENTRY_BYTES_PER_CHARGE + 1;
        let served = serve(chain.clone(), bytes);

        read(vec![walk_from(
            top(&chain),
            transform(Vec::new(), ReturnType::Record),
        )])
        .expect("inside the budget");

        assert_eq!(
            served.reads.load(Ordering::Relaxed),
            3,
            "the chain's app entries"
        );
        let entries = (3 * bytes - ENTRY_BYTES_PER_CHARGE).div_ceil(ENTRY_BYTES_PER_CHARGE);
        assert_eq!(last_run::calls(), 1 + walking_to(3) + entries);
    }

    #[test]
    fn an_entry_is_charged_for_its_size() {
        serve(Vec::new(), 3 * ENTRY_BYTES_PER_CHARGE + 1);

        read(vec![HdiCall::MustGetEntry(EntryHash::from_raw_36(vec![
            5;
            36
        ]))])
        .expect("inside the budget");

        assert_eq!(last_run::calls(), 4);
    }

    /// A walk's answer is built an action at a time, so its budget refuses it
    /// before it holds the whole of it as JSON.
    #[test]
    fn a_walks_answer_is_refused_as_it_is_built() {
        let chain = chain(20_000, app_entry);
        serve(chain.clone(), 0);
        let from = peak::watch();

        assert_refused(
            read(vec![walk_from(
                top(&chain),
                transform(Vec::new(), ReturnType::RegisterAgentActivity),
            )]),
            "a query's answer",
        );
        assert!(
            peak::above(from) < MAX_RUN_BYTES + (1 << 20),
            "held {} building the answer",
            peak::above(from)
        );
    }

    #[test]
    fn an_answer_past_the_memory_budget_is_refused() {
        let chain = chain(2, app_entry);
        serve(chain.clone(), 2 * 1024 * 1024);

        assert_refused(
            read(vec![HdiCall::MustGetValidRecord(top(&chain))]),
            "a query's answer",
        );
    }

    #[test]
    fn a_type_the_filter_names_over_and_over_is_tried_once() {
        let chain = chain(11, unparked_link);
        let served = serve(chain.clone(), 0);
        let mut transformer = transform(Vec::new(), ReturnType::Count);
        transformer.filter_entry_type = vec![UnitEntryType::ParkedSpend; 50];

        let read = read(vec![walk_from(top(&chain), transformer)]).expect("a short walk");

        assert_eq!(read["query_0"], Value::from(0));
        assert_eq!(served.typed.load(Ordering::Relaxed), 10, "once per link");
    }

    fn naming(entry_types: usize, action_types: usize) -> QueryFilter {
        let mut query = QueryFilter::new();
        for _ in 0..entry_types {
            query = query.entry_type(EntryType::AgentPubKey);
        }
        for _ in 0..action_types {
            query = query.action_type(ActionType::Create);
        }
        query
    }

    fn bounded(queries: Vec<QueryFilter>) -> Option<String> {
        limited(LimitConditions::ToGenesis, queries)
    }

    fn limited(limit: LimitConditions, queries: Vec<QueryFilter>) -> Option<String> {
        let own_chain = HdiCall::MustGetSelfActivity(MustGetSelfActivity {
            chain_top: None,
            limit_conditions: limit.clone(),
            transformer: transform(queries.clone(), ReturnType::Count),
        });
        let other_chain = HdiCall::MustGetAgentActivity(
            author(),
            ChainFilter {
                chain_top: ActionHash::from_raw_36(vec![3; 36]),
                limit_conditions: limit,
                include_cached_entries: false,
            },
            transform(queries, ReturnType::Count),
        );
        let (own, other) = (own_chain.exceeds_bounds(), other_chain.exceeds_bounds());
        assert_eq!(own, other, "both walks are bounded alike");
        own
    }

    #[test]
    fn a_walk_from_another_agents_action_is_refused_before_it_walks() {
        let foreign = signed_by(41, 7, Some(ActionHash::from_raw_36(vec![9; 36])));
        let served = serve(vec![foreign.clone()], 0);

        assert_refused(
            read(vec![counting_from(foreign.action_address().clone())]),
            "chain top another agent wrote",
        );
        assert!(walks(&served).is_empty());
    }

    /// The host answers a walk taking nothing with an error validation retries.
    #[test]
    fn a_walk_taking_no_actions_is_refused_when_written() {
        let refusal = limited(LimitConditions::Take(0), Vec::new()).expect("a take of 0");
        assert!(refusal.contains("takes no actions"), "{refusal}");
        assert_eq!(limited(LimitConditions::Take(1), Vec::new()), None);
    }

    #[test]
    fn a_walk_the_host_could_not_complete_is_retried() {
        let mut mock = MockHdkT::new();
        mock.expect_must_get_agent_activity()
            .returning(|_| Err(crate::test_errors::host_error()));
        set_hdk(mock);
        let own_chain = HdiCall::MustGetSelfActivity(MustGetSelfActivity {
            chain_top: None,
            limit_conditions: LimitConditions::ToGenesis,
            transformer: transform(Vec::new(), ReturnType::Count),
        });

        let error = rules(vec![own_chain])
            .query_inputs_in_integrity(lone_top(5).action(), |_| true)
            .expect_err("the walk did not complete");

        assert!(is_deferrable_host_error(&error), "{error:?}");
    }

    #[test]
    fn a_walk_runs_at_most_its_bound_of_queries() {
        assert_eq!(bounded(vec![QueryFilter::new(); MAX_HDK_QUERIES]), None);
        let refusal =
            bounded(vec![QueryFilter::new(); MAX_HDK_QUERIES + 1]).expect("one query too many");
        assert!(refusal.contains("runs 9 queries"), "{refusal}");
    }

    #[test]
    fn a_query_names_at_most_its_bound_of_types() {
        assert_eq!(
            bounded(vec![naming(MAX_QUERY_TYPES, MAX_QUERY_TYPES)]),
            None
        );
        for query in [
            naming(MAX_QUERY_TYPES + 1, 0),
            naming(0, MAX_QUERY_TYPES + 1),
        ] {
            let refusal = bounded(vec![QueryFilter::new(), query]).expect("one type too many");
            assert!(refusal.contains("names 17 types"), "{refusal}");
        }
    }

    #[test]
    fn a_rule_past_its_bounds_is_refused_by_name() {
        let past = rules(vec![walk_from(
            ActionHash::from_raw_36(vec![3; 36]),
            transform(
                vec![QueryFilter::new(); MAX_HDK_QUERIES + 1],
                ReturnType::Count,
            ),
        )]);
        let error = past.check_query_bounds().expect_err("nine queries");
        assert!(!is_deferrable_host_error(&error));
        assert!(
            error.to_string().contains("Query input query_0 runs 9"),
            "{error}"
        );

        let within = rules(vec![walk_from(
            ActionHash::from_raw_36(vec![3; 36]),
            transform(vec![QueryFilter::new(); MAX_HDK_QUERIES], ReturnType::Count),
        )]);
        assert!(within.check_query_bounds().is_ok());
    }
}
