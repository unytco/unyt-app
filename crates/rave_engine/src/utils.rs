//! Telling a transient host failure apart from a deterministic guest
//! validation failure.
//!
//! Holochain already draws this line, in
//! `ValidateCallbackResult::try_from_wasm_error`: `Guest`, `Serialize` and
//! `Deserialize` are the guest's own doing and become `Invalid`; everything
//! else is the machinery under it and becomes `Err`, which the conductor
//! retries. [`invalid_or_host_error`] delegates there rather than keeping a
//! second opinion, and [`is_deferrable_host_error`] is that same split read as
//! a predicate.
//!
//! Two facts about the variants a validator sees are worth knowing here:
//!
//! - `Host` is what a real wasm guest observes when a `must_get_*` cascade,
//!   network or db read cannot complete. The ribosome's import wrapper hands
//!   every variant except `HostShortCircuit` back to the guest as a value.
//! - `HostShortCircuit` never reaches a real wasm guest: the ribosome re-raises
//!   it as a wasmer trap, and `holochain_wasmer_host::guest::call` decodes its
//!   payload straight into the callback result. So an unresolved dependency
//!   inside validation short-circuits above the guest entirely. It does arrive
//!   on the host-target paths these crates are unit-tested through, where the
//!   HDK is mocked.
//!
//! `Host` is not always transient. `must_get_agent_activity` reports three
//! documented-invalid `ChainFilter` shapes with it, in every context including
//! validation: a `Take` of zero, an until-hash after the chain head, and an
//! until-timestamp after the chain head. Deferring on those retries forever, so
//! an agreement whose `Query` walk takes none is refused when it is written.
//!
//! Validation code MUST NOT collapse a deferrable error into
//! `ValidateCallbackResult::Invalid`: that warrants the author for a fetch this
//! node could not complete, and a warrant is irreversible.

use hdi::prelude::*;
use hdk::prelude::CallbackResult;

/// The `WasmError` for a failure every node reaches identically: a value that
/// will not parse, a field that is missing, a rule the data breaks.
///
/// Explicitly `WasmErrorInner::Guest`, unlike `wasm_error!("…")`, whose variant
/// becomes `Host` under `holochain_wasmer_common/error-as-host` and would then
/// read as a fetch worth retrying, turning a rejection into an endless retry.
/// Use it wherever the caller branches on [`is_deferrable_host_error`].
///
/// Crate-local: the body names `hdi` by absolute path, which only holds inside
/// a crate that depends on it, and three of this crate's four dependents do not.
macro_rules! deterministic_error {
    ($($arg:tt)*) => {
        ::hdi::prelude::WasmError {
            module_path: ::core::module_path!().to_string(),
            line: ::core::line!(),
            error: ::hdi::prelude::WasmErrorInner::Guest($crate::bounded_format!($($arg)*)),
        }
    };
}
pub(crate) use deterministic_error;

/// Convert an inner-validator error into the right top-level
/// [`ValidateCallbackResult`]: a failure the guest is answerable for becomes an
/// `Invalid` verdict, anything else propagates verbatim so Holochain can retry.
///
/// Use this at the boundary where an inner helper that returns
/// `ExternResult<()>` (or otherwise mixes host I/O with deterministic checks)
/// is called from a top-level `fn validate_*(...) -> ExternResult<ValidateCallbackResult>`.
pub fn invalid_or_host_error(error: WasmError) -> ExternResult<ValidateCallbackResult> {
    ValidateCallbackResult::try_from_wasm_error(error)
}

/// Returns `true` when [`invalid_or_host_error`] would defer and retry rather
/// than reach a verdict. Guards that propagate an error early instead of
/// judging it read the same split from here.
pub fn is_deferrable_host_error(error: &WasmError) -> bool {
    invalid_or_host_error(error.clone()).is_err()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_errors::{guest_error, host_error, host_short_circuit, wasm_error};

    #[test]
    fn deferrable_for_host_short_circuit() {
        assert!(is_deferrable_host_error(&host_short_circuit()));
    }

    #[test]
    fn deferrable_for_host_error() {
        assert!(is_deferrable_host_error(&host_error()));
    }

    #[test]
    fn not_deferrable_for_guest_error() {
        assert!(!is_deferrable_host_error(&guest_error("nope")));
    }

    #[test]
    fn not_deferrable_for_serialize_error() {
        let err = wasm_error(WasmErrorInner::Serialize(
            SerializedBytesError::Deserialize("x".to_string()),
        ));
        assert!(!is_deferrable_host_error(&err));
    }

    #[test]
    fn our_own_wasm_error_is_never_deferrable() {
        // `wasm_error!` flips to `Host` under
        // `holochain_wasmer_common/error-as-host`; see `ci-test` in the Makefile.
        assert!(!is_deferrable_host_error(&wasm_error!(
            "a deterministic rejection"
        )));
    }

    #[test]
    fn deterministic_error_is_a_guest_variant() {
        let error = deterministic_error!("refused {}", "outright");
        assert!(matches!(error.error, WasmErrorInner::Guest(ref m) if m == "refused outright"));
        assert!(!is_deferrable_host_error(&error));
    }

    #[test]
    fn invalid_or_host_error_propagates_host_short_circuit() {
        let res = invalid_or_host_error(host_short_circuit());
        match res {
            Err(e) => assert!(matches!(e.error, WasmErrorInner::HostShortCircuit(_))),
            other => panic!("expected Err(HostShortCircuit), got {:?}", other),
        }
    }

    #[test]
    fn invalid_or_host_error_propagates_host_error() {
        let res = invalid_or_host_error(host_error());
        match res {
            Err(e) => assert!(matches!(e.error, WasmErrorInner::Host(_))),
            other => panic!("expected Err(Host), got {:?}", other),
        }
    }

    #[test]
    fn invalid_or_host_error_collapses_guest_to_invalid() {
        let res = invalid_or_host_error(guest_error("bad data"));
        match res {
            Ok(ValidateCallbackResult::Invalid(msg)) => assert!(msg.contains("bad data")),
            other => panic!("expected Ok(Invalid), got {:?}", other),
        }
    }
}
