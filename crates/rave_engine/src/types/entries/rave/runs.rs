use super::RAVE;
use crate::helper_fn::{ChainSource, ChainWalk};
use crate::types::entries::DeclaredEntryType;
use crate::utils::deterministic_error;
use hdi::prelude::*;
use serde::de::IgnoredAny;
use std::collections::BTreeSet;

/// The RAVEs on an executor's chain, newest first, read only as far back as a
/// rule asks. Each run's agreement is read without decoding the rest of it, and
/// only where each run sits is kept, so passing over the runs of other
/// agreements costs their bytes once and holds nothing of them.
pub struct Runs<S> {
    walk: ChainWalk<S>,
    /// How far down the walk runs have been looked for.
    read: usize,
    /// Each run found so far: its place on the walk, its time and the
    /// agreement it ran.
    found: Vec<(usize, Timestamp, ActionHash)>,
}

/// The agreement a RAVE ran, read without decoding the rest of the entry. Its
/// fields are `RAVE`'s, in `RAVE`'s order: an entry encoded as an array or as a
/// map keyed by field index then reads the same field here as it does there.
#[derive(Debug, Deserialize)]
struct Ran {
    #[serde(rename = "code_template")]
    _code_template: IgnoredAny,
    smart_agreement: ActionHash,
    #[serde(rename = "required_inputs")]
    _required_inputs: IgnoredAny,
    #[serde(rename = "output")]
    _output: IgnoredAny,
    #[serde(rename = "global_definition")]
    _global_definition: IgnoredAny,
    #[serde(rename = "lane_definitions")]
    _lane_definitions: IgnoredAny,
    #[serde(rename = "executed_timestamp")]
    _executed_timestamp: IgnoredAny,
}

impl<S: ChainSource> Runs<S> {
    pub fn new(walk: ChainWalk<S>) -> Self {
        Self {
            walk,
            read: 0,
            found: Vec::new(),
        }
    }

    pub fn walk(&mut self) -> &mut ChainWalk<S> {
        &mut self.walk
    }

    /// The newest run of `agreement`, with its action hash. A chain that never
    /// ran it is walked to its start.
    pub fn latest(&mut self, agreement: &ActionHash) -> ExternResult<Option<(ActionHash, RAVE)>> {
        let mut next = 0;
        loop {
            let fetched = if next == self.found.len() {
                let Some(record) = self.find_next(Stop::Never)? else {
                    return Ok(None);
                };
                Some(record)
            } else {
                None
            };
            let (at, _, ran) = self.found[next].clone();
            if ran == *agreement {
                return self.run(at, fetched).map(Some);
            }
            next += 1;
        }
    }

    /// Every run of `agreement` at or after `since`, newest first. The walk
    /// stops at the first action older than `since`.
    pub fn since(
        &mut self,
        agreement: &ActionHash,
        since: Timestamp,
    ) -> ExternResult<Vec<(ActionHash, RAVE)>> {
        let mut runs = Vec::new();
        let mut next = 0;
        loop {
            let fetched = if next == self.found.len() {
                let Some(record) = self.find_next(Stop::Older(since))? else {
                    return Ok(runs);
                };
                Some(record)
            } else {
                None
            };
            let (at, time, ran) = self.found[next].clone();
            if time < since {
                return Ok(runs);
            }
            if ran == *agreement {
                runs.push(self.run(at, fetched)?);
            }
            next += 1;
        }
    }

    /// The newest run of each agreement on the chain, newest first. Walks to
    /// the start.
    pub fn latest_of_each(&mut self) -> ExternResult<Vec<(ActionHash, RAVE)>> {
        self.newest_of_each_down_to(0)
    }

    /// The newest run of each agreement at or above sequence `seq`, newest
    /// first.
    pub fn newest_of_each_down_to(&mut self, seq: u32) -> ExternResult<Vec<(ActionHash, RAVE)>> {
        while self.find_next(Stop::Below(seq))?.is_some() {}
        let mut seen = BTreeSet::new();
        let mut newest = Vec::new();
        for (at, _, agreement) in self.found.clone() {
            if self.walk.seq_at(at).is_some_and(|at| at < seq) {
                break;
            }
            if seen.insert(agreement) {
                newest.push(self.run(at, None)?);
            }
        }
        Ok(newest)
    }

    /// Reads down to the next run, unless the walk first reaches where `stop`
    /// says. Answers the run's record, for its reader to decode or let go.
    fn find_next(&mut self, stop: Stop) -> ExternResult<Option<Record>> {
        loop {
            if let Stop::Below(seq) = stop {
                if self.walk.seq_at(self.read).is_none_or(|at| at < seq) {
                    return Ok(None);
                }
            }
            let Some(action) = self.walk.action(self.read)? else {
                return Ok(None);
            };
            if let Stop::Older(since) = stop {
                // A step back in time below this stop is left to `latest`, read
                // for the predecessor in the same validation, which reads on
                // past it to the agreement's previous run.
                if action.action().timestamp() < since {
                    return Ok(None);
                }
            }
            let is_run = RAVE::is_declared_by(action.action());
            let time = action.action().timestamp();
            let at = self.read;
            if is_run {
                let record = self.walk.record(at)?;
                self.found.push((at, time, agreement_ran(&record)?));
                self.read += 1;
                return Ok(Some(record));
            }
            self.read += 1;
        }
    }

    /// The run at `at`, decoded from `fetched` or fetched again.
    fn run(&mut self, at: usize, fetched: Option<Record>) -> ExternResult<(ActionHash, RAVE)> {
        let record = match fetched {
            Some(record) => record,
            None => self.walk.record(at)?,
        };
        Ok((record.action_address().clone(), RAVE::try_from(&record)?))
    }
}

/// Where a search for the next run stops short of the chain's start.
#[derive(Clone, Copy)]
enum Stop {
    Never,
    Older(Timestamp),
    Below(u32),
}

/// The agreement the RAVE `record` commits ran.
fn agreement_ran(record: &Record) -> ExternResult<ActionHash> {
    let Some(Entry::App(bytes)) = record.entry().as_option() else {
        return Err(deterministic_error!(
            "The RAVE at {} carries no entry",
            record.action_address()
        ));
    };
    holochain_serialized_bytes::decode::<_, Ran>(bytes.bytes())
        .map(|ran| ran.smart_agreement)
        .map_err(|e| {
            deterministic_error!(
                "The RAVE at {} names no agreement: {e}",
                record.action_address()
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::helper_fn::AuthorsChain;
    use crate::test_support::chain::{serve_chains, Reads, TestChain};
    use crate::types::{RAVEInput, RAVEInputHandler, RAVEOutput, UnitMap};
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;

    fn executor() -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![7; 36])
    }

    fn agreement(seed: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![seed; 36])
    }

    fn micros(at: i64) -> Timestamp {
        Timestamp::from_micros(at)
    }

    fn run_of(agreement: ActionHash, limit: &str) -> Entry {
        Entry::try_from(rave_of(agreement, limit)).expect("serialize a run")
    }

    fn rave_of(agreement: ActionHash, limit: &str) -> RAVE {
        RAVE {
            code_template: ActionHash::from_raw_36(vec![3; 36]),
            smart_agreement: agreement,
            required_inputs: Box::new(RAVEInput::new(
                RAVEInputHandler::new(),
                RAVEInputHandler::new(),
            )),
            output: Box::new(RAVEOutput {
                credit_limit: Some(UnitMap::from(vec![(0, limit)])),
                ..Default::default()
            }),
            global_definition: ActionHash::from_raw_36(vec![4; 36]),
            lane_definitions: vec![],
            executed_timestamp: micros(0),
        }
    }

    /// The runs below an action at `at` on top of `chain`, served by the host.
    fn runs_below(chain: TestChain, at: Timestamp) -> (Runs<crate::helper_fn::Activity>, Reads) {
        let below = chain.next(
            at,
            ActionData::Dna(DnaData {
                dna_hash: DnaHash::from_raw_36(vec![0xdd; 36]),
            }),
        );
        let mut mock = MockHdkT::new();
        let reads = serve_chains(&mut mock, vec![chain], vec![]);
        set_hdk(mock);
        (Runs::new(AuthorsChain::below(&below)), reads)
    }

    fn limit_of(run: Option<(ActionHash, RAVE)>) -> Option<UnitMap> {
        run.and_then(|(_, rave)| rave.output.credit_limit.clone())
    }

    #[test]
    fn the_latest_run_of_an_agreement_is_found_past_runs_of_others() {
        let mut chain = TestChain::new(executor());
        chain.push_entry::<RAVE>(micros(1), run_of(agreement(1), "1"));
        chain.push_entry::<RAVE>(micros(2), run_of(agreement(1), "2"));
        chain.push_entry::<RAVE>(micros(3), run_of(agreement(2), "3"));
        chain.fill(2, micros(4));
        let (mut runs, _) = runs_below(chain, micros(5));

        assert_eq!(
            limit_of(runs.latest(&agreement(1)).expect("a walk")),
            Some(UnitMap::from(vec![(0, "2")]))
        );
        assert_eq!(
            limit_of(runs.latest(&agreement(2)).expect("a walk")),
            Some(UnitMap::from(vec![(0, "3")]))
        );
        assert!(runs.latest(&agreement(9)).expect("a walk").is_none());
    }

    #[test]
    fn runs_since_a_time_stop_at_the_first_older_action() {
        let mut chain = TestChain::new(executor());
        chain.push_entry::<RAVE>(micros(1), run_of(agreement(1), "1"));
        chain.fill(1, micros(5));
        chain.push_entry::<RAVE>(micros(6), run_of(agreement(1), "6"));
        chain.push_entry::<RAVE>(micros(7), run_of(agreement(2), "7"));
        chain.push_entry::<RAVE>(micros(8), run_of(agreement(1), "8"));
        let (mut runs, reads) = runs_below(chain, micros(9));

        let since: Vec<Option<UnitMap>> = runs
            .since(&agreement(1), micros(6))
            .expect("a walk")
            .into_iter()
            .map(|run| limit_of(Some(run)))
            .collect();
        assert_eq!(
            since,
            vec![
                Some(UnitMap::from(vec![(0, "8")])),
                Some(UnitMap::from(vec![(0, "6")]))
            ]
        );
        assert_eq!(
            reads.counts().1,
            3,
            "the three runs above the cut, each read once, and none below it"
        );
    }

    fn encoded<T: Serialize + std::fmt::Debug>(field: &T) -> Vec<u8> {
        holochain_serialized_bytes::encode(field).expect("encode a field")
    }

    /// `rave` as an array of its fields, or as a map keyed by their index: both
    /// decode as the same `RAVE`.
    fn by_position(rave: &RAVE, keyed: bool) -> Entry {
        let fields = [
            encoded(&rave.code_template),
            encoded(&rave.smart_agreement),
            encoded(&rave.required_inputs),
            encoded(&rave.output),
            encoded(&rave.global_definition),
            encoded(&rave.lane_definitions),
            encoded(&rave.executed_timestamp),
        ];
        let mut bytes = vec![if keyed { 0x87 } else { 0x97 }];
        for (index, field) in fields.into_iter().enumerate() {
            if keyed {
                bytes.push(index as u8);
            }
            bytes.extend(field);
        }
        Entry::App(AppEntryBytes(SerializedBytes::from(UnsafeBytes::from(
            bytes,
        ))))
    }

    #[test]
    fn a_run_encoded_by_field_position_reads_as_the_agreement_it_ran() {
        let rave = rave_of(agreement(1), "1");
        for keyed in [true, false] {
            let entry = by_position(&rave, keyed);
            assert_eq!(RAVE::try_from(&entry).expect("a RAVE"), rave);
            let mut chain = TestChain::new(executor());
            chain.push_entry::<RAVE>(micros(1), entry);
            let (mut runs, _) = runs_below(chain, micros(2));
            assert!(runs.latest(&agreement(1)).expect("a walk").is_some());
            assert!(runs.latest(&rave.code_template).expect("a walk").is_none());
        }
    }

    #[test]
    fn a_chain_without_a_run_of_the_agreement_is_walked_to_its_start() {
        let mut chain = TestChain::new(executor());
        chain.fill(200, micros(1));
        let (mut runs, reads) = runs_below(chain, micros(2));

        assert!(runs.latest(&agreement(1)).expect("a walk").is_none());
        assert_eq!(reads.counts(), (3, 0, 0));
    }
}
