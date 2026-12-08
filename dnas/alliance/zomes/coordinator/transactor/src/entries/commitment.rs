use super::TxExt;
use crate::entries::handle_common_transaction_processor;
use crate::externs::lane_calls::lane_definitions_carried_forward;
use hdk::prelude::*;
use rave_engine::info;
use transactor_integrity::prelude::*;

impl TxExt for Commitment {
    fn entry(&self) -> EntryTypes {
        EntryTypes::Commitment(self.clone())
    }
}

pub fn handle_new_commit(
    counterparty: AgentPubKey,
    amount: UnitMap,
    payload: Payload,
    lane_definitions: Vec<ActionHash>,
) -> ExternResult<ActionHash> {
    info!("TX: Creating a new commitment");

    handle_common_transaction_processor(
        vec![counterparty.clone()],
        payload,
        lane_definitions,
        GetStrategy::Local,
        TxStateManager::Commitment(CH::DirectCommitment(amount)),
    )
}

pub fn handle_create_commit_to_proposal(
    proposal_hash: ActionHash,
    payload: Payload,
) -> ExternResult<ActionHash> {
    info!("TX: Committing to a proposal");

    let committer = agent_info()?.agent_initial_pubkey;
    // Get the proposal being agreed to
    let history = ProposalHistory::get_history_from_proposal(&proposal_hash)?;

    // Verify this agent is the counterparty
    if history.current_proposal.data.counterparty != committer {
        return Err(wasm_error!(format!(
            "Commitment can only be created by the counterparty {:?} of the proposal",
            history.current_proposal.data.counterparty,
        )));
    }

    // we are agreeing the the previous proposal,
    // so if we are putting it through the same processor we need
    // to inverse the signs because we need to process the amount we see it as
    handle_common_transaction_processor(
        vec![history.current_proposal.author.clone().into()],
        payload,
        lane_definitions_carried_forward(&history.current_proposal.data.lane_definitions)?,
        GetStrategy::Local,
        TxStateManager::Commitment(CH::CommitmentToProposal(history)),
    )
}

pub fn commitment_notification(
    counterparty: &AgentPubKey,
    target: &ActionHash,
    previous_proposal_hash: &Option<ActionHash>,
) -> ExternResult<()> {
    create_link(
        counterparty.clone(),
        target.clone(),
        Commitment::link_type(),
        Commitment::link_tag(),
    )?;
    // remove previous notification
    if let Some(previous_proposal_hash) = previous_proposal_hash {
        remove_link(
            LinkQuery::new(
                agent_info()?.agent_initial_pubkey,
                Proposal::link_type().try_into_filter()?,
            )
            .tag_prefix(Proposal::link_tag()),
            GetStrategy::Local,
            previous_proposal_hash.clone().into(),
        )?;
    }
    Ok(())
}

/// Get the actionable commitments that were linked to this agent by other counterparties.
pub fn get_actionable_commitments(
    agent: &AgentPubKey,
    strategy: GetStrategy,
    links: Vec<Link>, // pass links if you want to get specific commitments
) -> ExternResult<Vec<Transaction>> {
    let commitments = if links.is_empty() {
        get_links_and_load_type::<Commitment>(
            LinkQuery::new(agent.clone(), Commitment::link_type().try_into_filter()?)
                .tag_prefix(Commitment::link_tag()),
            strategy,
        )?
    } else {
        load_type_from_links::<Commitment>(links, strategy)?
    };

    Ok(commitments
        .into_iter()
        .filter_map(|loaded_links| {
            Transaction::from_commitment(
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
