use crate::entries::code_template::validate_create_code_template;
use crate::permission_space::check_entry_edit;
use hdi::prelude::*;
use rave_engine::types::CodeTemplate;

pub fn validate_update_code_template(
    action: TypedAction<UpdateData>,
    code_template: CodeTemplate,
) -> ExternResult<ValidateCallbackResult> {
    // Who may edit is the existing entry's question; whether the replacement is well formed is the
    // create rules' question. Asking the second one first would authorise the author's own claim.
    match check_entry_edit::<CodeTemplate, _>(
        &action.original_action_address,
        |ct| ct.permissions,
        &action.clone().into(),
    )? {
        ValidateCallbackResult::Valid => {}
        refused => return Ok(refused),
    }

    validate_create_code_template(action.into(), code_template)
}
