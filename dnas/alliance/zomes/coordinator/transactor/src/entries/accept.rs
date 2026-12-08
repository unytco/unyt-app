use super::TxExt;
use crate::entries::handle_common_transaction_processor;
use crate::externs::lane_calls::lane_definitions_carried_forward;
use hdk::prelude::*;
use rave_engine::info;
use transactor_integrity::prelude::*;

impl TxExt for Accept {
    fn entry(&self) -> EntryTypes {
        EntryTypes::Accept(self.clone())
    }
}

pub fn handle_accept(commitment_hash: ActionHash, payload: Payload) -> ExternResult<ActionHash> {
    info!("TX: Creating accept for commitment");

    let accepter = agent_info()?.agent_initial_pubkey;

    // Get the commitment history
    let history = NegHistory::get_history_from_commitment(&commitment_hash)?;

    // Verify this agent is the counterparty of the commitment
    if let NegHistory::Commitment(ch) = &history {
        if ch.commitment.data.counterparty != accepter {
            return Err(wasm_error!(format!(
                "Accept can only be created by the counterparty {:?} of the commitment",
                ch.commitment.data.counterparty,
            )));
        }

        // The amount should be the same as the commitment amount (already inverted from the proposal)
        // Since we're accepting, we process it as-is (both deductible and incoming amounts)
        handle_common_transaction_processor(
            vec![ch.commitment.author.clone().into()],
            payload,
            lane_definitions_carried_forward(&ch.commitment.data.lane_definitions)?,
            GetStrategy::Local,
            TxStateManager::Accept(ch.clone()),
        )
    } else {
        Err(wasm_error!(
            "Invalid history for the Commitment hash: {:?}",
            commitment_hash
        ))
    }
}

pub fn accept_notification(
    amount: UnitMap,
    counterparty: &AgentPubKey,
    target: &ActionHash,
    previous_commitment_hash: &ActionHash,
) -> ExternResult<()> {
    // create a link if the amount has a negative value
    // since the counterparty will need to register the receipt to update their balance
    if amount.is_negative() {
        create_link(
            counterparty.clone(),
            target.clone(),
            Accept::link_type(),
            Accept::link_tag(),
        )?;
    }
    // remove previous notification
    remove_link(
        LinkQuery::new(
            agent_info()?.agent_initial_pubkey,
            Commitment::link_type().try_into_filter()?,
        )
        .tag_prefix(Commitment::link_tag()),
        GetStrategy::Local,
        previous_commitment_hash.clone().into(), // this is the commitment hash that was previously notified
    )?;
    Ok(())
}

/// Get the actionable accepts that were linked to this agent by other counterparties.
pub fn get_actionable_accepts(
    agent: &AgentPubKey,
    strategy: GetStrategy,
    links: Vec<Link>, // pass links if you want to get specific accepts
) -> ExternResult<Vec<Transaction>> {
    let accepts = if links.is_empty() {
        get_links_and_load_type::<Accept>(
            LinkQuery::new(agent.clone(), Accept::link_type().try_into_filter()?)
                .tag_prefix(Accept::link_tag()),
            strategy,
        )?
    } else {
        load_type_from_links::<Accept>(links, strategy)?
    };
    Ok(accepts
        .into_iter()
        .filter_map(|loaded_links| {
            Transaction::from_accept(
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
