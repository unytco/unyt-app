use crate::entries::global_units::create::{
    validate_create_global_units, validate_create_unit_definition,
};
use crate::utils::progenitor_gate;
use hdi::prelude::*;
use rave_engine::types::{GlobalUnits, UnitDefinition};

pub fn validate_update_unit_def(
    global_units: GlobalUnits,
    action: TypedAction<EntryCreationData>,
    original_global_units: GlobalUnits,
) -> ExternResult<ValidateCallbackResult> {
    // Rule 1: created by the progenitor
    match progenitor_gate(action.author())? {
        ValidateCallbackResult::Valid => {}
        other => return Ok(other),
    }

    // Rule 2: For Updates can only be added to the array
    if global_units.0.len() < original_global_units.0.len() {
        return Ok(ValidateCallbackResult::Invalid(
            "GlobalUnits can only be updated by adding to the array".to_string(),
        ));
    }

    // check that the original_global_units is the same and in the same order as the global_units
    for (i, unyt) in original_global_units.0.iter().enumerate() {
        if global_units.0[i] != unyt.clone() {
            return Ok(ValidateCallbackResult::Invalid(
                "GlobalUnits can only be updated by adding to the array, do not reorder the addresses".to_string(),
            ));
        }
    }

    validate_create_global_units(global_units, action)
    //? Future possibility:
    //? we could check if the unit definition type is the same as the original unit definition type
    //? if we do this it will slow validation since it will have to get every new entry and its counterpart original entry
}

pub fn validate_update_unit_definition(
    unit_definition: UnitDefinition,
    action: TypedAction<EntryCreationData>,
    original_unit_definition: UnitDefinition,
) -> ExternResult<ValidateCallbackResult> {
    // check the old unit definition type is the same as the new unit definition type
    if unit_definition.unit_type != original_unit_definition.unit_type {
        return Ok(ValidateCallbackResult::Invalid(
            "UnitType cannot be changed for an existing unit definition".to_string(),
        ));
    }
    validate_create_unit_definition(unit_definition, action)
}
