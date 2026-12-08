use crate::utils::retag;
use hdk::prelude::*;
use transactor_integrity::prelude::{entries::*, *};

#[hdk_extern]
pub fn create_data_blob(data_blob: DataBlob) -> ExternResult<ActionHashB64> {
    let hash = create_entry(EntryTypes::DataBlob(data_blob.clone()))?;

    // Create link from DocDef to DataBlob if doc_def_hash is provided
    if let Some(doc_def_hash) = &data_blob.doc_def_hash {
        create_link(
            doc_def_hash.clone(),
            hash.clone(),
            LinkTypes::DocDefToDataBlob,
            (),
        )?;
    }

    // create the tag for the DataBlob
    for filter in data_blob.tags.clone() {
        data_blob.create_tag(filter, hash.clone())?;
    }
    Ok(hash.into())
}

#[hdk_extern]
pub fn update_data_blob(input: UpdateDataBlobInput) -> ExternResult<ActionHashB64> {
    let (previous_data_blob, _) = DataBlob::must_get(&input.previous_data_blob_hash)?;

    let mut updated_data_blob_hash = input.previous_data_blob_hash.clone();
    if previous_data_blob != input.updated_data_blob {
        updated_data_blob_hash = update_entry(
            input.previous_data_blob_hash.clone(),
            &input.updated_data_blob,
        )?;
    }

    retag(
        &previous_data_blob,
        &input.previous_data_blob_hash,
        &previous_data_blob.tags,
        &input.updated_data_blob.tags,
    )?;
    Ok(updated_data_blob_hash.into())
}

#[hdk_extern]
pub fn get_data_blob(data_blob_hash: ActionHash) -> ExternResult<DataBlobExt> {
    let (data_blob_entry, record) = DataBlob::must_get(&data_blob_hash)?;
    Ok(DataBlobExt {
        id: data_blob_hash.into(),
        timestamp: record.action().timestamp(),
        author: record.action().author().clone().into(),
        data: data_blob_entry,
    })
}

#[hdk_extern]
pub fn get_all_my_data_blobs() -> ExternResult<Vec<DataBlobExt>> {
    let filter = QueryFilter::new()
        .action_type(ActionType::Create)
        .include_entries(true)
        .entry_type(EntryTypesUnit::DataBlob.try_into()?);

    Ok(query(filter)?
        .into_iter()
        .filter_map(|r| {
            DataBlob::try_from(r.clone())
                .ok()
                .map(|data_blob| DataBlobExt {
                    id: r.action_address().clone().into(),
                    timestamp: r.action().timestamp(),
                    author: r.action().author().clone().into(),
                    data: data_blob,
                })
        })
        .collect::<Vec<_>>())
}

#[hdk_extern]
pub fn search_data_blob(payload: ZomeFnInput<TagFilter>) -> ExternResult<Vec<Vec<DataBlobExt>>> {
    let results = DataBlob::search_payloads(payload.input.clone(), payload.get_strategy())?;
    Ok(results
        .into_iter()
        .map(DataBlobExt::from_loaded_links)
        .collect())
}
