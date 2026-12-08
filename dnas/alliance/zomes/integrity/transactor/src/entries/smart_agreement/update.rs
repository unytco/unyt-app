use crate::entries::smart_agreement::validate_create_smart_agreement;
use crate::permission_space::check_entry_edit;
use hdi::prelude::*;
use rave_engine::types::SmartAgreement;

pub fn validate_update_smart_agreement(
    action: TypedAction<UpdateData>,
    smart_agreement: SmartAgreement,
) -> ExternResult<ValidateCallbackResult> {
    match check_entry_edit::<SmartAgreement, _>(
        &action.original_action_address,
        |sa| sa.permissions,
        &action.clone().into(),
    )? {
        ValidateCallbackResult::Valid => {}
        refused => return Ok(refused),
    }

    validate_create_smart_agreement(action.into(), smart_agreement)
}
