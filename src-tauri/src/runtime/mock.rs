//! TEST-ONLY mock-runtime mode, gated on the `UNYT_MOCK_RUNTIME` env var.
//!
//! When set, the app **skips starting the real lair keystore + Holochain
//! conductor entirely**: `unlock_lair` emits `LairReady` directly, the conductor
//! heartbeat is disabled, and the handful of commands that touch the conductor
//! `runtime()` (which panics when no conductor was started) short-circuit to
//! canned success. Paired with the frontend's `VITE_MOCK_CONDUCTOR=1` seam (which
//! fakes the client + zome-call layer), the whole app runs with **zero real
//! services** — for driving/watching UI workflows via a test or manually, headed
//! or headless.
//!
//! This is dev/test tooling only and is never set in production or release builds;
//! every gate is a plain env check, so a normal build behaves exactly as before.

/// True when `UNYT_MOCK_RUNTIME=1`. Test/dev only, and never active in a release build:
/// the mock + real UI-test binaries are built `--debug`, release is not, so gating on
/// `debug_assertions` makes a stray `UNYT_MOCK_RUNTIME` in a release environment unable to
/// flip the app into the no-services state (the runtime counterpart to the frontend's
/// build-time `VITE_MOCK_CONDUCTOR` gate). Requires the value `"1"` (mirrors the frontend),
/// so `UNYT_MOCK_RUNTIME=0`/`false` does NOT enable it.
pub fn is_mock_runtime() -> bool {
    cfg!(debug_assertions) && matches!(std::env::var("UNYT_MOCK_RUNTIME").as_deref(), Ok("1"))
}
