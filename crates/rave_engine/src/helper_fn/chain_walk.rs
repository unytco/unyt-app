use hdi::prelude::*;
use hdk::prelude::{agent_info, query, ChainQueryFilter, ChainQueryFilterRange};

/// Actions a walk's first read asks for. Each read after asks for twice the
/// last, so a walk that stops early reads one small batch and one that runs
/// deep makes a read per doubling of its depth. Holochain answers every read by
/// scanning the chain below its top, so the number of reads is what a deep
/// walk costs the host.
pub const WALK_BATCH: u32 = 64;

/// Where a walk reads an author's chain from.
pub trait ChainSource {
    /// Up to `take` actions, newest first, starting at `top`, the action at
    /// `top_seq`.
    fn actions(
        &mut self,
        top: &ActionHash,
        top_seq: u32,
        take: u32,
    ) -> ExternResult<Vec<SignedActionHashed>>;

    /// The actions from `top`, at `top_seq`, down to `bottom`, at `bottom_seq`,
    /// newest first.
    fn actions_down_to(
        &mut self,
        top: &ActionHash,
        top_seq: u32,
        bottom: &ActionHash,
        bottom_seq: u32,
    ) -> ExternResult<Vec<SignedActionHashed>>;

    fn record(&mut self, action: &SignedActionHashed) -> ExternResult<Record>;
}

/// An author's chain as validation reads it: its actions from agent activity,
/// each record fetched valid.
pub struct Activity {
    author: AgentPubKey,
}

impl ChainSource for Activity {
    #[allow(
        clippy::disallowed_methods,
        reason = "a judging walk refuses what follows a CloseChain itself, and a reading walk reads the chain as it stands"
    )]
    fn actions(
        &mut self,
        top: &ActionHash,
        _top_seq: u32,
        take: u32,
    ) -> ExternResult<Vec<SignedActionHashed>> {
        Ok(
            must_get_agent_activity(self.author.clone(), ChainFilter::take(top.clone(), take))?
                .into_iter()
                .map(|activity| activity.action)
                .collect(),
        )
    }

    #[allow(
        clippy::disallowed_methods,
        reason = "a judging walk refuses what follows a CloseChain itself, and a reading walk reads the chain as it stands"
    )]
    fn actions_down_to(
        &mut self,
        top: &ActionHash,
        _top_seq: u32,
        bottom: &ActionHash,
        _bottom_seq: u32,
    ) -> ExternResult<Vec<SignedActionHashed>> {
        Ok(must_get_agent_activity(
            self.author.clone(),
            ChainFilter::until_hash(top.clone(), bottom.clone()),
        )?
        .into_iter()
        .map(|activity| activity.action)
        .collect())
    }

    fn record(&mut self, action: &SignedActionHashed) -> ExternResult<Record> {
        must_get_valid_record(action.action_address().clone())
    }
}

/// The calling agent's own chain, as a zome call reads it.
pub struct OwnChain;

impl ChainSource for OwnChain {
    fn actions(
        &mut self,
        _top: &ActionHash,
        top_seq: u32,
        take: u32,
    ) -> ExternResult<Vec<SignedActionHashed>> {
        own_range((top_seq + 1).saturating_sub(take), top_seq)
    }

    fn actions_down_to(
        &mut self,
        _top: &ActionHash,
        top_seq: u32,
        _bottom: &ActionHash,
        bottom_seq: u32,
    ) -> ExternResult<Vec<SignedActionHashed>> {
        own_range(bottom_seq, top_seq)
    }

    fn record(&mut self, action: &SignedActionHashed) -> ExternResult<Record> {
        let seq = action.action().action_seq();
        query(
            ChainQueryFilter::new()
                .sequence_range(ChainQueryFilterRange::ActionSeqRange(seq, seq))
                .include_entries(true),
        )?
        .into_iter()
        .find(|record| record.action_address() == action.action_address())
        .ok_or_else(|| {
            wasm_error!(WasmErrorInner::Host(format!(
                "The chain holds no record at {}",
                action.action_address()
            )))
        })
    }
}

/// The calling agent's actions from sequence `low` to `high`, newest first.
fn own_range(low: u32, high: u32) -> ExternResult<Vec<SignedActionHashed>> {
    let range = ChainQueryFilterRange::ActionSeqRange(low, high);
    let mut actions: Vec<SignedActionHashed> =
        query(ChainQueryFilter::new().sequence_range(range))?
            .into_iter()
            .map(|record| record.signed_action)
            .collect();
    // Holochain answers what the calling zome call wrote after the committed
    // records, oldest first, whatever order the filter asks for.
    actions.sort_unstable_by_key(|action| std::cmp::Reverse(action.action().action_seq()));
    Ok(actions)
}

pub(crate) struct Next {
    pub(crate) hash: ActionHash,
    pub(crate) seq: u32,
    /// The time of the action read before it, which it may not be later than.
    pub(crate) no_later_than: Option<Timestamp>,
}

/// A read the host answers out of order or short defers. Time order is checked
/// here because Holochain checks it only where it stores the record. Only what
/// the walk has read is checked.
pub struct ChainWalk<S> {
    source: S,
    author: AgentPubKey,
    refuses_close: bool,
    /// The sequence of the walk's first action.
    top_seq: Option<u32>,
    /// Actions the next read asks for, short of what [`Self::asking`] caps.
    batch: u32,
    /// The most actions one read asks for.
    most: u32,
    walked: Vec<SignedActionHashed>,
    next: Option<Next>,
}

/// The walk validation judges an action by.
pub type AuthorsChain = ChainWalk<Activity>;

impl AuthorsChain {
    /// The chain below `action`, refusing a `CloseChain` it reaches: Holochain
    /// refuses an action after a close only where agent activity is held, and a
    /// record authority accepts it. The ledger walk that stops above a close
    /// stops at a record fetched valid, which was refused in turn if it
    /// followed one.
    pub fn below(action: &Action) -> Self {
        Self::new(
            Activity {
                author: action.author().clone(),
            },
            action.author().clone(),
            true,
            action.prev_action().map(|prev| Next {
                hash: prev.clone(),
                seq: action.action_seq().saturating_sub(1),
                no_later_than: Some(action.timestamp()),
            }),
        )
    }

    /// `top`'s author's chain from `top` down, refused as [`Self::below`]
    /// refuses it.
    pub fn through(top: &SignedActionHashed) -> Self {
        Self::from_top(top, true)
    }

    /// `top`'s author's chain from `top` down, read like any other chain, a
    /// `CloseChain` included.
    pub fn reading_from(top: &SignedActionHashed) -> Self {
        Self::from_top(top, false)
    }

    fn from_top(top: &SignedActionHashed, refuses_close: bool) -> Self {
        let author = top.action().author().clone();
        Self::new(
            Activity {
                author: author.clone(),
            },
            author,
            refuses_close,
            Some(Next {
                hash: top.action_address().clone(),
                seq: top.action().action_seq(),
                no_later_than: None,
            }),
        )
    }
}

impl ChainWalk<OwnChain> {
    /// The calling agent's chain from its head down.
    pub fn own() -> ExternResult<Self> {
        let agent = agent_info()?;
        let (head, seq, _) = agent.chain_head;
        Ok(Self::own_at(agent.agent_initial_pubkey, head, seq))
    }

    /// The calling agent's chain from the action at `seq` down, or `None`
    /// when the chain holds none there.
    pub fn own_from(seq: u32) -> ExternResult<Option<Self>> {
        let at = query(
            ChainQueryFilter::new().sequence_range(ChainQueryFilterRange::ActionSeqRange(seq, seq)),
        )?;
        Ok(at.first().map(|record| {
            Self::own_at(
                record.action().author().clone(),
                record.action_address().clone(),
                seq,
            )
        }))
    }

    fn own_at(author: AgentPubKey, top: ActionHash, seq: u32) -> Self {
        Self::new(
            OwnChain,
            author,
            false,
            Some(Next {
                hash: top,
                seq,
                no_later_than: None,
            }),
        )
    }
}

impl<S: ChainSource> ChainWalk<S> {
    pub(crate) fn new(
        source: S,
        author: AgentPubKey,
        refuses_close: bool,
        next: Option<Next>,
    ) -> Self {
        Self {
            source,
            author,
            refuses_close,
            top_seq: next.as_ref().map(|next| next.seq),
            batch: WALK_BATCH,
            most: u32::MAX,
            walked: Vec::new(),
            next,
        }
    }

    pub fn author(&self) -> &AgentPubKey {
        &self.author
    }

    /// Actions the walk's next read asks for, or `None` once it has read to
    /// the chain's first action.
    pub fn next_read(&self) -> Option<u32> {
        self.next.as_ref().map(|next| self.asking(next))
    }

    /// This walk, each read asking for at most `most` actions. A reader that is
    /// charged for each read before it is made pays for at most this many
    /// actions it does not use.
    pub fn in_reads_of_at_most(mut self, most: u32) -> Self {
        self.most = most;
        self
    }

    /// Actions the read from `next` asks for: the batch, but never more than
    /// the chain holds from `next` to its start.
    fn asking(&self, next: &Next) -> u32 {
        self.batch.min(self.most).min(next.seq.saturating_add(1))
    }

    /// This walk, its first read asking for every action down to the chain's
    /// start. Holochain answers any read by scanning the chain below its top,
    /// so a reader that always reads to the start pays for one scan rather
    /// than one per batch.
    pub fn in_one_read(mut self) -> Self {
        if let Some(seq) = self.top_seq {
            self.batch = seq.saturating_add(1);
        }
        self
    }

    /// How many actions the walk has read.
    pub fn read(&self) -> usize {
        self.walked.len()
    }

    /// The sequence of the `at`th action down the walk, known without reading
    /// it, or `None` past the chain's first action.
    pub fn seq_at(&self, at: usize) -> Option<u32> {
        self.top_seq?.checked_sub(u32::try_from(at).ok()?)
    }

    /// The `at`th action down the walk, the first being the newest, or `None`
    /// past the chain's first action.
    pub fn action(&mut self, at: usize) -> ExternResult<Option<&SignedActionHashed>> {
        while at >= self.walked.len() {
            if !self.read_on()? {
                return Ok(None);
            }
        }
        Ok(self.walked.get(at))
    }

    pub fn record(&mut self, at: usize) -> ExternResult<Record> {
        let Some(action) = self.action(at)?.cloned() else {
            return Err(wasm_error!(WasmErrorInner::Host(format!(
                "The chain holds no action {at} down"
            ))));
        };
        self.source.record(&action)
    }

    /// Reads on down to `bottom`, the action at `bottom_seq`, in one read the
    /// host bounds by it, unless the walk has read that far already.
    pub fn read_down_to(&mut self, bottom: &ActionHash, bottom_seq: u32) -> ExternResult<()> {
        let Some(next) = &self.next else {
            return Ok(());
        };
        if next.seq < bottom_seq {
            return Ok(());
        }
        let asked = next.seq - bottom_seq + 1;
        let batch = self
            .source
            .actions_down_to(&next.hash, next.seq, bottom, bottom_seq)?;
        let (read, after) = self.verified(batch, next, asked)?;
        self.walked.extend(read);
        self.next = after;
        Ok(())
    }

    /// Reads the next batch, or answers `false` past the chain's first action.
    /// A batch it refuses leaves the walk where it was, so reading on refuses
    /// it again rather than ending the walk there.
    fn read_on(&mut self) -> ExternResult<bool> {
        let Some(next) = &self.next else {
            return Ok(false);
        };
        let asked = self.asking(next);
        let batch = self.source.actions(&next.hash, next.seq, asked)?;
        let (read, after) = self.verified(batch, next, asked)?;
        self.walked.extend(read);
        self.next = after;
        self.batch = self.batch.saturating_mul(2);
        Ok(true)
    }

    /// `batch`, the answer to a read of `asked` actions, checked to continue
    /// the chain from `next`, and the action to read after it, if any.
    fn verified(
        &self,
        batch: Vec<SignedActionHashed>,
        next: &Next,
        asked: u32,
    ) -> ExternResult<(Vec<SignedActionHashed>, Option<Next>)> {
        if batch.is_empty() {
            return Err(out_of_order(&self.author, next, None));
        }
        let mut expected = Next {
            hash: next.hash.clone(),
            seq: next.seq,
            no_later_than: next.no_later_than,
        };
        let mut read = Vec::with_capacity(batch.len());
        for action in batch {
            if action.action_address() != &expected.hash {
                return Err(out_of_order(&self.author, &expected, Some(&action)));
            }
            if action.action().action_seq() != expected.seq
                || action.action().author() != &self.author
            {
                return Err(crate::utils::deterministic_error!(
                    "{} is sequence {} of {}'s chain, where {}'s chain holds it at {}",
                    action.action_address(),
                    action.action().action_seq(),
                    action.action().author(),
                    self.author,
                    expected.seq
                ));
            }
            let timestamp = action.action().timestamp();
            if let Some(later) = expected.no_later_than {
                if timestamp > later {
                    return Err(crate::utils::deterministic_error!(
                        "The author's chain runs back in time: {} at {timestamp} comes before an action at {later}",
                        action.action_address()
                    ));
                }
            }
            if self.refuses_close && matches!(action.action().data, ActionData::CloseChain(_)) {
                return Err(super::closed_chain());
            }
            let below = match (action.action().prev_action(), expected.seq.checked_sub(1)) {
                (None, None) => None,
                (Some(prev), Some(seq)) => Some(Next {
                    hash: prev.clone(),
                    seq,
                    no_later_than: Some(timestamp),
                }),
                (prev, _) => {
                    return Err(crate::utils::deterministic_error!(
                        "{} is sequence {} of {}'s chain, and {}",
                        action.action_address(),
                        expected.seq,
                        self.author,
                        if prev.is_some() {
                            "names an action before the chain's first"
                        } else {
                            "names no action before it"
                        }
                    ));
                }
            };
            read.push(action);
            let Some(below) = below else {
                return Ok((read, None));
            };
            expected = below;
        }
        if read.len() < asked as usize {
            return Err(out_of_order(&self.author, &expected, None));
        }
        Ok((read, Some(expected)))
    }
}

/// A read whose answer does not continue the chain where the walk stands is the
/// host's to answer again, never a verdict on the author.
fn out_of_order(author: &AgentPubKey, next: &Next, got: Option<&SignedActionHashed>) -> WasmError {
    wasm_error!(WasmErrorInner::Host(format!(
        "A walk of {author}'s chain asked for {} at {} and was answered with {:?}",
        next.hash,
        next.seq,
        got.map(|action| (action.action_address(), action.action().action_seq()))
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::chain::{altered, serve_chains, TestChain};
    use crate::types::entries::{Commitment, Proposal};
    use crate::types::Ledger;
    use crate::utils::is_deferrable_host_error;
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;

    fn author() -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![7; 36])
    }

    fn millis(ms: i64) -> Timestamp {
        Timestamp::from_micros(ms * 1000)
    }

    /// The walk below an action at `at` on top of `chain`, with the host serving
    /// `chain`.
    fn walking(
        chain: TestChain,
        at: Timestamp,
    ) -> (AuthorsChain, crate::test_support::chain::Reads) {
        let below = chain.next(
            at,
            ActionData::Dna(DnaData {
                dna_hash: DnaHash::from_raw_36(vec![0xdd; 36]),
            }),
        );
        let mut mock = MockHdkT::new();
        let reads = serve_chains(&mut mock, vec![chain], vec![]);
        set_hdk(mock);
        (AuthorsChain::below(&below), reads)
    }

    fn reason(error: WasmError) -> String {
        format!("{error:?}")
    }

    #[test]
    fn a_walk_reads_a_batch_only_once_its_reader_needs_it() {
        let mut chain = TestChain::new(author());
        chain.fill(200, millis(1));
        let (mut walk, reads) = walking(chain, millis(2));

        walk.action(0).expect("the first action");
        walk.action(WALK_BATCH as usize - 1)
            .expect("the batch's last");
        assert_eq!(reads.counts().0, 1);
        walk.action(WALK_BATCH as usize)
            .expect("the next batch's first");
        assert_eq!(reads.counts().0, 2);

        let mut at = 0;
        while walk.action(at).expect("a walk to genesis").is_some() {
            at += 1;
        }
        assert_eq!(at, 201, "every action and the Dna action");
        assert_eq!(reads.counts().0, 3, "batches of 64, 128 and the rest");
    }

    #[test]
    fn a_deep_walk_reads_once_per_doubling_of_its_depth() {
        let mut chain = TestChain::new(author());
        chain.fill(100_000, millis(1));
        let (mut walk, reads) = walking(chain, millis(2));

        assert!(walk.action(100_000).expect("the Dna action").is_some());
        assert_eq!(reads.counts().0, 11, "batches of 64 up to 65,536");
    }

    #[test]
    fn a_read_down_to_an_action_reads_once_and_no_further() {
        let mut chain = TestChain::new(author());
        chain.fill(300, millis(1));
        let bottom = chain.records()[10].action_address().clone();
        let (mut walk, reads) = walking(chain, millis(2));

        walk.read_down_to(&bottom, 10).expect("the bounded read");
        assert_eq!(
            walk.action(290)
                .expect("read already")
                .map(|action| action.action_address().clone()),
            Some(bottom)
        );
        assert_eq!(reads.counts().0, 1);
    }

    #[test]
    fn a_read_down_to_an_action_off_the_chain_defers() {
        let mut chain = TestChain::new(author());
        chain.fill(3, millis(1));
        let (mut walk, _) = walking(chain, millis(2));

        let unresolved = walk
            .read_down_to(&ActionHash::from_raw_36(vec![5; 36]), 1)
            .expect_err("the action is on no branch the walk reads");
        assert!(is_deferrable_host_error(&unresolved), "{unresolved:?}");
    }

    #[test]
    fn a_walk_refuses_a_chain_whose_time_runs_backwards() {
        let mut chain = TestChain::new(author());
        chain.fill(1, millis(40));
        chain.fill(1, millis(20));
        let (mut walk, _) = walking(chain, millis(50));

        walk.action(0).expect_err("the batch holds the step back");
        let refused = walk_to_the_end(&mut walk);
        assert!(!is_deferrable_host_error(&refused), "{refused:?}");
        assert!(reason(refused).contains("runs back in time"));
    }

    #[test]
    fn a_walk_refuses_an_action_later_than_the_one_it_judges() {
        let mut chain = TestChain::new(author());
        chain.fill(1, millis(40));
        let (mut walk, _) = walking(chain, millis(30));

        let refused = walk_to_the_end(&mut walk);
        assert!(reason(refused).contains("runs back in time"));
    }

    #[test]
    fn a_walk_allows_actions_at_one_time() {
        let mut chain = TestChain::new(author());
        chain.fill(3, millis(40));
        let (mut walk, _) = walking(chain, millis(40));

        assert!(walk.action(3).expect("the Dna action").is_some());
    }

    fn walk_to_the_end<S: ChainSource>(walk: &mut ChainWalk<S>) -> WasmError {
        let mut at = 0;
        loop {
            match walk.action(at) {
                Ok(Some(_)) => at += 1,
                Ok(None) => panic!("the walk reached genesis"),
                Err(error) => return error,
            }
        }
    }

    #[test]
    fn the_walk_that_judges_refuses_a_close_and_the_one_that_reads_passes_it() {
        let mut chain = TestChain::new(author());
        chain.push(
            millis(1),
            ActionData::CloseChain(CloseChainData { new_target: None }),
            RecordEntry::NA,
        );
        chain.fill(1, millis(2));
        let top = chain.top().clone();
        let (mut judging, _) = walking(chain, millis(3));

        let refused = walk_to_the_end(&mut judging);
        assert!(reason(refused).contains("nothing may follow its CloseChain"));

        let mut reading = AuthorsChain::reading_from(top.signed_action());
        assert!(reading
            .action(2)
            .expect("the walk reads the close")
            .is_some());
    }

    /// A host answering each read of `chain` with what `answer` makes of it.
    struct Answering {
        chain: TestChain,
        answer: fn(Vec<SignedActionHashed>) -> Vec<SignedActionHashed>,
    }

    impl ChainSource for Answering {
        fn actions(
            &mut self,
            top: &ActionHash,
            top_seq: u32,
            take: u32,
        ) -> ExternResult<Vec<SignedActionHashed>> {
            Ok((self.answer)(self.chain.actions(top, top_seq, take)?))
        }

        fn actions_down_to(
            &mut self,
            top: &ActionHash,
            top_seq: u32,
            bottom: &ActionHash,
            bottom_seq: u32,
        ) -> ExternResult<Vec<SignedActionHashed>> {
            Ok((self.answer)(
                self.chain
                    .actions_down_to(top, top_seq, bottom, bottom_seq)?,
            ))
        }

        fn record(&mut self, action: &SignedActionHashed) -> ExternResult<Record> {
            self.chain.record(action)
        }
    }

    /// The first action of a walk of 70 actions whose host answers as `answer`.
    fn first_answered_as(
        answer: fn(Vec<SignedActionHashed>) -> Vec<SignedActionHashed>,
    ) -> ExternResult<()> {
        let mut chain = TestChain::new(author());
        chain.fill(70, millis(1));
        let top = chain.top().clone();
        let mut walk = ChainWalk::new(
            Answering { chain, answer },
            author(),
            true,
            Some(Next {
                hash: top.action_address().clone(),
                seq: top.action().action_seq(),
                no_later_than: None,
            }),
        );
        walk.action(0).map(|_| ())
    }

    #[test]
    fn a_read_the_host_answers_out_of_order_short_or_empty_defers() {
        for answer in [
            |mut answer: Vec<SignedActionHashed>| {
                answer.reverse();
                answer
            },
            |answer: Vec<SignedActionHashed>| answer[..2].to_vec(),
            |_| Vec::new(),
        ] {
            let deferred = first_answered_as(answer).expect_err("the answer is not the chain");
            assert!(is_deferrable_host_error(&deferred), "{deferred:?}");
        }
    }

    #[test]
    fn an_action_that_does_not_continue_its_authors_chain_is_refused() {
        for answer in [
            |mut answer: Vec<SignedActionHashed>| {
                answer[1] = altered(&answer[1], |header| header.action_seq += 1);
                answer
            },
            |mut answer: Vec<SignedActionHashed>| {
                answer[1] = altered(&answer[1], |header| {
                    header.author = AgentPubKey::from_raw_36(vec![8; 36])
                });
                answer
            },
        ] {
            let refused = first_answered_as(answer).expect_err("the chain is malformed");
            assert!(!is_deferrable_host_error(&refused), "{refused:?}");
            assert!(reason(refused).contains("chain holds it at"));
        }
    }

    /// Every action of a walk of `fill` actions over the `Dna` action, its host
    /// answering as `answer`, or the error that ends it.
    fn walked_through(
        fill: usize,
        answer: fn(Vec<SignedActionHashed>) -> Vec<SignedActionHashed>,
    ) -> ExternResult<usize> {
        let mut chain = TestChain::new(author());
        chain.fill(fill, millis(1));
        let top = chain.top().clone();
        let mut walk = ChainWalk::new(
            Answering { chain, answer },
            author(),
            true,
            Some(Next {
                hash: top.action_address().clone(),
                seq: top.action().action_seq(),
                no_later_than: None,
            }),
        );
        let mut at = 0;
        while walk.action(at)?.is_some() {
            at += 1;
        }
        Ok(at)
    }

    #[test]
    fn a_walk_ends_only_at_a_first_action_that_names_none_before_it() {
        assert_eq!(walked_through(3, |answer| answer).expect("a chain"), 4);
        for (answer, refusal) in [
            (
                (|mut answer: Vec<SignedActionHashed>| {
                    answer[1] = altered(&answer[1], |header| header.prev_action = None);
                    answer
                }) as fn(Vec<SignedActionHashed>) -> Vec<SignedActionHashed>,
                "names no action before it",
            ),
            (
                |mut answer: Vec<SignedActionHashed>| {
                    let first = answer.len() - 1;
                    answer[first] = altered(&answer[first], |header| {
                        header.prev_action = Some(ActionHash::from_raw_36(vec![4; 36]))
                    });
                    answer
                },
                "names an action before the chain's first",
            ),
        ] {
            let refused = walked_through(3, answer).expect_err("the chain is malformed");
            assert!(!is_deferrable_host_error(&refused), "{refused:?}");
            assert!(reason(refused).contains(refusal));
        }
    }

    #[test]
    fn a_walk_in_one_read_reads_the_whole_chain_at_once() {
        let mut chain = TestChain::new(author());
        chain.fill(200, millis(1));
        let (walk, reads) = walking(chain, millis(2));
        let mut walk = walk.in_one_read();

        assert!(walk.action(200).expect("the Dna action").is_some());
        assert!(walk.action(201).expect("past the start").is_none());
        assert_eq!(reads.counts().0, 1);
    }

    fn proposal_entry() -> Entry {
        Entry::try_from(Proposal {
            proposed_amount: Default::default(),
            counterparty: AgentPubKey::from_raw_36(vec![8; 36]),
            payload: Default::default(),
            timestamp: millis(1),
            previous_proposal_hash: None,
            ledger: Ledger::new(vec![(0, "1")], vec![], vec![], vec![]),
            fee: Default::default(),
            global_definition: ActionHash::from_raw_36(vec![9; 36]),
            lane_definitions: vec![],
        })
        .expect("serialize a proposal")
    }

    #[test]
    fn the_previous_ledger_is_the_newest_carriers_and_no_other_record_is_read() {
        let mut chain = TestChain::new(author());
        chain.push_entry::<Commitment>(
            millis(1),
            Entry::try_from(Commitment {
                proposal: None,
                committed_amount: Default::default(),
                fee: Default::default(),
                counterparty: AgentPubKey::from_raw_36(vec![8; 36]),
                payload: Default::default(),
                ledger: Ledger::new(vec![(0, "2")], vec![], vec![], vec![]),
                timestamp: millis(1),
                global_definition: ActionHash::from_raw_36(vec![9; 36]),
                lane_definitions: vec![],
            })
            .expect("serialize a commitment"),
        );
        chain.push_entry::<Proposal>(millis(2), proposal_entry());
        chain.fill(5, millis(3));
        let (mut walk, reads) = walking(chain, millis(4));

        assert_eq!(
            Ledger::on_chain(&mut walk).expect("a ledger"),
            Ledger::new(vec![(0, "1")], vec![], vec![], vec![])
        );
        assert_eq!(reads.counts(), (1, 1, 0));
    }

    #[test]
    fn a_chain_with_no_carrier_starts_from_the_empty_ledger() {
        let mut chain = TestChain::new(author());
        chain.fill(5, millis(1));
        let (mut walk, reads) = walking(chain, millis(2));

        assert_eq!(
            Ledger::on_chain(&mut walk).expect("a ledger"),
            Ledger::empty()
        );
        assert_eq!(reads.counts(), (1, 0, 0));
    }
}
