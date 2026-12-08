//! One global definition in force at any instant, and one of each lane's.
//!
//! `is_valid_timestamp` admits `(effective_start_date, expiration_date]`, so
//! windows that meet exactly tile time instead of overlapping. Three rules keep
//! them tiling: a replacement starts where the definition it replaces ends, it
//! replaces the newest of its own lineage on the author's chain, and a second
//! lineage is refused. "In window" is then "the one in force", which is what
//! every reader of a cited definition already assumes.
//!
//! A lane's second lineage is refused only on the link that files it, so a lane
//! definition the progenitor commits with no link opens a lineage nothing
//! refuses.

use hdi::prelude::*;
use rave_engine::helper_fn::walk_authors_chain;
use rave_engine::types::entries::DeclaredEntryType;
use rave_engine::types::{GlobalDefinition, LaneDefinition};

/// The stretch of time a definition entry claims.
pub struct Window {
    pub effective_start_date: Timestamp,
    pub expiration_date: Timestamp,
}

/// A definition entry whose lineage this module judges.
pub trait DefinitionWindow: DeclaredEntryType + TryFrom<Record, Error = WasmError> {
    fn window(&self) -> Window;
}

impl DefinitionWindow for GlobalDefinition {
    fn window(&self) -> Window {
        self.lane_def.window()
    }
}

impl DefinitionWindow for LaneDefinition {
    fn window(&self) -> Window {
        Window {
            effective_start_date: self.effective_start_date,
            expiration_date: self.expiration_date,
        }
    }
}

/// Where a second lineage of this kind is refused.
pub enum SecondLineage {
    /// One lineage per chain, so a create with one already behind it is refused
    /// here.
    Here,
    /// One lineage per lane. The entry does not name the lane, which lives on
    /// the link that files it, so `links::create_link` refuses the second one.
    OnItsLink,
}

/// The rule for a `GlobalDefinition` or `LaneDefinition`, on both the create and
/// the update path.
pub fn validate_one_in_force<D: DefinitionWindow>(
    action: &TypedAction<EntryCreationData>,
    effective_start_date: Timestamp,
    second_lineage: SecondLineage,
) -> ExternResult<ValidateCallbackResult> {
    let Some(prev_action) = action.prev_action().cloned() else {
        return Ok(ValidateCallbackResult::Invalid(
            "A definition follows the actions a chain opens with, so it is never the chain's first"
                .to_string(),
        ));
    };
    match &action.data {
        EntryCreationData::Create(_) => match second_lineage {
            SecondLineage::OnItsLink => Ok(ValidateCallbackResult::Valid),
            SecondLineage::Here => opens_the_lineage::<D>(action.author(), prev_action),
        },
        EntryCreationData::Update(update) => replaces_the_newest::<D>(
            action,
            prev_action,
            effective_start_date,
            &update.original_action_address,
        ),
    }
}

/// A second create is a second lineage, and two lineages are two definitions in
/// force. The walk covers the author's own chain only, which is the whole
/// population for an entry only the progenitor writes.
fn opens_the_lineage<D: DefinitionWindow>(
    author: &AgentPubKey,
    prev_action: ActionHash,
) -> ExternResult<ValidateCallbackResult> {
    let before = walk_authors_chain(author, ChainFilter::new(prev_action))?;
    if before
        .iter()
        .any(|activity| D::is_declared_by(activity.action.action()))
    {
        return Ok(ValidateCallbackResult::Invalid(
            "This chain already holds a definition of this kind, and a second one would be in \
             force alongside it. Update the one it holds."
                .to_string(),
        ));
    }
    Ok(ValidateCallbackResult::Valid)
}

fn replaces_the_newest<D: DefinitionWindow>(
    action: &TypedAction<EntryCreationData>,
    prev_action: ActionHash,
    effective_start_date: Timestamp,
    original_action_address: &ActionHash,
) -> ExternResult<ValidateCallbackResult> {
    let replaced_record = D::must_get_record(original_action_address)?;
    if replaced_record.action().author() != action.author() {
        return Ok(ValidateCallbackResult::Invalid(
            "A definition is replaced only on the chain that wrote it".to_string(),
        ));
    }
    if replaced_record.action().action_seq() >= action.action_seq() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "A definition is replaced from later on the chain than itself: this action sits at {}, \
             the definition it replaces at {}",
            action.action_seq(),
            replaced_record.action().action_seq(),
        )));
    }

    let replaced = D::try_from(replaced_record)?;
    if effective_start_date != replaced.window().expiration_date {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "A replacement starts exactly where the definition it replaces ends, so no two are in \
             force at once and no moment is left without one: expected {:?}, got {:?}",
            replaced.window().expiration_date,
            effective_start_date,
        )));
    }

    // The whole chain before this action, not the stretch since the definition
    // it replaces: a close before that definition has to be seen too. A
    // replacement can only follow what it replaces, so any on the chain is one
    // since.
    let before = walk_authors_chain(action.author(), ChainFilter::new(prev_action))?;
    if before.iter().any(|activity| {
        matches!(
            &activity.action.action().data,
            ActionData::Update(update) if update.original_action_address == *original_action_address
        )
    }) {
        return Ok(ValidateCallbackResult::Invalid(
            "The definition this replaces was replaced already, so this one branches the lineage \
             and the two branches would be in force together. Replace the newest instead."
                .to_string(),
        ));
    }
    Ok(ValidateCallbackResult::Valid)
}

/// A lane names its definition on a link, so a lane holding two lineages is
/// refused where that name is: a lane-definition link whose base already carries
/// one on the author's own chain, filed against a create rather than an update.
pub fn opens_the_lanes_lineage(
    action: &TypedAction<CreateLinkData>,
    base_address: &AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    let Some(prev_action) = action.prev_action().cloned() else {
        return Ok(ValidateCallbackResult::Invalid(
            "A lane definition link follows the actions a chain opens with, so it is never the \
             chain's first"
                .to_string(),
        ));
    };
    let before = walk_authors_chain(action.author(), ChainFilter::new(prev_action))?;
    for activity in before.iter() {
        let ActionData::CreateLink(link) = &activity.action.action().data else {
            continue;
        };
        if link.zome_index != action.zome_index
            || link.link_type != action.link_type
            || link.base_address != *base_address
        {
            continue;
        }
        let Some(target) = link.target_address.clone().into_action_hash() else {
            continue;
        };
        // Only a create opens a lineage. The target rule on this same arm now
        // refuses a link filed against an update, so a valid chain carries
        // none; this is kept so the lineage rule holds on its own rather than
        // only beside that one.
        if matches!(
            must_get_action(target)?.action().data,
            ActionData::Create(_)
        ) {
            return Ok(ValidateCallbackResult::Invalid(
                "This lane already holds a definition, and a second one would be in force \
                 alongside it. Update the one it holds."
                    .to_string(),
            ));
        }
    }
    Ok(ValidateCallbackResult::Valid)
}
