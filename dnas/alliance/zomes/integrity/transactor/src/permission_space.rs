use crate::links::LinkTypes;
use crate::utils::{created_by_progenitor, verdict_from};
use hdi::prelude::*;
use rave_engine::prelude::invalid_or_host_error;
use rave_engine::types::entries::DeclaredEntryType;
use rave_engine::types::{
    CodeTemplate, DataBlob, GlobalDefinition, LaneDefinition, PermissionSpace, SmartAgreement,
};

pub trait PermissionSpaceTrait {
    fn check_create(&self, action: &TypedAction<EntryCreationData>) -> ExternResult<bool>;
    /// The acting action is a plain `Action` so a tag link's create and delete ask this too.
    fn check_update(&self, original_action: &Action, action: &Action) -> ExternResult<bool>;
    fn check_global(&self, hash: &Option<ActionHash>, action: &Action) -> ExternResult<bool>;
    fn check_lane(&self, hash: &Option<ActionHash>, action: &Action) -> ExternResult<bool>;
    fn check_default(&self, original_action: &Action, action: &Action) -> bool;
}

impl PermissionSpaceTrait for PermissionSpace {
    fn check_create(&self, action: &TypedAction<EntryCreationData>) -> ExternResult<bool> {
        if created_by_progenitor(action.author())? {
            return Ok(true);
        }
        match self {
            PermissionSpace::Global(hash) => self.check_global(hash, &action.clone().into()),
            PermissionSpace::Lane(hash) => self.check_lane(hash, &action.clone().into()),
            PermissionSpace::Default => Ok(true),
        }
    }
    fn check_update(&self, original_action: &Action, action: &Action) -> ExternResult<bool> {
        if created_by_progenitor(action.author())? {
            return Ok(true);
        }
        match self {
            PermissionSpace::Global(hash) => self.check_global(hash, action),
            PermissionSpace::Lane(hash) => self.check_lane(hash, action),
            PermissionSpace::Default => Ok(self.check_default(original_action, action)),
        }
    }

    fn check_global(&self, hash: &Option<ActionHash>, action: &Action) -> ExternResult<bool> {
        let author = action.author();
        // should have a hash because only a progenitor can create a global definition
        let Some(hash) = hash else {
            return Ok(false);
        };
        // Propagate host errors so the conductor can retry on unresolved deps,
        // rather than collapsing them into "permission denied".
        let global_settings = GlobalDefinition::must_get(&hash.to_owned())?;
        if global_settings.is_valid_timestamp(action).is_err() {
            return Ok(false);
        }
        Ok(global_settings.check_special_agent(&author.clone().into()))
    }
    fn check_lane(&self, hash: &Option<ActionHash>, action: &Action) -> ExternResult<bool> {
        let author = action.author();

        // should have a hash because only a progenitor can create a lane definition
        let Some(hash) = hash else {
            return Ok(false);
        };
        // Propagate host errors so the conductor can retry on unresolved deps,
        // rather than collapsing them into "permission denied".
        let lane_settings = LaneDefinition::must_get(hash)?;
        if lane_settings.is_valid_timestamp(action).is_err() {
            return Ok(false);
        }
        Ok(lane_settings.check_special_agent(&author.clone().into()))
    }
    fn check_default(&self, original_action: &Action, action: &Action) -> bool {
        if original_action.author() == action.author() {
            return true;
        }
        false
    }
}

/// A tag link belongs to the entry it points at, so whoever may edit that entry may add or remove
/// its tags. `link_type` fixes the entry type the target must carry, which stops a link borrowing
/// the laxer permission space of some other entry. An entry whose space a later update widened
/// keeps the space it was tagged under until it is retagged.
pub fn check_tag_link_permission(
    link_type: LinkTypes,
    target_address: &AnyLinkableHash,
    action: &Action,
) -> ExternResult<ValidateCallbackResult> {
    let Some(target_hash) = target_address.clone().into_action_hash() else {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "A {link_type:?} link must target an action hash, got {target_address}"
        )));
    };

    match link_type {
        LinkTypes::PathToCT => {
            check_entry_edit::<CodeTemplate, _>(&target_hash, |e| e.permissions, action)
        }
        LinkTypes::PathToEA => {
            check_entry_edit::<SmartAgreement, _>(&target_hash, |e| e.permissions, action)
        }
        LinkTypes::PathToDataBlob => {
            check_entry_edit::<DataBlob, _>(&target_hash, |e| e.permissions, action)
        }
        other => Ok(ValidateCallbackResult::Invalid(format!(
            "{other:?} is not a tag link, so it carries no permission space"
        ))),
    }
}

/// Whether `action`'s author may edit the entry at `hash`, read as `T`.
///
/// The space comes off the entry that exists. An update carries a replacement entry declaring its
/// own space, and authorising against that would let any agent name a space they control and be
/// handed the entry.
pub fn check_entry_edit<T, F>(
    hash: &ActionHash,
    permissions: F,
    action: &Action,
) -> ExternResult<ValidateCallbackResult>
where
    T: DeclaredEntryType + TryFrom<Record>,
    F: FnOnce(T) -> PermissionSpace,
{
    let (space, created_by) = match permissions_of::<T, F>(hash, permissions) {
        Ok(found) => found,
        Err(e) => return invalid_or_host_error(e),
    };

    verdict_from(
        space.check_update(&created_by, action),
        format!(
            "{} may not edit the {} at {hash}",
            action.author(),
            short_type_name::<T>(),
        ),
    )
}

fn short_type_name<T>() -> &'static str {
    std::any::type_name::<T>()
        .rsplit("::")
        .next()
        .unwrap_or("entry")
}

/// The fetch error propagates verbatim, so a dependency this node has not gossiped yet stays a
/// retry. A decode failure cannot vary between nodes once the slot matches, so it is stated as
/// `Guest` rather than left to the derive.
fn permissions_of<T, F>(
    target_hash: &ActionHash,
    permissions: F,
) -> ExternResult<(PermissionSpace, Action)>
where
    T: DeclaredEntryType + TryFrom<Record>,
    F: FnOnce(T) -> PermissionSpace,
{
    let record = T::must_get_record(target_hash)?;
    let entry = T::try_from(record.clone()).map_err(|_| {
        wasm_error!(WasmErrorInner::Guest(format!(
            "the record at {target_hash} is committed as {} but does not decode as one",
            std::any::type_name::<T>()
        )))
    })?;
    Ok((permissions(entry), record.action().to_owned()))
}
