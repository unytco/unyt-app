//! Tag path links, bound to the tag they are filed under.
//!
//! `Tags::create_tag` files a link at `{root}.{scope}.{prefix}`, where root is
//! fixed by the link type, scope is the tag filter's, and prefix is the first
//! three characters of the lowercased tag. The link carries that tag, so the base
//! is reconstructible from it and a link cannot sit under a prefix its own tag
//! does not spell. The scope is not recoverable from the tag, so all three are
//! accepted.
//!
//! Where the link sits and who may write it are separate questions. The base rule
//! here answers the first; the second is the target entry's permission space,
//! except for `PathToDocDef`, whose entry carries none.

use super::base_binding::require_base;
use super::create_link::check_target_created_by_author;
use crate::links::LinkTypes;
use crate::permission_space::check_tag_link_permission;
use crate::system_anchors::path_base;
use hdi::prelude::*;
use rave_engine::types::tags::{tag_path, PREFIX_CHARS, SCOPES};

/// The base is the prefix path the tag spells, and whoever may edit the target
/// entry may tag it.
pub fn validate_create_link_tag_path_with_permission(
    link_type: LinkTypes,
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
    tag: &LinkTag,
    root_prefix: &str,
) -> ExternResult<ValidateCallbackResult> {
    if let Some(invalid) = require_tag_path_base(&base_address, tag, root_prefix)? {
        return Ok(invalid);
    }
    check_tag_link_permission(link_type, &target_address, &action.into())
}

/// `DocDef` carries no permission space, so the target's own author stays the
/// rule for the links filed against it.
pub fn validate_create_link_tag_path(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
    tag: &LinkTag,
    root_prefix: &str,
) -> ExternResult<ValidateCallbackResult> {
    if let Some(invalid) = require_tag_path_base(&base_address, tag, root_prefix)? {
        return Ok(invalid);
    }
    check_target_created_by_author(action, target_address)
}

fn require_tag_path_base(
    base_address: &AnyLinkableHash,
    tag: &LinkTag,
    root_prefix: &str,
) -> ExternResult<Option<ValidateCallbackResult>> {
    let Ok(tag) = String::from_utf8(tag.0.clone()) else {
        return Ok(Some(ValidateCallbackResult::Invalid(
            "A tag path link's tag must be the utf8 tag it is filed under".to_string(),
        )));
    };
    let prefix: String = tag.chars().take(PREFIX_CHARS).collect();
    let permitted = SCOPES
        .iter()
        .map(|scope| path_base(&tag_path(&[root_prefix, scope, &prefix])))
        .collect::<ExternResult<Vec<_>>>()?;
    Ok(require_base(base_address, &permitted))
}
