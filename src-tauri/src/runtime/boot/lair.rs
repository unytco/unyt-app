use crate::runtime::boot::holochain::{
    hc_auth_config, holochain_dir, joining_service_url, network_config,
};
use crate::runtime::status::{EnvRuntimeStatus, EnvStatusManager, RestoreFailure};
use secrecy::{ExposeSecret, SecretString};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Manager};
use tauri_plugin_holochain::hc_auth::HcAuthStatus;
use tauri_plugin_holochain::{
    vec_to_locked, Error as HcError, HolochainExt, HolochainPluginConfig, Runtime,
    SharedLockedArray,
};
use zeroize::Zeroize;

pub struct UnlockedKeystore {
    pub dir: PathBuf,
    pub has_passphrase: bool,
}

static UNLOCKED_KEYSTORE: OnceLock<UnlockedKeystore> = OnceLock::new();

/// Held by `unlock_lair` and `restore_account`, which both start the conductor on the
/// keystore of this version line.
pub static KEYSTORE_START: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub fn unlocked_keystore() -> Result<&'static UnlockedKeystore, String> {
    UNLOCKED_KEYSTORE
        .get()
        .ok_or_else(|| "The keystore is not unlocked".to_string())
}

/// A `.bak` import of v0.100.0 or later left the seed here, in plain text, for the next
/// unlock to take. An update before that unlock leaves the file behind.
fn delete_staged_import_seed(holochain_dir: &Path) {
    let path = holochain_dir.join("pending-import-seed");
    if let Err(e) = std::fs::remove_file(&path) {
        if e.kind() != std::io::ErrorKind::NotFound {
            tracing::error!(target: "unyt::runtime", "a staged import seed is still on disk at {}: {e}", path.display());
        }
    }
}

/// Unlock (or create) the lair keystore with the user-supplied password and boot
/// the in-process conductor against it.
///
/// The direct-mode plugin is registered in deferred mode (`init_deferred`),
/// so nothing boots until this command calls `HolochainPlugin::start_with_config`
/// with the user's password as lair's passphrase.
///
/// Flow:
/// - On **initial setup** with no password (and no `UNYT_BYPASS_PASSWORD`), we
///   surface `LairAwaitingPassword` so the UI prompts; the user then re-invokes
///   with a password.
/// - A successful boot emits the plugin's `holochain://ready` event (which drives
///   the rest of app setup in `lib.rs`) and we mark the status `LairReady`.
/// - Lair/passphrase errors map to `LairInvalidPassword` (a wrong password was
///   given) or `LairAwaitingPassword` (re-prompt).
#[tauri::command]
pub async fn unlock_lair(
    app_handle: AppHandle,
    password: Option<SecretString>,
) -> std::result::Result<(), String> {
    let status_manager = app_handle.state::<Arc<EnvStatusManager>>();

    // TEST-ONLY (UNYT_MOCK_RUNTIME=1): skip the real lair keystore + Holochain
    // conductor boot entirely and emit `LairReady`. That reuses the whole existing
    // status chain (LairReady -> setup() -> Ready -> app-less main window) with zero
    // conductor contact; the frontend (VITE_MOCK_CONDUCTOR=1) fakes the client/zome
    // layer, so the app runs with no real services. Never set in production.
    if crate::runtime::mock::is_mock_runtime() {
        tracing::info!(
            target: "unyt::runtime",
            "UNYT_MOCK_RUNTIME=1 — skipping real lair/conductor boot; emitting LairReady"
        );
        status_manager.update_status(EnvRuntimeStatus::LairReady);
        return Ok(());
    }

    let _start = KEYSTORE_START.lock().await;
    let holochain_dir = holochain_dir();
    if unlocked_keystore().is_err() {
        delete_staged_import_seed(&holochain_dir);
        let metadata_path = crate::joining::network_metadata_path(&app_handle);
        if let Err(e) = crate::account_restore::at_start(&holochain_dir, &metadata_path) {
            let message = format!("The account restore did not clean up: {e}");
            status_manager.update_status(EnvRuntimeStatus::ConductorError(message.clone()));
            return Err(message);
        }
    }
    // Carry the agent identity (lair keystore + hc-auth key) forward from the most
    // recent previous app version, so an in-place upgrade keeps the same agent key
    // (required for DNA migration). No-op on a clean install / new device.
    let carried = crate::runtime::boot::identity::carry_forward_identity(&holochain_dir);
    // Latch the carry outcome for onboarding: after a carry, `device_agent_key()` returns
    // the CARRIED identity (not a fresh mint), so the first-run screen must offer
    // "use this account" rather than "create your key". The runtime can't report this
    // itself (device_agent_key is a cached field), so the shared first-screen resolver
    // reads the latch via `identity_carried_forward()`.
    crate::runtime::boot::identity::note_identity_carried_forward(carried);
    // The lair keystore is initialized on first boot, writing its config to
    // `<holochain_dir>/lair-keystore-config.yaml`. (Direct mode keeps lair at
    // the data root, not in a `keystore` subdir — checking for that subdir, which
    // never exists, made every launch look like first-run and forced a password
    // prompt each time.) Its absence means no keystore exists yet → genuine
    // first-run, so prompt the user to set a password.
    let is_initial_setup = !holochain_dir.join("lair-keystore-config.yaml").exists();

    // Trigger the password prompt ONLY on initial setup if no password/bypass is
    // provided. Otherwise fall through and attempt the unlock (the initial
    // empty-pass attempt happens on subsequent runs).
    if is_initial_setup && password.is_none() && std::env::var("UNYT_BYPASS_PASSWORD").is_err() {
        tracing::debug!(target: "unyt", "unlock_lair: Initial setup detected, triggering password prompt. Note: Use UNYT_BYPASS_PASSWORD to skip.");
        status_manager.update_status(EnvRuntimeStatus::LairAwaitingPassword { is_initial_setup });
        return Err("Password required (initial setup)".to_string());
    }

    boot_conductor(
        &app_handle,
        holochain_dir,
        password,
        Start::Unlock { is_initial_setup },
    )
    .await
}

#[derive(Debug, Clone, Copy)]
pub enum Start {
    Unlock {
        is_initial_setup: bool,
    },
    /// The passphrase opened the restored store moments before, so a lair failure is a
    /// fault, not a wrong passphrase.
    Restore,
}

fn has_passphrase(password: Option<&SecretString>) -> bool {
    password.is_some_and(|password| !password.expose_secret().is_empty())
}

pub fn locked_passphrase(password: &SecretString) -> SharedLockedArray {
    let mut bytes = password.expose_secret().as_bytes().to_vec();
    let locked = vec_to_locked(bytes.clone());
    bytes.zeroize();
    locked
}

/// Starts the conductor on the keystore in `holochain_dir` and publishes the outcome as
/// the runtime status.
pub async fn boot_conductor(
    app_handle: &AppHandle,
    holochain_dir: PathBuf,
    password: Option<SecretString>,
    start: Start,
) -> std::result::Result<(), String> {
    let status_manager = app_handle.state::<Arc<EnvStatusManager>>();
    let passphrase = match &password {
        Some(p) => locked_passphrase(p),
        None => vec_to_locked(vec![]),
    };

    let keystore = UnlockedKeystore {
        dir: holochain_dir.clone(),
        has_passphrase: has_passphrase(password.as_ref()),
    };

    let app_net_cfg = network_config();
    let hc_auth = hc_auth_config(&app_net_cfg);
    let mut config = HolochainPluginConfig::new(holochain_dir, app_net_cfg.network);
    if let Some(hc_auth) = hc_auth {
        config = config.with_hc_auth(hc_auth);
        tracing::info!(target: "unyt::runtime", "hc-auth enabled");
    } else {
        tracing::info!(target: "unyt::runtime", "open mode (no hc-auth)");
    }

    let plugin = match app_handle.holochain() {
        Ok(p) => p,
        Err(e) => {
            let err_msg = format!("Holochain plugin not registered: {e:?}");
            status_manager.update_status(EnvRuntimeStatus::ConductorError(err_msg.clone()));
            return Err(err_msg);
        }
    };

    match plugin.start_with_config(passphrase, config).await {
        Ok(()) => {
            tracing::info!(target: "unyt::runtime", "Lair unlocked and conductor started");
            let _ = UNLOCKED_KEYSTORE.set(keystore);
            match started_status(&plugin.runtime()).await {
                Ok(status) => {
                    publish_started(app_handle, status);
                    Ok(())
                }
                Err(e) => {
                    status_manager.update_status(EnvRuntimeStatus::ConductorError(e.clone()));
                    Err(e)
                }
            }
        }
        // A duplicate unlock click waits for the first start, which published the status.
        Err(HcError::AlreadyStarted) => {
            tracing::debug!(target: "unyt::runtime", "unlock_lair: conductor already started");
            Ok(())
        }
        Err(e) => {
            let (status, err_msg) = start_failure(start, password.is_some(), format!("{e:?}"));
            status_manager.update_status(status);
            Err(err_msg)
        }
    }
}

/// The status a started conductor opens on. With a restore marker, the auth server of this
/// release decides between the restore and a new install.
pub async fn started_status(runtime: &Runtime) -> Result<EnvRuntimeStatus, String> {
    use crate::account_restore::{admit, marker, Admission};
    let holochain_dir = &unlocked_keystore()?.dir;
    if marker::has_marker(holochain_dir) {
        match admit(runtime, holochain_dir).await {
            Admission::Restore => return Ok(EnvRuntimeStatus::LairReady),
            Admission::Unreachable => {
                return Ok(EnvRuntimeStatus::RestoreFailed {
                    reason: RestoreFailure::Unreachable,
                })
            }
            Admission::NewInstall => marker::remove_marker(holochain_dir)?,
            Admission::AuthScreen => {}
        }
    }
    Ok(auth_screen(runtime))
}

pub fn publish_started(app_handle: &AppHandle, status: EnvRuntimeStatus) {
    let unreachable = matches!(status, EnvRuntimeStatus::RestoreFailed { .. });
    app_handle
        .state::<Arc<EnvStatusManager>>()
        .update_status(status);
    if unreachable {
        crate::account_restore::await_admission(app_handle.clone());
    }
}

fn auth_screen(runtime: &Runtime) -> EnvRuntimeStatus {
    let auth_status = runtime.hc_auth_status();
    match auth_status {
        HcAuthStatus::Authorized => {
            tracing::info!(target: "unyt::runtime", "hc-auth: key authorized, proceeding");
            EnvRuntimeStatus::LairReady
        }
        HcAuthStatus::Pending | HcAuthStatus::NotRegistered => {
            if let Some(js_url) = joining_service_url() {
                tracing::info!(target: "unyt::runtime", "hc-auth: key not yet authorized (status={:?}), showing verification screen", auth_status);
                EnvRuntimeStatus::HcAuthRequired {
                    agent_key: runtime
                        .hc_auth_agent_key()
                        .map(|k| k.to_string())
                        .unwrap_or_default(),
                    joining_service_url: js_url,
                }
            } else {
                // Open mode: no joining service, so proceed regardless.
                EnvRuntimeStatus::LairReady
            }
        }
        HcAuthStatus::Blocked => {
            tracing::error!(target: "unyt::runtime", "hc-auth: key is blocked on the auth server");
            EnvRuntimeStatus::HcAuthFailed {
                error: "Agent key is blocked on the auth server".to_string(),
            }
        }
        HcAuthStatus::Failed(ref msg) => {
            // Auth server unreachable / not configured: run without auth.
            tracing::warn!(target: "unyt::runtime", "hc-auth: auth flow failed ({}), running without auth", msg);
            EnvRuntimeStatus::LairReady
        }
    }
}

/// Runs the hc-auth flow again on the running keystore, and swaps the new conductor in so
/// open windows keep their signal streams.
pub async fn restart_with_hc_auth(app_handle: &AppHandle) -> Result<(), String> {
    let holochain = app_handle.holochain().map_err(|e| format!("{e:?}"))?;
    let net = network_config();
    let runtime = holochain
        .runtime()
        .restart_with_hc_auth(net.network, net.auth_bootstrap, net.auth_relay)
        .await
        .map_err(|e| format!("Conductor restart failed: {e:?}"))?;
    holochain
        .swap_runtime(runtime)
        .await
        .map_err(|e| format!("Failed to swap runtime after restart: {e:?}"))
}

fn start_failure(
    start: Start,
    password_given: bool,
    err_msg: String,
) -> (EnvRuntimeStatus, String) {
    match start {
        Start::Unlock { is_initial_setup } if is_lair_passphrase_failure(&err_msg) => {
            if !is_initial_setup && password_given {
                (
                    EnvRuntimeStatus::LairInvalidPassword,
                    "Incorrect password".to_string(),
                )
            } else {
                (
                    EnvRuntimeStatus::LairAwaitingPassword { is_initial_setup },
                    "Password required".to_string(),
                )
            }
        }
        _ => (EnvRuntimeStatus::ConductorError(err_msg.clone()), err_msg),
    }
}

/// Whether a conductor start/unlock error indicates a passphrase problem (route to a
/// re-prompt) rather than a genuine conductor fault. Lair reports a wrong passphrase as
/// a generic `Lair({"error":"Other","message":"internal"})` with no "passphrase"/
/// "BadPassphrase" text, so a bare `Lair` match is treated broadly: a lair failure on
/// the unlock path is, in practice, a passphrase problem, and a (re-)prompt beats a
/// dead-end error.
fn is_lair_passphrase_failure(msg: &str) -> bool {
    msg.contains("Lair")
        || msg.contains("passphrase")
        || msg.contains("Inaccessible")
        || msg.contains("BadPassphrase")
}

#[cfg(test)]
mod tests {
    use super::{
        delete_staged_import_seed, has_passphrase, is_lair_passphrase_failure, start_failure, Start,
    };
    use crate::runtime::status::EnvRuntimeStatus;
    use secrecy::SecretString;

    #[test]
    fn only_a_passphrase_with_text_counts_as_one() {
        let secret = |text: &str| SecretString::new(text.to_string());
        assert!(!has_passphrase(None));
        assert!(!has_passphrase(Some(&secret(""))));
        assert!(has_passphrase(Some(&secret("correct horse"))));
    }

    #[test]
    fn a_staged_import_seed_is_deleted_before_unlock() {
        let dir = tempfile::tempdir().unwrap();
        let seed = dir.path().join("pending-import-seed");
        std::fs::write(&seed, [7; 32]).unwrap();

        delete_staged_import_seed(dir.path());
        delete_staged_import_seed(dir.path());

        assert!(!seed.exists());
    }

    #[test]
    fn is_lair_passphrase_failure_matches_known_strings() {
        assert!(is_lair_passphrase_failure(
            "Lair({\"error\":\"Other\",\"message\":\"internal\"})"
        ));
        assert!(is_lair_passphrase_failure("wrong passphrase supplied"));
        assert!(is_lair_passphrase_failure("keystore Inaccessible"));
        assert!(is_lair_passphrase_failure("BadPassphrase"));
    }

    #[test]
    fn is_lair_passphrase_failure_ignores_unrelated_errors() {
        assert!(!is_lair_passphrase_failure(
            "ConductorError: network unreachable"
        ));
        assert!(!is_lair_passphrase_failure(""));
    }

    #[test]
    fn a_lair_failure_is_a_wrong_password_on_unlock_and_a_fault_on_restore() {
        let lair = "Lair(\"store_file: no such table\")".to_string();
        let unlock = Start::Unlock {
            is_initial_setup: false,
        };
        assert_eq!(
            start_failure(unlock, true, lair.clone()).0,
            EnvRuntimeStatus::LairInvalidPassword
        );
        assert_eq!(
            start_failure(Start::Restore, true, lair.clone()),
            (EnvRuntimeStatus::ConductorError(lair.clone()), lair)
        );
    }
}
