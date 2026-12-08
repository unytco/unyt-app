use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "status", content = "data")]
pub enum EnvRuntimeStatus {
    Starting,
    LairAwaitingPassword {
        is_initial_setup: bool,
    },
    LairInvalidPassword,
    LairReady,
    ConductorStarting,
    ConductorError(String),
    /// Transient: heartbeat detected a failure but is still retrying with backoff
    ConductorDisconnected,
    /// Terminal: heartbeat gave up after prolonged failures
    ConductorCrashed,
    AppInstalling,
    AppInstallationError(String),
    /// Terminal boot-error: the network-dependent install await exceeded its bound.
    /// The local testnet isn't serving this network yet (the successor Global
    /// Definition — and, for a migration, the notary-signed predecessor close — never
    /// became readable), so genesis/init could never complete. A distinct, *retryable*
    /// state so a not-yet-ready network fails gracefully instead of hanging silently on
    /// "Checking…/Starting". The boot-status view renders it with a Retry affordance.
    NetworkUnreachable,
    JoiningRequired {
        agent_key: String,
    },
    HcAuthRequired {
        agent_key: String,
        joining_service_url: String,
    },
    HcAuthFailed {
        error: String,
    },
    NetworkSetupRequired {
        agent_key: String,
        /// True when an agent key already exists (carried forward from a prior
        /// version's lair by `boot::identity`, or anchored by hc-auth) and can be
        /// reused, vs a freshly-generated one on a clean install. Drives the
        /// first-run "use existing key / import a different key" UI choice.
        has_existing_key: bool,
    },
    Syncing {
        step: u8,
        total_steps: u8,
        message: String,
    },
    /// The old-copy check. `next_attempt_in_secs` counts down to the next attempt.
    AccountCheck {
        state: CheckState,
        next_attempt_in_secs: Option<u32>,
    },
    /// `waiting_secs` is the time the release network is in `AwaitingRestore`.
    /// `network_name` is `None` until the restore knows the release network.
    Restoring {
        step: RestoreStep,
        waiting_secs: u64,
        chain_returned: bool,
        network_name: Option<String>,
    },
    RestoreFailed {
        reason: RestoreFailure,
    },
    Ready,
    Error(String),
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum CheckState {
    Checking,
    Behind,
    BehindAfterRestore,
    Unreachable,
    Conflict,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RestoreStep {
    Joining,
    Downloading,
    Checking,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RestoreFailure {
    Unreachable,
    Install,
    Warranted,
}

pub struct EnvStatusManager {
    status: Mutex<EnvRuntimeStatus>,
    app_handle: AppHandle,
}

impl EnvStatusManager {
    pub fn new(app_handle: AppHandle) -> Self {
        Self {
            status: Mutex::new(EnvRuntimeStatus::Starting),
            app_handle,
        }
    }

    pub fn update_status(&self, new_status: EnvRuntimeStatus) {
        let mut status = self.status.lock().unwrap_or_else(|poisoned| {
            tracing::error!(target: "unyt::runtime", "Status Mutex was poisoned! Attempting to recover...");
            poisoned.into_inner()
        });
        if *status != new_status {
            tracing::info!(target: "unyt::runtime", "Status update: {:?} -> {:?}", *status, new_status);
            *status = new_status.clone();
            let _ = self.app_handle.emit("runtime://status-update", new_status);
        }
    }

    pub fn get_status(&self) -> EnvRuntimeStatus {
        self.status.lock().unwrap_or_else(|poisoned| {
            tracing::error!(target: "unyt::runtime", "Status Mutex was poisoned! Attempting to recover...");
            poisoned.into_inner()
        }).clone()
    }
}

pub fn init(app_handle: AppHandle) -> anyhow::Result<()> {
    app_handle.manage(Arc::new(EnvStatusManager::new(app_handle.clone())));
    Ok(())
}

/// Minimal write seam over the runtime status, so the bounded-await helpers that
/// publish a status on timeout ([`crate::joining`]) are unit-testable with a fake
/// sink — the real [`EnvStatusManager`] needs an `AppHandle` (to emit) that a unit
/// test has no way to construct.
pub trait StatusSink: Send + Sync {
    fn set_status(&self, status: EnvRuntimeStatus);
}

impl StatusSink for EnvStatusManager {
    fn set_status(&self, status: EnvRuntimeStatus) {
        self.update_status(status);
    }
}
