use crate::utils::progenitor_gate;
use hdi::prelude::*;
use rave_engine::types::entries::global::unit_definition::{StateSummaryFunction, UnytType};
use rave_engine::types::{GlobalUnits, UnitDefinition};

pub fn validate_create_global_units(
    global_units: GlobalUnits,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    // Rule 1: created by the progenitor
    match progenitor_gate(action.author())? {
        ValidateCallbackResult::Valid => {}
        other => return Ok(other),
    }

    // Rule 2: actions points to a valid UnitDefinition. Use `?` so a host
    // short-circuit (unresolved dependency) propagates verbatim rather than
    // being collapsed into `Invalid`, which would warrant the author for
    // what is really a transient data-availability issue.
    for unyt in global_units.0 {
        let _ = UnitDefinition::must_get(&unyt)?;
    }

    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_create_unit_definition(
    unit_definition: UnitDefinition,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    // Rule 1: created by the progenitor
    match progenitor_gate(action.author())? {
        ValidateCallbackResult::Valid => {}
        other => return Ok(other),
    }
    // Rule 2: the ledger has nowhere to keep the count an average needs, so
    // `summarize` refuses one. Refusing the definition instead keeps the
    // rejection with the author who chose the summary, rather than warranting
    // whoever first receipts a unit that could never be summarized.
    if let UnytType::RatedUnit(properties) = &unit_definition.unit_type {
        if properties.summary_function == StateSummaryFunction::Average {
            return Ok(ValidateCallbackResult::Invalid(
                "A RatedUnit summarized by average is not supported".to_string(),
            ));
        }
    }
    Ok(ValidateCallbackResult::Valid)
}
