import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const tauriConf = JSON.parse(
  readFileSync(path.resolve(__dirname, "..", "src-tauri", "tauri.conf.json"), "utf8")
);
// The REAL app binary, produced by `yarn tauri build --debug --no-bundle`
// (run inside `nix develop`), which names it after mainBinaryName. The cargo workspace target dir
// is at the unyt repo root (not src-tauri/), so the binary lands in ../target/debug/. See README.md.
const application = path.resolve(__dirname, "..", "target", "debug", tauriConf.mainBinaryName);
const tauriDriverBin = path.resolve(os.homedir(), ".cargo", "bin", "tauri-driver");

const PINNED_AGENT_ID = process.env.UNYT_UI_TEST_AGENT_ID;
// Any AGENT_ID turns off the app's single-instance lock, which would otherwise hand
// the launch to an installed Unyt that is already running.
const AGENT_ID = PINNED_AGENT_ID || "ui";

// A throwaway sandbox per run, or per UNYT_UI_TEST_AGENT_ID so a pinned agent keeps its
// network across runs. Every app dir the run persists (Tauri app_local_data_dir /
// app_log_dir, the app_dirs2 conductor, the agent-key file, webview storage) moves into
// it via XDG_*_HOME, so a UI test never reads or writes the installed app's folders
// (~/.local/share/co.unyt.unyt-app.dev, ~/.cache/..., ...).
const sandboxHome = path.join(os.tmpdir(), `unyt-${PINNED_AGENT_ID || Date.now().toString(36)}`);

// The path mirrors the app's holochain_dir(), where lair binds its Unix socket, and
// Linux caps a socket path at 107 bytes. The mock runtime starts no lair.
const LAIR_SOCKET_MAX_BYTES = 107;
if (!process.env.UNYT_MOCK_RUNTIME) {
  const { identifier, version } = tauriConf;
  const lineage = version.split(".").slice(0, 2).join(".");
  const appDir = `${identifier}-${AGENT_ID}`;
  const lairSocket = path.join(sandboxHome, "data", appDir, lineage, "holochain", "socket");
  const bytes = Buffer.byteLength(lairSocket);
  if (bytes > LAIR_SOCKET_MAX_BYTES) {
    throw new Error(
      `Lair's socket path is ${bytes} bytes, over the ${LAIR_SOCKET_MAX_BYTES} a Unix socket allows:\n` +
        `  ${lairSocket}\n` +
        `Point TMPDIR at a shorter directory, or shorten UNYT_UI_TEST_AGENT_ID.`
    );
  }
}

let tauriDriver: ChildProcess | undefined;

export const config: WebdriverIO.Config = {
  runner: "local",
  hostname: "127.0.0.1",
  port: 4444,

  specs: ["./specs/**/*.test.ts"],
  maxInstances: 1, // one real desktop app at a time

  capabilities: [
    {
      // tauri-driver reads this to launch the built app and attach the platform
      // webview driver (WebKitWebDriver on Linux).
      // @ts-expect-error — custom Tauri capability, not in the WebdriverIO types
      "tauri:options": { application },
    },
  ],

  reporters: ["spec"],
  framework: "mocha",
  // Conductor boot + first DHT write are slow (and slower still on a box with no
  // route to the public iroh relay); keep timeouts very generous.
  mochaOpts: { ui: "bdd", timeout: 600_000 },
  waitforTimeout: 180_000,
  connectionRetryTimeout: 120_000,
  connectionRetryCount: 3,
  logLevel: "warn",

  onPrepare() {
    if (!existsSync(application)) {
      throw new Error(
        `Built app not found at ${application}\n` +
          `Build it first (inside the nix shell):\n` +
          `  nix develop -c bash -c 'UNYT_JOINING_SERVICE_URL="" VITE_MIGRATION_SERVICE_URL="" VITE_DEV_FEATURES_ENABLED=true yarn tauri build --debug --no-bundle'`
      );
    }
    if (!existsSync(tauriDriverBin)) {
      throw new Error(`tauri-driver not found at ${tauriDriverBin}\n  cargo install tauri-driver --locked`);
    }
  },

  // Start tauri-driver before the session; the app it launches inherits this env,
  // so isolation knobs go here. Must run with WebKitWebDriver on PATH (nix shell).
  beforeSession() {
    for (const sub of ["data", "cache", "config", "state"]) {
      mkdirSync(path.join(sandboxHome, sub), { recursive: true });
    }
    // On Linux the app opens an outside page with xdg-open, or wslview under WSL. These
    // record the URL for `openedUrls()` instead of starting the developer's browser.
    const bin = path.join(sandboxHome, "bin");
    mkdirSync(bin, { recursive: true });
    process.env.UNYT_UI_TEST_OPENED_URLS = path.join(sandboxHome, "opened-urls");
    writeFileSync(process.env.UNYT_UI_TEST_OPENED_URLS, "");
    for (const opener of ["xdg-open", "wslview"]) {
      writeFileSync(
        path.join(bin, opener),
        `#!/bin/sh\nprintf '%s\\n' "$1" >> '${process.env.UNYT_UI_TEST_OPENED_URLS}'\n`,
        { mode: 0o755 },
      );
    }
    tauriDriver = spawn(tauriDriverBin, [], {
      stdio: [null, process.stdout, process.stderr],
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        AGENT_ID,
        // Isolate every app dir under the per-run sandbox (see sandboxHome above),
        // so the test never touches the installed app's data/logs/identity.
        XDG_DATA_HOME: path.join(sandboxHome, "data"),
        XDG_CACHE_HOME: path.join(sandboxHome, "cache"),
        XDG_CONFIG_HOME: path.join(sandboxHome, "config"),
        XDG_STATE_HOME: path.join(sandboxHome, "state"),
        // Unlock lair with an empty passphrase (skip the first-run password prompt),
        // so a fresh agent boots non-interactively to the network-setup flow.
        UNYT_BYPASS_PASSWORD: process.env.UNYT_BYPASS_PASSWORD || "ui-test",
        // The build bakes no joining service, so open network mode; a URL here replaces it.
        UNYT_JOINING_SERVICE_URL: process.env.UNYT_JOINING_SERVICE_URL || "",
        WASM_LOG: process.env.WASM_LOG || "warn",
        RUST_LOG: process.env.RUST_LOG || "warn,webview=info",
        // Keep the conductor/log dir after exit when debugging (UNYT_PERSISTENT_DEV=1).
        ...(process.env.UNYT_PERSISTENT_DEV ? { UNYT_PERSISTENT_DEV: process.env.UNYT_PERSISTENT_DEV } : {}),
      },
    });
  },

  afterSession() {
    tauriDriver?.kill();
  },
};
