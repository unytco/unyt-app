use crate::helper_fn::LoadedLinks;
use crate::types::entries::DeclaredEntryType;
use crate::types::{
    tags::{TagFilter, Tags, ROOT_DOC_DEF},
    LinkTypes,
};
use hdi::prelude::*;

/// This is a definition of a document that can be used to validate the content of a DataBlob
/// The ActionHash of this entry will be used as the doc_def_hash in the DataBlob
/// if the DataBlob has a doc_def_hash, it will be validated against this entry
/// and we can create a link from the DocDef to the DataBlob
#[hdk_entry_helper]
#[derive(Clone, PartialEq, Eq)]
pub struct DocDef {
    pub content_schema: Vec<u8>, // the schema of the content of the DataBlob
    pub ui_schema: Vec<u8>,      // the schema of the UI that can be used to render the content
    #[serde(default)]
    pub tags: Vec<TagFilter>,
}

impl Tags for DocDef {
    fn link_type() -> LinkTypes {
        LinkTypes::PathToDocDef
    }
    fn root_prefix() -> &'static str {
        ROOT_DOC_DEF
    }
}

impl DocDef {
    pub fn must_get(hash: &ActionHash) -> ExternResult<(Self, Record)> {
        let entry = Self::must_get_record(hash)?;
        Ok((Self::try_from(entry.clone())?, entry))
    }

    pub fn decode_content_schema(&self) -> Result<serde_json::Value, String> {
        crate::types::bounded_value::from_msgpack(&self.content_schema)
            .map_err(|e| bounded_format!("Failed to decode content schema: {e}"))
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct DocDefExt {
    pub id: ActionHashB64,
    pub timestamp: Timestamp,
    pub author: AgentPubKeyB64,
    pub data: DocDef,
}

impl DocDefExt {
    pub fn from(
        doc_def: DocDef,
        id: ActionHash,
        published_at: Timestamp,
        author: AgentPubKeyB64,
    ) -> Self {
        Self {
            id: id.into(),
            timestamp: published_at,
            author,
            data: doc_def,
        }
    }
    pub fn from_loaded_links(loaded_links: Vec<LoadedLinks<DocDef>>) -> Vec<Self> {
        loaded_links
            .into_iter()
            .map(|loaded_link| {
                Self::from(
                    loaded_link.entry,
                    loaded_link.record.action_address().clone(),
                    loaded_link.record.signed_action().action().timestamp(),
                    loaded_link
                        .record
                        .signed_action()
                        .action()
                        .author()
                        .clone()
                        .into(),
                )
            })
            .collect()
    }
}
