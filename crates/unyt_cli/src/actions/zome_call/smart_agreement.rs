use crate::CommonOpts;
use anyhow::{Context, Result};
use ham::Ham;
use holochain_types::dna::{ActionHash, ActionHashB64, AgentPubKey, AgentPubKeyB64};
use rave_engine::types::entries::{
    CodeTemplate, CodeTemplateExt, CommitmentInput, ProposalInput, RAVEExecuteInputs,
    SmartAgreement, SmartAgreementExt, UpdateCodeTemplateInput, UpdateSmartAgreementInput, RAVE,
};
use rave_engine::types::{FolderType, ZomeFnInput};
use serde_json::Value;
use std::io::Read;
use std::str::FromStr;

use crate::{ALLIANCE, TRANSACTOR};

/// Read a JSON payload from a path or from stdin when `path == "-"`.
fn read_payload(path: &str) -> Result<Value> {
    let raw = if path == "-" {
        let mut buf = String::new();
        std::io::stdin()
            .read_to_string(&mut buf)
            .context("reading payload from stdin")?;
        buf
    } else {
        std::fs::read_to_string(path).with_context(|| format!("reading payload file {path}"))?
    };
    serde_json::from_str::<Value>(&raw).with_context(|| format!("parsing JSON from {path}"))
}

/// Walk the JSON tree and replace any string that decodes as an `ActionHashB64`
/// or `AgentPubKeyB64` with its raw-bytes serialization. Zome externs take
/// `ActionHash`/`AgentPubKey` (raw bytes on the wire); users write the b64
/// form. This lets the rest of the tree deserialize into the rave_engine
/// structs unchanged regardless of where the hash appears (named field,
/// tuple variant, list element).
fn hydrate_hash_strings(v: &mut Value) {
    match v {
        // Holo hashes are 39 bytes = 52 base64 chars + 'u' prefix.
        Value::String(s) if s.len() == 53 && s.starts_with('u') => {
            if let Ok(h) = ActionHashB64::from_str(s) {
                let raw: ActionHash = h.into();
                if let Ok(replacement) = serde_json::to_value(raw) {
                    *v = replacement;
                    return;
                }
            }
            if let Ok(h) = AgentPubKeyB64::from_str(s) {
                let raw: AgentPubKey = h.into();
                if let Ok(replacement) = serde_json::to_value(raw) {
                    *v = replacement;
                }
            }
        }
        Value::Object(m) => m.values_mut().for_each(hydrate_hash_strings),
        Value::Array(a) => a.iter_mut().for_each(hydrate_hash_strings),
        _ => {}
    }
}

pub async fn create_smart_agreement(common: CommonOpts, payload_file: String) -> Result<()> {
    let mut json = read_payload(&payload_file)?;
    hydrate_hash_strings(&mut json);
    let payload: SmartAgreement =
        serde_json::from_value(json).context("payload does not match SmartAgreement schema")?;
    let agent = Ham::connect(common.ham_config()?).await?;
    let hash: ActionHashB64 = agent
        .call_zome(ALLIANCE, TRANSACTOR, "create_smart_agreement", payload)
        .await?;
    println!("{hash}");
    Ok(())
}

/// Create a payment PROPOSAL (the `create_proposal` transactor extern) from a JSON payload matching
/// `ProposalInput { counterparty: AgentPubKeyB64, amount: UnitMap, note?, lane_definitions? }`. The
/// counterparty is kept in its base64 form (the extern takes `AgentPubKeyB64`, NOT raw bytes), so —
/// unlike `create_smart_agreement` — the payload is NOT hash-hydrated. A base-unit transfer
/// (`amount: {"0": "<n>"}`, values are strings) needs no `lane_definitions` (index "0" is skipped app-side), so it can be
/// omitted. This is the headless counterpart of the in-app transfer modal — e.g. a fleet progenitor
/// (which holds the seeded base unit) proposing a transfer to a migrated persona, who accepts in-app.
pub async fn create_proposal(common: CommonOpts, payload_file: String) -> Result<()> {
    let json = read_payload(&payload_file)?;
    let payload: ProposalInput =
        serde_json::from_value(json).context("payload does not match ProposalInput schema")?;
    let agent = Ham::connect(common.ham_config()?).await?;
    let hash: ActionHashB64 = agent
        .call_zome(ALLIANCE, TRANSACTOR, "create_proposal", payload)
        .await?;
    println!("{hash}");
    Ok(())
}

/// Create a payment COMMITMENT (the `create_commitment` transactor extern) from a JSON payload
/// matching `CommitmentInput { counterparty: AgentPubKeyB64, amount: UnitMap, note?, lane_definitions? }`.
/// Mirrors `create_proposal`: the counterparty stays in its base64 form (the extern takes
/// `AgentPubKeyB64`, NOT raw bytes), so the payload is NOT hash-hydrated; a base-unit amount
/// (`{"0": "5"}`) needs no `lane_definitions`. Headless counterpart of committing a transfer.
pub async fn create_commitment(common: CommonOpts, payload_file: String) -> Result<()> {
    let json = read_payload(&payload_file)?;
    let payload: CommitmentInput =
        serde_json::from_value(json).context("payload does not match CommitmentInput schema")?;
    let agent = Ham::connect(common.ham_config()?).await?;
    let hash: ActionHashB64 = agent
        .call_zome(ALLIANCE, TRANSACTOR, "create_commitment", payload)
        .await?;
    println!("{hash}");
    Ok(())
}

/// Not hash-hydrated, so `executor_inputs` reach the script as written.
pub async fn execute_rave(common: CommonOpts, payload_file: String) -> Result<()> {
    let payload = rave_execute_inputs(read_payload(&payload_file)?)?;
    let agent = Ham::connect(common.ham_config()?).await?;
    let (rave, hash): (RAVE, ActionHash) = agent
        .call_zome(ALLIANCE, TRANSACTOR, "execute_rave", payload)
        .await?;
    let run = serde_json::json!({ "rave": ActionHashB64::from(hash), "output": rave.output });
    println!("{}", serde_json::to_string_pretty(&run)?);
    Ok(())
}

fn rave_execute_inputs(json: Value) -> Result<RAVEExecuteInputs> {
    serde_json::from_value(json).context("payload does not match RAVEExecuteInputs schema")
}

pub async fn update_smart_agreement(common: CommonOpts, payload_file: String) -> Result<()> {
    let mut json = read_payload(&payload_file)?;
    hydrate_hash_strings(&mut json);
    let payload: UpdateSmartAgreementInput = serde_json::from_value(json)
        .context("payload does not match UpdateSmartAgreementInput schema")?;
    let agent = Ham::connect(common.ham_config()?).await?;
    let hash: ActionHashB64 = agent
        .call_zome(ALLIANCE, TRANSACTOR, "update_smart_agreement", payload)
        .await?;
    println!("{hash}");
    Ok(())
}

pub async fn create_code_template(common: CommonOpts, payload_file: String) -> Result<()> {
    let mut json = read_payload(&payload_file)?;
    hydrate_hash_strings(&mut json);
    let payload: CodeTemplate =
        serde_json::from_value(json).context("payload does not match CodeTemplate schema")?;
    let agent = Ham::connect(common.ham_config()?).await?;
    let hash: ActionHashB64 = agent
        .call_zome(ALLIANCE, TRANSACTOR, "create_code_template", payload)
        .await?;
    println!("{hash}");
    Ok(())
}

pub async fn update_code_template(common: CommonOpts, payload_file: String) -> Result<()> {
    let mut json = read_payload(&payload_file)?;
    hydrate_hash_strings(&mut json);
    let payload: UpdateCodeTemplateInput = serde_json::from_value(json)
        .context("payload does not match UpdateCodeTemplateInput schema")?;
    let agent = Ham::connect(common.ham_config()?).await?;
    let hash: ActionHashB64 = agent
        .call_zome(ALLIANCE, TRANSACTOR, "update_code_template", payload)
        .await?;
    println!("{hash}");
    Ok(())
}

/// Fetch a single agreement and dump it as JSON so it can be edited and
/// re-submitted as an `UpdateSmartAgreementInput`.
pub async fn get_smart_agreement(common: CommonOpts, hash: String) -> Result<()> {
    let action_hash: ActionHash = ActionHashB64::from_str(&hash)
        .with_context(|| format!("invalid ActionHashB64 `{hash}`"))?
        .into();
    let agent = Ham::connect(common.ham_config()?).await?;
    let ext: SmartAgreementExt = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_smart_agreement", action_hash)
        .await?;
    println!("{}", serde_json::to_string_pretty(&ext)?);
    Ok(())
}

/// Fetch a single CodeTemplateExt by ActionHashB64 and print as JSON.
pub async fn get_code_template(common: CommonOpts, hash: String) -> Result<()> {
    let action_hash: ActionHash = ActionHashB64::from_str(&hash)
        .with_context(|| format!("invalid ActionHashB64 `{hash}`"))?
        .into();
    let agent = Ham::connect(common.ham_config()?).await?;
    let ext: CodeTemplateExt = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_code_template", action_hash)
        .await?;
    println!("{}", serde_json::to_string_pretty(&ext)?);
    Ok(())
}

/// List every agreement in a folder as JSON. Each outer element is one
/// SmartAgreement (identity), the inner Vec is its version chain, latest first.
/// Use this to find the current head hash to feed into `update_smart_agreement`.
pub async fn get_all_smart_agreements(common: CommonOpts, folder: crate::Folder) -> Result<()> {
    let folder_type: FolderType = folder.into();
    let agent = Ham::connect(common.ham_config()?).await?;
    let out: Vec<Vec<SmartAgreementExt>> = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "get_all_smart_agreements",
            ZomeFnInput::new(folder_type, Some(false)),
        )
        .await?;
    println!("{}", serde_json::to_string_pretty(&out)?);
    Ok(())
}

/// List code templates by folder — mirrors `get_code_templates_by_folder`.
pub async fn get_code_templates_by_folder(common: CommonOpts, folder: crate::Folder) -> Result<()> {
    let folder_type: FolderType = folder.into();
    let agent = Ham::connect(common.ham_config()?).await?;
    let out: Vec<Vec<CodeTemplateExt>> = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "get_code_templates_by_folder",
            ZomeFnInput::new(folder_type, Some(false)),
        )
        .await?;
    println!("{}", serde_json::to_string_pretty(&out)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn action(seed: u8) -> ActionHashB64 {
        ActionHash::from_raw_32(vec![seed; 32]).into()
    }

    #[test]
    fn a_run_payload_decodes_its_hashes_and_keeps_its_executor_inputs_as_written() {
        let executor_inputs =
            json!({ "call_method": "a", "evidence": { "commitment": action(3).to_string() } });
        let input = rave_execute_inputs(json!({
            "ea_id": action(1).to_string(),
            "global_definition": action(2).to_string(),
            "executor_inputs": executor_inputs,
            "lane_definitions": [action(4).to_string()],
        }))
        .unwrap();
        assert_eq!(input.ea_id, ActionHash::from(action(1)));
        assert_eq!(input.global_definition, ActionHash::from(action(2)));
        assert_eq!(input.lane_definitions, vec![ActionHash::from(action(4))]);
        assert_eq!(input.executor_inputs, executor_inputs);
        assert!(input.links.is_empty());
    }
}
