//! Every fact a script reads through these functions comes from a record they
//! read by hash.

use crate::rhai_engine::host_calls::{self, Answer};
use crate::types::entries::{GlobalDefinition, GlobalDefinitionExt};
use crate::types::{canonical_agent, parse_hash, UnitMap};
use crate::utils::deterministic_error;
use curve25519_dalek::edwards::CompressedEdwardsY;
use hdi::prelude::*;
use rhai::{Array, Dynamic, Map};

fn parse_action_hash(hash: String) -> ExternResult<ActionHash> {
    parse_hash(&hash).map_err(|e| deterministic_error!("Not an action's hash ({e}): {hash}"))
}

fn parse_agent_key(key: String) -> ExternResult<AgentPubKey> {
    parse_hash(&key).map_err(|e| deterministic_error!("Invalid agent key: {e}"))
}

pub fn get_commitment(hash: String) -> ExternResult<Dynamic> {
    host_calls::refusing_the_run("get_commitment", || {
        let commitment = host_calls::commitment(&parse_action_hash(hash)?)?;
        let data = &commitment.data;
        let global_definition = GlobalDefinitionExt::from((
            data.global_definition.clone().into(),
            host_calls::declared::<GlobalDefinition>(&data.global_definition)?,
        ));
        let units = UnitMap::unit_definitions_read_by(
            &data.committed_amount.get_unit_indexes(),
            &global_definition,
            &data.lane_definitions,
            host_calls::declared,
            host_calls::declared,
        )?;
        let debited = data.committed_amount.debited(&units)?;

        let lane_definitions: Array = data
            .lane_definitions
            .iter()
            .map(|lane| Dynamic::from(lane.to_string()))
            .collect();
        let mut read = Map::new();
        read.insert("id".into(), commitment.id.to_string().into());
        read.insert(
            "author".into(),
            canonical_agent(&commitment.author.clone().into())
                .to_string()
                .into(),
        );
        read.insert(
            "counterparty".into(),
            canonical_agent(&data.counterparty).to_string().into(),
        );
        read.insert(
            "committed_at".into(),
            commitment.timestamp.to_string().into(),
        );
        read.insert("amount".into(), data.committed_amount.to_map().into());
        read.insert("debited".into(), debited.to_map().into());
        read.insert("fee".into(), data.fee.to_map().into());
        read.insert(
            "global_definition".into(),
            data.global_definition.to_string().into(),
        );
        read.insert("lane_definitions".into(), lane_definitions.into());
        Ok(read.into())
    })
}

pub fn find_accept_or_reject_before_close(
    commitment: String,
    close: String,
) -> ExternResult<Dynamic> {
    host_calls::refusing_the_run("find_accept_or_reject_before_close", || {
        let (commitment, close) = (parse_action_hash(commitment)?, parse_action_hash(close)?);
        let commitment = host_calls::commitment(&commitment)?;
        let (id, kind) = match host_calls::answer_before_close(&commitment, &close)? {
            None => return Ok(Dynamic::UNIT),
            Some(Answer::Accept(id)) => (id, "accept"),
            Some(Answer::Reject(id)) => (id, "reject"),
        };
        let mut answer = Map::new();
        answer.insert("id".into(), id.to_string().into());
        answer.insert("kind".into(), kind.into());
        Ok(answer.into())
    })
}

pub fn find_run_citing(
    agreement: String,
    top: String,
    commitment: String,
) -> ExternResult<Dynamic> {
    host_calls::refusing_the_run("find_run_citing", || {
        let run = host_calls::run_citing(
            &parse_action_hash(agreement)?,
            &parse_action_hash(top)?,
            &parse_action_hash(commitment)?,
        )?;
        Ok(run.map_or(Dynamic::UNIT, |run| {
            let mut found = Map::new();
            found.insert("id".into(), run.to_string().into());
            found.into()
        }))
    })
}

/// No private key matches 32 bytes that hash a record. `hash` names an action,
/// never an entry: a private entry read by its hash is found on its author's
/// node alone.
pub fn check_key_is_hash_of_record(key: String, hash: String) -> ExternResult<Dynamic> {
    host_calls::refusing_the_run("check_key_is_hash_of_record", || {
        let key = parse_agent_key(key)?;
        let hash = parse_action_hash(hash)?;
        let action = host_calls::valid_action(&hash)?;
        let kind = if key.get_raw_32() == hash.get_raw_32() {
            "action"
        } else {
            // Holochain checks a public entry's hash against its content, never a
            // private entry's. An agent's own entry hashes to its key.
            let created = match action.action().entry_data() {
                Some((entry, EntryType::App(def))) if def.visibility == EntryVisibility::Public => {
                    entry
                }
                _ => {
                    return Err(deterministic_error!(
                        "{hash} shares no 32 byte core with {key}, and creates no public app entry"
                    ))
                }
            };
            if key.get_raw_32() != created.get_raw_32() {
                return Err(deterministic_error!(
                    "Neither {hash} nor the entry it creates shares the 32 byte core of {key}"
                ));
            }
            "entry"
        };
        let mut checked = Map::new();
        checked.insert("id".into(), hash.to_string().into());
        checked.insert("kind".into(), kind.into());
        Ok(checked.into())
    })
}

/// Every public key is a point of Ed25519's curve, so no private key matches
/// one that is not.
pub fn check_key_is_not_a_public_key(key: String) -> ExternResult<Dynamic> {
    host_calls::refusing_the_run("check_key_is_not_a_public_key", || {
        let key = parse_agent_key(key)?;
        let core: [u8; 32] = key
            .get_raw_32()
            .try_into()
            .map_err(|_| deterministic_error!("{key} has no 32 byte core"))?;
        if CompressedEdwardsY(core).decompress().is_some() {
            return Err(deterministic_error!(
                "{key} is a point of Ed25519's curve, so a private key may match it"
            ));
        }
        Ok(Dynamic::UNIT)
    })
}
