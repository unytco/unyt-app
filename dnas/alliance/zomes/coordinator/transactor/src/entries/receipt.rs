use super::TxExt;
use crate::entries::handle_common_transaction_processor;
use hdk::prelude::*;
use std::collections::BTreeMap;
use transactor_integrity::prelude::*;

impl TxExt for Receipt {
    fn entry(&self) -> EntryTypes {
        EntryTypes::Receipt(self.clone())
    }
}

pub fn handle_create_receipt_for_accept(
    accept_hash: ActionHash,
    payload: Payload,
) -> ExternResult<ActionHash> {
    let receipt_creator = agent_info()?.agent_initial_pubkey;

    let history = AcceptHistory::get_history(&accept_hash)?;
    // Verify this agent is the counterparty of the accept
    if history.accept.data.counterparty != receipt_creator {
        return Err(wasm_error!(format!(
            "Receipt can only be created by the counterparty {:?} of the accept",
            history.accept.data.counterparty,
        )));
    }

    // The amount should NOT be inverted - Bob goes positive for the value he's expecting to receive
    // The Accept amount is from Alice's perspective, but Bob should process it directly
    // to go positive for the value he's expecting to receive
    handle_common_transaction_processor(
        vec![history.accept.author.clone().into()],
        payload,
        history.accept.data.lane_definitions.clone(),
        GetStrategy::Local,
        TxStateManager::AcceptReceipt(history),
    )
}

pub fn accept_receipt_notification(previous_accept_hash: &ActionHash) -> ExternResult<()> {
    // remove previous notification
    remove_link(
        LinkQuery::new(
            agent_info()?.agent_initial_pubkey,
            Accept::link_type().try_into_filter()?,
        )
        .tag_prefix(Accept::link_tag()),
        GetStrategy::Local,
        previous_accept_hash.clone().into(),
    )?;
    Ok(())
}

pub fn handle_create_receipt_from_rave(
    rave_hash: ActionHash,
    payload: Payload,
) -> ExternResult<ActionHash> {
    let history = ExecutionInstanceHistory::get_history(&rave_hash)?;

    // `validate_receipt` requires exactly this set.
    let receiver: AgentPubKeyB64 = agent_info()?.agent_initial_pubkey.into();
    let counterparty = history.rave.data.get_spenders_for_receiver(&receiver)?;
    handle_common_transaction_processor(
        counterparty.into_iter().map(|c| c.into()).collect(),
        payload,
        history.rave.data.lane_definitions.clone(),
        GetStrategy::Local,
        TxStateManager::RAVEReceipt(history),
    )
}

pub fn rave_receipt_notification(
    receipt_hash: &ActionHash,
    rave_hash: &ActionHash,
    unit_def_map: &BTreeMap<String, UnitDefinition>,
) -> ExternResult<()> {
    // Remove notification link.
    remove_link(
        LinkQuery::try_new(
            agent_info()?.agent_initial_pubkey,
            LinkTypes::SendReceiverDepositNotification,
        )?,
        GetStrategy::Local,
        rave_hash.clone().into(),
    )?;
    // check if units should be linked
    for def in unit_def_map.values() {
        if def.unit_type.should_link() {
            if matches!(def.unit_type, UnytType::RatedUnit(_)) {
                create_link(
                    agent_info()?.agent_initial_pubkey,
                    receipt_hash.clone(),
                    LinkTypes::RatedUnitsLinks,
                    (),
                )?;
            } else if matches!(def.unit_type, UnytType::NameableUnit(_)) {
                create_link(
                    agent_info()?.agent_initial_pubkey,
                    receipt_hash.clone(),
                    LinkTypes::NameableUnits,
                    (),
                )?;
            }
        }
    }

    Ok(())
}

pub fn get_nameable_units_for_agent(agent: AgentPubKey) -> ExternResult<Vec<Transaction>> {
    let links = get_links_and_load_type::<Receipt>(
        LinkQuery::try_new(agent, LinkTypes::NameableUnits)?,
        GetStrategy::Local,
    )?;
    let transactions = links
        .into_iter()
        .map(|l| {
            Transaction::from_receipt(
                l.record.action_address().clone().into(),
                l.record.action().author().clone().into(),
                &l.entry,
                // &l.record,
                // TransactionStatus::Actionable,
            )
        })
        .collect::<ExternResult<Vec<Transaction>>>()?;
    Ok(transactions)
}

pub fn get_rated_units_links_for_agent(agent: AgentPubKey) -> ExternResult<Vec<Transaction>> {
    let links = get_links_and_load_type::<Receipt>(
        LinkQuery::try_new(agent, LinkTypes::RatedUnitsLinks)?,
        GetStrategy::Local,
    )?;
    let transactions = links
        .into_iter()
        .map(|l| {
            Transaction::from_receipt(
                l.record.action_address().clone().into(),
                l.record.action().author().clone().into(),
                &l.entry,
                // &l.record,
                // TransactionStatus::Actionable,
            )
        })
        .collect::<ExternResult<Vec<Transaction>>>()?;
    Ok(transactions)
}
