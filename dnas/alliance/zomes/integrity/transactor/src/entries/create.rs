use crate::entries::*;
use hdi::prelude::*;

pub fn validate_create_entry(
    app_entry: EntryTypes,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    match app_entry {
        EntryTypes::Proposal(x) => proposal::validate_proposal(x, action),
        EntryTypes::Commitment(x) => commitment::validate_commitment(x, action),
        EntryTypes::Accept(x) => accept::validate_accept(x, action),
        EntryTypes::Receipt(x) => receipt::validate_receipt(x, action),
        EntryTypes::Reclaim(x) => reclaim::validate_reclaim(x, action),
        EntryTypes::Reject(x) => reject::validate_reject(x, action),
        EntryTypes::CodeTemplate(x) => code_template::validate_create_code_template(action, x),
        EntryTypes::SmartAgreement(x) => {
            smart_agreement::validate_create_smart_agreement(action, x)
        }
        EntryTypes::RAVE(rave) => {
            let action: Action = action.into();
            if let Some(refusal) = crate::utils::not_as_encoded(&rave, &action)? {
                return Ok(refusal);
            }
            rave::validate_create_rave(action, rave)
        }
        EntryTypes::GlobalDefinition(global_definition) => {
            global_definition::create::validate_global_definition(global_definition, action)
        }
        EntryTypes::GlobalUnits(global_units) => {
            global_units::create::validate_create_global_units(global_units, action)
        }
        EntryTypes::UnitDefinition(unit_definition) => {
            global_units::create::validate_create_unit_definition(unit_definition, action)
        }
        EntryTypes::LaneBasicProperties(lane_basic_properties) => {
            lane_basic_properties::create::validate_lane_basic_properties(
                lane_basic_properties,
                action,
            )
        }
        EntryTypes::LaneDefinition(lane_definition) => {
            lane_definition::create::validate_lane_definition(lane_definition, action)
        }
        EntryTypes::DataBlob(data_blob) => {
            data_blob::create::validate_create_data_blob(data_blob, action)
        }
        EntryTypes::ConversionTable(conversion_table) => {
            conversion_table::create::validate_create_conversion_table(conversion_table, action)
        }
        EntryTypes::DocDef(doc_def) => doc_def::create::validate_create_doc_def(doc_def, action),
        EntryTypes::ClosingStateSummary(state) => {
            migration::close::validate_migration_close(state, action)
        }
        EntryTypes::OpeningStateSummary(state) => {
            migration::open::validate_opening_state_summary(state, action)
        }
    }
}
