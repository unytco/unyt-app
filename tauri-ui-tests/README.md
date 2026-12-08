# Tauri UI tests (`tauri-driver` + WebdriverIO)

Drives the **real** built desktop app (real WebKitGTK webview, real Tauri IPC and zome-call queue) to test the UI. Two modes, two purpose-built binaries; **not** end-to-end — backend/DNA correctness is sweettest's tier. What each tier proves and how the suite fits the taxonomy: [`../TESTING.md`](../TESTING.md). The specs and `mock-conductor.ts` carry their own header comments — read those for per-spec intent and the mock's seam/shapes/persistence.

## Run

```bash
nix develop -c make tauri-test         # the per-PR mock suite (exactly what CI runs): mocked-* + quick-start
```

Or one tier at a time:

```bash
nix develop -c make tauri-test-mock        # MOCK binary → specs/mocked-*.test.ts
nix develop -c make tauri-test-quickstart  # every QUICKSTART_SCENARIOS scenario, off ONE mock binary → the quick-start
nix develop -c make tauri-test-smoke       # REAL binary + real DNA (make build) → the real-conductor smoke specs (on-demand, not per-PR CI)
```

- Specs run **headed** on `$DISPLAY` (watch the app drive itself); prefix with `xvfb-run -a` for headless.
- Skip the rebuild / run one spec (from this directory, inside nix, with the right binary already built): `npx wdio run wdio.conf.ts --spec specs/<x>.test.ts`.
- One-time prereqs: `cargo install tauri-driver --locked`; `npm ci` here (standalone npm package — not the app's yarn workspace). `WebKitWebDriver` comes from the nix shell. Linux + Windows only (`tauri-driver` has no macOS support).

## The two binaries

- **Mock** (`make tauri-build-mock`, `VITE_MOCK_CONDUCTOR=1`) fakes only the final conductor round-trip — the UI is drivable in seconds. **Real** (`make tauri-build-real`) boots the full embedded conductor.
- Both produce `target/debug/<mainBinaryName from src-tauri/tauri.conf.json>`; switching mock ↔ real always means a rebuild. Specs fail fast on the wrong binary (`assertMockBuild` / `assertRealBuild` check `window.__UNYT_MOCK__`).
- ⚠️ After a frontend-only change, `cargo clean -p unyt-app` is required before rebuilding (the make targets do it): an incremental relink does **not** re-run the `tauri-build` asset embed and silently ships a stale UI; the symptom is `assertMockBuild()` failing.
- Both builds use `tauri.test.conf.json`, which makes the single startup window `main` (no splash) so WebKitWebDriver attaches to the real app instead of losing its session when the splash closes.

## Mocked conductor mode

The seam is `connection-service.ts::callZome`, gated on `VITE_MOCK_CONDUCTOR` and dead-code-eliminated from production; only the final conductor call is routed to `mock-conductor.ts` (stateful, real extern shapes, gated migration-router `fetch` mock, opt-in reload persistence). The mock proves "the UI makes the right calls and renders the responses" — never backend correctness.

## Run a mocked UX by hand (no driver)

To *experience* a mocked flow yourself — e.g. the migration close ceremony — instead of watching a spec drive it:

```bash
nix develop -c make tauri-run-mock                     # SCENARIO=migration-close (default): builds + launches
nix develop -c make tauri-run-mock SCENARIO=migration-none   # any named scenario
nix develop -c make tauri-launch-mock                  # re-launch the last build WITHOUT rebuilding
nix develop -c make tauri-reset-mock                   # wipe the scenario's sandbox → re-onboard next launch
```

`tauri-run-mock` builds the `VITE_MOCK_CONDUCTOR` binary with the scenario baked in (`VITE_MOCK_SCENARIO`) and launches it against a **stable per-scenario sandbox** (`target/mock-run/<scenario>/`, isolated via `XDG_*`, lair unlocked by `UNYT_BYPASS_PASSWORD`, conductor kept via `UNYT_PERSISTENT_DEV`). You **onboard once**; later launches land straight on the dashboard — for `migration-close`, the update banner is waiting, so you click banner → wizard → per-network close → done. Switching scenarios rebuilds (the scenario is baked at build time); re-running the same one is an instant `tauri-launch-mock`.

**Reuse for other sections:** add an entry to `MOCK_SCENARIOS` in `ui/white-label/src/services/client/mock-scenarios.ts` (its header documents the `__unytMockMigration` knobs), then `make tauri-run-mock SCENARIO=<name>`. That file is imported only by `mock-conductor.ts`, so it ships nowhere near production. Non-migration sections already render from the mock's stateful defaults — a scenario is only needed to pre-arm a specific branch.

## Adding a spec

- **`make tauri-test` runs the mock and quick-start tiers, and CI runs exactly that, so a new mocked spec needs no CI edit.** The real-conductor smoke runs only through `make tauri-test-smoke`. What routes a spec:
  - `mocked-*.test.ts` → the `test:mock` tier automatically (the one no-scenario mock binary).
  - a block that needs a whole pre-seeded scenario (auto-enter state, skip onboarding) → a `*-quickstart.test.ts` spec, guarded on its scenario; register the scenario name in `QUICKSTART_SCENARIOS` (root `Makefile`) — its single registry — and `tauri-test-quickstart` runs it (the scenario is chosen at **launch** via `UNYT_MOCK_SCENARIO`, so it reuses the one mock binary — no rebuild).
  - anything else → real-conductor, joining `test:smoke`'s explicit list (kept deliberately small).
- **Mocked-first:** anything that moves through the UI is a mocked spec. A real-conductor *full* journey to the app shell is gated on the slow solo-progenitor library commit (BACKLOG B30) — last resort only.
- Use `specs/helpers.ts` (shadow-piercing queries, `bootToAppShell`, `navigateTo`, `setUiMode`); selectors per [`../TESTING.md`](../TESTING.md) (`data-testid="unyt-*"` / element tags, never copy).

## Isolation / boot knobs (env on the tauri-driver process — `wdio.conf.ts`)

- `UNYT_UI_TEST_AGENT_ID` — pin a conductor dir across runs (default: fresh agent per run → first-launch onboarding).
- `UNYT_UI_TEST_BOOT_TIMEOUT_MS` — conductor-boot wait for the smoke specs; bump (e.g. `480000`) on a box with no route to the public iroh relay.
- `UNYT_BYPASS_PASSWORD` — unlock lair non-interactively; `UNYT_JOINING_SERVICE_URL`: a joining service to use in place of the one the build baked (the make targets bake none, so the app runs in open network mode); `UNYT_PERSISTENT_DEV=1` — keep the conductor + logs dir after exit (debugging).
- `UNYT_UI_TEST_SHOTS=<dir>` — the **UI review gallery**: specs declare visual beats with `snap("w1-banner")` (helpers.ts); with this set, each beat saves a numbered screenshot of the real app into `<dir>` — the standing way to review UI work without watching a live run. No-op (zero cost) when unset. Specs may stretch scripted timings under `shotsEnabled()` so transient states hold still long enough to capture.
