use std::future::Future;

use holochain::prelude::{AppStatus, DisabledAppReason};

/// In Holochain 0.7.1, an enable of a cell with no genesis fails with this error. That
/// enable does not run genesis.
const NO_GENESIS: &str = "CellWithoutGenesis";

pub trait Probe {
    fn enable(&mut self) -> impl Future<Output = Result<(), String>> + Send;
    fn uninstall(&mut self) -> impl Future<Output = Result<(), String>> + Send;
}

#[derive(Debug, PartialEq)]
pub enum JoinFresh {
    Joined,
    Restore,
}

/// The press disables the waiting app before the restart, so Holochain resumes no restore
/// at this start. Holochain's restore writes the chain, then sets its status over any
/// disable. So `Disabled(User)` can still hold a chain, and the app is uninstalled only
/// when the enable of its one cell finds no genesis.
pub async fn settle(status: &AppStatus, probe: &mut impl Probe) -> Result<JoinFresh, String> {
    if *status != AppStatus::Disabled(DisabledAppReason::User) {
        return Ok(JoinFresh::Restore);
    }
    match probe.enable().await {
        Ok(()) => Ok(JoinFresh::Restore),
        Err(e) if e.contains(NO_GENESIS) => probe.uninstall().await.map(|()| JoinFresh::Joined),
        Err(e) => Err(e),
    }
}
