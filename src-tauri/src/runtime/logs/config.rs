use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{Manager, Runtime};
use tracing_subscriber::EnvFilter;

const CONFIG_FILENAME: &str = "log-config.json";

fn default_global() -> String {
    "info".into()
}
fn default_wasm() -> String {
    "warn".into()
}
fn default_holochain() -> String {
    "info".into()
}
fn default_kitsune() -> String {
    "info".into()
}
fn default_unyt() -> String {
    "debug".into()
}
fn default_lair() -> String {
    "info".into()
}
fn default_custom() -> String {
    String::new()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogConfig {
    #[serde(default = "default_global")]
    pub global_level: String,
    #[serde(default = "default_wasm")]
    pub wasm_level: String,
    #[serde(default = "default_holochain")]
    pub holochain_level: String,
    #[serde(default = "default_kitsune")]
    pub kitsune_level: String,
    #[serde(default = "default_unyt")]
    pub unyt_level: String,
    #[serde(default = "default_lair")]
    pub lair_level: String,
    #[serde(default = "default_custom")]
    pub custom_filter: String,
}

impl Default for LogConfig {
    fn default() -> Self {
        Self {
            global_level: default_global(),
            wasm_level: default_wasm(),
            holochain_level: default_holochain(),
            kitsune_level: default_kitsune(),
            unyt_level: default_unyt(),
            lair_level: default_lair(),
            custom_filter: default_custom(),
        }
    }
}

impl LogConfig {
    pub fn config_path<R: Runtime>(manager: &impl Manager<R>) -> PathBuf {
        let config_dir = manager
            .path()
            .app_config_dir()
            .expect("Could not resolve app config dir");
        config_dir.join(CONFIG_FILENAME)
    }

    pub fn load<R: Runtime>(manager: &impl Manager<R>) -> Self {
        let path = Self::config_path(manager);
        match std::fs::read_to_string(&path) {
            Ok(contents) => serde_json::from_str(&contents).unwrap_or_default(),
            Err(_) => Self::default(),
        }
    }

    pub fn save<R: Runtime>(&self, manager: &impl Manager<R>) {
        let path = Self::config_path(manager);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        match serde_json::to_string_pretty(self) {
            Ok(json) => {
                if let Err(e) = std::fs::write(&path, json) {
                    log::error!("Failed to write log config to {}: {}", path.display(), e);
                }
            }
            Err(e) => log::error!("Failed to serialize log config: {}", e),
        }
    }

    /// Build an `EnvFilter` from this config.
    ///
    /// Environment variables (`RUST_LOG`, `UNYT_LOG_LEVEL`, `UNYT_SPECIFIC_LOG`, and the
    /// per-subsystem vars) still override when set, preserving the developer workflow.
    pub fn build_env_filter(&self) -> EnvFilter {
        let global_directive = match self.global_level.parse::<tracing::Level>() {
            Ok(lvl) => lvl.into(),
            Err(_) => tracing::Level::INFO.into(),
        };

        let mut filter = EnvFilter::builder()
            .with_default_directive(global_directive)
            .from_env_lossy();

        for spec in [
            "tracing::span=error",
            "wasmer_compiler_cranelift=error",
            "iroh=warn",
        ] {
            if let Ok(directive) = spec.parse() {
                filter = filter.add_directive(directive);
            }
        }

        if let Ok(level) = std::env::var("UNYT_LOG_LEVEL") {
            if let Ok(directive) = level.parse::<tracing_subscriber::filter::Directive>() {
                filter = filter.add_directive(directive);
            }
        }

        if let Ok(specific_logs) = std::env::var("UNYT_SPECIFIC_LOG") {
            for entry in specific_logs.split(',') {
                if let Ok(directive) = entry.trim().parse() {
                    filter = filter.add_directive(directive);
                }
            }
        }

        if std::env::var("UNYT_LOG_LEVEL").is_err() && std::env::var("UNYT_SPECIFIC_LOG").is_err() {
            let holochain =
                std::env::var("HOLOCHAIN_LOG").unwrap_or_else(|_| self.holochain_level.clone());
            let kitsune =
                std::env::var("KITSUNE_LOG").unwrap_or_else(|_| self.kitsune_level.clone());
            let unyt = std::env::var("UNYT_LOG").unwrap_or_else(|_| self.unyt_level.clone());
            let lair = std::env::var("LAIR_LOG").unwrap_or_else(|_| self.lair_level.clone());

            let filter_str = format!(
                "holochain={},kitsune2={},unyt={},lair={}",
                holochain, kitsune, unyt, lair
            );
            if let Ok(directive) = filter_str.parse() {
                filter = filter.add_directive(directive);
            }
        }

        if !self.custom_filter.is_empty() {
            for entry in self.custom_filter.split(',') {
                if let Ok(directive) = entry.trim().parse() {
                    filter = filter.add_directive(directive);
                }
            }
        }

        filter
    }

    pub fn level_for(&self, subsystem: &str) -> &str {
        match subsystem {
            "global" => &self.global_level,
            "wasm" => &self.wasm_level,
            "holochain" => &self.holochain_level,
            "kitsune" => &self.kitsune_level,
            "unyt" => &self.unyt_level,
            "lair" => &self.lair_level,
            _ => "info",
        }
    }

    pub fn set_level(&mut self, subsystem: &str, level: String) {
        match subsystem {
            "global" => self.global_level = level,
            "wasm" => self.wasm_level = level,
            "holochain" => self.holochain_level = level,
            "kitsune" => self.kitsune_level = level,
            "unyt" => self.unyt_level = level,
            "lair" => self.lair_level = level,
            _ => {}
        }
    }
}
