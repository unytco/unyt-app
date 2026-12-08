//! Alice commits to Bob at `COMMITTED`, and Bob's chain ends in his closing
//! summary and close at `CLOSED`, unless a test says otherwise.

use crate::test_support::chain::{serve_chains, Reads, TestChain};
use crate::types::entries::global::global_definition::fixture::global_definition_ext;
use crate::types::entries::migration::close::ClosingStateSummary;
use crate::types::entries::{
    Accept, Commitment, DeclaredEntryType, GlobalDefinition, LaneDefinition,
    MeasurementUnitProperties, MonetaryUnitProperties, Reject, RejectHash, UnitDefinition,
    UnytType,
};
use crate::types::{Ledger, Payload, UnitIndexMap, UnitMap};
use ::hdk::hdk::set_hdk;
use ::hdk::prelude::MockHdkT;
use hdi::prelude::*;
use std::collections::BTreeMap;
use zfuel::fuel::Precision;

pub const ALICE: u8 = 1;
pub const BOB: u8 = 2;
pub const CAROL: u8 = 3;
const PROGENITOR: u8 = 4;

pub const COMMITTED: i64 = 100;
pub const ANSWERED: i64 = 150;
pub const CLOSED: i64 = 200;
pub const BEFORE: i64 = 50;

pub fn agent(seed: u8) -> AgentPubKey {
    AgentPubKey::from_raw_32(vec![seed; 32])
}

/// `seed`'s key with location bytes that do not follow from its core.
pub fn mislocated(seed: u8) -> AgentPubKey {
    let mut bytes = agent(seed).get_raw_39().to_vec();
    bytes[38] ^= 1;
    AgentPubKey::from_raw_39(bytes)
}

/// The agent key whose 32 byte core is `hash`'s.
pub fn key_of<T: HashType>(hash: &HoloHash<T>) -> AgentPubKey {
    AgentPubKey::from_raw_32(hash.get_raw_32().to_vec())
}

pub fn millis(ms: i64) -> Timestamp {
    Timestamp::from_micros(ms * 1000)
}

pub fn another_commitment() -> ActionHash {
    ActionHash::from_raw_32(vec![9; 32])
}

pub fn creating<T: DeclaredEntryType>() -> ActionData {
    ActionData::Create(CreateData {
        entry_type: EntryType::App(AppEntryDef {
            entry_index: T::ENTRY_DEF_INDEX,
            zome_index: 0.into(),
            visibility: EntryVisibility::Public,
        }),
        entry_hash: EntryHash::from_raw_36(vec![0xcc; 36]),
    })
}

/// The progenitor's definitions: the global one defines monetary units 0 and
/// 2 and measurement unit 1, and a lane monetary unit 3.
pub struct Definitions {
    pub chain: TestChain,
    pub global: ActionHash,
    pub lane: ActionHash,
}

fn definitions() -> Definitions {
    let mut chain = TestChain::new(agent(PROGENITOR));
    let mut unit = |unit_type: UnytType| -> ActionHashB64 {
        let definition = UnitDefinition {
            unit_type,
            ..UnitDefinition::default()
        };
        chain
            .push_entry::<UnitDefinition>(
                millis(1),
                Entry::try_from(definition).expect("a unit definition"),
            )
            .action_address()
            .clone()
            .into()
    };
    let monetary = || UnytType::MonetaryUnit(MonetaryUnitProperties::default());
    let base = unit(monetary());
    let measured = unit(UnytType::MeasurementUnit(MeasurementUnitProperties {
        precision: Precision::DEFAULT,
    }));
    let asked = unit(monetary());
    let laned = unit(monetary());
    let mut global = global_definition_ext(vec![]);
    let lane = LaneDefinition {
        service_units: UnitIndexMap(BTreeMap::from([("3".to_string(), laned)])),
        ..global.lane_def.clone()
    };
    let lane = chain
        .push_entry::<LaneDefinition>(millis(1), Entry::try_from(lane).expect("a lane"))
        .action_address()
        .clone();
    global.lane_def.service_units = UnitIndexMap(BTreeMap::from([
        ("0".to_string(), base),
        ("1".to_string(), measured),
        ("2".to_string(), asked),
    ]));
    let global = chain
        .push_entry::<GlobalDefinition>(
            millis(1),
            Entry::try_from(GlobalDefinition::from(global)).expect("a global definition"),
        )
        .action_address()
        .clone();
    Definitions {
        chain,
        global,
        lane,
    }
}

/// `commitment` is Alice's first commitment to Bob.
pub struct Victim {
    pub chain: TestChain,
    pub commitment: ActionHash,
    pub definitions: Definitions,
}

impl Victim {
    pub fn commits(&mut self, amount: UnitMap) -> ActionHash {
        self.commits_at(COMMITTED, amount)
    }

    pub fn commits_at(&mut self, ms: i64, amount: UnitMap) -> ActionHash {
        commit_to(&mut self.chain, &self.definitions, agent(BOB), amount, ms)
    }

    pub fn commits_to(&mut self, counterparty: AgentPubKey, amount: UnitMap) -> ActionHash {
        commit_to(
            &mut self.chain,
            &self.definitions,
            counterparty,
            amount,
            COMMITTED,
        )
    }
}

pub fn victim(amount: UnitMap) -> Victim {
    victim_at(COMMITTED, amount)
}

pub fn victim_at(ms: i64, amount: UnitMap) -> Victim {
    let definitions = definitions();
    let mut chain = TestChain::new(agent(ALICE));
    chain.fill(2, millis(10));
    let commitment = commit_to(&mut chain, &definitions, agent(BOB), amount, ms);
    Victim {
        chain,
        commitment,
        definitions,
    }
}

fn commit_to(
    chain: &mut TestChain,
    definitions: &Definitions,
    counterparty: AgentPubKey,
    amount: UnitMap,
    ms: i64,
) -> ActionHash {
    let commitment = Commitment {
        proposal: None,
        committed_amount: amount,
        fee: UnitMap::from(vec![(0, "1")]),
        counterparty,
        payload: Payload::None,
        ledger: Ledger::empty(),
        timestamp: millis(ms - 1),
        global_definition: definitions.global.clone(),
        lane_definitions: vec![definitions.lane.clone()],
    };
    chain
        .push_entry::<Commitment>(
            millis(ms),
            Entry::try_from(commitment).expect("a commitment"),
        )
        .action_address()
        .clone()
}

pub fn a_victim() -> Victim {
    victim(UnitMap::from(vec![(0, "-10")]))
}

pub fn accept_of(commitment: &ActionHash) -> Entry {
    Entry::try_from(Accept {
        commitment: commitment.clone(),
        accepted_amount: UnitMap::new(),
        fee: UnitMap::new(),
        counterparty: agent(ALICE),
        payload: Payload::None,
        ledger: Ledger::empty(),
        timestamp: millis(COMMITTED),
        global_definition: another_commitment(),
        lane_definitions: vec![],
    })
    .expect("an accept")
}

pub fn reject_of(hash: RejectHash) -> Entry {
    Entry::try_from(Reject {
        hash,
        payload: Payload::None,
        timestamp: millis(COMMITTED),
        ledger: Ledger::empty(),
    })
    .expect("a reject")
}

/// Five actions before the commitment.
pub fn counterparty(seed: u8) -> TestChain {
    let mut chain = TestChain::new(agent(seed));
    chain.fill(5, millis(BEFORE));
    chain
}

/// The closing summary, then the close, whose hash it returns.
pub fn closed(chain: &mut TestChain, ms: i64) -> ActionHash {
    chain.push(
        millis(ms),
        creating::<ClosingStateSummary>(),
        RecordEntry::NA,
    );
    closed_without_summary(chain, ms)
}

pub fn closed_without_summary(chain: &mut TestChain, ms: i64) -> ActionHash {
    chain
        .push(
            millis(ms),
            ActionData::CloseChain(CloseChainData { new_target: None }),
            RecordEntry::NA,
        )
        .action_address()
        .clone()
}

/// Sets `first`'s expectations before serving the chains.
pub fn serve(victim: &Victim, chains: Vec<TestChain>, first: impl FnOnce(&mut MockHdkT)) -> Reads {
    let mut mock = MockHdkT::new();
    first(&mut mock);
    let mut served = vec![victim.chain.clone(), victim.definitions.chain.clone()];
    served.extend(chains);
    let reads = serve_chains(&mut mock, served, vec![]);
    set_hdk(mock);
    reads
}
