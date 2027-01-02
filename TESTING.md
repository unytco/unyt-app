# Testing

[CONTRIBUTING.md](./CONTRIBUTING.md#tests) gives the command and the CI trigger for each level. This file says what each level proves and where its tests go.

| Level | Proves | Tests live in |
| --- | --- | --- |
| DNA unit | Integrity validators, the coordinator's pure helpers and `rave_engine`, host-mocked. Deterministic, no conductor. | `dnas/alliance/zomes/integrity/transactor/tests/`, `#[cfg(test)]` modules under `dnas/alliance/zomes/coordinator/transactor/src/`, `crates/rave_engine/` |
| App unit | The pure logic of `src-tauri` (joining helpers, key derivation, lair file ops, window permissions) and of `unyt_cli`. Conductor-bound commands are out of scope. | `#[cfg(test)]` modules under `src-tauri/src/` and `crates/unyt_cli/src/`, `src-tauri/tests/` |
| UI unit | Vitest over the UI in happy-dom: services, reducers, formatters, component render. Also the `tsc` and prettier checks. No real webview or conductor. | `ui/white-label/src/**/__tests__/<x>.test.ts` |
| Sweettest | Whole DNA flows on real ephemeral conductors, in full arc and zero arc. The final word on backend behavior. | `sweettest/tests/` |
| Tauri UI | The real built app driven through `tauri-driver` with the conductor mocked: every flow inside the app. Not backend correctness. | `tauri-ui-tests/specs/mocked-*.test.ts`, `tauri-ui-tests/specs/*-quickstart.test.ts` |
| Real-app smoke | Its own specs, driven the same way on a real conductor: the app boots, onboards, creates a network and sends an outside link to the browser. Not journeys inside the app. | The specs `test:smoke` lists in `tauri-ui-tests/package.json` |
| iOS Simulator boot | The app built for the iOS Simulator boots there, zero arc, to its first screen with the conductor running. Nothing after that screen. | `scripts/ios-sim-boot.sh` |

## Narrower runs

- One crate: `cargo test -p <crate>`. The zome crates need `--features transactor_integrity/test-utils`. The app is a workspace of its own: `cargo test --manifest-path src-tauri/Cargo.toml`.
- Sweettest: `make test-full` or `make test-zero` runs one arc mode, and the full one also runs the tests that take no arc mode. `make test-shard ARC=full SHARD=1` runs one of the four shards CI splits an arc into. `make test-debug TEST=<substring>` adds backtraces and debug logs.
- One Vitest file: `cd ui/white-label && npx vitest run <path>`. Watch mode: `cd ui/white-label && yarn test:watch`.
- Tauri UI: one tier, one scenario or one spec, as [`tauri-ui-tests/README.md`](tauri-ui-tests/README.md) says.

## Conventions

- Test at the lowest level that proves the change. Pure logic and branchy state go in a unit level, which runs in milliseconds. Real boot, IPC, webview or DHT behavior goes in sweettest for the DNA, or the Tauri UI level for the app.
- A change in behavior comes with tests. A pull request without them will usually not be merged.
- A bug fix ideally starts with a test that fails before the fix. A pull request with only a failing reproduction is welcome too.
- DNA unit: coordinator logic that makes no host call goes in a `#[cfg(test)]` module beside it. Split the pure part out of an extern so a test can reach it without a conductor.
- Sweettest: names start with the intent, and `rstest` runs a test in full and zero arc.
- UI unit: Vitest with happy-dom and `globals: false`, so import `describe`, `it`, `expect` and `vi`. Mock services with `vi.mock`. Tests call **exported** production functions and never copy their logic, as `services/client/__tests__/session-manager-init.test.ts` shows.
- Tauri UI: anything that moves through the UI is a mocked spec, and the real-conductor smoke holds only what the real runtime alone shows. The filename routes a spec: `mocked-*.test.ts` runs in the mock tier, and `*-quickstart.test.ts` in the quick-start tier. Any other spec runs only once it is added to `test:smoke`'s list.
- Selectors, in UI unit component tests and Tauri specs: custom-element tags and `data-testid="unyt-*"`, never CSS classes or visible text. `app-element.ts` defines the stable shell hooks, `data-unyt-render-view` mirrors the internal view string, and `app-shell-render-views.test.ts` lists them.
- One runner per kind: Vitest for UI unit tests, and sweettest for DNA integration tests. This repo does not use Tryorama, which Holochain no longer maintains.
