//! `WasmError` builders shared by this crate's unit tests.

use hdi::prelude::{WasmError, WasmErrorInner};

pub fn wasm_error(inner: WasmErrorInner) -> WasmError {
    WasmError {
        module_path: module_path!().to_string(),
        line: line!(),
        error: inner,
    }
}

/// The variant a real wasm guest observes when a `must_get_*` cascade, network
/// or db read cannot complete.
pub fn host_error() -> WasmError {
    wasm_error(WasmErrorInner::Host("cascade failed".to_string()))
}

/// The unresolved-dependency variant. A real wasm guest never sees it, since
/// the ribosome traps it and decodes the payload into the callback result
/// itself, but this mocked host-target path can return it.
pub fn host_short_circuit() -> WasmError {
    wasm_error(WasmErrorInner::HostShortCircuit(Vec::new()))
}

/// A deterministic guest failure, which must stay `Invalid`.
pub fn guest_error(message: &str) -> WasmError {
    wasm_error(WasmErrorInner::Guest(message.to_string()))
}
