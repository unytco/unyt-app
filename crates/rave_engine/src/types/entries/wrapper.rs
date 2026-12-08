/// Macro to generate a wrapper struct and its common implementations for transaction entry types.
///
/// This macro generates:
/// - A wrapper struct with standardized field types (ActionHashB64, AgentPubKeyB64)
/// - `TryFrom<&Record>` and `must_get()`, the two ways in
/// - `amount()` method that delegates to the entry's amount field
/// - Optionally `TryFrom<Wrapper> for Transaction` if a conversion function is provided
///
/// Both ways in refuse a record whose author declared another entry-def slot, so
/// a wrapper never carries an entry read as a type it was not committed under.
///
/// # Parameters
/// - `$wrapper_name`: Name of the wrapper struct (e.g., `ProposalWrapper`)
/// - `$entry_type`: The entry type (e.g., `Proposal`)
/// - `$amount_field`: The field name in the entry that contains the amount (e.g., `proposed_amount`)
/// - `$tx_conversion_fn`: Optional function name for converting to Transaction (e.g., `from_proposal`)
#[macro_export]
macro_rules! tx_wrapper {
    // With Transaction conversion
    (
        $wrapper_name:ident,
        $entry_type:ty,
        $amount_field:ident,
        $tx_conversion_fn:ident
    ) => {
        $crate::tx_wrapper!($wrapper_name, $entry_type, $amount_field);

        impl TryFrom<$wrapper_name> for Transaction {
            type Error = WasmError;
            fn try_from(wrapper: $wrapper_name) -> Result<Self, Self::Error> {
                Transaction::$tx_conversion_fn(
                    wrapper.id.clone().into(),
                    wrapper.author.clone().into(),
                    &wrapper.data,
                )
            }
        }
    };
    // Without Transaction conversion
    (
        $wrapper_name:ident,
        $entry_type:ty,
        $amount_field:ident
    ) => {
        #[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq, Eq)]
        pub struct $wrapper_name {
            pub id: ActionHashB64,
            pub author: AgentPubKeyB64,
            pub timestamp: Timestamp,
            pub data: $entry_type,
        }

        impl TryFrom<&Record> for $wrapper_name {
            type Error = WasmError;
            fn try_from(record: &Record) -> Result<Self, Self::Error> {
                <$entry_type as $crate::types::entries::DeclaredEntryType>::ensure_declared_by(
                    record,
                )?;
                let entry = <$entry_type>::try_from(record.clone())?;
                Ok(Self {
                    id: record.action_address().clone().into(),
                    author: record.action().author().clone().into(),
                    timestamp: record.action().timestamp().clone(),
                    data: entry,
                })
            }
        }

        impl $wrapper_name {
            pub fn amount(&self) -> UnitMap {
                self.data.$amount_field.clone()
            }

            pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
                let record =
                    <$entry_type as $crate::types::entries::DeclaredEntryType>::must_get_record(
                        hash,
                    )?;
                let entry = <$entry_type>::try_from(record.clone())?;
                Ok(Self {
                    id: record.action_address().clone().into(),
                    author: record.action().author().clone().into(),
                    timestamp: record.action().timestamp().clone(),
                    data: entry,
                })
            }
        }
    };
}
