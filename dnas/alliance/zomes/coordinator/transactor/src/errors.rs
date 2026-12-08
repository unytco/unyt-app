use hdk::prelude::*;

#[derive(thiserror::Error, Debug, Clone)]
pub enum HFError {
    #[error("ZFuel Link {0} from Agent {1} to commit {2} failed: {3}")]
    LinkFailure(EntryHash, ActionHash, String, String), // Link from 'base' --> 'commit' (of 'type') failed
    #[error("Error while accepting tx: {0}")]
    AcceptTxError(String),
    #[error("Cannot transact with yourself")]
    InvalidTransaction,
    #[error("Agent {0} has been warranted. Warrants found: {1:?}")]
    WarrantFound(AgentPubKey, Vec<Signed<Warrant>>),
}

pub type HFResult<T> = Result<T, HFError>;
impl From<HFError> for WasmError {
    fn from(c: HFError) -> Self {
        wasm_error!(WasmErrorInner::Guest(c.to_string()))
    }
}
