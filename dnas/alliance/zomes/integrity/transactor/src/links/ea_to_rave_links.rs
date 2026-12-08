use super::base_binding::check_base_named_by_target;
use hdi::prelude::*;
use rave_engine::types::RAVE;

/// A RAVE reachable from an agreement it does not name marks that agreement run.
/// The link cannot be deleted, so a one-time-run agreement marked this way stays
/// fulfilled.
pub fn validate_create_link_smart_agreement_to_raves(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    check_base_named_by_target::<RAVE, _>(
        action,
        base_address,
        target_address,
        |rave| Some(rave.smart_agreement.clone()),
        "RAVE",
    )
}
