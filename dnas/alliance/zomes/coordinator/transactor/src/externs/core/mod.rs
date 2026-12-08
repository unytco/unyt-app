/// Get functions for the transactor zome
///
use crate::state::agent_state::AgentState;
use crate::state::ledger::LedgerCoordinatorFn;
use hdk::prelude::*;
use transactor_integrity::prelude::*;
pub mod actions;
pub mod get;

#[hdk_extern]
pub fn whoami() -> ExternResult<AgentPubKey> {
    Ok(agent_info()?.agent_initial_pubkey)
}

/// Get the ledger of the agent
#[hdk_extern]
pub fn get_ledger() -> ExternResult<Ledger> {
    Ledger::my_state()
}

#[hdk_extern]
pub fn get_agent_state(agent_key: AgentPubKey) -> ExternResult<AgentState> {
    AgentState::get(agent_key)
}
