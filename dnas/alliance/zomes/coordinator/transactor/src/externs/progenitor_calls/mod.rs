//! All functions in this file are only used by the progenitor and one else who tries will fail to validate

pub mod global_definition;
pub mod global_units;
pub mod lane_definition;
use crate::externs::progenitor_calls::lane_definition::create_lane_definition;
use global_units::handle_add_global_units;
use hdk::prelude::*;
use std::collections::BTreeMap;
use transactor_integrity::prelude::*;

/// This function is used to initialize a new lane
/// This can only be committed by the progenitor and one else who tries will fail to validate
///
/// It will create the basic properties and the definition
/// and add the units to the definition
///
/// The definition is optional and if it is not provided, the function will return the action hash of the basic properties
///
/// The function will return the action hash of the lane
#[hdk_extern]
pub fn initialize_lane(sn: LaneInit) -> ExternResult<ActionHashB64> {
    // Pre-allocate service_units vector with known capacity

    let action_hash = create_lane_basic_properties(sn.basic_properties)?;

    // Process unit definitions more efficiently
    let mut service_units = BTreeMap::new();
    for unit_definition in sn.unit_definitions {
        let (unit_index, action_hash) = handle_add_global_units(unit_definition)?;
        service_units.insert(unit_index.to_string(), action_hash);
    }

    // add the new units to the definition
    let mut lane_definition = sn.definition;
    lane_definition.service_units = UnitIndexMap(service_units);

    // add definition
    let lane_definition = LaneDefinitionCreate::from(action_hash.clone(), lane_definition);
    create_lane_definition(lane_definition)
}

/// The version of a definition's lineage that is in force now, walking back
/// from its newest version. A replacement is written before it takes effect, so
/// the newest version is the pending one whenever an edit is waiting, and what a
/// spend must cite is the version behind it.
///
/// "In force" here is "its window has begun". Whether it has also expired is
/// deliberately not asked: picking an expired definition is X10, and this keeps
/// the behaviour it describes rather than fixing it in passing.
pub fn version_in_force(
    latest: Record,
    get_strategy: GetStrategy,
    has_begun: impl Fn(&Record) -> ExternResult<bool>,
) -> ExternResult<Option<Record>> {
    let mut record = latest;
    loop {
        if has_begun(&record)? {
            return Ok(Some(record));
        }
        let ActionData::Update(update) = &record.action().data else {
            return Ok(None);
        };
        let previous = get(
            update.original_action_address.clone(),
            GetOptions::default().with_strategy(get_strategy),
        )?;
        match previous {
            Some(previous) => record = previous,
            None => return Ok(None),
        }
    }
}

/// Places a replacement definition's window: it starts exactly where the
/// definition it replaces ends, and runs for as long as the caller asked for.
/// Windows then tile rather than overlap, which is what lets a validator read
/// "in window" as "the one in force". The caller chooses the length; where it
/// sits is the rule's.
pub fn place_after(replaced_expiry: Timestamp, window: &mut LaneDefinition) -> ExternResult<()> {
    let requested = window
        .expiration_date
        .as_micros()
        .checked_sub(window.effective_start_date.as_micros())
        .filter(|requested| *requested > 0)
        .ok_or_else(|| {
            wasm_error!(
                "a definition's window must end after it starts, and this one runs from {:?} to {:?}",
                window.effective_start_date,
                window.expiration_date
            )
        })?;
    let expiration_date = replaced_expiry
        .as_micros()
        .checked_add(requested)
        .ok_or_else(|| {
            wasm_error!(
                "a window of {}us starting at {:?} runs past the end of time",
                requested,
                replaced_expiry
            )
        })?;
    window.effective_start_date = replaced_expiry;
    window.expiration_date = Timestamp::from_micros(expiration_date);
    Ok(())
}

fn create_lane_basic_properties(lane_properties: LaneBasicProperties) -> ExternResult<ActionHash> {
    let action_hash = create_entry(EntryTypes::LaneBasicProperties(lane_properties))?;

    // Create link to system anchor
    let system_anchor = AlliancePaths::new().lanes.path_entry_hash()?;
    create_link(
        system_anchor,
        action_hash.clone(),
        LinkTypes::SystemAnchor,
        "lane",
    )?;
    Ok(action_hash)
}
