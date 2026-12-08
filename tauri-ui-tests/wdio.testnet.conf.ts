import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Local-testnet rehearsal driver: launches a PRODUCTION-SHAPED build against the
// local stack and walks the rehearsal flows as a user would. Unlike wdio.conf.ts
// (the mock suite), the sandbox is PERSISTENT: it carries across spec runs,
// because a rehearsal is a sequence of launches over one install (join, then
// transact, then take the migration banner...). Wiping it is the reset.
//
// Knobs (env):
//   UNYT_TESTNET_DIR     the local testnet's run-state directory, required by the
//     specs that read its dev emails or agent keys
//   UNYT_TESTNET_JOINING_SH   the local testnet's joining.sh, required by join-network
//   UNYT_TESTNET_APP     path to the built binary (default: ../target/release/unyt-app-testnet)
//   UNYT_TESTNET_AGENT   sandbox label, e.g. user1 / user2 (REQUIRED — stable per persona)
//   UNYT_TESTNET_SPECS   spec glob (default: ./specs-testnet/*.testnet.ts)
//   UNYT_BOOTSTRAP_URL / UNYT_RELAY_URL   the local rendezvous (default :8888/:8889)
//   UNYT_TESTNET_WEBDRIVER_PORT / UNYT_TESTNET_NATIVE_PORT   tauri-driver's own
//     intermediary port and the underlying WebKitWebDriver port it spawns
//     (default 4444/4445). tauri-driver hardcodes no per-instance offset, so two
//     rehearsal runs on one host collide on these; override to run side by side.

// `make build-linux-testnet` names the binary from `mainBinaryName` in
// `src-tauri/tauri.testnet.conf.json`.
const application = process.env.UNYT_TESTNET_APP
  ? path.resolve(process.env.UNYT_TESTNET_APP)
  : path.resolve(__dirname, "..", "target", "release", "unyt-app-testnet");
const tauriDriverBin = path.resolve(
  os.homedir(),
  ".cargo",
  "bin",
  "tauri-driver",
);

const agentLabel = process.env.UNYT_TESTNET_AGENT || "";
// The persona sandbox lives at a SHORT /tmp path, NOT under the local testnet's
// deep run-state directory: lair's in-proc keystore opens a unix-domain socket
// under the data dir, and unix sockets cap the path at ~108 chars, which a deep
// path (173+) overflows, and the conductor fails to start. The mock suite uses
// os.tmpdir() for the same reason. Resetting the local testnet removes /tmp/ut-*
// too. Keep the label short.
const sandboxHome = process.env.UNYT_TESTNET_SANDBOX || `/tmp/ut-${agentLabel}`;

const webdriverPort = Number(process.env.UNYT_TESTNET_WEBDRIVER_PORT) || 4444;
const nativePort = Number(process.env.UNYT_TESTNET_NATIVE_PORT) || 4445;

let tauriDriver: ChildProcess | undefined;

export const config: WebdriverIO.Config = {
  runner: "local",
  hostname: "127.0.0.1",
  port: webdriverPort,

  specs: [process.env.UNYT_TESTNET_SPECS || "./specs-testnet/*.testnet.ts"],
  maxInstances: 1,

  capabilities: [
    {
      // @ts-expect-error — custom Tauri capability, not in the WebdriverIO types
      "tauri:options": { application },
    },
  ],

  reporters: ["spec"],
  framework: "mocha",
  // Real conductor + real DHT: keep timeouts generous. A software-rendered
  // WebKitWebDriver screenshot can itself take up to ~60s to time out (no GPU
  // path), and the onboarding gallery spec walks a full real join + migration
  // check + email_code round trip + install on top of that — 900s was not
  // enough headroom in practice (a per-test `this.timeout()` override inside
  // the spec did not take effect against this framework, so this is global).
  mochaOpts: { ui: "bdd", timeout: 3_600_000 },
  waitforTimeout: 180_000,
  connectionRetryTimeout: 120_000,
  connectionRetryCount: 3,
  logLevel: "warn",

  onPrepare() {
    if (!agentLabel) {
      throw new Error(
        "UNYT_TESTNET_AGENT is required (stable sandbox label, e.g. user1)",
      );
    }
    if (!existsSync(application)) {
      throw new Error(
        `Built app not found at ${application}\n` +
          `Build it first: nix develop -c make build-linux-testnet`,
      );
    }
    if (!existsSync(tauriDriverBin)) {
      throw new Error(
        `tauri-driver not found at ${tauriDriverBin}\n  cargo install tauri-driver --locked`,
      );
    }
  },

  beforeSession() {
    for (const sub of ["data", "cache", "config", "state"]) {
      mkdirSync(path.join(sandboxHome, sub), { recursive: true });
    }
    // App stdout/stderr (the boot Status-update lines) → a file under the
    // sandbox, so a stalled boot is diagnosable (tauri-driver would otherwise
    // swallow the grandchild app's stdout).
    const appLog = openSync(path.join(sandboxHome, "app-stdout.log"), "a");
    tauriDriver = spawn(
      tauriDriverBin,
      ["--port", String(webdriverPort), "--native-port", String(nativePort)],
      {
        stdio: [null, appLog, appLog],
        env: {
          ...process.env,
          // Stable per persona: the same label always resolves the same install,
          // so relaunches (patch install-over, migration build B) reattach.
          AGENT_ID: agentLabel,
          XDG_DATA_HOME: path.join(sandboxHome, "data"),
          XDG_CACHE_HOME: path.join(sandboxHome, "cache"),
          XDG_CONFIG_HOME: path.join(sandboxHome, "config"),
          XDG_STATE_HOME: path.join(sandboxHome, "state"),
          // NO UNYT_BYPASS_PASSWORD: that makes the boot spawn create the keystore
          // with an EMPTY passphrase, and the rehearsal helper then SETS a real one
          // via the prompt (→ mismatch → LairInvalidPassword). The helper types the
          // password the first-launch prompt asks for, so bypass must stay off.
          // Open network mode; the joining service is per-network runtime data.
          UNYT_JOINING_SERVICE_URL: "",
          // Peer discovery → the local rendezvous (task 01's overrides), at the
          // docker GATEWAY IP, the SAME URL the fleet containers use. iroh keys a
          // relay "home" by URL, so the host app and the containers must name the
          // relay identically (10.87.0.1, not 127.0.0.1) or they land on different
          // relay homes and never gossip; the GD then never reaches the app.
          UNYT_BOOTSTRAP_URL:
            process.env.UNYT_BOOTSTRAP_URL || "http://10.87.0.1:8888",
          UNYT_RELAY_URL: process.env.UNYT_RELAY_URL || "http://10.87.0.1:8889",
          WASM_LOG: process.env.WASM_LOG || "warn",
          RUST_LOG: process.env.RUST_LOG || "info",
          // Force WebKitGTK software rendering: on a headless box with no GPU the
          // DMABUF/GBM/EGL path fails and the webview window dies mid-boot
          // ("no such window"). These are the standard headless-WebKit knobs.
          WEBKIT_DISABLE_DMABUF_RENDERER: "1",
          WEBKIT_DISABLE_COMPOSITING_MODE: "1",
          LIBGL_ALWAYS_SOFTWARE: "1",
          GDK_BACKEND: "x11",
        },
      },
    );
  },

  afterSession() {
    tauriDriver?.kill();
  },
};
