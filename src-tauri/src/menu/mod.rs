use log::error;
use std::sync::Arc;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

use crate::runtime::logs::{LogConfig, LogFilterHandle, SharedLogConfig};

mod about;

// (subsystem_key, menu_label, available_levels)
const SUBSYSTEMS: &[(&str, &str, &[&str])] = &[
    (
        "global",
        "Global Level",
        &["error", "warn", "info", "debug", "trace"],
    ),
    ("wasm", "WASM Level", &["error", "warn", "info", "debug"]),
    (
        "holochain",
        "Holochain",
        &["error", "warn", "info", "debug"],
    ),
    ("kitsune", "Kitsune", &["error", "warn", "info", "debug"]),
    ("unyt", "Unyt", &["error", "warn", "info", "debug", "trace"]),
    ("lair", "Lair", &["error", "warn", "info", "debug"]),
];

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        None => String::new(),
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
    }
}

fn levels_for(subsystem: &str) -> &'static [&'static str] {
    SUBSYSTEMS
        .iter()
        .find(|(key, _, _)| *key == subsystem)
        .map(|(_, _, levels)| *levels)
        .unwrap_or(&[])
}

/// Recursively search the menu tree for a `CheckMenuItem` by ID.
fn find_check_item<R: Runtime>(items: &[MenuItemKind<R>], id: &str) -> Option<CheckMenuItem<R>> {
    for item in items {
        match item {
            MenuItemKind::Check(check) if check.id().as_ref() == id => return Some(check.clone()),
            MenuItemKind::Submenu(sub) => {
                if let Ok(sub_items) = sub.items() {
                    if let Some(found) = find_check_item(&sub_items, id) {
                        return Some(found);
                    }
                }
            }
            _ => {}
        }
    }
    None
}

/// Update the check marks for every level in a single subsystem.
fn update_subsystem_checks<R: Runtime>(
    app_handle: &AppHandle<R>,
    subsystem: &str,
    active_level: &str,
) {
    let Some(menu) = app_handle.menu() else {
        return;
    };
    let Ok(items) = menu.items() else { return };

    for level in levels_for(subsystem) {
        let id = format!("log-{}-{}", subsystem, level);
        if let Some(check) = find_check_item(&items, &id) {
            let _ = check.set_checked(*level == active_level);
        }
    }
}

/// Update check marks for all subsystems from a config snapshot.
fn update_all_checks<R: Runtime>(app_handle: &AppHandle<R>, config: &LogConfig) {
    for (key, _, _) in SUBSYSTEMS {
        update_subsystem_checks(app_handle, key, config.level_for(key));
    }
}

/// Public entry point so setup() can sync menu checks with the real
/// persisted config (the menu was built with defaults).
pub fn sync_log_checks<R: Runtime>(app_handle: &AppHandle<R>, config: &LogConfig) {
    update_all_checks(app_handle, config);
}

/// Rebuild the `EnvFilter` from config and hot-swap it into the subscriber.
fn apply_host_filter<R: Runtime>(app_handle: &AppHandle<R>, config: &LogConfig) {
    if let Some(handle) = app_handle.try_state::<Arc<LogFilterHandle>>() {
        let new_filter = config.build_env_filter();
        if let Err(e) = handle.reload_filter(new_filter) {
            error!("Failed to reload log filter: {e}");
        }
    }
}

/// Handle all `log-*` menu events.
fn handle_log_event<R: Runtime>(app_handle: &AppHandle<R>, id: &str) {
    match id {
        "log-edit-config" => {
            let path = LogConfig::config_path(app_handle);
            // Ensure the file exists so the editor has something to open
            if !path.exists() {
                if let Some(shared) = app_handle.try_state::<Arc<SharedLogConfig>>() {
                    shared.get().save(app_handle);
                }
            }
            if let Err(e) = opener::open(&path) {
                error!("Failed to open log config: {e:?}");
            }
        }
        "log-reload-config" => {
            let config = LogConfig::load(app_handle);
            if let Some(shared) = app_handle.try_state::<Arc<SharedLogConfig>>() {
                shared.set(config.clone());
            }
            apply_host_filter(app_handle, &config);
            update_all_checks(app_handle, &config);
            log::info!("Log config reloaded from file");
        }
        _ => {
            // Pattern: log-{subsystem}-{level}
            let parts: Vec<&str> = id.splitn(3, '-').collect();
            if parts.len() != 3 {
                return;
            }
            let subsystem = parts[1];
            let level = parts[2];

            let Some(shared) = app_handle.try_state::<Arc<SharedLogConfig>>() else {
                return;
            };
            let mut config = shared.get();
            config.set_level(subsystem, level.to_string());
            config.save(app_handle);
            shared.set(config.clone());

            if subsystem == "wasm" {
                app_handle
                    .dialog()
                    .message(format!(
                        "WASM log level changed to '{}'. Restart the app for this to take effect.",
                        level
                    ))
                    .title("Log Level Changed")
                    .show(|_| {});
            } else {
                apply_host_filter(app_handle, &config);
            }

            update_subsystem_checks(app_handle, subsystem, level);
        }
    }
}

/// Build a submenu of `CheckMenuItem`s for one subsystem's log levels.
fn build_level_submenu<R: Runtime>(
    app_handle: &AppHandle<R>,
    key: &str,
    label: &str,
    levels: &[&str],
    active_level: &str,
) -> tauri::Result<Submenu<R>> {
    let suffix = if key == "wasm" {
        " (restart required)"
    } else {
        ""
    };

    let items: Vec<CheckMenuItem<R>> = levels
        .iter()
        .map(|level| {
            let menu_id = format!("log-{}-{}", key, level);
            let display = format!("{}{}", capitalize(level), suffix);
            CheckMenuItem::with_id(
                app_handle,
                menu_id,
                display,
                true,
                *level == active_level,
                None::<&str>,
            )
        })
        .collect::<Result<_, _>>()?;

    let refs: Vec<&dyn tauri::menu::IsMenuItem<R>> = items.iter().map(|i| i as _).collect();
    Submenu::with_items(app_handle, label, true, &refs)
}

pub fn build_menu<R: Runtime>(app_handle: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    // Use defaults here because PathResolver is not yet available during the
    // menu() builder callback. The real persisted config is loaded later in
    // setup() and the check marks are corrected via update_all_checks().
    let config = LogConfig::default();

    // ── Event handler ──────────────────────────────────────────────
    app_handle.on_menu_event(|app_handle, menu_event| {
        let id = menu_event.id().as_ref();
        match id {
            "open-logs-folder" => {
                let log_folder = app_handle
                    .path()
                    .app_log_dir()
                    .expect("Could not get app log dir");
                if let Err(err) = opener::reveal(log_folder.clone()) {
                    error!("Failed to open log dir at {log_folder:?}: {err:?}");
                }
            }
            "reload" => {
                if let Some(window) = app_handle.get_webview_window("main") {
                    if let Err(err) = window.eval("window.location.reload()") {
                        error!("Failed to reload window: {err:?}");
                    }
                }
            }
            "restart" => {
                crate::deep_link::restart(app_handle);
            }
            "quit" => {
                app_handle.exit(0);
            }
            "about" => {
                let h = app_handle.clone();
                tauri::async_runtime::spawn(async move { about::about_menu(&h).await });
            }
            "export-agent-key" => {
                if let Err(e) = app_handle.emit("agent-key-export", ()) {
                    error!("Failed to emit agent-key-export event: {e:?}");
                }
            }
            _ if id.starts_with("log-") => handle_log_event(app_handle, id),
            _ => {}
        }
    });

    // ── Build the logging submenu ──────────────────────────────────
    let log_global = build_level_submenu(
        app_handle,
        "global",
        "Global Level",
        &["error", "warn", "info", "debug", "trace"],
        config.level_for("global"),
    )?;
    let log_wasm = build_level_submenu(
        app_handle,
        "wasm",
        "WASM Level",
        &["error", "warn", "info", "debug"],
        config.level_for("wasm"),
    )?;
    let log_holochain = build_level_submenu(
        app_handle,
        "holochain",
        "Holochain",
        &["error", "warn", "info", "debug"],
        config.level_for("holochain"),
    )?;
    let log_kitsune = build_level_submenu(
        app_handle,
        "kitsune",
        "Kitsune",
        &["error", "warn", "info", "debug"],
        config.level_for("kitsune"),
    )?;
    let log_unyt = build_level_submenu(
        app_handle,
        "unyt",
        "Unyt",
        &["error", "warn", "info", "debug", "trace"],
        config.level_for("unyt"),
    )?;
    let log_lair = build_level_submenu(
        app_handle,
        "lair",
        "Lair",
        &["error", "warn", "info", "debug"],
        config.level_for("lair"),
    )?;

    let sep_a = PredefinedMenuItem::separator(app_handle)?;
    let sep_b = PredefinedMenuItem::separator(app_handle)?;
    let log_edit = MenuItem::with_id(
        app_handle,
        "log-edit-config",
        "Edit Log Config...",
        true,
        None::<&str>,
    )?;
    let log_reload = MenuItem::with_id(
        app_handle,
        "log-reload-config",
        "Reload Log Config",
        true,
        None::<&str>,
    )?;

    let logging_submenu = Submenu::with_items(
        app_handle,
        "Logging",
        true,
        &[
            &log_global,
            &log_wasm,
            &sep_a,
            &log_holochain,
            &log_kitsune,
            &log_unyt,
            &log_lair,
            &sep_b,
            &log_edit,
            &log_reload,
        ],
    )?;

    // ── Assemble the full menu bar ─────────────────────────────────
    let product_name = app_handle
        .config()
        .product_name
        .clone()
        .unwrap_or_else(|| "Unyt".to_string());

    Menu::with_items(
        app_handle,
        &[
            &Submenu::with_items(
                app_handle,
                &product_name,
                true,
                &[
                    &MenuItem::with_id(
                        app_handle,
                        "about",
                        format!("About {}", product_name),
                        true,
                        None::<&str>,
                    )?,
                    &PredefinedMenuItem::separator(app_handle)?,
                    &MenuItem::with_id(
                        app_handle,
                        "quit",
                        format!("Quit {}", product_name),
                        true,
                        Some("CmdOrCtrl+Q"),
                    )?,
                ],
            )?,
            &Submenu::with_items(
                app_handle,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app_handle, None)?,
                    &PredefinedMenuItem::redo(app_handle, None)?,
                    &PredefinedMenuItem::separator(app_handle)?,
                    &PredefinedMenuItem::cut(app_handle, None)?,
                    &PredefinedMenuItem::copy(app_handle, None)?,
                    &PredefinedMenuItem::paste(app_handle, None)?,
                    &PredefinedMenuItem::separator(app_handle)?,
                    &PredefinedMenuItem::select_all(app_handle, None)?,
                ],
            )?,
            &Submenu::with_items(
                app_handle,
                "View",
                true,
                &[&MenuItem::with_id(
                    app_handle,
                    "reload",
                    "Reload",
                    true,
                    Some("CmdOrCtrl+R"),
                )?],
            )?,
            &Submenu::with_items(
                app_handle,
                "Tools",
                true,
                &[
                    &MenuItem::with_id(
                        app_handle,
                        "restart",
                        "Restart Application",
                        true,
                        None::<&str>,
                    )?,
                    &MenuItem::with_id(
                        app_handle,
                        "open-logs-folder",
                        "Open Logs Folder",
                        true,
                        None::<&str>,
                    )?,
                    &PredefinedMenuItem::separator(app_handle)?,
                    &MenuItem::with_id(
                        app_handle,
                        "export-agent-key",
                        "Export Agent Key...",
                        true,
                        None::<&str>,
                    )?,
                    &PredefinedMenuItem::separator(app_handle)?,
                    &logging_submenu,
                ],
            )?,
        ],
    )
}
