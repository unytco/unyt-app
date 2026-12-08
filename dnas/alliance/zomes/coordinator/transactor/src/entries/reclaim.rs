use super::TxExt;
use crate::entries::handle_common_transaction_processor;
use hdk::prelude::*;
use transactor_integrity::prelude::*;

impl TxExt for Reclaim {
    fn entry(&self) -> EntryTypes {
        EntryTypes::Reclaim(self.clone())
    }
}
pub fn handle_create_reclaim_balance(
    rejection_hash: ActionHash,
    payload: Payload,
) -> ExternResult<ActionHash> {
    let reclaim_author = agent_info()?.agent_initial_pubkey;

    // Get previous proposal
    let (reject, _) = Reject::must_get(&rejection_hash)?;
    let proposal_history = reject.get_history()?;
    let (_, _, rp_author, rp_counterparty, _, rp_lane_definitions) =
        proposal_history.possible_reclaim();
    // Verify this agent is the has a previous proposal that was created by them
    if rp_author != reclaim_author {
        return Err(wasm_error!(format!(
            "Can be reclaimed only by the proposal creator {:?}, not {:?}",
            rp_author, reclaim_author
        )));
    }

    handle_common_transaction_processor(
        vec![rp_counterparty.clone()],
        payload,
        rp_lane_definitions,
        GetStrategy::Local,
        TxStateManager::Reclaim((rejection_hash, proposal_history)),
    )
}

pub fn create_reclaim_balance_notification(target: &ActionHash) -> ExternResult<()> {
    remove_link(
        LinkQuery::new(
            agent_info()?.agent_initial_pubkey,
            Reject::link_type().try_into_filter()?,
        )
        .tag_prefix(Reject::link_tag()),
        GetStrategy::Local,
        target.clone().into(),
    )?;
    Ok(())
}
