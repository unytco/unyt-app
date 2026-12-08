use hdi::prelude::*;

/// ### Path Hierarchy for "anchored" lookups
/// System
///  - Roles: AgentKeys for infrastructure account, anchor admins,
///  - RAVEs: System RAVEs (update periodically) -- tx_fee & credit_limit
///  - Lanes: Definition entries (updated periodically)
#[derive(Debug, Default, Serialize, Deserialize, SerializedBytes, Clone)]
pub struct AlliancePaths {
    // pub roles: Path,
    pub global_rave_agreements: Path,
    pub lanes: Path,
    pub global_units: Path,
    pub conversion_sheets: Path,
}

impl AlliancePaths {
    pub fn new() -> Self {
        Self {
            // roles: Path::from("roles"),
            global_rave_agreements: Path::from("global_rave_agreements"),
            lanes: Path::from("lanes"),
            global_units: Path::from("global_units"),
            conversion_sheets: Path::from("conversion_sheets"),
        }
    }
}

/// The base a link filed at `path` carries. `hash_entry` runs in the guest, so
/// this stays a local computation.
pub fn path_base(path: &Path) -> ExternResult<AnyLinkableHash> {
    Ok(path.path_entry_hash()?.into())
}
