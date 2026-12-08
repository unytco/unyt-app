# Testing

Four tiers across two domains — **DNA** (`dnas/alliance` + `crates/rave_engine`) and **UI** (the desktop app: `ui/white-label` + `src-tauri`). Every tier runs as a `make` target from the repo root, **inside `nix develop`**; CI invokes the same targets. The test files carry their own header comments — this file stays at the map level.

## Tiers — what each proves, how to run

| Tier        | Command                 | Proves                                                                                                              |
| ----------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `dna-unit`  | `make unit-test`        | Integrity validators, the coordinator's pure helpers + `rave_engine`, host-mocked. Deterministic, no conductor.        |
| `sweettest` | `make test`             | Full DNA flows on real ephemeral conductors, full + zero arc (agent stores its DHT shard vs network-fetches everything) — the backend truth. Slow + serial. |
| `ui-unit`   | `make ui-test`          | Vitest over the frontend (happy-dom): services, reducers, formatters, component render. No real webview/conductor.    |
| `ui-unit`   | `make ui-lint`          | The `tsc` + prettier gate.                                                                                            |
| `ui-unit`   | `make rust-unit`        | `src-tauri` pure logic (joining helpers, key derivation, lair file ops, window permissions). Conductor-bound commands are out of scope. |
| `tauri`     | `make tauri-test-mock`  | The real built app driven via `tauri-driver`, conductor **mocked** — all in-shell UI flows. Not backend correctness.  |
| `tauri`     | `make tauri-test-smoke` | Same harness, **real** conductor: the stack boots, onboards, creates a network, and sends an outside link to the browser. Not in-shell journeys. |

- Pick the right tier: pure logic + branchy state → a unit tier (milliseconds); real boot/IPC/webview/DHT behavior → an integration tier (`sweettest` for DNA, `tauri` for UI). Don't integration-test what a unit test proves.
- **Mocked-first** for `tauri`: anything that moves through the UI is a `mocked-*` spec; the real-conductor smoke stays a thin set of what only the real runtime shows.
- Sweettest extras: `make test-full` or `make test-zero` runs one arc mode, and the full leg also runs the tests that take no arc mode. `make test-shard ARC=full SHARD=1` runs one of the four shards CI splits a leg into. `make test-debug TEST=<substring>` adds backtraces and debug logs (cargo-nextest).
- Single Vitest file: `cd ui/white-label && npx vitest run <path>`; watch mode: `yarn test:watch`.

## Dev: iterate the working-tree UI against a live app

**`make launch-tauri`** runs `tauri dev`, so the app's own webview loads the UI from the Vite dev server (`beforeDevCommand` + `devUrl` :1420) and UI edits hot-reload against the app's **own in-process conductor**, in an isolated `.dev-sandbox` that never touches the installed app's data. For a stable agent to iterate against across restarts, **`make launch-tauri-persist`** adds `UNYT_PERSISTENT_DEV=1` (keep the conductor + agent) and `UNYT_BYPASS_PASSWORD=1` (no unlock prompt), so you onboard once and every relaunch lands straight on the dashboard. `make sandbox-clean` resets to a fresh identity; `make launch-tauri-multi` runs two isolated agents side by side. These launches build with an empty `UNYT_JOINING_SERVICE_URL` and `VITE_MIGRATION_SERVICE_URL`, so the app joins networks in open mode and never checks for a new version; any other build takes TestNet's. There is no Lit HMR, so a UI edit triggers a full page reload (in-app nav state resets). Direct mode runs the conductor in-process over Tauri IPC with **no admin/app websocket**, so an *external* browser tab cannot attach to a running app.

## Adding tests

- `dna-unit`: `dnas/alliance/zomes/integrity/transactor/tests/` (host-mocked validator units). Coordinator logic that makes no host call goes in a `#[cfg(test)]` module beside it under `dnas/alliance/zomes/coordinator/transactor/src/`; split the pure part out of an extern so it can be reached without a conductor.
- `sweettest`: `sweettest/tests/` — intent-prefixed names, `rstest` full/zero-arc parameterization.
- `ui-unit`: `ui/white-label/src/**/__tests__/<x>.test.ts` — vitest, happy-dom, `globals: false` (import `describe/it/expect/vi`), `vi.mock` services. Tests call **exported** production functions; never re-implement logic in the test (mirror drift bites — see `session-manager-init.test.ts` for the pattern).
- `tauri`: `tauri-ui-tests/specs/<x>.test.ts`. The filename routes the spec: `mocked-*.test.ts` runs in `test:mock` automatically (pattern-based); anything else is real-conductor and joins `test:smoke`'s explicit list. Harness details: [`tauri-ui-tests/README.md`](tauri-ui-tests/README.md).
- Selectors (`ui-unit` component tests + `tauri` specs): custom-element tags + `data-testid="unyt-*"` — never CSS classes or user-visible copy. The stable shell hooks are defined in `app-element.ts` (and `data-unyt-render-view` mirrors the internal view string); `app-shell-render-views.test.ts` enumerates them.
- One unit-test runner: Vitest. No second runner (Jest, Mocha, …) without an ADR.

## CI

| Check (PR status)         | Runs                                       | When                                                            |
| ------------------------- | ------------------------------------------ | ---------------------------------------------------------------- |
| Rust                      | fmt, clippy, `make ci-test` (incl. all `cargo` unit tiers), `make ci-dna-hashes` in the nix shell | every push + PR touching the Rust build |
| UI: unit tests            | `make ui-lint` + `make ui-test`            | every push + PR touching `ui/white-label`                         |
| HC sweettest              | `make test-shard`, each arc on four shards | once a PR is approved, weekly on main, or `workflow_dispatch`     |
| UI: integration tests     | `make tauri-test` (mock + quick-start)     | once a PR is approved, weekly on main, or `workflow_dispatch`     |

Main requires every check above before a merge. A Rust or UI: unit tests job whose inputs a PR does not touch reports success without running. Each new head commit needs a new approval to run HC sweettest and UI: integration tests. A push that changes the PR's diff dismisses the old approval. An update from main that leaves the diff as it was keeps it, so a reviewer approves again, or runs both workflows on the branch with `workflow_dispatch`.
