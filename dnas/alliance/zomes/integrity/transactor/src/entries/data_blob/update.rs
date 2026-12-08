use crate::permission_space::check_entry_edit;
use hdi::prelude::*;
use rave_engine::types::DataBlob;

pub fn validate_update_data_blob(
    action: TypedAction<UpdateData>,
    data_blob: DataBlob,
) -> ExternResult<ValidateCallbackResult> {
    match check_entry_edit::<DataBlob, _>(
        &action.original_action_address,
        |blob| blob.permissions,
        &action.clone().into(),
    )? {
        ValidateCallbackResult::Valid => {}
        refused => return Ok(refused),
    }

    crate::entries::data_blob::create::validate_create_data_blob(data_blob, action.into())
}
