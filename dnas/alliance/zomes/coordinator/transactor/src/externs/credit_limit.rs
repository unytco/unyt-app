use super::smart_agreement::get_smart_agreement;
use crate::entries::rave::{handle_execute, run_rave, RunRaveOutput};
use crate::externs::progenitor_calls::global_definition::get_current_global_definition;
use crate::state::ledger::LedgerCoordinatorFn;
use hdk::prelude::*;
use rave_engine::debug;
use serde_json::Value;
use transactor_integrity::prelude::*;

/// What a credit check would grant right now. A preview, so it reads the
/// definition in force rather than being handed one.
#[hdk_extern]
pub fn get_my_current_applied_credit_limit(
    payload: ZomeFnInput<Vec<ActionHash>>,
) -> ExternResult<UnitMap> {
    let global_definition = get_current_global_definition(Some(payload.get_strategy()))?;
    let RunRaveOutput { rave, .. } =
        run_rave(credit_check_inputs(&global_definition, payload.input)?)?;
    Ok(rave.output.credit_limit.unwrap_or_else(UnitMap::new))
}

/// Only used for testing or if you know what you are doing
#[hdk_extern]
pub fn initiate_credit_check(lane_definitions: Vec<ActionHash>) -> ExternResult<()> {
    let global_definition = get_current_global_definition(Some(GetStrategy::Local))?;
    run_credit_check(&global_definition, lane_definitions)
}

/// A run of the credit limit agreement `global_definition` names, over the lanes
/// given, citing that definition.
fn credit_check_inputs(
    global_definition: &GlobalDefinitionExt,
    lane_definitions: Vec<ActionHash>,
) -> ExternResult<RAVEExecuteInputs> {
    let credit_check_ea = get_smart_agreement(
        global_definition
            .system_rave_agreements
            .compute_credit_limit
            .clone()
            .into(),
    )?;
    Ok(RAVEExecuteInputs {
        executor_inputs: Value::Null,
        ea_id: credit_check_ea.id.into(),
        global_definition: global_definition.id.clone().into(),
        links: vec![],
        lane_definitions,
        strategy: GetStrategy::Local,
    })
}

/// Runs the credit limit agreement under `global_definition` and the lanes given,
/// which are the spend's own. A limit granted under other terms does not back
/// that spend, so the caller passes what the spend is priced under rather than
/// letting this read the definition again and hope the two agree.
fn run_credit_check(
    global_definition: &GlobalDefinitionExt,
    lane_definitions: Vec<ActionHash>,
) -> ExternResult<()> {
    handle_execute(credit_check_inputs(global_definition, lane_definitions)?)?;
    Ok(())
}

/// Used for auto check if a credit is required for a transaction
pub fn auto_credit_runner(
    handle: &TxStateManager,
    amounts: &UnitMap,
    lane_definitions: Vec<ActionHash>,
    global_definition: &GlobalDefinitionExt,
) -> ExternResult<()> {
    debug!("Checking credit requirement for amount: {:?}", amounts);

    // Check if the balance will need to use the credit allowance
    let (current_ledger, update) =
        Ledger::coordinate_update_ledger(handle, &lane_definitions, global_definition)?;
    // Initiate credit check if balance is negative
    if amounts.should_run_credit_check(&update.ledger, &current_ledger, &update.unit_definitions) {
        debug!("Initiating credit check");
        // The spend's own definition, not whatever is current when this runs:
        // validation counts a check only under the terms the spend is priced
        // under, so an honest run always matches.
        run_credit_check(global_definition, lane_definitions.clone())?;
    } else {
        debug!("No credit requirement for amount: {:?}", amounts);
    }
    Ok(())
}
