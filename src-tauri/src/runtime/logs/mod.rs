// Original logging pattern.

mod header_writer;
mod system_info;

pub mod bridge;
pub mod config;
pub use bridge::init;
pub use bridge::{LogFilterHandle, SharedLogConfig};
pub use config::LogConfig;

/**
 * Custom debug macro
 * This macro uses tracing::debug under the hood, ensuring that logs
 * appear in both the terminal and the UI System Logs window.
 */
#[macro_export]
macro_rules! debug {
    ($($arg:tt)*) => {
        // We use the 'unyt' target to maintain the prefix logic in the unified system
        tracing::debug!(target: "unyt", $($arg)*);
    };
}
