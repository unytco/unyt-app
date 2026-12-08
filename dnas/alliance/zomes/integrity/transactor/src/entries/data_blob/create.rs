use crate::permission_space::PermissionSpaceTrait;
use crate::utils::verdict_from;
use hdi::prelude::*;
use rave_engine::types::DataBlob;

pub fn validate_create_data_blob(
    data_blob: DataBlob,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    // validate the json schema if it is provided.
    if let Err(e) = data_blob.validate_doc_def() {
        return rave_engine::prelude::invalid_or_host_error(e);
    }

    verdict_from(
        data_blob.permissions.check_create(&action),
        "Data blob is not valid for the given permissions",
    )
}
