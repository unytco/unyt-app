use crate::externs::progenitor_calls::global_definition::get_current_global_definition;
use hdk::prelude::*;
use rave_engine::info;
use transactor_integrity::prelude::*;

const CONVERSION_SHEET_LINK_TAG: &str = "conversion_sheet";

/// The table cites the definition in force when it is written, whatever the
/// payload names: validation refuses one whose definition has ended, and the
/// oracle resolves its citation long before it submits.
#[hdk_extern]
pub fn create_conversion_table(mut payload: ConversionTable) -> ExternResult<ActionHash> {
    let in_force: ActionHash = get_current_global_definition(None)?.id.into();
    if payload.global_definition != in_force {
        info!(
            "CONVERSION: Citing the global definition in force | asked={:?} in_force={:?}",
            payload.global_definition, in_force
        );
    }
    payload.global_definition = in_force;
    let action_hash = create_entry(EntryTypes::ConversionTable(payload))?;
    let conversion_sheets_anchor = AlliancePaths::new().conversion_sheets.path_entry_hash()?;
    create_link(
        conversion_sheets_anchor,
        action_hash.clone(),
        LinkTypes::SystemAnchor,
        CONVERSION_SHEET_LINK_TAG,
    )?;
    Ok(action_hash)
}

#[hdk_extern]
pub fn get_latest_conversion_sheet(
    get_strategy: Option<GetStrategy>,
) -> ExternResult<ConversionSheetExt> {
    let sheets = conversion_sheets(get_strategy)?;
    if sheets.is_empty() {
        return Err(wasm_error!("No conversion sheet found"));
    }
    let now = sys_time()?;
    let dated_ahead = sheets.len();
    latest_at(sheets, now).ok_or_else(|| {
        wasm_error!(
            "No conversion sheet dated by {:?}: all {} are dated after it",
            now,
            dated_ahead
        )
    })
}

#[hdk_extern]
pub fn get_all_conversion_sheets(
    get_strategy: Option<GetStrategy>,
) -> ExternResult<Vec<ConversionSheetExt>> {
    conversion_sheets(get_strategy)
}

fn conversion_sheets(get_strategy: Option<GetStrategy>) -> ExternResult<Vec<ConversionSheetExt>> {
    let strategy = get_strategy.unwrap_or(GetStrategy::Network);
    let conversion_sheets_anchor = AlliancePaths::new().conversion_sheets.path_entry_hash()?;
    let values = get_links_and_load_type::<ConversionTable>(
        LinkQuery::try_new(conversion_sheets_anchor, LinkTypes::SystemAnchor)?,
        strategy,
    )?;

    let mut sheets: Vec<ConversionSheetExt> = values
        .into_iter()
        .map(|record| ConversionSheetExt {
            hash: record.record.action_address().clone().into(),
            entry: record.entry,
            timestamp: record.record.action().timestamp(),
        })
        .collect();
    sheets.sort_by_key(|sheet| std::cmp::Reverse(sheet.timestamp));
    Ok(sheets)
}

/// The newest sheet not dated after now. An oracle stamps its own action, so
/// one dated ahead would otherwise stand in front of every honest sheet until
/// the clock reached it.
fn latest_at(sheets: Vec<ConversionSheetExt>, now: Timestamp) -> Option<ConversionSheetExt> {
    sheets
        .into_iter()
        .filter(|sheet| sheet.timestamp <= now)
        .max_by(|a, b| (a.timestamp, &a.hash).cmp(&(b.timestamp, &b.hash)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn sheet(micros: i64) -> ConversionSheetExt {
        ConversionSheetExt {
            hash: ActionHash::from_raw_36(vec![micros as u8; 36]).into(),
            entry: ConversionTable {
                reference_unit: ReferenceUnit {
                    symbol: "USD".to_string(),
                    name: "US Dollar".to_string(),
                },
                data: HashMap::new(),
                forex_rates: Vec::new(),
                additional_data: None,
                global_definition: ActionHash::from_raw_36(vec![0; 36]),
            },
            timestamp: Timestamp::from_micros(micros),
        }
    }

    #[test]
    fn a_sheet_dated_ahead_of_now_does_not_stand_in_front_of_the_newest_honest_one() {
        let latest = latest_at(
            vec![sheet(10), sheet(90), sheet(20)],
            Timestamp::from_micros(50),
        );

        assert_eq!(
            latest.map(|s| s.timestamp),
            Some(Timestamp::from_micros(20))
        );
    }

    #[test]
    fn a_sheet_dated_now_is_the_latest() {
        let latest = latest_at(vec![sheet(50), sheet(10)], Timestamp::from_micros(50));

        assert_eq!(
            latest.map(|s| s.timestamp),
            Some(Timestamp::from_micros(50))
        );
    }

    /// Every node holding the same sheets answers the same one.
    #[test]
    fn sheets_dated_alike_are_ordered_by_hash() {
        let mut first = sheet(20);
        first.hash = ActionHash::from_raw_36(vec![1; 36]).into();
        let mut second = sheet(20);
        second.hash = ActionHash::from_raw_36(vec![2; 36]).into();
        let now = Timestamp::from_micros(50);

        let one_way = latest_at(vec![first.clone(), second.clone()], now).unwrap();
        let other_way = latest_at(vec![second, first], now).unwrap();

        assert_eq!(one_way.hash, other_way.hash);
    }

    #[test]
    fn nothing_dated_by_now_is_no_sheet() {
        assert!(latest_at(vec![sheet(90)], Timestamp::from_micros(50)).is_none());
    }
}
