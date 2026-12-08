use hdk::prelude::*;
use rave_engine::debug;
use transactor_integrity::prelude::*;

/// Function to create a new LaneDefinition
///
/// This can only be used by System Anchors and the progenitor of the system
pub fn create_lane_definition(
    lane_definition: LaneDefinitionCreate,
) -> ExternResult<ActionHashB64> {
    // Convert definition more efficiently
    let definition: LaneDefinition = lane_definition.clone().into();
    let action_hash = create_entry(EntryTypes::LaneDefinition(definition))?;

    // Create link to original Lane basic properties
    create_link(
        lane_definition.origin_id,
        action_hash.clone(),
        LinkTypes::LaneDefinition,
        "lane_definition",
    )?;
    Ok(action_hash.into())
}

/// function to update a LaneDefinition
/// This can only be used by the progenitor of the system
/// and the System Anchors
#[hdk_extern]
pub fn update_lane_definition(update: LaneDefinitionCreate) -> ExternResult<ActionHash> {
    debug!("Updating LaneDefinition: {:?}", update);
    let latest_record = get_latest_lane_definition(&update.origin_id)?;
    debug!("Latest LaneDefinition: {:?}", latest_record);
    let mut lane_definition: LaneDefinition = update.clone().into();
    super::place_after(latest_record.entry.expiration_date, &mut lane_definition)?;
    debug!("LaneDefinition: {:?}", lane_definition);
    update_entry(
        latest_record.record.action_address().clone(),
        EntryTypes::LaneDefinition(lane_definition),
    )
}

pub fn get_latest_lane_definition(
    definition_id: &ActionHashB64,
) -> ExternResult<LoadedLinks<LaneDefinition>> {
    let values = get_links_and_load_type::<LaneDefinition>(
        LinkQuery::try_new(definition_id.clone(), LinkTypes::LaneDefinition)?,
        GetStrategy::Network,
    )?;

    // Get first record more efficiently
    values
        .first()
        .cloned()
        .ok_or_else(|| wasm_error!("LaneDefinition not found"))
}
