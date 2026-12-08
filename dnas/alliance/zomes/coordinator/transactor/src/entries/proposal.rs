use super::TxExt;
use crate::entries::{handle_common_transaction_processor, TxStateManager};
use crate::errors::HFError;
use crate::externs::lane_calls::lane_definitions_carried_forward;
use hdk::prelude::*;
use rave_engine::{info, trace};
use transactor_integrity::prelude::*;

impl TxExt for Proposal {
    fn entry(&self) -> EntryTypes {
        EntryTypes::Proposal(self.clone())
    }
}

pub fn handle_create_proposal(
    amount: UnitMap,
    counterparty: AgentPubKey,
    payload: Payload,
    lane_definitions: Vec<ActionHash>,
    strategy: GetStrategy,
) -> ExternResult<ActionHash> {
    handle_common_transaction_processor(
        vec![counterparty.clone()],
        payload,
        lane_definitions,
        strategy,
        TxStateManager::InitialProposal(amount),
    )
}

pub fn handle_counter_proposal(
    previous_proposal_hash: ActionHash,
    amount: UnitMap,
    payload: Payload,
    strategy: GetStrategy,
) -> ExternResult<ActionHash> {
    info!("TX: Creating a counter-proposal");

    let proposer = agent_info()?.agent_initial_pubkey;

    // Get previous proposal
    let proposal_history = ProposalHistory::get_history_from_proposal(&previous_proposal_hash)?;

    let pp = proposal_history.current_proposal.data.clone();
    let prev_unit_type = pp.amount()?.get_unit_indexes();
    let new_unit_type = amount.get_unit_indexes();
    if prev_unit_type != new_unit_type {
        return Err(wasm_error!(format!(
            "Cannot change the unit types between proposals, previous unit types: {:?}, new unit types: {:?}. Create a new proposal instead.",
            prev_unit_type, new_unit_type
        )));
    }

    // Verify this agent is the counterparty of the previous proposal
    if proposal_history.current_proposal.data.counterparty != proposer {
        return Err(wasm_error!(format!(
            "Counter-proposal must be created by the counterparty {:?}, not {:?}",
            proposal_history.current_proposal.data.counterparty, proposer
        )));
    }

    handle_common_transaction_processor(
        vec![proposal_history.current_proposal.author.clone().into()],
        payload,
        lane_definitions_carried_forward(&proposal_history.current_proposal.data.lane_definitions)?,
        strategy,
        TxStateManager::CounterProposal(amount, proposal_history),
    )
}

pub fn proposal_notification(counterparty: &AgentPubKey, target: &ActionHash) -> ExternResult<()> {
    trace!(
        "Creating a notification link to Proposal action: {}",
        target
    );
    create_link(
        counterparty.clone(),
        target.clone(),
        Proposal::link_type(),
        Proposal::link_tag(),
    )
    .map_err(|e| {
        HFError::LinkFailure(
            counterparty.clone().into(),
            target.clone(),
            "Proposal notification".to_string(),
            e.to_string(),
        )
    })?;
    Ok(())
}

pub fn counter_proposal_notification(
    counterparty: &AgentPubKey,
    target: &ActionHash,
    previous_proposal_hash: &ActionHash,
) -> ExternResult<()> {
    trace!(
        "Creating a notification link to Counter-Proposal action: {}",
        target
    );
    // create new notification in the other direction
    create_link(
        counterparty.clone(),
        target.clone(),
        Proposal::link_type(),
        Proposal::link_tag(),
    )?;
    // remove previous notification
    remove_link(
        LinkQuery::new(
            agent_info()?.agent_initial_pubkey,
            Proposal::link_type().try_into_filter()?,
        )
        .tag_prefix(Proposal::link_tag()),
        GetStrategy::Local,
        previous_proposal_hash.clone().into(),
    )?;
    Ok(())
}

/// Get the actionable proposals that were linked to this agent by other counterparties.
pub fn get_actionable_proposals(
    agent: &AgentPubKey,
    strategy: GetStrategy,
    links: Vec<Link>, // pass links if you want to get specific spends
) -> ExternResult<Vec<Transaction>> {
    let proposals = if links.is_empty() {
        get_links_and_load_type::<Proposal>(
            LinkQuery::new(agent.clone(), Proposal::link_type().try_into_filter()?)
                .tag_prefix(Proposal::link_tag()),
            strategy,
        )?
    } else {
        load_type_from_links::<Proposal>(links, strategy)?
    };

    Ok(proposals
        .into_iter()
        .filter_map(|loaded_links| {
            Transaction::from_proposal(
                loaded_links.record.action_address().clone().into(),
                loaded_links.record.action().author().clone().into(),
                &loaded_links.entry,
                // &loaded_links.record,
                // TransactionStatus::Actionable,
            )
            .ok()
        })
        .collect())
}
