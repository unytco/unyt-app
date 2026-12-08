//! Binding a link's base to the place its producer could have written it.
//!
//! The base is chosen by whoever writes the link, so a type that never checks it
//! lets an author hang their own entry off any base they like. Every rule here
//! settles the same way on every node and needs no lookup a peer could answer
//! differently.

use crate::utils::get_attached_record;
use hdi::prelude::*;
use rave_engine::types::entries::DeclaredEntryType;

/// `permitted` is the whole set of bases this type is written at: an agent's own
/// key, or the anchors a producer resolves before it writes.
pub fn require_base(
    base_address: &AnyLinkableHash,
    permitted: &[AnyLinkableHash],
) -> Option<ValidateCallbackResult> {
    if permitted.contains(base_address) {
        return None;
    }
    Some(base_not_written_at(base_address))
}

/// The refusal a base outside the permitted set settles as, for a caller that
/// walks the permitted bases itself.
pub fn base_not_written_at(base_address: &AnyLinkableHash) -> ValidateCallbackResult {
    ValidateCallbackResult::Invalid(format!(
        "Link base {base_address:?} is not a base this link type is written at"
    ))
}

/// The target is a record of type `R` that the link's own author wrote, with the
/// record it resolved to for a caller that has a further rule about the action.
///
/// The outer `Err` still means retry; the inner one is the verdict a caller
/// returns as it stands.
pub fn require_target_authored_by<R>(
    action: &TypedAction<CreateLinkData>,
    target_address: AnyLinkableHash,
    target_name: &str,
) -> ExternResult<Result<(R, Record), ValidateCallbackResult>>
where
    R: TryFrom<Entry> + DeclaredEntryType,
{
    let Some((target, target_record)) = get_attached_record::<R>(target_address)? else {
        return Ok(Err(ValidateCallbackResult::Invalid(format!(
            "Link target must be an action hash naming a {target_name}"
        ))));
    };
    if action.author() != target_record.action().author() {
        return Ok(Err(ValidateCallbackResult::Invalid(format!(
            "Author of the link must be the author of the {target_name} it attaches"
        ))));
    }
    Ok(Ok((target, target_record)))
}

/// The target is an `R` the link's own author created, and not an update of one.
///
/// An update declares the entry-def slot of the entry it writes, so the type
/// alone accepts one, and a `LaneBasicProperties` update is open to a lane's
/// editors as well as the progenitor. Every producer of a link with this rule
/// names the hash `create_entry` returned, so a creation is the whole of what
/// any of them writes.
pub fn require_created_target_of_type<R>(
    action: &TypedAction<CreateLinkData>,
    target_address: AnyLinkableHash,
    target_name: &str,
) -> ExternResult<ValidateCallbackResult>
where
    R: TryFrom<Entry> + DeclaredEntryType,
{
    let (_, target_record) =
        match require_target_authored_by::<R>(action, target_address, target_name)? {
            Ok(target) => target,
            Err(invalid) => return Ok(invalid),
        };
    if target_record.action().action_type() != ActionType::Create {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Link target must be a {target_name} its author created, not an update of one"
        )));
    }
    Ok(ValidateCallbackResult::Valid)
}

/// The link base is a hash the target entry itself names.
///
/// `named` reads the field the producer set the base from. A target that names
/// nothing cannot carry a link of this type at all.
pub fn check_base_named_by_target<R, F>(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
    named: F,
    target_name: &str,
) -> ExternResult<ValidateCallbackResult>
where
    R: TryFrom<Entry> + DeclaredEntryType,
    F: FnOnce(&R) -> Option<ActionHash>,
{
    let (target, _) = match require_target_authored_by::<R>(&action, target_address, target_name)? {
        Ok(target) => target,
        Err(invalid) => return Ok(invalid),
    };
    let Some(named) = named(&target) else {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "{target_name} names no base for this link type"
        )));
    };
    if AnyLinkableHash::from(named) != base_address {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Link base {base_address:?} is not the base the {target_name} names"
        )));
    }
    Ok(ValidateCallbackResult::Valid)
}
