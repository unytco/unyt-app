# Tauri UI tests (`tauri-driver` + WebdriverIO)

These tests drive the real built desktop app in a real WebKitGTK webview, with real Tauri IPC, to test the UI. Backend and DNA behavior is sweettest's level. [`../TESTING.md`](../TESTING.md) says what each level proves. Each spec's header says what it covers, and `mock-conductor.ts` documents the mock.

The tests run on Linux only.

## Prerequisites

- The dev shell, `nix develop`. It provides `WebKitWebDriver`.
- `tauri-driver`, installed once: `cargo install tauri-driver --locked`.
- A display. Without one, put `xvfb-run -a` in front of the command.

When the npm packages of this folder or of the app are missing, the make targets install them.

## Run

From the repo root, in the dev shell:

| Command | Runs |
| --- | --- |
| `make tauri-test` | What CI runs: the mocked specs and every quick-start scenario, on one mock build |
| `make tauri-test-mock` | The mocked specs, `specs/mocked-*.test.ts` |
| `make tauri-test-quickstart` | Every quick-start scenario. `QUICKSTART_SCENARIOS=fees` runs one. |
| `make tauri-test-smoke` | The real-conductor smoke, on a real build with the real DNA. CI does not run it. |

To run one spec on a binary you already built, run this from this folder: `UNYT_MOCK_RUNTIME=1 npx wdio run wdio.conf.ts --spec specs/<x>.test.ts`. For a quick-start spec, also set `UNYT_MOCK_SCENARIO=<name>`. For a real-conductor spec, leave out `UNYT_MOCK_RUNTIME=1`.

`specs/onboarding-gallery.test.ts` is in no suite: run it as one spec on the mock build, with `UNYT_UI_TEST_SHOTS` set, to save screenshots of the onboarding screens.

## The two binaries

- **Mock** (`make tauri-build-mock`, `VITE_MOCK_CONDUCTOR=1`) fakes only the final conductor round trip, so the UI is ready in seconds. **Real** (`make tauri-build-real`) boots the full embedded conductor.
- Both write `target/debug/<mainBinaryName from src-tauri/tauri.conf.json>`, so a switch between mock and real always rebuilds. A spec fails fast on the wrong binary: `assertMockBuild` and `assertRealBuild` check `window.__UNYT_MOCK__`.
- After a change to the frontend only, run `cargo clean --manifest-path src-tauri/Cargo.toml -p unyt-app` before you rebuild. The make targets do it. An incremental relink does **not** embed the new frontend, and the symptom is a failing `assertMockBuild()`.
- Both builds use `tauri.test.conf.json`. It makes the one startup window `main`, with no splash, so WebKitWebDriver attaches to the real app and keeps its session.

## Mocked conductor mode

The seam is `connection-service.ts::callZome`, gated on `VITE_MOCK_CONDUCTOR`. A production build leaves it out. Only the final conductor call goes to `mock-conductor.ts`. It keeps state, returns the real extern shapes and mocks the migration router's `fetch`. It can also keep its state across a reload. The mock proves that the UI makes the right calls and shows the responses. It never proves backend correctness.

## Run a mocked app by hand

To use a mocked flow yourself instead of watching a spec drive it, run these from the repo root:

```bash
make tauri-run-mock                          # build the mock binary and launch it in migration-close
make tauri-launch-mock SCENARIO=network      # launch the last build in another scenario, with no build
make tauri-reset-mock SCENARIO=network       # wipe that scenario's app data
```

The app takes its scenario at launch, so one mock build serves every scenario: `empty`, `network`, `progenitor-cold-restart`, `fees`, `migration-close`, `migration-paused`, `migration-clear-watch` and `migration-open`. The app runs with no lair, conductor or outside service, and each scenario keeps its app data under `target/mock-run/<scenario>/` across launches. With `migration-close`, the update banner waits on the dashboard.

To add a scenario, add an entry to `MOCK_SCENARIOS` in `ui/white-label/src/services/client/mock-scenarios.ts`. Its header documents the `__unytMockMigration` knobs. Only `mock-conductor.ts` imports that file, so it never reaches production. Sections outside migration already render from the mock's stateful defaults, so a scenario is needed only to set up one particular branch.

## Adding a spec

- **CI runs `make tauri-test`, which runs the mock and quick-start tiers.** A new mocked spec needs no CI edit. Only `make tauri-test-smoke` runs the real-conductor smoke. The filename routes a spec:
  - `mocked-*.test.ts` runs in the mock tier, on the mock binary with no scenario.
  - A block that needs a whole pre-seeded scenario, which skips onboarding, goes in a `*-quickstart.test.ts` spec that skips under any other scenario. Add the scenario name to `QUICKSTART_SCENARIOS` in the root `Makefile`, its one registry.
  - Any other spec runs on a real conductor, once it is added to the `test:smoke` list in `package.json`. Keep that list small.
- **Mocked first:** anything that moves through the UI is a mocked spec. A full journey to the app shell on a real conductor is a last resort.
- Use `specs/helpers.ts` for queries that pierce the shadow DOM, `bootToAppShell`, `navigateTo` and `setUiMode`. Select by element tag or `data-testid="unyt-*"`, never by visible text, as [`../TESTING.md`](../TESTING.md) says.

## Settings

Set these in the environment of a run.

- `UNYT_UI_TEST_AGENT_ID` keeps one conductor folder across runs. Without it, each run starts a new agent at first-launch onboarding.
- `UNYT_UI_TEST_BOOT_TIMEOUT_MS` is how long a spec waits for the app to boot. On a machine with no route to the public iroh relay, raise it, for example to `480000`.
- `UNYT_BYPASS_PASSWORD` unlocks lair with no prompt.
- `UNYT_JOINING_SERVICE_URL` names a joining service in place of the one the build baked. The make targets bake none, so the app joins in open mode.
- `UNYT_PERSISTENT_DEV=1` keeps the conductor and log folder after the app exits, for debugging.
- `UNYT_UI_TEST_SHOTS=<dir>` saves the **UI review gallery**. Specs mark visual beats with `snap("w1-banner")` from `helpers.ts`, and each beat saves a numbered screenshot of the real app into `<dir>`. Unset, `snap` does nothing. Under `shotsEnabled()`, a spec can slow its scripted timings so a short state stays on screen for the shot.
