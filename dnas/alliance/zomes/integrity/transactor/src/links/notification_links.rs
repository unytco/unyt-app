//! Notifications, bound to the agent the thing they point at names.
//!
//! Each of these puts an item into the base agent's incoming list. Unbound, an
//! author can drop work or a payment they were never party to into anyone's
//! list. The recipient is named by what the link targets, so each rule reads it
//! from there rather than trusting the base.

use super::base_binding::require_base;
use hdi::prelude::*;
use rave_engine::types::entries::rave::parked_link::ParkedLinkType;
use rave_engine::types::{RoleQualification, SmartAgreement, RAVE};

/// The RAVE names who it pays.
pub fn validate_create_link_receiver_deposit_notification(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    let Some(target_hash) = target_address.into_action_hash() else {
        return Ok(ValidateCallbackResult::Invalid(
            "A receiver deposit notification must target an action hash".to_string(),
        ));
    };
    let (rave, rave_record) = RAVE::must_get(&target_hash)?;
    if action.author() != rave_record.action().author() {
        return Ok(ValidateCallbackResult::Invalid(
            "Author of a receiver deposit notification must be the author of the RAVE".to_string(),
        ));
    }
    let receivers: Vec<AnyLinkableHash> = rave
        .output
        .get_receivers()
        .into_iter()
        .map(Into::into)
        .collect();
    if let Some(invalid) = require_base(&base_address, &receivers) {
        return Ok(invalid);
    }
    Ok(ValidateCallbackResult::Valid)
}

/// A parked link names its executor as its own target, so the notification goes
/// to that agent and no other.
///
/// Only a parked spend reaches an executor: `handle_parked_spend_transaction_processor`
/// refuses any role whose link type is not one of these two.
pub fn validate_create_link_executor_parked_link_notification(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    let Some((parked_link, parked_link_author, parked_link_type)) =
        must_get_parked_link(target_address)?
    else {
        return Ok(ValidateCallbackResult::Invalid(
            "An executor notification must target a parked link".to_string(),
        ));
    };
    if !matches!(
        parked_link_type,
        ParkedLinkType::ParkedSpendBalance(_) | ParkedLinkType::ParkedSpendCredit(_)
    ) {
        return Ok(ValidateCallbackResult::Invalid(
            "An executor notification must target a parked spend link".to_string(),
        ));
    }
    if action.author() != &parked_link_author {
        return Ok(ValidateCallbackResult::Invalid(
            "Author of an executor notification must be the author of the parked link".to_string(),
        ));
    }
    if let Some(invalid) = require_base(
        &base_address,
        std::slice::from_ref(&parked_link.target_address),
    ) {
        return Ok(invalid);
    }
    Ok(ValidateCallbackResult::Valid)
}

/// The parked link is based on the agreement, and the agreement names which
/// agents may spend against it.
/// Only a parked data link raises an invoice: `handle_create_parked_link` writes
/// these notifications inside a `ParkedLinkType::ParkedData` arm and nowhere else.
pub fn validate_create_link_spender_parked_invoice_notification(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    let Some((parked_link, parked_link_author, parked_link_type)) =
        must_get_parked_link(target_address)?
    else {
        return Ok(ValidateCallbackResult::Invalid(
            "A spender notification must target a parked link".to_string(),
        ));
    };
    if !matches!(parked_link_type, ParkedLinkType::ParkedData(_)) {
        return Ok(ValidateCallbackResult::Invalid(
            "A spender notification must target a parked data link".to_string(),
        ));
    }
    if action.author() != &parked_link_author {
        return Ok(ValidateCallbackResult::Invalid(
            "Author of a spender notification must be the author of the parked link".to_string(),
        ));
    }
    let Some(agreement_hash) = parked_link.base_address.clone().into_action_hash() else {
        return Ok(ValidateCallbackResult::Invalid(
            "The parked link a spender notification targets must be based on an agreement"
                .to_string(),
        ));
    };
    let agreement = SmartAgreement::must_get(&agreement_hash)?;
    if let Some(invalid) = require_base(&base_address, &authorized_spenders(&agreement)) {
        return Ok(invalid);
    }
    Ok(ValidateCallbackResult::Valid)
}

/// The agents the agreement authorises in its spender role. A role qualified any
/// other way names nobody, and the coordinator notifies nobody for it.
fn authorized_spenders(agreement: &SmartAgreement) -> Vec<AnyLinkableHash> {
    agreement
        .roles
        .iter()
        .filter(|role| role.ct_role_id.to_lowercase() == "spender")
        .filter_map(|role| match &role.qualification {
            RoleQualification::Authorized(spenders) => Some(spenders),
            _ => None,
        })
        .flatten()
        .map(|spender| AgentPubKey::from(spender.clone()).into())
        .collect()
}

/// `None` when the hash does not name a parked link, which no producer of these
/// notifications can write. A create link of some other type parses no further
/// than its action, so the link type and the tag both have to hold.
fn must_get_parked_link(
    target_address: AnyLinkableHash,
) -> ExternResult<Option<(TypedAction<CreateLinkData>, AgentPubKey, ParkedLinkType)>> {
    let Some(target_hash) = target_address.into_action_hash() else {
        return Ok(None);
    };
    let record = must_get_valid_record(target_hash)?;
    let author = record.action().author().clone();
    let Ok(create_link) = TypedAction::<CreateLinkData>::try_from(record.action().clone()) else {
        return Ok(None);
    };
    // A link type outside this zome, or a tag that will not decode, is a target
    // no producer wrote.
    let Some(parked_link_type) = ParkedLinkType::declared_by(&create_link.data)? else {
        return Ok(None);
    };
    Ok(Some((create_link, author, parked_link_type)))
}
