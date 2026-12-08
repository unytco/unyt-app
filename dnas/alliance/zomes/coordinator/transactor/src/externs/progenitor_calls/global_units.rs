use crate::externs::progenitor_calls::lane_definition::{
    get_latest_lane_definition, update_lane_definition,
};
use hdk::prelude::*;
use transactor_integrity::prelude::*;

/// This function will be used by the progenitor to add service units
/// and updated their index in the Lane definition
#[hdk_extern]
pub fn add_global_units(data: AddLaneUnit) -> ExternResult<u8> {
    let mut service_units = Vec::with_capacity(data.unit_definitions.len());

    for unit in data.unit_definitions {
        let unit_index = handle_add_global_units(unit)?;
        service_units.push(unit_index);
    }
    let p = get_latest_lane_definition(&data.lane_origin_id.clone())?;
    let mut new_service_units = p.entry.service_units.clone();
    for (index, action_hash) in service_units {
        new_service_units.0.insert(index.to_string(), action_hash);
    }

    let a = p
        .entry
        .into_ext(data.lane_origin_id.clone(), new_service_units);

    update_lane_definition(a)?;

    Ok(0)
}

pub fn handle_add_global_units(
    unit_definition: UnitDefinition,
) -> ExternResult<(UnitIndex, ActionHashB64)> {
    let action_hash = create_entry(EntryTypes::UnitDefinition(unit_definition))?;

    match get_global_units()? {
        Some((mut global_units, global_units_action_hash)) => {
            global_units.0.push(action_hash.clone());
            let new_global_units = GlobalUnits(global_units.0);

            update_entry(
                global_units_action_hash,
                EntryTypes::GlobalUnits(new_global_units.clone()),
            )?;
            // Wrapping a u8 would hand the new unit the base unit's index.
            let index = UnitIndex::try_from(new_global_units.0.len() - 1).map_err(|_| {
                wasm_error!(
                    "the unit registry is full: a unit index cannot name more than {} units",
                    UnitIndex::MAX as usize + 1
                )
            })?;
            Ok((index, action_hash.into()))
        }
        None => {
            let global_units = GlobalUnits(vec![action_hash.clone()]);
            let gu_list_action_hash = create_entry(EntryTypes::GlobalUnits(global_units.clone()))?;

            let system_anchor = AlliancePaths::new().global_units.path_entry_hash()?;
            create_link(
                system_anchor,
                gu_list_action_hash.clone(),
                LinkTypes::GlobalUnits,
                "global_units",
            )?;
            Ok((0, action_hash.into()))
        }
    }
}

// todo: need to update the lane or global def as well
#[hdk_extern]
pub fn update_unit_def(unit_definition: UnitDefinitionExt) -> ExternResult<(String, ActionHash)> {
    let (global_units, _) =
        get_global_units()?.ok_or_else(|| wasm_error!("No Global Units found"))?;

    if unit_definition.index > global_units.0.len() - 1 {
        return Err(wasm_error!("Update index out of bounds"));
    }

    let unit_definition_to_update = global_units.0[unit_definition.index].clone();

    let hash = update_entry(
        unit_definition_to_update,
        EntryTypes::UnitDefinition(unit_definition.clone().into()),
    )?;
    Ok((unit_definition.index.to_string(), hash))
}

#[hdk_extern]
pub fn get_global_units_details() -> ExternResult<Vec<UnitDefinitionExt>> {
    if let Some((global_units, _)) = get_global_units()? {
        Ok(global_units
            .0
            .iter()
            .enumerate()
            .map(|(index, action_hash)| {
                let unit_definition = get_latest_unit_definition(action_hash).unwrap_or_default();
                UnitDefinitionExt::from(index, unit_definition)
            })
            .collect())
    } else {
        Ok(vec![UnitDefinitionExt::default()])
    }
}

pub(crate) fn get_latest_unit_definition(action_hash: &ActionHash) -> ExternResult<UnitDefinition> {
    if let Some(Details::Record(record)) = get_details(action_hash.clone(), GetOptions::default())?
    {
        if let Some(latest_update) = record
            .updates
            .iter()
            .max_by_key(|update| update.action().timestamp())
        {
            return UnitDefinition::must_get(latest_update.action_address());
        }
        return UnitDefinition::try_from(record.record);
    }
    Err(wasm_error!("No UnitDefinition found"))
}

/// A transport failure propagates rather than reading as "no registry yet", which
/// would start a second registry and hand the unit just written the base unit's
/// index. A record the DHT answers as absent still reads as no registry at all:
/// `get_details` drops a link whose record it cannot fetch.
pub fn get_global_units() -> ExternResult<Option<(GlobalUnits, ActionHash)>> {
    let system_anchor = AlliancePaths::new().global_units.path_entry_hash()?;
    let values = get_links_and_load_type::<GlobalUnits>(
        LinkQuery::try_new(system_anchor, LinkTypes::GlobalUnits)?,
        GetStrategy::Network,
    )?;

    let links: Vec<(GlobalUnits, ActionHash)> = values
        .into_iter()
        .map(|latest_record| {
            (
                latest_record.entry,
                latest_record.record.action_address().clone(),
            )
        })
        .collect();

    Ok(links.first().cloned())
}
