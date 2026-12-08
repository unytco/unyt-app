use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};
use tracing_log::LogTracer;
use tracing_subscriber::reload;
use tracing_subscriber::EnvFilter;

use super::config::LogConfig;

/// Shared handle that allows reloading the tracing `EnvFilter` at runtime.
pub struct LogFilterHandle {
    inner: Mutex<reload::Handle<EnvFilter, tracing_subscriber::Registry>>,
}

impl LogFilterHandle {
    pub fn reload_filter(&self, new_filter: EnvFilter) -> Result<(), String> {
        self.inner
            .lock()
            .map_err(|e| format!("Lock poisoned: {e}"))?
            .reload(new_filter)
            .map_err(|e| format!("Failed to reload filter: {e}"))
    }
}

/// Shared log config that can be read/updated from menu handlers.
pub struct SharedLogConfig {
    inner: Mutex<LogConfig>,
}

impl SharedLogConfig {
    pub fn get(&self) -> LogConfig {
        self.inner.lock().expect("Lock poisoned").clone()
    }

    pub fn set(&self, config: LogConfig) {
        *self.inner.lock().expect("Lock poisoned") = config;
    }
}

/// Remove log files from previous app versions and the legacy unversioned format.
///
/// Deletes files that match either:
/// - `unyt.v*.log*` with a different version prefix (old versioned logs)
/// - `unyt.log.*` (legacy pre-versioning format, e.g. `unyt.log.2026-04-05`)
fn cleanup_old_version_logs(log_dir: &std::path::Path, current_prefix: &str) {
    let Ok(entries) = std::fs::read_dir(log_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        let is_old_versioned = name_str.starts_with("unyt.v")
            && name_str.contains(".log")
            && !name_str.starts_with(current_prefix);
        let is_legacy = name_str.starts_with("unyt.log.");

        if is_old_versioned || is_legacy {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Initialize the log bridge
pub fn init(app_handle: AppHandle) -> anyhow::Result<()> {
    use tracing_subscriber::fmt;
    use tracing_subscriber::prelude::*;

    // Bridge standard log crate to `tracing` logs. We ignore the result because the
    // global logger might have already been initialized by another component.
    let _ = LogTracer::init();

    // Build the initial filter from the persisted config (env vars override as before)
    let log_config = LogConfig::load(&app_handle);
    let filter = log_config.build_env_filter();

    // Wrap in a reloadable layer so we can swap the filter at runtime from the menu
    let (filter_layer, reload_handle) = reload::Layer::new(filter);

    // Store the reload handle and config in Tauri managed state
    app_handle.manage(Arc::new(LogFilterHandle {
        inner: Mutex::new(reload_handle),
    }));
    app_handle.manage(Arc::new(SharedLogConfig {
        inner: Mutex::new(log_config),
    }));

    // Terminal Logs Output Layer
    let terminal_layer = fmt::layer()
        .with_target(true)
        .with_thread_ids(false)
        .with_level(true);

    // File Logs Output Layer — writes daily-rotated, version-stamped log files to app_log_dir
    let log_dir = app_handle
        .path()
        .app_log_dir()
        .expect("Could not resolve app log dir");
    std::fs::create_dir_all(&log_dir).expect("Could not create app log dir");

    let version = {
        let v: Vec<&str> = env!("CARGO_PKG_VERSION").split('.').collect();
        if v.len() >= 2 {
            format!("{}.{}", v[0], v[1])
        } else {
            env!("CARGO_PKG_VERSION").to_string()
        }
    };
    let prefix = format!("unyt.v{}.log", version);

    cleanup_old_version_logs(&log_dir, &prefix);

    let file_appender = tracing_appender::rolling::RollingFileAppender::builder()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix(prefix)
        .max_log_files(4)
        .build(&log_dir)
        .expect("Failed to initialize rolling file appender");
    let header = super::system_info::build_system_header();
    let header_writer = super::header_writer::HeaderWriter::new(file_appender, header);
    let (non_blocking, _guard) = tracing_appender::non_blocking(header_writer);
    let file_layer = fmt::layer()
        .with_target(true)
        .with_thread_ids(false)
        .with_level(true)
        .with_ansi(false)
        .with_writer(non_blocking);

    // Leak the guard so the non-blocking writer lives for the lifetime of the process
    std::mem::forget(_guard);

    // Combine everything into a single log registry
    let _ = tracing_subscriber::registry()
        .with(filter_layer) // Logic - ie: Determines what logs to show (reloadable)
        .with(terminal_layer) // Sink 1: Shows logs in Terminal
        .with(file_layer) // Sink 2: Writes logs to file
        .try_init();

    Ok(())
}
