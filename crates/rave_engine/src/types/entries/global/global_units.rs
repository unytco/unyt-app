use crate::types::entries::DeclaredEntryType;
use hdi::prelude::*;

/// How to use the GlobalUnits and UnitDefinition?
/// Only the Progenitor should be able to create these entries
/// Because of this all the uses need to get the progenitor agent activity
/// and then get the latest GlobalUnits and UnitDefinition from the chain
///
/// The reason we have this to be a vec is because we are going to have the system use the index
/// value be the tag/ index to know which unyt transactions are able to use
#[hdk_entry_helper]
#[derive(Clone)]
pub struct GlobalUnits(pub Vec<ActionHash>);

impl GlobalUnits {
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        Self::try_from(Self::must_get_record(hash)?)
    }
}
