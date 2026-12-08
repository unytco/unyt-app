//! The log macros, each writing `UY: ` and its message capped by
//! [`bounded_format!`](crate::bounded_format!). `#[macro_use]` sets them
//! beside any glob of hdi's or hdk's prelude, so a bare `debug!` there is
//! ambiguous, and rustc's `self::debug` hint picks the uncapped one: import
//! `rave_engine::debug` in a zome, and write `crate::debug!` in this crate,
//! where rustc reports `use crate::debug` unused.

#[macro_export]
macro_rules! trace {
    ($($arg:tt)*) => { $crate::bounded::tracing::trace!("UY: {}", $crate::bounded_format!($($arg)*)) };
}

#[macro_export]
macro_rules! debug {
    ($($arg:tt)*) => { $crate::bounded::tracing::debug!("UY: {}", $crate::bounded_format!($($arg)*)) };
}

#[macro_export]
macro_rules! info {
    ($($arg:tt)*) => { $crate::bounded::tracing::info!("UY: {}", $crate::bounded_format!($($arg)*)) };
}

#[macro_export]
macro_rules! warn {
    ($($arg:tt)*) => { $crate::bounded::tracing::warn!("UY: {}", $crate::bounded_format!($($arg)*)) };
}

#[macro_export]
macro_rules! error {
    ($($arg:tt)*) => { $crate::bounded::tracing::error!("UY: {}", $crate::bounded_format!($($arg)*)) };
}

#[cfg(test)]
mod tests {
    use crate::bounded::test_utils::{stops_at_the_cut, Pieces};
    use ::hdk::{hdk::set_hdk, prelude::MockHdkT};
    use hdi::prelude::tracing;
    use std::sync::{Arc, Mutex};

    #[test]
    fn every_log_line_stops_formatting_at_the_cut() {
        stops_at_the_cut("trace!", |asked| crate::trace!("{}", Pieces(asked)));
        stops_at_the_cut("debug!", |asked| crate::debug!("{}", Pieces(asked)));
        stops_at_the_cut("info!", |asked| crate::info!("{}", Pieces(asked)));
        stops_at_the_cut("warn!", |asked| crate::warn!("{}", Pieces(asked)));
        stops_at_the_cut("error!", |asked| crate::error!("{}", Pieces(asked)));
    }

    #[test]
    fn a_log_line_reaches_the_host_prefixed() {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = lines.clone();
        let mut host = MockHdkT::new();
        host.expect_trace().returning(move |line| {
            sink.lock().unwrap().push(line.msg);
            Ok(())
        });
        set_hdk(host);
        let _guest = tracing::subscriber::set_default(hdi::trace::WasmSubscriber::default());
        crate::info!("TX: swapping {}", 1);
        let lines = lines.lock().unwrap();
        assert!(
            lines.len() == 1 && lines[0].ends_with(" UY: TX: swapping 1"),
            "the host got {lines:?}"
        );
    }
}
