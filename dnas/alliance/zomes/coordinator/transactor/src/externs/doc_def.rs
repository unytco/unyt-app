use hdk::prelude::*;
use transactor_integrity::prelude::{entries::*, *};

#[hdk_extern]
pub fn create_doc_def(doc_def: DocDef) -> ExternResult<ActionHashB64> {
    let hash = create_entry(EntryTypes::DocDef(doc_def.clone()))?;

    // Create tags for the DocDef
    for filter in doc_def.tags.clone() {
        doc_def.create_tag(filter, hash.clone())?;
    }

    Ok(hash.into())
}

#[hdk_extern]
pub fn get_doc_def(doc_def_hash: ActionHash) -> ExternResult<DocDefExt> {
    let (doc_def, record) = DocDef::must_get(&doc_def_hash)?;

    Ok(DocDefExt {
        id: doc_def_hash.into(),
        timestamp: record.action().timestamp(),
        author: record.action().author().clone().into(),
        data: doc_def,
    })
}

#[hdk_extern]
pub fn get_all_my_doc_defs() -> ExternResult<Vec<DocDefExt>> {
    let filter = QueryFilter::new()
        .action_type(ActionType::Create)
        .include_entries(true)
        .entry_type(EntryTypesUnit::DocDef.try_into()?);

    Ok(query(filter)?
        .into_iter()
        .filter_map(|r| {
            DocDef::try_from(r.clone()).ok().map(|doc_def| DocDefExt {
                id: r.action_address().clone().into(),
                timestamp: r.action().timestamp(),
                author: r.action().author().clone().into(),
                data: doc_def,
            })
        })
        .collect::<Vec<_>>())
}

#[hdk_extern]
pub fn get_data_blobs_for_doc_def(doc_def_hash: ActionHash) -> ExternResult<Vec<DataBlobExt>> {
    let data_blobs = get_links_and_load_type::<DataBlob>(
        LinkQuery::try_new(doc_def_hash, LinkTypes::DocDefToDataBlob)?,
        GetStrategy::Network,
    )?;

    Ok(data_blobs
        .into_iter()
        .map(|latest_record| DataBlobExt {
            id: latest_record.record.action_address().clone().into(),
            timestamp: latest_record.record.action().timestamp(),
            author: latest_record.record.action().author().clone().into(),
            data: latest_record.entry,
        })
        .collect())
}
