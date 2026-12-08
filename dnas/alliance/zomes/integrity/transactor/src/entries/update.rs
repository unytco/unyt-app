use crate::entries::EntryTypes;
use hdi::prelude::*;
use rave_engine::types::entries::DeclaredEntryType;
use rave_engine::types::{GlobalUnits, LaneBasicProperties, UnitDefinition};

pub fn validate_update_entry(
    app_entry: EntryTypes,
    action: TypedAction<UpdateData>,
) -> ExternResult<ValidateCallbackResult> {
    match app_entry {
        EntryTypes::CodeTemplate(code_template) => {
            crate::entries::code_template::validate_update_code_template(action, code_template)
        }
        EntryTypes::SmartAgreement(smart_agreement) => {
            crate::entries::smart_agreement::validate_update_smart_agreement(
                action,
                smart_agreement,
            )
        }
        EntryTypes::GlobalDefinition(global_definition) => {
            crate::entries::global_definition::create::validate_global_definition(
                global_definition,
                action.into(),
            )
        }
        EntryTypes::LaneBasicProperties(lane_basic_properties) => {
            let original_app_entry =
                LaneBasicProperties::must_get_record(&action.original_action_address)?;
            let original_lane_basic_properties =
                match LaneBasicProperties::try_from(original_app_entry) {
                    Ok(entry) => entry,
                    Err(e) => {
                        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                            "Expected to get LaneBasicProperties from Record: {e:?}"
                        )));
                    }
                };
            crate::entries::lane_basic_properties::update::validate_lane_basic_properties(
                lane_basic_properties,
                action.clone().into(),
                original_lane_basic_properties,
            )
        }
        EntryTypes::LaneDefinition(lane_definition) => {
            crate::entries::lane_definition::update::validate_lane_definition(
                lane_definition,
                action.clone().into(),
                get_original_action(&action)?,
            )
        }
        EntryTypes::GlobalUnits(global_units) => {
            let original_app_entry = GlobalUnits::must_get_record(&action.original_action_address)?;
            let original_global_units = match GlobalUnits::try_from(original_app_entry) {
                Ok(entry) => entry,
                Err(e) => {
                    return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                        "Expected to get GlobalUnits from Record: {e:?}"
                    )));
                }
            };
            crate::entries::global_units::update::validate_update_unit_def(
                global_units,
                action.clone().into(),
                original_global_units,
            )
        }
        EntryTypes::UnitDefinition(unit_definition) => {
            let original_app_entry =
                UnitDefinition::must_get_record(&action.original_action_address)?;
            let original_unit_definition = match UnitDefinition::try_from(original_app_entry) {
                Ok(entry) => entry,
                Err(e) => {
                    return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                        "Expected to get UnitDefinition from Record: {e:?}"
                    )));
                }
            };
            crate::entries::global_units::update::validate_update_unit_definition(
                unit_definition,
                action.into(),
                original_unit_definition,
            )
        }
        EntryTypes::DataBlob(data_blob) => {
            crate::entries::data_blob::update::validate_update_data_blob(action, data_blob)
        }
        EntryTypes::DocDef(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a doc_def entry in this dna".to_string(),
        )),
        EntryTypes::ConversionTable(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a conversion table entry in this dna".to_string(),
        )),
        EntryTypes::RAVE(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a rave entries in this dna".to_string(),
        )),
        EntryTypes::ClosingStateSummary(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a closing state summary entries in this dna".to_string(),
        )),
        EntryTypes::OpeningStateSummary(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a opening state summary entries in this dna".to_string(),
        )),
        EntryTypes::Proposal(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a proposal entries in this dna".to_string(),
        )),
        EntryTypes::Reject(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a reject entries in this dna".to_string(),
        )),
        EntryTypes::Commitment(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a agree entries in this dna".to_string(),
        )),
        EntryTypes::Accept(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a accept entries in this dna".to_string(),
        )),
        EntryTypes::Receipt(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a commit receipt entries in this dna".to_string(),
        )),
        EntryTypes::Reclaim(_) => Ok(ValidateCallbackResult::Invalid(
            "Cannot update a reclaim entries in this dna".to_string(),
        )),
    }
}

fn get_original_action(
    action: &TypedAction<UpdateData>,
) -> ExternResult<TypedAction<EntryCreationData>> {
    // valid_record, not must_get_action: an update must not build on an unvalidated original.
    let original_action = must_get_valid_record(action.original_action_address.clone())?
        .action()
        .to_owned();
    let original_create_action = match TypedAction::<EntryCreationData>::try_from(original_action) {
        Ok(action) => action,
        Err(e) => {
            return Err(wasm_error!(
                "Expected to get TypedAction<EntryCreationData> from Action: {:?}",
                e
            ));
        }
    };
    Ok(original_create_action)
}
