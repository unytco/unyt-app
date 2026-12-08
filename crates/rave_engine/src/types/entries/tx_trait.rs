use super::DeclaredEntryType;
use crate::types::LinkTypes;
use hdi::prelude::*;

pub trait TxTrait {
    /// Gets the Tx based on the known hash
    fn must_get(hash: &ActionHash) -> ExternResult<(Self, AgentPubKey)>
    where
        Self: Sized,
        Self: DeclaredEntryType,
        Self: TryFrom<Record>,
        <Self as TryFrom<Record>>::Error: std::fmt::Display,
    {
        let entry = Self::must_get_record(hash)?;
        let accept = Self::try_from(entry.clone()).map_err(|e| {
            wasm_error!(WasmErrorInner::Guest(bounded_format!(
                "Failed to convert record to {}: {}",
                std::any::type_name::<Self>(),
                e,
            )))
        })?;
        Ok((accept, entry.action().author().clone()))
    }
    fn parse(agent_activity: &[Record]) -> Vec<(Self, Record)>
    where
        Self: Sized,
        Self: TryFrom<Record>,
    {
        agent_activity
            .iter()
            .filter_map(|r| match Self::try_from(r.clone()) {
                Ok(a) => Some((a, r.clone())),
                Err(_) => None,
            })
            .collect()
    }
    fn link_tag() -> LinkTag;
    fn link_type() -> LinkTypes;
    fn counterparty(&self) -> ExternResult<AgentPubKey>;
    fn amount(&self) -> ExternResult<crate::types::UnitMap>;
}
