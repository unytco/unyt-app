use anyhow::{anyhow, Result};
use holochain_types::prelude::Timestamp;
use std::time::Duration;

pub mod dashboard;
pub mod extend_windows;
pub mod holofuel;
pub mod zome_call;

pub(crate) const DAY_SECS: u64 = 24 * 60 * 60;

/// Where a window of this length starting here ends.
pub(crate) fn expires(start: Timestamp, window: Duration) -> Result<Timestamp> {
    (start + window).map_err(|e| anyhow!("a window of {window:?} from {start:?} overflows: {e:?}"))
}
