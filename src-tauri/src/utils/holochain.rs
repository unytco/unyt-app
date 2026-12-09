extern crate tokio;
use crate::runtime::status::{EnvRuntimeStatus, EnvStatusManager};

use anyhow::anyhow;
use holochain::conductor::api::AppInfo;
use holochain::prelude::*;
use log::debug;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_holochain::HolochainExt;
use tokio::time::sleep;
use tracing::{error, info};

pub fn try_runtime(app_handle: &AppHandle) -> Result<tauri_plugin_holochain::Runtime, String> {
    app_handle
        .holochain()
        .and_then(|holochain| holochain.try_runtime())
        .map_err(|e| format!("Holochain runtime not initialized: {e:?}"))
}

/// A hash from its `uhC...` string. serde_json hands `HoloHashB64` the string's bytes
/// instead, which never decode.
pub fn b64_hash<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: std::str::FromStr,
    T::Err: std::fmt::Debug,
{
    let text = String::deserialize(deserializer)?;
    text.parse()
        .map_err(|e| serde::de::Error::custom(format!("{e:?}")))
}

pub fn happ_bundle() -> AppBundle {
    try_happ_bundle().expect("Failed to decode unyt happ")
}

/// Empty in builds after `make ci-prepare`, so `try_happ_bundle` can fail.
pub const HAPP_BYTES: &[u8] = include_bytes!("../../../workdir/unyt.happ");

pub fn try_happ_bundle() -> anyhow::Result<AppBundle> {
    debug!("Decoding the happ bundle, {} bytes", HAPP_BYTES.len());
    Ok(AppBundle::unpack(HAPP_BYTES)?)
}

/// No caller, and it always errors: a network reaches a new DNA through a fresh
/// install in the migration flow, never by migrating an installed app in place.
#[allow(dead_code)]
pub async fn migrate_app(
    _runtime: &tauri_plugin_holochain::Runtime,
    _existing_app_id: InstalledAppId,
    _new_app_id: InstalledAppId,
    _new_app_bundle: AppBundle,
    _new_roles_settings: Option<RoleSettingsMap>,
) -> anyhow::Result<AppInfo> {
    Err(anyhow!(
        "App migration is not available in open-mode preview (deferred to the direct-admin phase)."
    ))
}

// Paired with the deferred `migrate_app` surface above; wired back with it.
#[allow(dead_code)]
pub async fn dna_hash_for_app_bundle_role(
    app_bundle: &AppBundle,
    role_name: &RoleName,
    dna_modifiers: Option<DnaModifiersOpt>,
) -> anyhow::Result<Option<DnaHash>> {
    let Some(dna_def) = role_dna_def(app_bundle, role_name).await? else {
        return Ok(None);
    };
    let dna_def = if let Some(modifiers) = dna_modifiers {
        dna_def.update_modifiers(modifiers)
    } else {
        dna_def
    };
    Ok(Some(DnaHash::with_data_sync(&dna_def)))
}

/// The DNA definition of a role in the bundle, before any install modifiers.
pub async fn role_dna_def(
    app_bundle: &AppBundle,
    role_name: &RoleName,
) -> anyhow::Result<Option<DnaDef>> {
    let Some(role) = app_bundle
        .manifest()
        .app_roles()
        .into_iter()
        .find(|r| r.name.eq(role_name))
    else {
        return Ok(None);
    };

    let Some(path) = role.dna.path else {
        return Ok(None);
    };

    let Some(dna_bundle_bytes) = app_bundle.get_resource(&path) else {
        return Ok(None);
    };

    let bundle = DnaBundle::unpack(dna_bundle_bytes.as_ref())?;
    let (dna_file, _) = bundle.into_dna_file(DnaModifiersOpt::default()).await?;
    Ok(Some(dna_file.dna_def().clone()))
}

static HEARTBEAT_RUNNING: AtomicBool = AtomicBool::new(false);

/// Statuses the heartbeat probes on: a running conductor the user is either using
/// (`Ready`) or onboarding against (`NetworkSetupRequired`), plus the disconnected
/// state it recovers from. Every other status — lair unlock, the hc-auth handshake,
/// a terminal crash — is left alone: probing mid-restart races, and clobbering it
/// would jump the user off their screen.
fn heartbeat_probes(status: &EnvRuntimeStatus) -> bool {
    matches!(
        status,
        EnvRuntimeStatus::Ready
            | EnvRuntimeStatus::ConductorDisconnected
            | EnvRuntimeStatus::NetworkSetupRequired { .. }
    )
}

/// The "healthy" statuses the heartbeat remembers as the one to RESTORE on recovery
/// — never `ConductorDisconnected` (the failure it is recovering from). Restoring
/// the remembered status instead of forcing `Ready` is what keeps a first-run user
/// on the join page rather than jumping them to the dashboard (B78 via the heartbeat).
fn heartbeat_healthy(status: &EnvRuntimeStatus) -> bool {
    matches!(
        status,
        EnvRuntimeStatus::Ready | EnvRuntimeStatus::NetworkSetupRequired { .. }
    )
}

/// Health-check loop with reconnect-with-backoff.
///
/// On first failure, status transitions to `ConductorDisconnected` and the
/// heartbeat retries with exponential backoff (5s -> 10s -> ... -> 60s).
/// On recovery it restores the PRE-DISCONNECT status (`Ready`, or the first-run
/// `NetworkSetupRequired`), never a forced `Ready`.
/// After ~5 minutes of consecutive failures the status becomes
/// `ConductorCrashed` and the loop exits.
pub fn spawn_heartbeat(handle: AppHandle) {
    // Mock runtime has no conductor to probe — `runtime().list_apps()` would panic.
    if crate::runtime::mock::is_mock_runtime() {
        info!("UNYT_MOCK_RUNTIME=1 — conductor heartbeat disabled (no real conductor)");
        return;
    }
    if HEARTBEAT_RUNNING.swap(true, Ordering::SeqCst) {
        info!("Heartbeat already running, skipping duplicate spawn");
        return;
    }

    info!("Starting conductor health heartbeat");
    tauri::async_runtime::spawn(async move {
        let healthy_interval = std::time::Duration::from_secs(45);
        let initial_backoff = std::time::Duration::from_secs(5);
        let max_backoff = std::time::Duration::from_secs(60);
        let crash_threshold: u32 = 7; // ~5 min at max backoff

        let mut backoff = initial_backoff;
        let mut consecutive_failures: u32 = 0;
        // The status to restore when the conductor recovers — the last one the loop
        // saw healthy (Ready or the first-run join page), never a forced Ready.
        let mut last_healthy = EnvRuntimeStatus::Ready;

        loop {
            let interval = if consecutive_failures > 0 {
                backoff
            } else {
                healthy_interval
            };
            sleep(interval).await;

            let status_manager = match handle.try_state::<Arc<EnvStatusManager>>() {
                Some(s) => s,
                None => break,
            };

            let current = status_manager.get_status();
            if !heartbeat_probes(&current) {
                continue;
            }
            // Remember the current healthy status so a recovery restores THIS, not a
            // hardcoded Ready — a first-run user mid-`NetworkSetupRequired` must land
            // back on the join page, not the dashboard.
            if heartbeat_healthy(&current) {
                last_healthy = current.clone();
            }

            let holochain = match handle.holochain() {
                Ok(h) => h,
                Err(_) => break,
            };

            // Direct mode: probe the in-process conductor directly (no admin
            // websocket) by listing apps.
            let ping_ok = holochain.runtime().list_apps().await.is_ok();

            if ping_ok {
                if consecutive_failures > 0 {
                    info!(target: "unyt::runtime",
                        "Heartbeat: Conductor recovered after {} consecutive failures",
                        consecutive_failures
                    );
                    consecutive_failures = 0;
                    backoff = initial_backoff;
                    // Only restore if we STILL own the disconnected state. If the status
                    // advanced while we were down — an hc-auth restart or a fresh boot
                    // setting Ready/NetworkSetupRequired — don't clobber it with a
                    // remembered value; that would be the B78-via-heartbeat regression.
                    if matches!(
                        status_manager.get_status(),
                        EnvRuntimeStatus::ConductorDisconnected
                    ) {
                        status_manager.update_status(last_healthy.clone());
                    }
                    let _ = handle.emit("runtime://conductor-health", "recovered");
                } else {
                    debug!(target: "unyt::runtime", "Heartbeat: ping OK");
                    let _ = handle.emit("runtime://conductor-health", "healthy");
                }
            } else {
                consecutive_failures += 1;
                error!(target: "unyt::runtime",
                    "Heartbeat: ping failed (failure {}/{})",
                    consecutive_failures, crash_threshold
                );

                if consecutive_failures >= crash_threshold {
                    status_manager.update_status(EnvRuntimeStatus::ConductorCrashed);
                    let _ = handle.emit("runtime://conductor-disconnected", ());
                    let _ = handle.emit("runtime://conductor-health", "crashed");
                    break;
                }

                status_manager.update_status(EnvRuntimeStatus::ConductorDisconnected);
                let _ = handle.emit("runtime://conductor-health", "disconnected");
                backoff = (backoff * 2).min(max_backoff);
            }
        }
        HEARTBEAT_RUNNING.store(false, Ordering::SeqCst);
    });
}

#[cfg(test)]
mod tests {
    use super::{heartbeat_healthy, heartbeat_probes};
    use crate::runtime::status::EnvRuntimeStatus;

    fn network_setup() -> EnvRuntimeStatus {
        EnvRuntimeStatus::NetworkSetupRequired {
            agent_key: "k".into(),
            has_existing_key: false,
        }
    }

    #[test]
    fn heartbeat_probes_ready_disconnected_and_first_run() {
        assert!(heartbeat_probes(&EnvRuntimeStatus::Ready));
        assert!(heartbeat_probes(&EnvRuntimeStatus::ConductorDisconnected));
        // The B80 gap: a fresh user on the first-run join page must be monitored too.
        assert!(heartbeat_probes(&network_setup()));
        // Mid-handshake / terminal states are left alone (probing races or clobbers).
        assert!(!heartbeat_probes(&EnvRuntimeStatus::Starting));
        assert!(!heartbeat_probes(&EnvRuntimeStatus::ConductorCrashed));
        assert!(!heartbeat_probes(&EnvRuntimeStatus::HcAuthFailed {
            error: "x".into()
        }));
    }

    #[test]
    fn heartbeat_healthy_excludes_the_disconnected_state() {
        // The status restored on recovery is the pre-disconnect one — never the
        // failure state itself, and never a hardcoded Ready over a first-run screen.
        assert!(heartbeat_healthy(&EnvRuntimeStatus::Ready));
        assert!(heartbeat_healthy(&network_setup()));
        assert!(!heartbeat_healthy(&EnvRuntimeStatus::ConductorDisconnected));
    }
}
