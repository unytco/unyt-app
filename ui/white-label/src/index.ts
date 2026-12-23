import "./bundle-ran";
import "./utils/console-to-log";
import { lineageKey, STARTED_KEY, CLOSED_KEY } from "./services/migration-lock-keys";

// TEST-ONLY marker so UI-test specs can confirm the mock build at launch (set here in the
// eager entry, since connection-service, which also sets it, is a lazy chunk that
// loads only on the first zome call, after a spec's assertMockBuild() would run).
// Gated on VITE_MOCK_CONDUCTOR: in a production build the gate folds to false and this
// whole block is removed, so no mock code runs (see initMockConductor for the DCE detail).
if (import.meta.env.VITE_MOCK_CONDUCTOR === "1") {
  (globalThis as any).__UNYT_MOCK__ = true;
  // Content-Security-Policy refusals from the entry module on, for the UI specs to fail on.
  // WebKitGTK reports a refused WebAssembly compile only as the error it throws.
  const cspRefusals: string[] = ((window as any).__unytCspRefusals = []);
  document.addEventListener("securitypolicyviolation", e =>
    cspRefusals.push(`${e.effectiveDirective} refused ${e.blockedURI}`)
  );
  const recordCspError = (error: any) => {
    const message = String(error?.message ?? error);
    if (message.includes("Content Security Policy")) cspRefusals.push(message);
  };
  window.addEventListener("error", e => recordCspError(e.error ?? e.message));
  window.addEventListener("unhandledrejection", e => recordCspError(e.reason));
  // NB: the mock backend itself is initialized in boot() below (initMockConductor), not
  // here. That keeps mock-conductor.ts side-effect-free so it dead-code-eliminates from a
  // production build.
  // Full-mock auto-enter: for any scenario with a network (i.e. not "empty"/unset),
  // pretend the window is bound to the mock network so restoreFromRefresh boots
  // straight into it instead of the picker. The app id MUST match the Rust
  // list_installed_apps entry and the mock client's appInfo ("unyt-app-mock").
  const scenario = (globalThis as any).__unytMockScenario ?? import.meta.env.VITE_MOCK_SCENARIO;
  // Expose the resolved scenario so UI-test specs can branch/skip on it (e.g. the
  // migration quick-start runs only when a migration-* scenario was booted).
  (window as any).__unytMockScenarioActive = scenario ?? "";
  // Direct-mode parity: prefer the last app the window was bound to (session-manager
  // persists it on every rebind), so a reload re-enters that network, which is what lets a
  // mid-migration relaunch auto-resume. Fall back to the scenario's default network, or, if
  // a migration is already in progress (localStorage lock), to the mock network so the app
  // still boots into a cell and the resume can fire. Else the picker (fresh onboarding).
  let activeApp: string | null = null;
  let migrating = false;
  try {
    activeApp = localStorage.getItem("__unytMockActiveApp");
    migrating =
      localStorage.getItem(lineageKey(STARTED_KEY)) === "1" ||
      (JSON.parse(localStorage.getItem(lineageKey(CLOSED_KEY)) || "[]") as unknown[]).length > 0;
  } catch {
    /* storage unavailable */
  }
  // Auto-enter convention (mirrors mock-scenarios.ts + the Rust registry): a non-empty
  // scenario auto-enters, EXCEPT a "-open" scenario, which starts at the picker so the
  // join/restore flow runs from scratch.
  const scenarioHasNetwork = !!scenario && scenario !== "empty" && !scenario.endsWith("-open");
  const appId = activeApp || (scenarioHasNetwork || migrating ? "unyt-app-mock" : null);
  if (appId) {
    (window as any).__HC_TAURI_HOLOCHAIN__ = {
      ...((window as any).__HC_TAURI_HOLOCHAIN__ || {}),
      INSTALLED_APP_ID: appId,
    };
  }
}

import "./theme";

// Import Shoelace components
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/card/card.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/switch/switch.js";

import { showFocusRingOnTab } from "./utils/tab-focus-ring";
showFocusRingOnTab();

import { closePopupsOnBack } from "./utils/back-press";
import { isAndroid } from "./utils/platform";
if (isAndroid()) closePopupsOnBack();

// Initialize locale-aware number formatting
import { initNumeralLocale } from "./utils/formatters";
initNumeralLocale();

import { launchValuesHold } from "./services/launch-values";

// An async function, not top-level await, which the build target doesn't support.
async function boot() {
  // Full mock: install the router-fetch mock + seed the scenario BEFORE app-element's
  // first zome call. Explicit init (not a module-load side effect) so mock-conductor.ts is
  // side-effect-free and clearer. Gated → in production the call + import are removed and
  // this never runs (see initMockConductor re: the emitted-but-unreferenced chunk).
  if (import.meta.env.VITE_MOCK_CONDUCTOR === "1") {
    (await import("./services/client/mock-conductor")).initMockConductor();
  }
  await import("./app-element");
  // Last and never awaited: deleting the databases left by earlier builds must not stand between
  // the user and the app. Its own chunk, so the sweep stays out of this eager entry.
  void import("./services/db/abandoned-database-sweep")
    .then(({ scheduleAbandonedDatabaseSweep }) => scheduleAbandonedDatabaseSweep())
    .catch((e: unknown) => console.error("The abandoned-database sweep could not be started:", e));
}
if (launchValuesHold()) boot();
// import './components/action-buttons';
// import './components/admin-view';
// import './components/connection-status';
// import './components/items-table';
// import './components/library-view';
// import './components/navigation-bar';
// import './components/transactions-view';
// import './components/agent-sidebar';

// Log initialization
console.log("Initializing Lit-based Unyt UI...");

// No need for polyfills as we're using modern APIs only!
