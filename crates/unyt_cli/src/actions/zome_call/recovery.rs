use crate::CommonOpts;
use crate::{ALLIANCE, TRANSACTOR};
use anyhow::Result;
use ham::Ham;
use holochain_types::dna::{holo_hash_encode, AgentPubKey, AgentPubKeyB64};
use rave_engine::types::{ChainStanding, RecoveredCommitment};
use serde_json::Value;

pub async fn print_chain_standing(common: CommonOpts, agent: AgentPubKeyB64) -> Result<()> {
    let ham = Ham::connect(common.ham_config()?).await?;
    let standing: ChainStanding = ham
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "get_chain_standing",
            AgentPubKey::from(agent),
        )
        .await?;
    println!(
        "{}",
        serde_json::to_string_pretty(&standing_json(&standing)?)?
    );
    Ok(())
}

pub async fn print_recovered_commitments(common: CommonOpts) -> Result<()> {
    let ham = Ham::connect(common.ham_config()?).await?;
    let recovered: Vec<RecoveredCommitment> = ham
        .call_zome(ALLIANCE, TRANSACTOR, "get_recovered_commitments", ())
        .await?;
    println!("{}", serde_json::to_string_pretty(&recovered)?);
    Ok(())
}

fn standing_json(standing: &ChainStanding) -> Result<Value> {
    let mut json = serde_json::to_value(standing)?;
    hashes_as_b64(&mut json);
    Ok(json)
}

/// serde writes a hash as its 39 bytes, which no other command takes.
fn hashes_as_b64(value: &mut Value) {
    if let Some(hash) = value.as_array().and_then(|items| hash_bytes(items)) {
        *value = Value::String(holo_hash_encode(&hash));
        return;
    }
    match value {
        Value::Array(items) => items.iter_mut().for_each(hashes_as_b64),
        Value::Object(fields) => fields.values_mut().for_each(hashes_as_b64),
        _ => {}
    }
}

fn hash_bytes(items: &[Value]) -> Option<Vec<u8>> {
    let bytes = items
        .iter()
        .map(|item| item.as_u64().and_then(|byte| u8::try_from(byte).ok()))
        .collect::<Option<Vec<u8>>>()?;
    (bytes.len() == 39 && bytes[0] == 0x84 && bytes[2] == 0x24).then_some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use holochain_types::dna::{ActionHash, ActionHashB64};
    use holochain_types::prelude::*;
    use serde_json::json;

    #[test]
    fn a_chain_standing_prints_every_hash_and_key_in_base64() {
        let head = ActionHash::from_raw_36(vec![7; 36]);
        let rejected = ActionHash::from_raw_36(vec![8; 36]);
        let agent = AgentPubKey::from_raw_36(vec![9; 36]);
        let warrant = Signed::new(
            Warrant::new(
                WarrantProof::ChainIntegrity(ChainIntegrityWarrant::InvalidChainOp {
                    action_author: agent.clone(),
                    action: (rejected.clone(), Signature([1; 64])),
                    chain_op_type: ChainOpType::CreateRecord,
                    reason: "invalid".into(),
                }),
                agent.clone(),
                Timestamp::from_micros(0),
                agent.clone(),
            ),
            Signature([2; 64]),
        );

        let json = standing_json(&ChainStanding {
            status: ChainStatus::Closed(ChainHead {
                action_seq: 3,
                hash: head.clone(),
            }),
            warrants: vec![warrant],
            rejected: vec![(2, rejected.clone())],
        })
        .unwrap();

        let b64 = |hash: &ActionHash| json!(ActionHashB64::from(hash.clone()).to_string());
        assert_eq!(json["status"]["Closed"]["hash"], b64(&head));
        assert_eq!(json["rejected"], json!([[2, b64(&rejected)]]));
        let warrant = json["warrants"][0].to_string();
        assert!(
            warrant.contains(&AgentPubKeyB64::from(agent).to_string()),
            "{warrant}"
        );
    }
}
