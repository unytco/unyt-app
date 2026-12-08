use super::batched_get::get_links_retried;
use super::get_latest_records::*;
use crate::types::entries::DeclaredEntryType;
use hdk::prelude::*;
use std::convert::TryFrom;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct LoadedLinks<R> {
    pub original_record_hash: ActionHash,
    pub entry: R,
    pub record: Record,
    pub found_link: Link,
}

/// Gets the entries that are linked to a base, as the type the entry's author
/// committed it under. A link can point at any record, so the entry-def slot is
/// what says the target is the type asked for; a target that declares another
/// is dropped, as an undecodable one already was.
/// include_latest_updated_entry is used when an entry is updated in the zome
/// and if you need the latest update of those entries
pub fn get_links_and_load_type<R: TryFrom<Entry> + DeclaredEntryType>(
    query: LinkQuery,
    strategy: GetStrategy,
) -> ExternResult<Vec<LoadedLinks<R>>> {
    let link_info = get_links_retried(query, strategy)?;
    Ok(as_declared_type(get_latest_records(
        link_info,
        GetOptions::default(),
    )?))
}

/// [`get_links_and_load_type`] over links the caller already holds, fetching
/// their targets under `strategy` rather than the default get options.
pub fn load_type_from_links<R: TryFrom<Entry> + DeclaredEntryType>(
    links: Vec<Link>,
    strategy: GetStrategy,
) -> ExternResult<Vec<LoadedLinks<R>>> {
    Ok(as_declared_type(get_latest_records(
        links,
        GetOptions::from(strategy),
    )?))
}

fn as_declared_type<R: TryFrom<Entry> + DeclaredEntryType>(
    entries: Vec<LatestRecord>,
) -> Vec<LoadedLinks<R>> {
    entries
        .iter()
        .flat_map(|latest_record| {
            let LatestRecord {
                original_record_hash,
                record,
                link,
            } = latest_record;
            if let RecordEntry::Present(entry) = &record.entry {
                R::ensure_declared_by(record)?;
                match R::try_from(entry.clone()) {
                    Ok(e) => Ok(LoadedLinks {
                        original_record_hash: original_record_hash.clone(),
                        entry: e,
                        record: record.clone(),
                        found_link: link.clone(),
                    }),
                    Err(_) => Err(wasm_error!(
                        "Could not convert get_links result to requested type"
                    )),
                }
            } else {
                Err(wasm_error!("get_links did not return an app entry"))
            }
        })
        .collect()
}
