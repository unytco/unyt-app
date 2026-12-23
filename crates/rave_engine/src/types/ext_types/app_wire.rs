//! The bytes the Unyt app's copies of these types are held to. The app builds on a newer
//! holochain than this crate's hdk, so it keeps copies, and its own test reads
//! `app_wire.golden` back through them.

use super::{AgentSlice, ChainStanding, GetAgentSummaryInput};
use crate::test_support::fixture::entries;
use crate::types::UnitMap;
use hdi::prelude::*;
use hdk::prelude::{
    ChainFork, ChainHead, ChainIntegrityWarrant, ChainOpType, ChainStatus, SignedWarrant, Warrant,
    WarrantProof,
};

const GOLDEN: &str = include_str!("app_wire.golden");

fn wire<T: Serialize + std::fmt::Debug>(value: &T) -> String {
    hex::encode(holochain_serialized_bytes::encode(value).expect("encode wire type"))
}

fn hash(byte: u8) -> ActionHash {
    ActionHash::from_raw_36(vec![byte; 36])
}

fn agent(byte: u8) -> AgentPubKey {
    AgentPubKey::from_raw_36(vec![byte; 36])
}

fn head(action_seq: u32) -> ChainHead {
    ChainHead {
        action_seq,
        hash: hash(action_seq as u8),
    }
}

fn warrants() -> Vec<SignedWarrant> {
    let warrant = |proof| {
        SignedWarrant::new(
            Warrant::new(
                proof,
                agent(0x86),
                Timestamp::from_micros(1_700_000_000_000_000),
                agent(0x87),
            ),
            Signature([0x88; 64]),
        )
    };
    vec![
        warrant(WarrantProof::ChainIntegrity(
            ChainIntegrityWarrant::ChainFork {
                chain_author: agent(0x81),
                action_pair: (
                    (hash(0x82), Signature([0x83; 64])),
                    (hash(0x84), Signature([0x85; 64])),
                ),
                seq: 4242,
            },
        )),
        warrant(WarrantProof::ChainIntegrity(
            ChainIntegrityWarrant::InvalidChainOp {
                action_author: agent(0x89),
                action: (hash(0x8a), Signature([0x8b; 64])),
                chain_op_type: ChainOpType::AgentActivity,
                reason: "an op its authority refused".to_string(),
            },
        )),
    ]
}

/// The exhaustive match makes a variant an hdk bump adds a compile error here.
fn standing(status: ChainStatus) -> (&'static str, String) {
    let name = match &status {
        ChainStatus::Empty => "ChainStanding::Empty",
        ChainStatus::Valid(_) => "ChainStanding::Valid",
        ChainStatus::Forked(_) => "ChainStanding::Forked",
        ChainStatus::Invalid(_) => "ChainStanding::Invalid",
        ChainStatus::Closed(_) => "ChainStanding::Closed",
    };
    let standing = ChainStanding {
        status,
        warrants: warrants(),
        rejected: vec![(7, hash(0x71)), (3, hash(0x31))],
    };
    (name, wire(&standing))
}

fn summary_input(get_strategy: Option<GetStrategy>) -> (&'static str, String) {
    let name = match get_strategy {
        None => "GetAgentSummaryInput",
        Some(GetStrategy::Network) => "GetAgentSummaryInput::Network",
        Some(GetStrategy::Local) => "GetAgentSummaryInput::Local",
    };
    let input = GetAgentSummaryInput {
        agent: agent(0xa1),
        get_strategy,
    };
    (name, wire(&input))
}

fn cases() -> Vec<(&'static str, String)> {
    vec![
        (
            "AgentSlice",
            wire(&AgentSlice {
                action_seq: Some(42),
                is_warranted: true,
                is_chain_closed: false,
                balance: UnitMap::from(vec![(0, "1234.5"), (3, "-0.000001"), (255, "7")]),
            }),
        ),
        (
            "AgentSlice::closed",
            wire(&AgentSlice {
                action_seq: None,
                is_warranted: false,
                is_chain_closed: true,
                balance: UnitMap::new(),
            }),
        ),
        summary_input(None),
        summary_input(Some(GetStrategy::Network)),
        summary_input(Some(GetStrategy::Local)),
        standing(ChainStatus::Empty),
        standing(ChainStatus::Valid(head(9))),
        standing(ChainStatus::Forked(ChainFork {
            fork_seq: 4,
            first_action: hash(0x41),
            second_action: hash(0x42),
        })),
        standing(ChainStatus::Invalid(head(5))),
        standing(ChainStatus::Closed(head(6))),
    ]
}

#[test]
fn the_types_the_app_copies_encode_as_its_golden_file_holds() {
    let cases = cases();
    let built: std::collections::BTreeMap<&str, &str> = cases
        .iter()
        .map(|(name, encoded)| (*name, encoded.as_str()))
        .collect();
    let lines: Vec<String> = cases
        .iter()
        .map(|(name, encoded)| format!("{name} = {encoded}"))
        .collect();
    assert!(
        built == entries(GOLDEN, "app_wire.golden"),
        "app_wire.golden no longer holds what these types encode. The app's copies in \
         src-tauri/src/zome_types read that file, so a change here is a change there too. \
         This build encodes:\n{}",
        lines.join("\n")
    );
}
