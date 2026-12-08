use super::TxExt;
use crate::entries::handle_common_transaction_processor;
use hdk::prelude::*;
use transactor_integrity::prelude::*;

impl TxExt for Reject {
    fn entry(&self) -> EntryTypes {
        EntryTypes::Reject(self.clone())
    }
}

pub fn reject_notification(
    counterparty: &AgentPubKey,
    target: &ActionHash,
    previous_hash: &ActionHash,
    is_proposal: bool,
) -> ExternResult<()> {
    // create new notification in the other direction
    create_link(
        counterparty.clone(),
        target.clone(),
        Reject::link_type(),
        Reject::link_tag(),
    )?;
    // remove previous notification
    let (link_type, link_tag) = if is_proposal {
        (Proposal::link_type(), Proposal::link_tag())
    } else {
        (Commitment::link_type(), Commitment::link_tag())
    };
    remove_link(
        LinkQuery::new(
            agent_info()?.agent_initial_pubkey,
            link_type.try_into_filter()?,
        )
        .tag_prefix(link_tag),
        GetStrategy::Local,
        previous_hash.clone().into(),
    )?;
    Ok(())
}

pub fn handle_create_reject_proposal(
    hash: ActionHash,
    payload: Payload,
) -> ExternResult<ActionHash> {
    let proposer = agent_info()?.agent_initial_pubkey;

    // Get previous proposal
    let history = NegHistory::get_history(&hash)?;

    // getting the tx that was created by this agent that needs to be reverted
    let reverting_proposal = if let Some(rp) = history.reverting_proposal_for_reject() {
        rp
    } else {
        // Check if its a commit without history then process a commit with amount 0
        // this mean that they are rejecting the first commit
        // so we need to process a commit with amount 0
        return handle_common_transaction_processor(
            vec![history.counterparty().clone()],
            payload,
            history.lane_definitions().clone(),
            GetStrategy::Local,
            TxStateManager::Reject(history),
        );
    };
    if reverting_proposal.author != proposer.clone().into() {
        return Err(wasm_error!(format!(
            "Reject must be created by the proposal author {:?}, not {:?}",
            reverting_proposal.author, proposer
        )));
    }

    handle_common_transaction_processor(
        vec![reverting_proposal.data.counterparty.clone()],
        payload,
        reverting_proposal.data.lane_definitions.clone(),
        GetStrategy::Local,
        TxStateManager::Reject(history),
    )
}

/// Get the actionable rejects that were linked to this agent by other counterparties.
pub fn get_actionable_rejects(
    agent: &AgentPubKey,
    strategy: GetStrategy,
    links: Vec<Link>, // pass links if you want to get specific rejects
) -> ExternResult<Vec<Transaction>> {
    let rejects = if links.is_empty() {
        get_links_and_load_type::<Reject>(
            LinkQuery::new(agent.clone(), Reject::link_type().try_into_filter()?)
                .tag_prefix(Reject::link_tag()),
            strategy,
        )?
    } else {
        load_type_from_links::<Reject>(links, strategy)?
    };
    Ok(rejects
        .into_iter()
        .filter_map(|loaded_links| {
            Transaction::from_reject(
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
