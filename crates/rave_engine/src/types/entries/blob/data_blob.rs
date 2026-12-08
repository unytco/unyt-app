use crate::helper_fn::CustomLoadedLinks;
use crate::json_schema_validator;
use crate::types::entries::utils::default_version;
use crate::types::entries::{DeclaredEntryType, DocDef};
use crate::types::{
    tags::{TagFilter, Tags, ROOT_DATA_BLOB},
    LinkTypes, PermissionSpace,
};
use hdi::prelude::*;

/// This is a simple entry that can be used to store any data
/// This is useful for storing data that is not part of the standard entry types
/// examples: Proof os Service, Proof of Deposits, etc
#[hdk_entry_helper]
#[derive(Clone, PartialEq, Eq)]
pub struct DataBlob {
    #[serde(default = "default_version")]
    pub version: semver::Version,
    pub data: Vec<u8>,
    // the doc_def_hash that the data conforms to, this will point to a different DataBlob
    pub doc_def_hash: Option<ActionHash>,
    #[serde(default)]
    pub tags: Vec<TagFilter>,
    #[serde(default)]
    pub permissions: PermissionSpace,
}

impl DataBlob {
    pub fn new(data: Vec<u8>, doc_def_hash: Option<ActionHash>, tags: Vec<TagFilter>) -> Self {
        Self {
            version: default_version(),
            data,
            doc_def_hash,
            tags,
            permissions: PermissionSpace::default(),
        }
    }
    pub fn must_get(hash: &ActionHash) -> ExternResult<(Self, Record)> {
        let entry = Self::must_get_record(hash)?;
        Ok((Self::try_from(entry.clone())?, entry))
    }
    pub fn validate_doc_def(&self) -> ExternResult<()> {
        // get doc_def_hash,
        if let Some(doc_def_hash) = &self.doc_def_hash {
            let (doc_def, _) = DocDef::must_get(doc_def_hash)?;

            let json_schema = doc_def
                .decode_content_schema()
                .map_err(|e| crate::utils::deterministic_error!("{e}"))?;
            let data = crate::types::bounded_value::from_msgpack(&self.data)
                .map_err(|e| wasm_error!(format!("Failed to decode data: {}", e)))?;

            json_schema_validator::validate_json_schema(&json_schema, &data)
                .map_err(|e| wasm_error!(WasmErrorInner::Guest(bounded_format!("{e}"))))
        } else {
            Ok(())
        }
    }
}

impl Tags for DataBlob {
    fn link_type() -> LinkTypes {
        LinkTypes::PathToDataBlob
    }
    fn root_prefix() -> &'static str {
        ROOT_DATA_BLOB
    }
}

// Update Data Blob
#[derive(Serialize, Deserialize, Debug)]
pub struct UpdateDataBlobInput {
    pub previous_data_blob_hash: ActionHash,
    pub updated_data_blob: DataBlob,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct DataBlobExt {
    pub id: ActionHashB64,
    pub timestamp: Timestamp,
    pub author: AgentPubKeyB64,
    pub data: DataBlob,
}

impl DataBlobExt {
    pub fn from(
        data_blob: DataBlob,
        id: ActionHash,
        published_at: Timestamp,
        author: AgentPubKeyB64,
    ) -> Self {
        Self {
            id: id.into(),
            timestamp: published_at,
            author,
            data: data_blob,
        }
    }
    pub fn from_loaded_links(loaded_links: Vec<CustomLoadedLinks<DataBlob>>) -> Vec<Self> {
        //todo: filter out the same data in vec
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
                    // loaded_link.found_links,
                )
            })
            .collect()
    }
}
