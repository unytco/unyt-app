#[macro_use]
extern crate rave_engine;

pub mod entries;
pub mod links;
// Private in production wasm; widened for host-only test builds so `tests/mem_proof.rs`
// can call `genesis_self_check` directly (the `test-utils` convention, same as
// `validation` below).
#[cfg(not(feature = "test-utils"))]
mod mem_proof;
#[cfg(feature = "test-utils")]
#[doc(hidden)]
pub mod mem_proof;
mod permission_space;
mod properties;
pub mod states;
mod system_anchors;
mod utils;
// Private in production wasm; widened for host-only test builds so
// `tests/validation_dispatch.rs` can drive `validate(op)` end to end (the `test-utils` convention).
#[cfg(not(feature = "test-utils"))]
mod validation;
#[cfg(feature = "test-utils")]
#[doc(hidden)]
pub mod validation;

pub mod prelude {
    pub use crate::entries::global_definition::FEE_COLLECTION_ROLE;
    pub use crate::entries::rave::validate_create_rave;
    pub use crate::entries::{EntryTypes, EntryTypesUnit};
    pub use crate::links::LinkTypes;
    pub use crate::properties::*;
    pub use crate::states::tx_processor::TxProcessor;
    pub use crate::system_anchors::AlliancePaths;
    pub use crate::utils::{created_by_progenitor, verdict_from};
    pub use rave_engine::helper_fn::*;
    pub use rave_engine::prelude::*;
    pub use rave_engine::types::*;
}
