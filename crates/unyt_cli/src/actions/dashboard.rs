use crate::CommonOpts;
use crate::{ALLIANCE, TRANSACTOR};
use anyhow::Result;
use ham::Ham;
use holochain_client::AgentPubKey;
use holochain_types::dna::{ActionHash, AgentPubKeyB64};
use rave_engine::types::{Ledger, UnitMap, ZomeFnInput};
use std::fmt::Debug;

pub async fn whoami(value: CommonOpts) -> Result<AgentPubKeyB64> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let agent_key: AgentPubKey = agent.call_zome(ALLIANCE, TRANSACTOR, "whoami", ()).await?;
    let agent_key_str = AgentPubKeyB64::from(agent_key);
    println!("===================");
    println!("Agent Public Key: {}", agent_key_str);
    println!("===================");

    Ok(agent_key_str)
}

pub async fn get_ledger(value: CommonOpts) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let ledger: Ledger = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_ledger", ())
        .await?;

    print_section("Your Ledger", &ledger);
    Ok(())
}

pub async fn get_credit_limit(value: CommonOpts) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let credit_limit: UnitMap = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "get_my_current_applied_credit_limit",
            credit_limit_input(),
        )
        .await?;

    print_section("Your Credit Limit", &credit_limit);
    Ok(())
}

fn credit_limit_input() -> ZomeFnInput<Vec<ActionHash>> {
    ZomeFnInput::with_local(vec![], true)
}

fn print_section(title: &str, value: &impl Debug) {
    println!("===================");
    println!("{title}:");
    println!("{value:#?}");
    println!("===================");
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_credit_limit_is_asked_for_as_the_app_asks_for_it() {
        assert_eq!(
            serde_json::to_value(credit_limit_input()).unwrap(),
            json!({ "input": [], "local": true })
        );
    }
}
