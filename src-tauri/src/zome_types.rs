//! Copies of the `rave_engine` types the app sends to the transactor zome and reads back.
//! The app builds on a newer holochain than the DNA's hdk, so it cannot depend on
//! `rave_engine`. The tests in `wire` hold each copy to the bytes the DNA's type encodes.

mod agent;
mod migration;
mod units;
#[cfg(test)]
mod wire;

pub use agent::{AgentSlice, ChainStanding, GetAgentSummaryInput};
pub use migration::MigrationInitRequest;
pub use units::UnitMap;
