use super::base_binding::{check_base_named_by_target, require_base, require_target_authored_by};
use hdi::prelude::*;
use rave_engine::types::{CodeTemplate, SmartAgreement};

/// Both consumers of this link take element zero of an unordered `get_links`, so
/// a link from any code template to an agreement that does not name it decides
/// which template the agreement runs under.
pub fn validate_create_link_code_template_to_smart_agreements(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    check_base_named_by_target::<SmartAgreement, _>(
        action,
        base_address,
        target_address,
        |smart_agreement| Some(smart_agreement.code_template_id.clone()),
        "SmartAgreement",
    )
}

pub fn validate_create_link_all_code_templates(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
    permitted_bases: &[AnyLinkableHash],
) -> ExternResult<ValidateCallbackResult> {
    if let Some(invalid) = require_base(&base_address, permitted_bases) {
        return Ok(invalid);
    }
    match require_target_authored_by::<CodeTemplate>(&action, target_address, "CodeTemplate")? {
        Ok(_) => Ok(ValidateCallbackResult::Valid),
        Err(invalid) => Ok(invalid),
    }
}
