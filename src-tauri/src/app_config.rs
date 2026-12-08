use log::debug;
use tauri::AppHandle;

use crate::consts::APP_ID_PREFIX;

// todo: when we have a way to get the DNA hash we should include this
// const DNA_HASH: &'static str = include_str!("../../workdir/unyt-dna_hashes");

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub _name: String,
    pub _version: String,
    pub identifier: String,
    pub product_name: String,
    pub app_id: String,
    pub network_seed: String,
}

impl AppConfig {
    pub fn new<R: tauri::Runtime>(handle: &AppHandle<R>) -> Self {
        // the version number is semantic versioning,
        // so I want to break it down and get the first two numbers
        // and use them as the version number.
        // let version = handle.package_info().version.to_string();
        // let version_parts: Vec<&str> = version.split('.').collect();
        // let major_version = version_parts[0].to_string();
        // let minor_version = version_parts[1].to_string();
        // // The reason we use the first two numbers is because we will expect a migration to be implemented if the major or minor version is updated
        // // and we will not expect a migration to be implemented if the patch version is updated.
        // let version = format!("{}.{}", major_version, minor_version);
        let version = get_version();
        Self {
            _name: handle.package_info().name.clone(),
            _version: handle.package_info().version.to_string(),
            identifier: handle.config().identifier.clone(),
            product_name: handle
                .config()
                .product_name
                .clone()
                .unwrap_or_else(|| "Unyt".to_string()),
            app_id: format!("{APP_ID_PREFIX}-{}", version),
            // app_id: format!("{APP_ID_PREFIX}-{}", DNA_HASH.trim()),
            network_seed: format!("{}-{}", handle.config().identifier, version),
        }
    }
}

pub fn get_version() -> String {
    // Official build: always the compiled-in crate version.
    #[cfg(not(feature = "testnet"))]
    let semver = std::env!("CARGO_PKG_VERSION");

    // Local-testnet build (`--features testnet`): report the per-build version stamped by
    // `make build-linux-testnet` (`UNYT_TESTNET_VERSION`, matching the `--config {"version":…}`
    // bundle override) instead of the crate version, so a successor testnet build (local-a →
    // local-b) can report a newer version and land in its own per-lineage data dir — which the
    // DNA-migration UX depends on.
    //
    // NOTE: the returned version is still truncated to major.minor below (exactly like the
    // official build, where a lineage IS a major.minor release). So a successor gets a DISTINCT
    // lineage dir — and thus exercises migration — only when it bumps the MAJOR or MINOR
    // (e.g. v0.1.0 → v0.2.0, the documented local-a → local-b rehearsal). A patch-only successor
    // (0.93.0 → 0.93.1) collapses to the SAME major.minor, shares the lineage dir, and silently
    // reattaches without migrating — identical to a production UI-patch release, and the intended
    // behaviour of the local-testnet patch path.
    //
    // Unset/empty (no `VERSION=` passed) falls back to the crate version, exactly like the
    // official build.
    #[cfg(feature = "testnet")]
    let semver = match option_env!("UNYT_TESTNET_VERSION") {
        Some(v) if !v.is_empty() => v,
        _ => std::env!("CARGO_PKG_VERSION"),
    };

    debug!("get_version: Raw semver: {}", semver);

    let v: Vec<&str> = semver.split(".").collect();
    let version = if v.len() >= 2 {
        format!("{}.{}", v[0], v[1])
    } else {
        // Fallback to full version if somehow there's no minor version
        semver.to_string()
    };

    tracing::info!(target: "unyt", "get_version: Returning major.minor version: {}", version);
    version
}
