use crate::CommonOpts;
use anyhow::Result;
use ham::Ham;
use holochain_client::AgentPubKey;
use holochain_types::dna::{DnaHash, DnaHashB64};
use holochain_types::prelude::AgentPubKeyB64;
use rave_engine::types::ext_types::UnytBridgingAgentInitiateInput;
use std::str::FromStr;

pub async fn schedule_unyt_bridging_n1_collect_withdrawals(
    value: CommonOpts,
    connect_bridge_agent: String,
    connect_bridge_dna: String,
    contract_address: String,
) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    // Convert strings to the required types
    // Use B64 types and convert to regular types
    let bridge_agent_b64 = AgentPubKeyB64::from_str(&connect_bridge_agent)
        .map_err(|e| anyhow::anyhow!("Failed to parse bridge agent: {}", e))?;
    let bridge_agent: AgentPubKey = bridge_agent_b64.into();

    let bridge_dna_b64 = DnaHashB64::from_str(&connect_bridge_dna)
        .map_err(|e| anyhow::anyhow!("Failed to parse bridge DNA: {}", e))?;
    let bridge_dna: DnaHash = bridge_dna_b64.into();

    let input = UnytBridgingAgentInitiateInput {
        connect_bridge_agent: bridge_agent,
        connect_bridge_dna: bridge_dna,
        contract_address,
    };

    let result: String = agent
        .call_zome(
            "alliance",
            "transactor",
            "schedule_unyt_bridging_n1_collect_withdrawals",
            input,
        )
        .await?;

    println!("===================");
    println!("Schedule UNYT Bridging N1 Collect Withdrawals:");
    println!("Result: {}", result);
    println!("===================");

    Ok(())
}

pub async fn unyt_bridging_n2_initiate_deposit(value: CommonOpts) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let result: String = agent
        .call_zome(
            "alliance",
            "transactor",
            "unyt_bridging_n2_initiate_deposit",
            (),
        )
        .await?;

    println!("===================");
    println!("UNYT Bridging N2 Initiate Deposit:");
    println!("Result: {}", result);
    println!("===================");

    Ok(())
}
