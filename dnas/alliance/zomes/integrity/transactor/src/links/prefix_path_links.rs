//! `PrefixPath` links, the structural tree `TypedPath::ensure()` builds.
//!
//! What the rule defends against: `docs/architecture/features/prefix-path/dna.md`.
//!
//! Two constraints on anything edited here. The tag is compared as bytes, never
//! decoded and compared: `children()` deduplicates on raw tag bytes, so a tag
//! that decodes to the same component but differs in its bytes is another child.
//! And every check is `hash_entry`, which hdi computes in the guest, so this
//! validator makes no host call and can never defer.

use hdi::hash_path::path::root_hash;
use hdi::prelude::*;
use rave_engine::types::tags::{tag_path, PREFIX_CHARS, ROOTS, SCOPES};

pub fn validate_create_link_prefix_path(
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
    tag: &LinkTag,
) -> ExternResult<ValidateCallbackResult> {
    let Some(parent) = addressed_parent(&base_address)? else {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Prefix path link base {base_address:?} is not a path of the tag tree"
        )));
    };
    let Some(leaf) = decode_component(tag) else {
        return Ok(ValidateCallbackResult::Invalid(
            "A prefix path link's tag must encode the component of the path it points at"
                .to_string(),
        ));
    };
    if !parent.accepts(&leaf) {
        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
            "Prefix path component is not {} of the tag tree: {leaf:?}",
            parent.child_kind()
        )));
    }

    let mut child = parent.into_path();
    child.append_component(leaf);
    if AnyLinkableHash::from(child.path_entry_hash()?) != target_address {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Prefix path link target {target_address:?} is not the path its tag names under its base"
        )));
    }
    if child.make_tag()? != *tag {
        return Ok(ValidateCallbackResult::Invalid(
            "A prefix path link's tag must be the canonical encoding of its component".to_string(),
        ));
    }
    Ok(ValidateCallbackResult::Valid)
}

/// A path the tree can hang a child off, and what that child may be.
enum Parent {
    /// The global path root, shared by every path tree. Its children here are
    /// the tag tree's roots.
    PathRoot,
    Root(Path),
    Scope(Path),
}

impl Parent {
    fn accepts(&self, leaf: &Component) -> bool {
        match self {
            Parent::PathRoot => ROOTS.iter().any(|root| Component::from(*root) == *leaf),
            Parent::Root(_) => SCOPES.iter().any(|scope| Component::from(*scope) == *leaf),
            Parent::Scope(_) => is_tag_prefix(leaf),
        }
    }

    fn child_kind(&self) -> &'static str {
        match self {
            Parent::PathRoot => "a root",
            Parent::Root(_) => "a scope",
            Parent::Scope(_) => "a tag prefix",
        }
    }

    fn into_path(self) -> Path {
        match self {
            Parent::PathRoot => Path::default(),
            Parent::Root(path) | Parent::Scope(path) => path,
        }
    }
}

/// The one path whose hash is `base`, or `None` when the base is not in the tree.
fn addressed_parent(base: &AnyLinkableHash) -> ExternResult<Option<Parent>> {
    if *base == root_hash()? {
        return Ok(Some(Parent::PathRoot));
    }
    for root in ROOTS {
        let root_path = tag_path(&[root]);
        if *base == AnyLinkableHash::from(root_path.path_entry_hash()?) {
            return Ok(Some(Parent::Root(root_path)));
        }
        for scope in SCOPES {
            let scope_path = tag_path(&[root, scope]);
            if *base == AnyLinkableHash::from(scope_path.path_entry_hash()?) {
                return Ok(Some(Parent::Scope(scope_path)));
            }
        }
    }
    Ok(None)
}

fn decode_component(tag: &LinkTag) -> Option<Component> {
    SerializedBytes::from(UnsafeBytes::from(tag.0.clone()))
        .try_into()
        .ok()
}

/// What `TagFilter::prefix` yields: the leading characters of a lowercased tag,
/// so a short string that is already lowercase. `str::to_lowercase` is
/// idempotent, so this rejects nothing the producer can write.
fn is_tag_prefix(leaf: &Component) -> bool {
    let Ok(prefix) = String::try_from(leaf) else {
        return false;
    };
    let chars = prefix.chars().count();
    chars > 0 && chars <= PREFIX_CHARS && prefix == prefix.to_lowercase()
}
