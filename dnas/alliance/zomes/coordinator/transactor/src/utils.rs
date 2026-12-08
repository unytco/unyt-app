use hdk::prelude::*;
use transactor_integrity::prelude::EntryTypesUnit;
use transactor_integrity::prelude::*;

pub fn get_filters_for_history(for_ledger: bool) -> ExternResult<(QueryFilter, QueryFilter)> {
    let mut all_entries = QueryFilter::new()
        .include_entries(true)
        .action_type(ActionType::Create)
        .entry_type(EntryTypesUnit::Proposal.try_into()?)
        .entry_type(EntryTypesUnit::Commitment.try_into()?)
        .entry_type(EntryTypesUnit::Accept.try_into()?)
        .entry_type(EntryTypesUnit::Receipt.try_into()?)
        .entry_type(EntryTypesUnit::Reject.try_into()?)
        .entry_type(EntryTypesUnit::Reclaim.try_into()?)
        .entry_type(EntryTypesUnit::OpeningStateSummary.try_into()?)
        .descending();
    if !for_ledger {
        all_entries = all_entries.entry_type(EntryTypesUnit::RAVE.try_into()?)
    }
    let all_links = QueryFilter::new()
        .include_entries(true)
        .action_type(ActionType::CreateLink)
        .descending();
    Ok((all_entries, all_links))
}

/// The parked links `links` point at, each with its record and the link to it.
/// For listings only: a record whose link type the host cannot resolve is passed
/// over like one that is no parked link, so the listing shows the rest.
pub fn load_parked_links(
    links: Vec<Link>,
    strategy: GetStrategy,
) -> ExternResult<Vec<(ParkedLink, Record, Link)>> {
    let mut parked = Vec::new();
    for latest in get_latest_records(links, GetOptions::from(strategy))? {
        if let Ok(Some(link)) = ParkedLink::from_action(latest.record.action()) {
            parked.push((link, latest.record, latest.link));
        }
    }
    Ok(parked)
}

pub fn get_links_and_load_parked_links(
    query: LinkQuery,
    strategy: GetStrategy,
) -> ExternResult<Vec<(ParkedLink, Record, Link)>> {
    load_parked_links(get_links_retried(query, strategy)?, strategy)
}

/// Moves `entry`'s tag links from `previous_tags` to `updated_tags`. Every tag
/// link of an entry hangs off its create, whichever version was edited, so the
/// links are read and written at the create behind `previous_hash`.
pub fn retag<R: Tags + DeclaredEntryType>(
    entry: &R,
    previous_hash: &ActionHash,
    previous_tags: &[TagFilter],
    updated_tags: &[TagFilter],
) -> ExternResult<()> {
    let removed = previous_tags
        .iter()
        .filter(|tag| !updated_tags.contains(tag))
        .collect::<Vec<_>>();
    let added = updated_tags
        .iter()
        .filter(|tag| !previous_tags.contains(tag))
        .collect::<Vec<_>>();
    if removed.is_empty() && added.is_empty() {
        return Ok(());
    }
    let tag_anchor = original_hash::<R>(previous_hash)?;
    for tag in removed {
        entry.remove_tag(tag, tag_anchor.clone())?;
    }
    for tag in added {
        entry.create_tag(tag.clone(), tag_anchor.clone())?;
    }
    Ok(())
}

/// The create at the root of `hash`'s update chain, however many updates deep.
fn original_hash<R: DeclaredEntryType>(hash: &ActionHash) -> ExternResult<ActionHash> {
    let mut hash = hash.clone();
    loop {
        match &R::must_get_record(&hash)?.action().data {
            ActionData::Update(update) => hash = update.original_action_address.clone(),
            _ => return Ok(hash),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{parked_link_record, transactor_zome_info};
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn parked_data_record(author: u8) -> Record {
        let parked = ParkedLinkType::ParkedData((
            ParkedData {
                ct_role_id: "role".to_string(),
                amount: None,
                payload: serde_json::Value::Null,
            },
            false,
        ));
        parked_link_record(&AgentPubKey::from_raw_36(vec![author; 36]), &parked)
    }

    fn notification_of(record: &Record) -> Link {
        Link {
            author: record.action().author().clone(),
            base: AgentPubKey::from_raw_36(vec![2; 36]).into(),
            target: record.action_address().clone().into(),
            timestamp: Timestamp::from_micros(0),
            zome_index: ZomeIndex(0),
            link_type: LinkType(0),
            tag: LinkTag::new([]),
            create_link_hash: ActionHash::from_raw_36(vec![3; 36]),
        }
    }

    #[test]
    fn loading_parked_links_passes_over_one_the_host_cannot_resolve_and_keeps_the_rest() {
        let (unresolved, resolved) = (parked_data_record(7), parked_data_record(8));
        let notifications = vec![notification_of(&unresolved), notification_of(&resolved)];
        let records = [unresolved, resolved.clone()];
        let mut mock = MockHdkT::new();
        mock.expect_get_details().returning(move |_| {
            Ok(records
                .iter()
                .map(|record| {
                    Some(Details::Record(RecordDetails {
                        record: record.clone(),
                        validation_status: ValidationStatus::Valid,
                        deletes: vec![],
                        updates: vec![],
                    }))
                })
                .collect())
        });
        let failed_once = AtomicBool::new(false);
        mock.expect_zome_info().returning(move |_| {
            if failed_once.swap(true, Ordering::SeqCst) {
                Ok(transactor_zome_info())
            } else {
                Err(wasm_error!(WasmErrorInner::Host(
                    "cascade failed".to_string()
                )))
            }
        });
        set_hdk(mock);

        let loaded = load_parked_links(notifications, GetStrategy::Network)
            .expect("a listing shows what it can read");

        let loaded: Vec<ActionHash> = loaded
            .into_iter()
            .map(|(link, _, _)| link.id.into())
            .collect();
        assert_eq!(loaded, vec![resolved.action_address().clone()]);
    }
}
