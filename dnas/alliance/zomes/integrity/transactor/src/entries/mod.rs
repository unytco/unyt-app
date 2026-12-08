pub mod accept;
pub mod code_template;
pub mod commitment;
pub mod conversion_table;
pub mod create;
pub mod data_blob;
pub mod definition_lineage;
pub mod delete;
pub mod doc_def;
pub mod global_definition;
pub mod global_units;
pub mod lane_basic_properties;
pub mod lane_definition;
pub mod migration;
pub mod proposal;
pub mod rave;
pub mod receipt;
pub mod reclaim;
pub mod reject;
pub mod smart_agreement;
pub mod update;
use hdi::prelude::*;

#[allow(
    clippy::large_enum_variant,
    reason = "a validation decodes one entry, never a collection of them"
)]
#[derive(Serialize, Deserialize)]
#[serde(tag = "type")]
#[hdk_entry_types]
#[unit_enum(EntryTypesUnit)]
pub enum EntryTypes {
    // Negotiation phase
    Proposal(rave_engine::types::entries::Proposal),
    // Transactional phase
    Commitment(rave_engine::types::entries::Commitment),
    Accept(rave_engine::types::entries::Accept),
    Receipt(rave_engine::types::entries::Receipt),
    // Rejection phase
    Reject(rave_engine::types::entries::Reject),
    Reclaim(rave_engine::types::entries::Reclaim),
    // Entries for RAVE flow
    CodeTemplate(rave_engine::types::CodeTemplate),
    SmartAgreement(rave_engine::types::SmartAgreement),
    RAVE(rave_engine::types::RAVE),
    // Entries for the entire globals
    GlobalDefinition(rave_engine::types::GlobalDefinition),
    GlobalUnits(rave_engine::types::GlobalUnits),
    UnitDefinition(rave_engine::types::entries::UnitDefinition),
    // Entires for per Lanes
    LaneBasicProperties(rave_engine::types::entries::global::lanes::LaneBasicProperties),
    LaneDefinition(rave_engine::types::entries::global::lanes::LaneDefinition),
    // Extra
    DataBlob(rave_engine::types::entries::DataBlob),
    ConversionTable(rave_engine::types::ConversionTable),
    DocDef(rave_engine::types::entries::DocDef),
    /// The last entry before a chain closes toward its successor.
    ClosingStateSummary(rave_engine::types::entries::migration::close::ClosingStateSummary),
    /// The first entry of a chain migrated from a predecessor.
    OpeningStateSummary(rave_engine::types::entries::migration::open::OpeningStateSummary),
}

/// Which variant a record is comes from the entry-def slot its author declared,
/// resolved by the enum's own generated dispatch: `deserialize_from_type` looks
/// the slot up in `zome_info` and decodes the bytes into that one variant's
/// type. It is what `Op::flattened` hands a validator, so a reader and a
/// validator now agree on what a record is.
///
/// Trying each variant against the bytes instead cannot separate two types
/// carrying the same field names, so no reader may reach this enum that way.
impl TryFrom<Record> for EntryTypes {
    type Error = WasmError;

    fn try_from(record: Record) -> Result<Self, Self::Error> {
        let Some(EntryType::App(app_entry)) = record.action().entry_type() else {
            return Err(wasm_error!(WasmErrorInner::Guest(format!(
                "Record does not declare an app entry type: {:?}",
                record.action().entry_type()
            ))));
        };
        let Some(entry) = record.entry().as_option() else {
            return Err(wasm_error!(WasmErrorInner::Guest(
                "Record does not contain an entry".to_string()
            )));
        };
        Self::deserialize_from_type(app_entry.zome_index, app_entry.entry_index, entry)?.ok_or_else(
            || {
                wasm_error!(WasmErrorInner::Guest(format!(
                    "Record declares {app_entry:?}, which is no entry type of this zome"
                )))
            },
        )
    }
}
