use crate::{
    entries::rave::parked_spend::park_spend_for_fee_collection,
    externs::progenitor_calls::global_definition::get_current_global_definition,
};
use hdk::prelude::*;
use rave_engine::{debug, info};
use transactor_integrity::prelude::*;

/// Drop off every unit that owes anything, once any unit has reached its trigger.
pub fn check_and_drop_off_fees(fees_owed: &UnitMap, strategy: GetStrategy) -> ExternResult<bool> {
    let (global_definition, fee_collection_rave) = get_current_fee_collection_rave(strategy)?;
    let fee_compute = &global_definition
        .system_rave_agreements
        .compute_transaction_fee;
    if !fee_compute.is_collection_due(fees_owed) {
        debug!("No unit has reached its fee trigger, no fees will be collected");
        return Ok(false);
    }
    debug!(
        "Fee trigger reached on unit(s) {:?}, fees will be collected {:?}",
        fee_compute.units_at_trigger(fees_owed),
        fees_owed
    );
    park_spend_for_fee_collection(global_definition.id, fee_collection_rave, strategy)?;
    info!(
        "FEES: Fees collected | amount={:?} agent={}",
        fees_owed,
        agent_info()?.agent_initial_pubkey
    );
    Ok(true)
}

/// Drop off every unit that owes anything, whatever the triggers say.
pub fn force_fee_drop_off(fees_owed: &UnitMap, strategy: GetStrategy) -> ExternResult<bool> {
    if fees_owed.is_zero() {
        return Ok(false);
    }
    let (global_definition, fee_collection_rave) = get_current_fee_collection_rave(strategy)?;
    debug!("Fees will be collected {:?}", fees_owed);
    park_spend_for_fee_collection(global_definition.id, fee_collection_rave, strategy)?;
    info!(
        "FEES: Fees collected (forced) | amount={:?} agent={}",
        fees_owed,
        agent_info()?.agent_initial_pubkey
    );
    Ok(true)
}

fn get_current_fee_collection_rave(
    get_strategy: GetStrategy,
) -> ExternResult<(GlobalDefinitionExt, ActionHashB64)> {
    let global_definition = get_current_global_definition(Some(get_strategy))?;
    let fee_collection_rave = global_definition
        .system_rave_agreements
        .compute_transaction_fee
        .agreement
        .clone();
    Ok((global_definition, fee_collection_rave))
}
