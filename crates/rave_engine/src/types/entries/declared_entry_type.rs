use hdi::prelude::*;

/// The alliance DNA declares one integrity zome, so every app entry it commits
/// is scoped to zome index 0.
const TRANSACTOR_INTEGRITY_ZOME_INDEX: ZomeIndex = ZomeIndex(0);

/// The entry-def slot a type occupies in the transactor integrity zome's
/// `EntryTypes`.
///
/// An app entry is a named msgpack map and no entry type denies unknown keys,
/// so one byte string decodes as several of them. The slot its author declared
/// is what says which type a record is, and a read that skips it takes the
/// first type whose fields happen to be present.
///
/// `rave_engine` cannot depend on the integrity zome that owns `EntryTypes`, so
/// the slots are written out below and
/// `dnas/alliance/zomes/integrity/transactor/tests/entry_type_confusion.rs`
/// holds them to that enum.
pub trait DeclaredEntryType: Sized {
    const ENTRY_DEF_INDEX: EntryDefIndex;

    /// Whether `action` committed an entry under this type's slot.
    fn is_declared_by(action: &Action) -> bool {
        matches!(
            action.entry_type(),
            Some(EntryType::App(app_entry))
                if app_entry.zome_index == TRANSACTOR_INTEGRITY_ZOME_INDEX
                    && app_entry.entry_index == Self::ENTRY_DEF_INDEX
        )
    }

    /// `Ok` only if `record`'s author committed it under this type's slot. Every
    /// reader that holds a record rather than a hash refuses through this, so
    /// the refusal reads the same wherever it comes from.
    fn ensure_declared_by(record: &Record) -> ExternResult<()> {
        if Self::is_declared_by(record.action()) {
            return Ok(());
        }
        Err(wasm_error!(WasmErrorInner::Guest(format!(
            "{} lives at entry def index {}; the record at {:?} declares {:?}",
            std::any::type_name::<Self>(),
            Self::ENTRY_DEF_INDEX.0,
            record.action_address(),
            record.action().entry_type(),
        ))))
    }

    /// The valid record at `hash`, refused unless its author committed it under
    /// this type's slot.
    fn must_get_record(hash: &ActionHash) -> ExternResult<Record> {
        let record = hdi::prelude::must_get_valid_record(hash.to_owned())?;
        Self::ensure_declared_by(&record)?;
        Ok(record)
    }
}

macro_rules! declare_entry_def_indexes {
    ($($index:literal => $entry_type:ty),+ $(,)?) => {
        $(
            impl DeclaredEntryType for $entry_type {
                const ENTRY_DEF_INDEX: EntryDefIndex = EntryDefIndex($index);
            }
        )+
    };
}

declare_entry_def_indexes! {
    0 => crate::types::entries::Proposal,
    1 => crate::types::entries::Commitment,
    2 => crate::types::entries::Accept,
    3 => crate::types::entries::Receipt,
    4 => crate::types::entries::Reject,
    5 => crate::types::entries::Reclaim,
    6 => crate::types::CodeTemplate,
    7 => crate::types::SmartAgreement,
    8 => crate::types::RAVE,
    9 => crate::types::GlobalDefinition,
    10 => crate::types::entries::global::GlobalUnits,
    11 => crate::types::entries::UnitDefinition,
    12 => crate::types::entries::global::lanes::LaneBasicProperties,
    13 => crate::types::entries::global::lanes::LaneDefinition,
    14 => crate::types::entries::DataBlob,
    15 => crate::types::ConversionTable,
    16 => crate::types::entries::DocDef,
    17 => crate::types::entries::migration::close::ClosingStateSummary,
    18 => crate::types::entries::migration::open::OpeningStateSummary,
}
