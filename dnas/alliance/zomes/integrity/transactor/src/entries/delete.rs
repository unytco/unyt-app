// use crate::entries::EntryTypes;
use hdi::prelude::*;

pub fn validate_delete_entry(
    _original_action_hash: ActionHash,
    action: TypedAction<DeleteData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Invalid(format!(
        "No Action are expected to be deleted, trying to delete {action:?}"
    )))
}

//  todo: Add back when we need this features
// pub fn validate_delete_entry(
//     original_action_hash: ActionHash,
// action: Delete,
// ) -> ExternResult<ValidateCallbackResult> {
//     let original_record = must_get_valid_record(original_action_hash)?;
//     let original_record_action = original_record.action().clone();
//     let original_action = match TypedAction::<EntryCreationData>::try_from(original_record_action) {
//         Ok(action) => action,
//         Err(e) => {
//             return Ok(ValidateCallbackResult::Invalid(format!(
//                 "Expected to get TypedAction<EntryCreationData> from Action: {e:?}"
//             )));
//         }
//     };
//     let app_entry_type = match original_action.entry_type() {
//         EntryType::App(app_entry_type) => app_entry_type,
//         _ => {
//             return Ok(ValidateCallbackResult::Valid);
//         }
//     };
//     let entry = match original_record.entry().as_option() {
//         Some(entry) => entry,
//         None => {
//             return Ok(ValidateCallbackResult::Invalid(
//                 "Original record for a delete must contain an entry".to_string(),
//             ));
//         }
//     };
//     let original_app_entry = match EntryTypes::deserialize_from_type(
//         app_entry_type.zome_index,
//         app_entry_type.entry_index,
//         entry,
//     )? {
//         Some(app_entry) => app_entry,
//         None => {
//             return Ok(ValidateCallbackResult::Invalid(
//                 "Original app entry must be one of the defined entry types for this zome"
//                     .to_string(),
//             ));
//         }
//     };
//     match original_app_entry {
//         EntryTypes::CodeTemplate(original_code_template) => {
//             crate::entries::code_template::validate_delete_code_template(
//                 action,
//                 original_action,
//                 original_code_template,
//             )
//         }
//         EntryTypes::SmartAgreement(original_smart_agreement) => {
//             crate::entries::smart_agreement::validate_delete_smart_agreement(
//                 action,
//                 original_action,
//                 original_smart_agreement,
//             )
//         }
//         _ => Ok(ValidateCallbackResult::Invalid(format!(
//             "No Action are expected to be deleted, trying to delete {action:?}"
//         ))),
//     }
// }
