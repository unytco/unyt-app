# Tauri Wrapper

The Tauri shell (`src-tauri/`) wraps the white-label UI, a Holochain conductor, and the Lair keystore into a native desktop application (with mobile support). It handles the boot lifecycle, provides native menus, manages logging across all subsystems, and exposes Rust commands that the frontend calls via Tauri's IPC.

---

## Plugins

| Plugin | Platform | Purpose |
|--------|----------|---------|
| `tauri_plugin_holochain` | All | Runs the Holochain conductor in-process and serves the UI's App API and zome-call signing over Tauri IPC (from [runtime-tauri](https://github.com/holochain/runtime-tauri)) |
| `tauri_plugin_notification` | All | Native local notifications |
| `tauri_plugin_dialog` | All | Native file/message dialogs |
| `tauri_plugin_http` | All | HTTP requests from the frontend |
| `tauri_plugin_shell` | All | Open URLs and files in the system default handler |
| `tauri_plugin_log` | All | Writes both windows' console lines into the app log, under targets starting with `webview` |
| `tauri_plugin_single_instance` | Desktop | Prevents duplicate app instances (skipped when `AGENT_ID` env is set, allowing multi-instance dev) |
| `tauri_plugin_updater` | Desktop | Installs a signed update when the user asks for it (`install_update`) |
| `tauri_plugin_barcode_scanner` | Mobile | Camera-based barcode/QR scanning |

---

## Commands

Commands are Rust functions exposed to the frontend via `tauri::generate_handler!`. The frontend calls them through `@tauri-apps/api/core`'s `invoke()`. A command is also listed in `src-tauri/build.rs` and granted to each window that calls it in `src-tauri/capabilities/`; Tauri refuses it anywhere else.

### Runtime lifecycle

| Command | Purpose |
|---------|---------|
| `get_runtime_status` | Returns the current boot/runtime status enum |
| `retry_network_setup` | Re-resolves the first screen after a network setup stalled |
| `quit_app` | Closes the app, from any window |
| `restart_app` | Restarts the app with no link, from the main window. Desktop only. |
| `open_network` | Binds the main window to an installed, enabled network, once the old-copy check passes and no account restore is in progress |
| `open_dashboard` | Returns the main window to the network dashboard |
| `ui_ready` | The webview rendered its first screen: shows the main window (built hidden) and closes the splash, once |
| `open_logs_folder` | Reveals the app log directory in the system file manager |
| `move_task_to_back` | Sends the app to the background, as Android does with a back press. The UI calls it for a press nothing on screen uses when no page is left to go back to. Android only. |

### Links

| Command | Purpose |
|---------|---------|
| `take_open_links` | Returns the links that reached the app since the last call, in arrival order and without repeats. Main window only. |

### Lair and progenitor

| Command | Purpose |
|---------|---------|
| `unlock_lair` | Unlocks the Lair keystore with an optional password. On first run, no password is needed. |
| `is_authorized_progenitor` | Checks if the current agent matches the DNA's `progenitor_pubkey` |

### Network / joining

| Command | Purpose |
|---------|---------|
| `generate_agent_key` | Creates a new agent keypair |
| `install_network_app` | Installs a network's hApp bundle |
| `list_installed_apps` | Lists all installed Holochain apps |
| `uninstall_network_app` | Disables then removes an installed app |
| `get_onboarding_identity` | Returns the agent key and whether it existed before this install, for onboarding |
| `get_joining_service_url` | Returns the joining service URL the app runs with, or `null` in open mode |
| `sign_reconnect_timestamp` | Signs a joining service join, resume or reconnect request: a current timestamp, and for a join the email it sends |
| `reset_joining_state` | Resets any in-progress joining flow |
| `complete_hc_auth_and_restart` | Completes Holochain authentication and restarts |

`sign_reconnect_timestamp` takes an RFC 3339 `timestamp` and a `purpose` object. It refuses a timestamp more than 300 seconds before or after now. The purpose's `kind` sets the payload that the session's agent key signs. A `join` purpose also carries `email`.

| `kind` | Signed payload |
|--------|----------------|
| `join` | `join:<timestamp>:<email>`. The email is the exact `claims.email` the join sends. If the join sends no email, `email` is empty. |
| `resume` | `resume:<timestamp>` |
| `reconnect` | `<timestamp>` |

The command returns the signature in padded standard base64 and the `agent_key` that made it. The frontend compares that key with the key it expects before it sends the request.

If the app restarts during a join that needs verification in the join dialog, the home dashboard reopens the dialog and resumes the join from its `localStorage` record.

### Agent key backup

| Command | Purpose |
|---------|---------|
| `export_agent_key` | Saves the account key as a `.unytkey` file under the passphrase where the user picks, marks the key exportable in lair, then writes the backup flag |
| `backup_status` | Whether the backup flag names the current account key, and whether the keystore has a passphrase |
| `choose_keystore_backup`, `read_keystore_backup`, `check_backup_passphrase`, `discard_pending_restore`, `restore_account` | Restore an account from a `.unytkey` file at a first start, in a new keystore around its key |
| `retry_account_restore`, `abandon_account_restore`, `join_fresh_after_restore` | Try again and start over on a failed account restore, and join as a new member while the restore waits for a chain |
| `check_account_again` | Check again and Try again now on the old-copy check |

### Files

| Command | Purpose |
|---------|---------|
| `save_text_file` | Saves text where the user picks, offering a file name and its file type, and returns the name it saved the file under. On Android the user picks through the system file picker. |

### Updates

| Command | Purpose |
|---------|---------|
| `install_update` | Installs the named release when the pinned key signed it and it is a newer stable release on this `major.minor`, then restarts the app. Desktop only. |

---

## Menu System

The desktop menu bar is built in `src-tauri/src/menu/mod.rs`. Mobile has no menu.

### App menu

- **About** -- async dialog showing app name, version, and system info
- **Quit** (`Cmd/Ctrl+Q`)

### Edit menu

Standard undo, redo, cut, copy, paste, select all.

### View menu

- **Reload** (`Cmd/Ctrl+R`) -- reloads the main webview

### Tools menu

- **Restart Application**: restarts the app with no link
- **Open Logs Folder** -- reveals the log directory in the system file manager
- **Export Agent Key...** -- emits `agent-key-export` event to the frontend, which opens the backup modal
- **Logging** submenu (see below)

### Logging submenu

Per-subsystem log level controls with check-mark indicators:

| Subsystem | Available levels | Default |
|-----------|-----------------|---------|
| Global Level | error, warn, info, debug, trace | info |
| WASM Level | error, warn, info, debug | warn |
| Holochain | error, warn, info, debug | info |
| Kitsune | error, warn, info, debug | info |
| Unyt | error, warn, info, debug, trace | debug |
| Lair | error, warn, info, debug | info |

Changing any level except WASM takes effect immediately by hot-swapping the `EnvFilter`. WASM level changes require a restart (the `WASM_LOG` env var is set during setup).

Additional items:
- **Edit Log Config...** -- opens `log-config.json` in the system editor
- **Reload Log Config** -- re-reads the config file and applies it

---

## Logging Architecture

Logging is initialized in `src-tauri/src/runtime/logs/bridge.rs` and configured via `config.rs`.

### Two output sinks

All log output flows through a single `tracing_subscriber` registry with a reloadable `EnvFilter`:

1. **Terminal layer** -- standard `fmt` layer for the terminal (visible when running from CLI).
2. **Rolling file layer** -- daily-rotated log files in the app log directory, named `unyt.v{major}.{minor}.log*`. Keeps up to 4 log files. Automatically cleans up logs from previous app versions.

Users can reach the log files via **Tools > Open Logs Folder** in the menu, or via the "Open Logs Folder" button on the connection-error overlay.

### Config file

`log-config.json` is stored in the app config directory. It has per-subsystem level fields (`global_level`, `wasm_level`, `holochain_level`, `kitsune_level`, `unyt_level`, `lair_level`) and an optional `custom_filter` for advanced `EnvFilter` directives.

Environment variables override the config when set: `RUST_LOG`, `UNYT_LOG_LEVEL`, `UNYT_SPECIFIC_LOG`, `HOLOCHAIN_LOG`, `KITSUNE_LOG`, `UNYT_LOG`, `LAIR_LOG`, `UNYT_WASM_LOG`.

---

## Boot Sequence

```mermaid
sequenceDiagram
    participant App as Tauri App
    participant Lair as Lair Keystore
    participant Conductor as Holochain Conductor
    participant UI as Frontend (Webview)

    App->>App: Initialize plugins and logging
    App->>Lair: Attempt unlock_lair(no password)
    alt Already unlocked or no password set
        Lair-->>App: Success
        App->>App: Status = LairReady
    else Password required
        Lair-->>App: Failure
        App->>UI: Show lair-password-prompt
        UI->>App: unlock_lair(password)
        App->>Lair: Unlock with the user's password
        Lair-->>App: Success
        App->>App: Status = LairReady
    end

    App->>App: runtime://status-update listener fires
    App->>Conductor: setup() -- start conductor, install/enable app
    Conductor-->>App: App port ready

    App->>App: post_conductor_ready()
    App->>UI: Build the main window hidden, splash still on screen
    UI->>App: ui_ready() once app-root renders its first screen
    App->>UI: Show main window, close splashscreen
    UI->>UI: checkInitialStatus() reads the past-unlock status, signals backendReady
    UI->>UI: bootService.initializeApp(port)
    UI->>UI: Connect to conductor, preload critical data
```

### Status progression

The frontend tracks boot status via `RUNTIME_STATUS` in `types/runtime.ts`:

`Starting` -> `LairAwaitingPassword` (if needed) -> `LairReady` -> `ConductorStarting` -> `AppInstalling` (if first run) -> `JoiningRequired` or `NetworkSetupRequired` (if applicable) -> `Syncing` -> `Ready`

Error states: `LairInvalidPassword`, `ConductorError`, `ConductorCrashed`, `AppInstallationError`, `HcAuthRequired`, `HcAuthFailed`, `Error`

---

## Frontend Bridge

The frontend communicates with Rust through two mechanisms:

### IPC commands

`BACKEND_COMMANDS` in `ui/white-label/src/types/runtime.ts` maps constant names to Rust command strings. The `tauri-bridge-service.ts` wraps these in typed async functions.

### Tauri events

| Event | Direction | Purpose |
|-------|-----------|---------|
| `runtime://status-update` | Rust -> Frontend | Boot status changes |
| `backend-ready` | Rust -> Frontend | Declared, never emitted. The frontend still listens for it; readiness comes from the runtime status instead |
| `runtime://conductor-disconnected` | Rust -> Frontend | Conductor connection lost |
| `agent-key-export` | Rust -> Frontend | Menu triggered agent key export |
| `unyt://deep-link` | Rust -> Frontend | A link reached the running app. No payload: the main window takes links with `take_open_links`, on start and on each event |

### Android system bars, keyboard and WebView

The app runs edge to edge on Android, so the page paints behind the status and navigation bars. `MainActivity` gives each webview a `UnytSystemBars` object, whose `insets()` returns the bar heights in CSS pixels as JSON, and fires `unyt-system-bars` on the page when they change. The UI sets `--system-bar-top` and `--system-bar-bottom` from them. While the keyboard is up, `MainActivity` ends the webview at the top of the keyboard and reports no navigation bar under the page. A navigation bar or camera cutout at the side, as in landscape, gets no CSS value: `MainActivity` narrows the webview to clear it. Beside a cutout, the strip shows the color around the app's screens. Beside a 3-button navigation bar, it shows the scrim Android draws behind the buttons, light or dark with the system theme. All of this works from Android 7, the oldest version the app installs on.

`MainActivity` also gives each webview a `UnytWebViewUpdate` object. Its `label()` returns the name of the app that provides the WebView, such as Android System WebView or Chrome, and `app()` returns the app's own name as the launcher shows it. Its `open()` opens the WebView provider's page in Google Play, or on play.google.com in a browser when Google Play is missing. The splash page and the main page both load `public/outdated-webview.js`, an ES5 script that a WebView too old for the bundle still runs. If the bundle did not run, or the WebView lacks an API or CSS feature the bundle depends on, the script covers the page with a notice that names both apps and opens Google Play from its button.
