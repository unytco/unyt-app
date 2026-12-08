use crate::rhai_engine::{host_calls, memory};
use crate::utils::is_deferrable_host_error;
#[cfg(test)]
use hdi::prelude::WasmErrorInner;
use hdi::prelude::{ExternResult, Timestamp, WasmError};
use rhai::{Dynamic, EvalAltResult, Position};
use std::cell::RefCell;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum RhaiError {
    #[error("Script execution error: {0}")]
    Execution(#[from] Box<rhai::EvalAltResult>),

    #[error("Timeout error: script execution exceeded {0:?}")]
    Timeout(Timestamp),

    #[error("Recursion depth exceeded: {0} levels")]
    RecursionDepthExceeded(u32),

    #[error("Operation limit exceeded: {0} operations")]
    OperationLimitExceeded(u64),

    #[error("Memory limit exceeded: a run may hold {0} bytes")]
    MemoryLimitExceeded(usize),

    #[error("Decode limit exceeded: a run may compare {0} bytes of object keys")]
    DecodeLimitExceeded(u64),

    #[error("Input too large")]
    InputTooLarge,

    #[error("Syntax error: {0}")]
    SyntaxError(String),

    #[error("Script error: {0}")]
    ScriptError(String),

    #[error("Module import not allowed")]
    ModuleImportError,
}

/// The Rhai runtime error a host function unwinds a script with.
pub fn rhai_runtime_error(message: impl Into<String>) -> Box<EvalAltResult> {
    Box::new(EvalAltResult::ErrorRuntime(
        message.into().into(),
        Position::NONE,
    ))
}

/// The Rhai error that ends a run outright, as rhai's own operation and size
/// limits end one.
pub(crate) fn rhai_terminated_error(message: impl Into<String>) -> Box<EvalAltResult> {
    Box::new(EvalAltResult::ErrorTerminated(
        Dynamic::from(message.into()),
        Position::NONE,
    ))
}

/// The one boundary where a host-calling function's `ExternResult` becomes a
/// rhai error. `function` is the name the script calls it by.
///
/// Every host-calling registration in `RhaiEngine::register_functions` goes
/// through here and [`host_call_error`] is private to this module, so a host
/// function never builds a rhai error itself: it returns `ExternResult` and
/// cannot pick the error that would collapse a fetch this node could not
/// complete into a verdict.
pub fn adapt_host_call<T>(
    function: &str,
    result: ExternResult<T>,
) -> Result<T, Box<EvalAltResult>> {
    result.map_err(|error| host_call_error(function, error))
}

/// A fetch this node could not complete is also recorded in
/// [`take_deferrable_host_error`], since rhai can drop the error, so validation
/// defers. A run past its budget or refused by an evidence read ends at every
/// call. Any other error the script may catch.
fn host_call_error(context: &str, error: WasmError) -> Box<EvalAltResult> {
    if is_deferrable_host_error(&error) {
        // The only place both the failing call and its error are in hand: what
        // `execute` re-raises carries the `WasmError` alone.
        warn!("RAVE: {} | error={}", context, error);
        // The first one is nearest the cause, and any of them makes the run
        // non-authoritative, so later ones add nothing.
        DEFERRABLE_HOST_ERROR.with(|slot| {
            let mut slot = slot.borrow_mut();
            if slot.is_none() {
                *slot = Some(error.clone());
            }
        });
        return Box::new(EvalAltResult::ErrorSystem(
            context.to_string(),
            Box::new(error),
        ));
    }
    if host_calls::refusal().is_some() || memory::over_budget() {
        return rhai_terminated_error(bounded_format!("{context}: {error}"));
    }
    rhai_runtime_error(bounded_format!("{context}: {error}"))
}

thread_local! {
    /// The deferrable error the running script's host calls hit, if any.
    ///
    /// `catch` cannot see the `ErrorSystem` a host call raises, but `sort`,
    /// `sort_by`, `dedup` and `dedup_by` in rhai's array package still lose it:
    /// they call the comparator with `.ok()` / `.unwrap_or(FALSE)` and fall back
    /// to comparing type ids, so a deferral raised inside one is discarded and
    /// the script sorts on whatever this node happens to hold. A record outside
    /// rhai's reach closes that.
    ///
    /// Thread-local because the HDK it reports on already is (`set_hdk` writes
    /// one), and wasm runs a callback on a single thread.
    static DEFERRABLE_HOST_ERROR: RefCell<Option<WasmError>> = const { RefCell::new(None) };
}

/// Take the deferrable error a host call hit during this script, if any, and
/// clear it. `RhaiEngine::execute` clears before the run and takes after it.
pub fn take_deferrable_host_error() -> Option<WasmError> {
    DEFERRABLE_HOST_ERROR.with(|slot| slot.borrow_mut().take())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_errors::{guest_error, host_error, host_short_circuit};

    /// What a registration does with a host function that failed.
    fn raise(function: &str, error: WasmError) -> Box<EvalAltResult> {
        adapt_host_call::<()>(function, Err(error)).expect_err("the call failed")
    }

    #[test]
    fn a_deferrable_error_is_recorded_whole() {
        take_deferrable_host_error();
        let raised = raise("get_spend_links_author", host_error());
        assert!(raised.to_string().contains("get_spend_links_author"));
        let recorded = take_deferrable_host_error().expect("the WasmError itself");
        assert!(matches!(recorded.error, WasmErrorInner::Host(_)));
        assert!(take_deferrable_host_error().is_none(), "taking clears it");
    }

    #[test]
    fn a_host_short_circuit_is_recorded_too() {
        take_deferrable_host_error();
        let _ = raise("get_spend_links_author", host_short_circuit());
        let recorded = take_deferrable_host_error().expect("both variants are recorded");
        assert!(matches!(
            recorded.error,
            WasmErrorInner::HostShortCircuit(_)
        ));
    }

    #[test]
    fn the_first_deferrable_error_is_the_one_kept() {
        take_deferrable_host_error();
        let _ = raise("first", host_error());
        let _ = raise("second", host_short_circuit());
        let recorded = take_deferrable_host_error().expect("one was kept");
        assert!(matches!(recorded.error, WasmErrorInner::Host(_)));
    }

    #[test]
    fn a_deterministic_error_records_nothing_and_names_its_function() {
        take_deferrable_host_error();
        let error = raise("get_spend_links_author", guest_error("not a parked link"));
        assert!(take_deferrable_host_error().is_none());
        assert!(error.to_string().contains("get_spend_links_author"));
        assert!(error.to_string().contains("not a parked link"));
    }

    #[test]
    fn a_deferrable_error_is_not_catchable() {
        // The whole design rests on this: a script `try` block cannot swallow
        // the deferral and carry on with output only this node would compute.
        assert!(!raise("get_spend_links_author", host_error()).is_catchable());
        take_deferrable_host_error();
        assert!(rhai_runtime_error("a script bug").is_catchable());
    }

    #[test]
    fn a_run_past_its_host_call_budget_is_not_catchable_either() {
        // Whichever charge reached the limit, answering it is the engine's,
        // and `charge_call` already ends a run this way.
        host_calls::reset();
        for _ in 0..=host_calls::MAX_HOST_CALLS {
            let _ = host_calls::charge_call("get_data_blob");
        }
        let raised = raise("get_data_blob", guest_error("a read past the budget"));
        host_calls::reset();
        assert!(!raised.is_catchable());
        assert!(raise("get_data_blob", guest_error("a script bug")).is_catchable());
    }

    #[test]
    fn a_run_past_its_memory_budget_is_not_catchable_either() {
        memory::start_run();
        let held = vec![1u8; memory::MAX_RUN_BYTES + 1];
        let raised = raise(
            "check_cool_down_period",
            guest_error("a walk past the budget"),
        );
        drop(held);
        memory::end_run();
        assert!(!raised.is_catchable());
        assert!(raise("check_cool_down_period", guest_error("a script bug")).is_catchable());
    }

    #[test]
    fn a_host_call_that_succeeded_is_left_alone() {
        take_deferrable_host_error();
        assert_eq!(adapt_host_call("get_spend_links_author", Ok(7)).unwrap(), 7);
        assert!(take_deferrable_host_error().is_none());
    }
}
