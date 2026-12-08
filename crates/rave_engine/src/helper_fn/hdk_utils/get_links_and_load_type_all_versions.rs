use crate::types::entries::DeclaredEntryType;
use hdk::prelude::*;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CustomLoadedLinks<R> {
    pub original_record_hash: ActionHash,
    pub entry: R,
    pub record: Record,
    pub found_links: Vec<Link>,
}
pub fn get_links_and_load_type_all_versions<R: TryFrom<Record> + DeclaredEntryType>(
    input: Vec<GetLinksInput>,
) -> ExternResult<Vec<Vec<CustomLoadedLinks<R>>>> {
    let link_info = super::batched_get::get_links_batched(input)?
        .into_iter()
        .flatten()
        .collect::<Vec<Link>>();

    let mut entries: Vec<Vec<WrappedRecord>> =
        get_all_records_with_updates(link_info, GetOptions::default())?;
    // todo: is there a way to not have to get duplicates in the first place?
    // remove duplicates from outer vector based on original_record_hash
    entries.sort_by(|a, b| {
        a.first()
            .map(|sa| &sa.original_record_hash)
            .cmp(&b.first().map(|sa| &sa.original_record_hash))
    });
    entries.dedup_by(|a, b| {
        a.first().map(|sa| &sa.original_record_hash) == b.first().map(|sa| &sa.original_record_hash)
    });

    Ok(entries
        .iter()
        .map(|wrapped_record| {
            let records: Vec<CustomLoadedLinks<R>> = wrapped_record
                .iter()
                .flat_map(|wrapped_record| {
                    let WrappedRecord {
                        original_record_hash,
                        record,
                        links,
                    } = wrapped_record;
                    R::ensure_declared_by(record)?;
                    match R::try_from(record.clone()) {
                        Ok(e) => Ok(CustomLoadedLinks {
                            original_record_hash: original_record_hash.clone(),
                            entry: e,
                            record: record.clone(),
                            found_links: links.clone(),
                        }),
                        Err(_) => Err(wasm_error!(
                            "Could not convert get_links result to requested type"
                        )),
                    }
                })
                .collect();
            records
        })
        .collect())
}

struct WrappedRecord {
    pub original_record_hash: ActionHash,
    pub record: Record,
    pub links: Vec<Link>,
}
fn get_all_records_with_updates(
    target: Vec<Link>,
    option: GetOptions,
) -> ExternResult<Vec<Vec<WrappedRecord>>> {
    // Get the original
    let initial_details = super::hc_utils_get_details(target, option.clone())?;
    initial_details
        .into_iter()
        .map(|details| {
            let mut record_updates = Vec::new();
            let mut latest_details = check_updates(details.0.clone())?;
            // Follow any updates until there are none
            // and choose the update with the latest timestamp
            loop {
                match latest_details {
                    // Found an entry with no more updates
                    Latest::Found(record) => {
                        record_updates.push(WrappedRecord {
                            original_record_hash: details.2.clone(),
                            record,
                            links: details.1.clone(),
                        });
                        return Ok(record_updates);
                    }
                    // Found an update so follow it
                    Latest::Continue(action_hash, record) => {
                        record_updates.push(WrappedRecord {
                            original_record_hash: details.2.clone(),
                            record,
                            links: details.1.clone(),
                        });
                        latest_details = _helper_get_latest_record(action_hash, option.clone())?
                    }
                    // There was no original so return the default
                    Latest::NoRecord => {
                        return Err(wasm_error!(WasmErrorInner::Guest(
                            "Unable to find record in dht".to_string()
                        )))
                    }
                }
            }
        })
        .collect()
}

fn _helper_get_latest_record(target: ActionHash, option: GetOptions) -> ExternResult<Latest> {
    let details = super::batched_get::get_details_one(target, option.clone())?;
    match details {
        Some(details) => check_updates(details),
        None => Ok(Latest::NoRecord),
    }
}
enum Latest {
    Found(Record),
    Continue(ActionHash, Record),
    NoRecord,
}

fn check_updates(details: Details) -> ExternResult<Latest> {
    match details {
        Details::Record(RecordDetails {
            record,
            updates,
            deletes,
            ..
        }) => {
            // No updates, we are done
            if !deletes.is_empty() {
                Ok(Latest::NoRecord)
            } else if updates.is_empty() {
                Ok(Latest::Found(record))
            } else {
                // Get the latest update via timestamp
                let latest_record = updates
                    .into_iter()
                    .fold(
                        None,
                        |latest: Option<SignedActionHashed>, update| match latest {
                            Some(latest) => {
                                if update.action().timestamp() > latest.action().timestamp() {
                                    Some(update)
                                } else {
                                    Some(latest)
                                }
                            }
                            None => Some(update),
                        },
                    )
                    .expect("Updates are not empty");
                Ok(Latest::Continue(
                    latest_record.action_address().clone(),
                    record,
                ))
            }
        }
        _ => Ok(Latest::NoRecord),
    }
}
