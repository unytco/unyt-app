//! Raves consolidated: one test runs all raves phases in a single TestEnv with 6 agents.
//! Phase order: verify_signature → multi_unyt → aggregate_requests → updater → with_query → holo_hosting_pos.
//! Ledger assertions are parameterized where state accumulates (phases 3, 5, 6).

mod all_phases;
mod conservation_mask;
mod holo_hosting_pos;
mod lockbox;
mod rave_aggregate_requests;
mod rave_multi_unyt;
mod rave_updater;
mod rave_verify_signature;
mod rave_with_query;
