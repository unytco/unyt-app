use hdi::prelude::*;
use rave_engine::warn;

/// The executor is the ORIGINAL create-link's target. It is read off `original_action`
/// rather than taken as a parameter because the delete action carries a `base_address` of
/// the same type that Holochain does not sys-validate against the create-link's — passing
/// either in would be author-supplied input standing in for an authority-derived value.
pub fn validate_deleting_parked_link(
    original_action: TypedAction<CreateLinkData>,
    action: TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let target_address = original_action.target_address.clone();
    // only letting executor delete the parked link
    let author = action.author().clone();
    if let Ok(executor) = target_address.clone().try_into() {
        if author == executor {
            return Ok(ValidateCallbackResult::Valid);
        }
    } else {
        warn!(
            "VALIDATION: Invalid target address for parked link | action={:?} target={}",
            original_action, target_address
        );
    }

    Ok(ValidateCallbackResult::Invalid(String::from(
        "Parked Link can only be deleted by the assigned executor",
    )))
}
