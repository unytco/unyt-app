use super::base_binding::check_base_named_by_target;
use hdi::prelude::*;
use rave_engine::types::DataBlob;

/// A blob that names no doc def is written with no link at all, so a link
/// claiming one is a base its producer never wrote.
pub fn validate_create_link_doc_def_to_data_blob(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    check_base_named_by_target::<DataBlob, _>(
        action,
        base_address,
        target_address,
        |data_blob| data_blob.doc_def_hash.clone(),
        "DataBlob",
    )
}
