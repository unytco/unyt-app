use super::parsers::fuel_of;
use super::utils::*;
use crate::utils::{deterministic_error, is_deferrable_host_error};
use crate::{
    rhai_engine::error::rhai_runtime_error,
    rhai_engine::host_calls,
    rhai_engine::RhaiEngine,
    types::{
        entries::parked_link::{ParkedLink, ParkedLinkType},
        DataBlob, UnitMap,
    },
};
use hdi::prelude::{ActionData, ActionHash, ExternResult, Timestamp};
use rhai::{Array, Dynamic, EvalAltResult, Map};
use std::str::FromStr;
use std::time::Duration;
use zfuel::fuel::ZFuel;

/// get spend links author
pub fn get_spend_links_author(spend_link_hash: String) -> ExternResult<Dynamic> {
    let spend_link_hash = ActionHash::try_from(spend_link_hash)
        .map_err(|e| deterministic_error!("Failed to parse ActionHash: {e}"))?;
    let a = host_calls::parked_link(&spend_link_hash)?;
    Ok(Dynamic::from(a.creator.to_string()))
}

// todo: we can break this down to move most of the logic into the rhai script
pub fn check_cool_down_period(
    most_recent_spend_link_hash: String,
    agreement_id: String,
    executed_timestamp: String,
    cool_down_period: String,
    withdrawing_unit_index: String,
) -> ExternResult<Dynamic> {
    let most_recent_spend_link_hash = ActionHash::try_from(most_recent_spend_link_hash)
        .map_err(|e| deterministic_error!("Failed to parse ActionHash: {e}"))?;
    let agreement_id = ActionHash::try_from(agreement_id)
        .map_err(|e| deterministic_error!("Failed to parse ActionHash: {e}"))?;
    let executed_timestamp = Timestamp::try_from(executed_timestamp)
        .map_err(|e| deterministic_error!("Failed to parse Timestamp: {e}"))?;
    let cool_down_period = cool_down_period
        .parse::<u64>()
        .map_err(|e| deterministic_error!("Failed to parse cool_down_period: {e}"))?;
    // A cool-down long enough to run off the start of the epoch is the caller's
    // arithmetic to answer for, not a reason to trap the whole wasm instance.
    // Ahead of the fetches so a request that cannot be answered is refused the
    // same way on every node, whatever their sync state.
    let until_time = (executed_timestamp - Duration::from_secs(cool_down_period)).map_err(|e| {
        deterministic_error!(
            "cool_down_period of {cool_down_period}s does not fit before {executed_timestamp}: {e}"
        )
    })?;

    let top = host_calls::record(&most_recent_spend_link_hash)?;
    // The chain is walked from the parked link the script names, and from
    // nothing else.
    ParkedLink::try_from(&top)?;
    let Some((balance, total_spends)) = host_calls::cool_down(&top, until_time, &agreement_id)?
    else {
        return Ok(Dynamic::from(false));
    };

    let ledger_balance_for_unit_6_hours_ago = balance.map_or_else(ZFuel::zero, |balance| {
        balance.get_safe(&withdrawing_unit_index)
    });
    let total_spend_amounts_for_unit_6_hours_ago = total_spends.get_safe(&withdrawing_unit_index);
    let difference = (ledger_balance_for_unit_6_hours_ago
        - total_spend_amounts_for_unit_6_hours_ago)
        .map_err(|e| deterministic_error!("The cool-down balance does not subtract: {e}"))?;
    if difference < ZFuel::zero() {
        return Ok(Dynamic::from(false));
    }
    Ok(Dynamic::from(true))
}

fn get_parked_link_from_source(allocation: Map) -> ExternResult<(ParkedLink, ActionHash)> {
    // Indexing a `Map` panics, and this one is whatever the script passed in.
    let source = allocation
        .get("source")
        .ok_or_else(|| deterministic_error!("Allocation has no `source`"))?
        .to_string();

    let source_action = ActionHash::try_from(source)
        .map_err(|e| deterministic_error!("Failed to parse ActionHash: {e}"))?;

    let parked_link = host_calls::parked_link(&source_action)?;

    Ok((parked_link, source_action))
}
/// sort allocation based on timestamp of the sources
pub fn acceding_sort_allocation(allocation: Array) -> ExternResult<Array> {
    let mut sorted_parked_links: Vec<(ParkedLink, ActionHash)> = Vec::new();
    for (i, a) in allocation.into_iter().enumerate() {
        let Some(map) = a.try_cast::<Map>() else {
            warn!("RAVE: Allocation {} is not a map, dropped", i);
            continue;
        };
        match get_parked_link_from_source(map) {
            Ok(parked_link) => sorted_parked_links.push(parked_link),
            // A source that will not resolve is dropped from the sort, as it
            // always has been, and the drop only ever surfaces downstream as
            // "RAVE output does not match expected output", so name it here. A
            // fetch that could not complete is not the same: the shorter list
            // would be this node's alone, so it stops the run.
            Err(e) if is_deferrable_host_error(&e) => return Err(e),
            Err(e) => warn!("RAVE: Allocation {} dropped | error={}", i, e),
        }
    }
    sorted_parked_links.sort_by_key(|(a, _)| a.timestamp);

    // convert Vec<ParkedLink> to A Vec<Map>
    let sorted_parked_links_map: Vec<Map> = sorted_parked_links
        .into_iter()
        .map(|(a, id)| {
            let mut map = Map::new();
            let amount: Map = if let Some(amount) = a.amount() {
                amount.to_map()
            } else {
                UnitMap::new().to_map()
            };
            map.insert("amount".into(), Dynamic::from(amount));
            map.insert("source".into(), Dynamic::from(id.to_string()));
            map.insert("spender".into(), Dynamic::from(a.creator.to_string()));
            map
        })
        .collect();

    Ok(sorted_parked_links_map
        .into_iter()
        .map(Dynamic::from)
        .collect())
}

/// Bytes of a blob its parse error names. A blob holds up to 4 MB, anyone may
/// store a malformed one, and every node that reads it builds this error, so
/// the body stays out of it and only enough to recognise the blob goes in.
const BLOB_ERROR_PREFIX_BYTES: usize = 16;

/// get data blob
pub fn get_data_blob(hash: String) -> ExternResult<Dynamic> {
    let blob_hash_id = ActionHash::try_from(hash)
        .map_err(|e| deterministic_error!("Failed to parse ActionHash: {e}"))?;

    let blob = host_calls::declared::<DataBlob>(&blob_hash_id)?;

    let blob_bytes = blob.data;
    let value = crate::types::bounded_value::from_msgpack(&blob_bytes).map_err(|e| {
        deterministic_error!(
            "Failed to parse DataBlob: {}. {} bytes starting {:?}",
            e,
            blob_bytes.len(),
            &blob_bytes[..blob_bytes.len().min(BLOB_ERROR_PREFIX_BYTES)]
        )
    })?;

    // convert value to dynamic
    let dynamic = RhaiEngine::json_to_rhai_dynamic(&value)?;
    debug!("DataBlob {blob_hash_id} read: {} bytes", blob_bytes.len());
    Ok(dynamic)
}

/// Functions for handling ParkedSpend data in the DNA context.
/// This module provides utilities for parsing and handling parked spends
/// within the Holochain DNA environment.
pub fn parse_record_to_parked_amount_and_source(record: Map) -> ExternResult<Dynamic> {
    // Convert the input Map to a Record type
    let record = try_into_record(record)?;
    let record_id = record.action_address();
    let action = record.action();

    // Ensure the action is a CreateLink and extract it
    let create_link = match &action.data {
        ActionData::CreateLink(create_link) => create_link,
        _ => return Err(deterministic_error!("Expected CreateLink action")),
    };

    // Parse the link tag into a ParkedL
    // `from_create_link` resolves the link type through `zome_info()`, so this
    // is a host call as well as a parse.
    let tag = ParkedLinkType::from_create_link(create_link)?;

    // Convert allocations to Rhai format
    // Each allocation is converted into a map with amount, agent, and source fields
    if let ParkedLinkType::ParkedSpendBalance(parked_spend_tag) = tag {
        trace!("parked_spend_tag: {:?}", parked_spend_tag);
        let mut map = Map::new();
        // Convert amount to array of strings
        map.insert(
            "amount".into(),
            Dynamic::from(parked_spend_tag.amount.to_map()),
        );
        map.insert("source".into(), Dynamic::from(record_id.to_string()));
        Ok(Dynamic::from(map))
    } else if let ParkedLinkType::ParkedSpendCredit(parked_spend_tag) = tag {
        trace!("parked_spend_credit_tag: {:?}", parked_spend_tag);
        let mut map = Map::new();
        // Convert amount to array of strings
        map.insert(
            "amount".into(),
            Dynamic::from(parked_spend_tag.amount.to_map()),
        );
        map.insert("source".into(), Dynamic::from(record_id.to_string()));
        Ok(Dynamic::from(map))
    } else {
        Err(deterministic_error!("Expected ParkedSpendData"))
    }
}

/// Greedy multi-source spend over a `consumed_inputs`-shaped allocation array
/// (`[#{ data: #{ amount: #{ unit: "amt" }, source: s } }, …]`): draw each
/// allocation's `unit_index` amount in array order until `needed` is covered,
/// subtracting what is drawn in place — exact ZFuel integer arithmetic, so no
/// float accumulation and no epsilon-tolerant compare anywhere.
///
/// Returns `#{ covered: bool, sources: [source, …] }`, one source per
/// allocation actually drawn from. When the array's total cannot cover
/// `needed`, NOTHING is consumed and `covered` is false — the caller refuses
/// the run, and a partially-drained array would only distort its remainder
/// accounting. A `needed` of zero is covered by drawing nothing.
pub fn consume_allocations(
    allocations: &mut Array,
    unit_index: String,
    needed: String,
) -> Result<Map, Box<EvalAltResult>> {
    // The ZFuel at `unit_index` within an allocation's amount map; absent => 0.
    fn amount_at(amount: &Map, unit_index: &str, i: usize) -> Result<ZFuel, Box<EvalAltResult>> {
        match amount.get(unit_index) {
            None => Ok(ZFuel::zero()),
            Some(v) => fuel_of(v).ok_or_else(|| {
                rhai_runtime_error(bounded_format!(
                    "consume_allocations: allocation {i} amount is not a valid fuel amount: \"{v}\""
                ))
            }),
        }
    }
    // Pass 1's read: walk to the unit amount WITHOUT cloning the nested maps —
    // the cover check only sums amounts. Pass 2's `parts` clones the owned maps
    // it needs because it rewrites each drawn allocation's remainder in place.
    fn amount_of(alloc: &Dynamic, unit_index: &str, i: usize) -> Result<ZFuel, Box<EvalAltResult>> {
        let alloc_map = alloc.read_lock::<Map>().ok_or_else(|| {
            rhai_runtime_error(format!("consume_allocations: allocation {i} is not a map"))
        })?;
        let data = alloc_map
            .get("data")
            .and_then(|d| d.read_lock::<Map>())
            .ok_or_else(|| {
                rhai_runtime_error(format!(
                    "consume_allocations: allocation {i} has no data map"
                ))
            })?;
        let amount = data
            .get("amount")
            .and_then(|a| a.read_lock::<Map>())
            .ok_or_else(|| {
                rhai_runtime_error(format!(
                    "consume_allocations: allocation {i} has no data.amount map"
                ))
            })?;
        amount_at(&amount, unit_index, i)
    }
    // One allocation's owned (map, data, amount-map, unit amount); absent unit => 0.
    fn parts(
        alloc: &Dynamic,
        unit_index: &str,
        i: usize,
    ) -> Result<(Map, Map, Map, ZFuel), Box<EvalAltResult>> {
        let alloc_map = alloc.clone().try_cast::<Map>().ok_or_else(|| {
            rhai_runtime_error(format!("consume_allocations: allocation {i} is not a map"))
        })?;
        let data = alloc_map
            .get("data")
            .and_then(|d| d.clone().try_cast::<Map>())
            .ok_or_else(|| {
                rhai_runtime_error(format!(
                    "consume_allocations: allocation {i} has no data map"
                ))
            })?;
        let amount = data
            .get("amount")
            .and_then(|a| a.clone().try_cast::<Map>())
            .ok_or_else(|| {
                rhai_runtime_error(format!(
                    "consume_allocations: allocation {i} has no data.amount map"
                ))
            })?;
        let amt = amount_at(&amount, unit_index, i)?;
        Ok((alloc_map, data, amount, amt))
    }

    let needed_fuel = ZFuel::from_str(&needed).map_err(|_| {
        rhai_runtime_error(bounded_format!(
            "consume_allocations: needed amount is not a valid fuel amount: \"{needed}\""
        ))
    })?;
    let zero = ZFuel::zero();
    // A negative need would trivially satisfy pass 1 (any total ≥ a negative)
    // and draw nothing — reported as covered, the caller would then emit a
    // NEGATIVE payment. Refuse loudly; the caller's amount computation is
    // broken or hostile.
    if needed_fuel < zero {
        return Err(rhai_runtime_error(bounded_format!(
            "consume_allocations: needed amount must not be negative: \"{needed}\""
        )));
    }

    // Pass 1 — cover check without mutation.
    let mut total = ZFuel::zero();
    for (i, alloc) in allocations.iter().enumerate() {
        let amt = amount_of(alloc, &unit_index, i)?;
        if amt > zero {
            total = (total + amt)
                .map_err(|e| rhai_runtime_error(format!("consume_allocations: {e:?}")))?;
        }
    }
    let mut result = Map::new();
    if total < needed_fuel {
        result.insert("covered".into(), Dynamic::from(false));
        result.insert("sources".into(), Dynamic::from(Array::new()));
        return Ok(result);
    }

    // Pass 2 — draw in array order until covered.
    let mut remaining = needed_fuel;
    let mut sources = Array::new();
    for (i, slot) in allocations.iter_mut().enumerate() {
        if remaining <= zero {
            break;
        }
        let (mut alloc_map, mut data, mut amount, amt) = parts(slot, &unit_index, i)?;
        if amt <= zero {
            continue;
        }
        let source = data.get("source").cloned().ok_or_else(|| {
            rhai_runtime_error(format!(
                "consume_allocations: allocation {i} has no data.source"
            ))
        })?;
        let drawn = if amt >= remaining { remaining } else { amt };
        let left =
            (amt - drawn).map_err(|e| rhai_runtime_error(format!("consume_allocations: {e:?}")))?;
        remaining = (remaining - drawn)
            .map_err(|e| rhai_runtime_error(format!("consume_allocations: {e:?}")))?;
        amount.insert(unit_index.clone().into(), left.to_string().into());
        data.insert("amount".into(), Dynamic::from(amount));
        alloc_map.insert("data".into(), Dynamic::from(data));
        *slot = Dynamic::from(alloc_map);
        sources.push(source);
    }
    result.insert("covered".into(), Dynamic::from(true));
    result.insert("sources".into(), Dynamic::from(sources));
    Ok(result)
}

#[cfg(test)]
mod consume_allocations_tests {
    use super::*;

    fn alloc(amount: &str, source: &str) -> Dynamic {
        let mut amt = Map::new();
        amt.insert("0".into(), Dynamic::from(amount.to_string()));
        let mut data = Map::new();
        data.insert("amount".into(), Dynamic::from(amt));
        data.insert("source".into(), Dynamic::from(source.to_string()));
        let mut m = Map::new();
        m.insert("data".into(), Dynamic::from(data));
        Dynamic::from(m)
    }

    fn amount_left(arr: &Array, i: usize) -> String {
        arr[i]
            .clone()
            .try_cast::<Map>()
            .unwrap()
            .get("data")
            .unwrap()
            .clone()
            .try_cast::<Map>()
            .unwrap()
            .get("amount")
            .unwrap()
            .clone()
            .try_cast::<Map>()
            .unwrap()
            .get("0")
            .unwrap()
            .to_string()
    }

    fn sources_of(result: &Map) -> Vec<String> {
        result
            .get("sources")
            .unwrap()
            .clone()
            .try_cast::<Array>()
            .unwrap()
            .into_iter()
            .map(|s| s.to_string())
            .collect()
    }

    fn covered(result: &Map) -> bool {
        result
            .get("covered")
            .unwrap()
            .clone()
            .try_cast::<bool>()
            .unwrap()
    }

    #[test]
    fn splits_across_sources_when_no_single_one_covers() {
        // The B58 case: 5 + 5 parked, a 7 invoice — single-source matching
        // refused this even though the total suffices.
        let mut arr: Array = vec![alloc("5", "s1"), alloc("5", "s2")];
        let result = consume_allocations(&mut arr, "0".into(), "7".into()).unwrap();
        assert!(covered(&result));
        assert_eq!(sources_of(&result), vec!["s1", "s2"]);
        assert_eq!(amount_left(&arr, 0), "0");
        assert_eq!(amount_left(&arr, 1), "3");
    }

    #[test]
    fn insufficient_total_consumes_nothing() {
        let mut arr: Array = vec![alloc("5", "s1"), alloc("5", "s2")];
        let result = consume_allocations(&mut arr, "0".into(), "11".into()).unwrap();
        assert!(!covered(&result));
        assert!(sources_of(&result).is_empty());
        assert_eq!(amount_left(&arr, 0), "5");
        assert_eq!(amount_left(&arr, 1), "5");
    }

    #[test]
    fn exact_total_drains_every_source() {
        let mut arr: Array = vec![alloc("5", "s1"), alloc("5", "s2")];
        let result = consume_allocations(&mut arr, "0".into(), "10".into()).unwrap();
        assert!(covered(&result));
        assert_eq!(sources_of(&result), vec!["s1", "s2"]);
        assert_eq!(amount_left(&arr, 0), "0");
        assert_eq!(amount_left(&arr, 1), "0");
    }

    #[test]
    fn zero_needed_is_covered_drawing_nothing() {
        let mut arr: Array = vec![alloc("5", "s1")];
        let result = consume_allocations(&mut arr, "0".into(), "0".into()).unwrap();
        assert!(covered(&result));
        assert!(sources_of(&result).is_empty());
        assert_eq!(amount_left(&arr, 0), "5");
    }

    #[test]
    fn skips_drained_sources_and_handles_mixed_precision() {
        // "20" (precision 0) minus "19.5" (precision 1) must leave exactly "0.5".
        let mut arr: Array = vec![alloc("0", "s1"), alloc("20", "s2")];
        let result = consume_allocations(&mut arr, "0".into(), "19.5".into()).unwrap();
        assert!(covered(&result));
        assert_eq!(sources_of(&result), vec!["s2"]);
        assert_eq!(amount_left(&arr, 1), "0.5");
    }

    #[test]
    fn garbage_amount_errors_naming_the_allocation() {
        let mut arr: Array = vec![alloc("not-a-number", "s1")];
        let e = consume_allocations(&mut arr, "0".into(), "1".into())
            .unwrap_err()
            .to_string();
        assert!(e.contains("not-a-number"), "must name the value: {e}");
    }

    #[test]
    fn negative_needed_errors_instead_of_trivially_covering() {
        // A negative need satisfies "total >= needed" for ANY pool and draws
        // nothing — reporting it covered would let the caller emit a negative
        // payment with no sources. It must refuse loudly, untouched pool.
        let mut arr: Array = vec![alloc("5", "s1")];
        let e = consume_allocations(&mut arr, "0".into(), "-7".into())
            .unwrap_err()
            .to_string();
        assert!(e.contains("must not be negative"), "got: {e}");
        assert_eq!(amount_left(&arr, 0), "5");
    }
}
