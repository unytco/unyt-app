pub mod at_start;
pub mod drive;
pub mod grant;
pub mod join_fresh;
pub mod marker;
pub mod release;

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use holochain::prelude::{AgentPubKey, AppManifest, AppStatus, DnaDef};
use tauri::{AppHandle, Manager};
use tauri_plugin_holochain::hc_auth::HcAuthStatus;
use tauri_plugin_holochain::Runtime;
use tokio::sync::mpsc;

use crate::account_check::calls::FirstSeqs;
use crate::account_check::verdict::Verdict;
use crate::account_check::{attempt, Presses, RuntimeCaller};
use crate::command_error::CommandError;
use crate::runtime::boot::lair::unlocked_keystore;
use crate::runtime::status::{
    EnvRuntimeStatus, EnvStatusManager, RestoreFailure, RestoreStep, StatusSink,
};
use crate::utils::holochain::{try_happ_bundle, try_runtime, HAPP_BYTES};
use drive::Conductor;
use join_fresh::JoinFresh;
use release::{ReleaseApp, ReleaseNetwork};

pub use at_start::at_start;

/// Try again on restoring-03.
pub static RETRY: LazyLock<Presses> = LazyLock::new(Presses::new);

/// A locked keystore counts as in progress.
pub fn in_progress() -> bool {
    unlocked_keystore().map_or(true, |keystore| marker::has_marker(&keystore.dir))
}

#[tauri::command]
pub fn retry_account_restore() {
    RETRY.press();
}

/// The next start deletes what the restore wrote.
#[tauri::command]
pub fn abandon_account_restore(app_handle: AppHandle) -> Result<(), String> {
    marker::mark_abandoned(&unlocked_keystore()?.dir)?;
    crate::deep_link::restart(&app_handle)
}

#[tauri::command]
pub async fn join_fresh_after_restore(app_handle: AppHandle) -> Result<(), CommandError> {
    let dir = &unlocked_keystore()?.dir;
    let runtime = try_runtime(&app_handle)?;
    let Some(app) = installed_release(&runtime)
        .await?
        .filter(|app| app.status == AppStatus::AwaitingRestore)
    else {
        return Err(CommandError::HistoryReturned(
            "The network is not waiting for your history, so the restore goes on".into(),
        ));
    };
    let disable = async {
        let disabled = runtime.disable_app(app.installed_app_id).await;
        disabled.map_err(|e| format!("{e:?}"))
    };
    press_join_fresh(dir, disable).await?;
    crate::deep_link::restart(&app_handle)
}

/// The marker goes before the disable, so the restore of this run makes no change after
/// it. `Ok` asks for the restart, which stops Holochain's restore, and a start does not
/// resume it for a disabled app. So the next start decides on what this run left. This run
/// goes on with its restore only once Holochain refused the disable, which then changed no
/// status, and the mark went.
async fn press_join_fresh(
    holochain_dir: &Path,
    disable: impl Future<Output = Result<(), String>>,
) -> Result<(), CommandError> {
    marker::mark_join_fresh(holochain_dir)?;
    let refusal = match tokio::time::timeout(drive::CONDUCTOR_LIMIT, disable).await {
        Ok(Ok(())) => return Ok(()),
        Ok(Err(refusal)) => refusal,
        Err(_) => {
            tracing::error!(target: "unyt::runtime", "the disable of a join fresh gave no answer, so the next start decides");
            return Ok(());
        }
    };
    tracing::error!(target: "unyt::runtime", "the disable of a join fresh failed: {refusal}");
    if let Err(e) = marker::drop_join_fresh(holochain_dir) {
        tracing::error!(target: "unyt::runtime", "the join fresh mark stays, so the next start decides: {e}");
        return Ok(());
    }
    Err(CommandError::Failed(format!(
        "The join fresh did not start: {refusal}"
    )))
}

async fn installed_release(runtime: &Runtime) -> Result<Option<ReleaseApp>, String> {
    let alliance = alliance_dna_def().await?;
    let apps = crate::joining::retrying("list_apps", || async {
        runtime.list_apps().await.map_err(|e| e.to_string())
    })
    .await?;
    Ok(release::release_app(&apps, &alliance))
}

#[derive(Debug, PartialEq)]
pub enum Admission {
    Restore,
    NewInstall,
    /// The marker stays, and the screen of the hc-auth answer shows.
    AuthScreen,
    Unreachable,
}

/// Only the auth server of this release knows whether it admitted the account, and a
/// conductor without its auth material reaches no peer.
pub fn admission(answer: &HcAuthStatus, installed: bool, chain_returned: bool) -> Admission {
    match answer {
        HcAuthStatus::Failed(_) => Admission::Unreachable,
        _ if installed => Admission::Restore,
        HcAuthStatus::Authorized => Admission::Restore,
        HcAuthStatus::NotRegistered | HcAuthStatus::Pending if !chain_returned => {
            Admission::NewInstall
        }
        HcAuthStatus::NotRegistered | HcAuthStatus::Pending | HcAuthStatus::Blocked => {
            Admission::AuthScreen
        }
    }
}

/// A release network that cannot be looked up counts as installed, since a new install
/// beside a returned chain starts a second chain.
pub async fn admit(runtime: &Runtime, holochain_dir: &Path) -> Admission {
    let installed = installed_release(runtime)
        .await
        .inspect_err(|e| tracing::warn!(target: "unyt::runtime", "the restore counts the release network as installed: {e}"))
        .map_or(true, |app| app.is_some());
    admission(
        &runtime.hc_auth_status(),
        installed,
        marker::chain_returned(holochain_dir),
    )
}

pub fn await_admission(app_handle: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app_handle.state::<Arc<EnvStatusManager>>();
        let sink: &EnvStatusManager = state.inner();
        let app_handle = &app_handle;
        let mut retry = RETRY.take().await;
        let joining = EnvRuntimeStatus::Restoring {
            step: RestoreStep::Joining,
            waiting_secs: 0,
            chain_returned: unlocked_keystore().is_ok_and(|k| marker::chain_returned(&k.dir)),
            network_name: None,
        };
        drive::until_admitted(sink, &mut retry, joining, || async move {
            crate::runtime::boot::lair::restart_with_hc_auth(app_handle).await?;
            crate::runtime::boot::lair::started_status(&try_runtime(app_handle)?).await
        })
        .await;
    });
}

pub async fn continue_restore(
    app_handle: &AppHandle,
    sink: &dyn StatusSink,
    again: &mut mpsc::Receiver<()>,
) -> Result<(), String> {
    let keystore_dir = &unlocked_keystore()?.dir;
    if !marker::marker_path(keystore_dir)
        .try_exists()
        .map_err(|e| e.to_string())?
    {
        return Ok(());
    }
    let runtime = try_runtime(app_handle)?;
    let conductor = RuntimeConductor {
        agent_key: crate::agent_key_backup::current_agent_key(app_handle)?,
        alliance: alliance_dna_def().await?,
        runtime,
        manifest: try_happ_bundle()
            .map_err(|e| e.to_string())?
            .manifest()
            .clone(),
        joining_service_url: crate::runtime::boot::holochain::joining_service_url()
            .ok_or("This build has no joining service to restore from")?,
        metadata_path: crate::joining::network_metadata_path(app_handle),
    };
    let mut retry = RETRY.take().await;
    if drive::restore(sink, again, &mut retry, &conductor, keystore_dir).await? == JoinFresh::Joined
    {
        at_start::forget_restore(keystore_dir, &conductor.metadata_path)
            .map_err(|e| e.to_string())?;
    }
    crate::account_check::mark_passed();
    Ok(())
}

async fn alliance_dna_def() -> Result<DnaDef, String> {
    let bundle = try_happ_bundle().map_err(|e| e.to_string())?;
    crate::utils::holochain::role_dna_def(&bundle, &"alliance".into())
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "The app bundle has no alliance role".to_string())
}

struct RuntimeConductor {
    runtime: Runtime,
    manifest: AppManifest,
    agent_key: AgentPubKey,
    alliance: DnaDef,
    joining_service_url: String,
    metadata_path: PathBuf,
}

fn record_restored(
    metadata_path: &Path,
    network: &ReleaseNetwork,
    joining_service_url: &str,
) -> std::io::Result<()> {
    crate::joining::record_network_metadata(
        metadata_path,
        &network.installed_app_id,
        &network.name,
        Some(&network.dna_hash.to_string()),
        Some(joining_service_url),
    )
}

impl Conductor for RuntimeConductor {
    async fn installed(&self) -> Result<Option<ReleaseApp>, String> {
        let apps = self.runtime.list_apps().await.map_err(|e| e.to_string())?;
        Ok(release::release_app(&apps, &self.alliance))
    }

    fn display_name(&self, app_id: &str) -> String {
        crate::joining::display_name_at(&self.metadata_path, app_id)
    }

    async fn release(&self) -> Result<ReleaseNetwork, RestoreFailure> {
        let info = release::read_info(&self.joining_service_url)
            .await
            .map_err(|e| {
                tracing::warn!(target: "unyt::runtime", "the restore cannot read the release network: {e}");
                RestoreFailure::Unreachable
            })?;
        release::release_network(&info, &self.alliance, &crate::get_version()).map_err(|e| {
            tracing::error!(target: "unyt::runtime", "the restore cannot install the release network: {e}");
            RestoreFailure::Install
        })
    }

    async fn install(&self, network: ReleaseNetwork) -> Result<(), String> {
        let payload =
            release::restore_payload(&network, &self.agent_key, &self.manifest, HAPP_BYTES)?;
        record_restored(&self.metadata_path, &network, &self.joining_service_url)
            .map_err(|e| e.to_string())?;
        let runtime = self.runtime.clone();
        detached(async move { runtime.install_app(payload).await.map(|_| ()) }).await
    }

    async fn enable(&self, app: ReleaseApp) -> Result<(), String> {
        let runtime = self.runtime.clone();
        detached(async move { runtime.enable_app(app.installed_app_id).await.map(|_| ()) }).await
    }

    async fn uninstall(&self, app: ReleaseApp) -> Result<(), String> {
        let runtime = self.runtime.clone();
        detached(async move { runtime.uninstall_app(app.installed_app_id).await }).await
    }

    async fn check(&self, app: ReleaseApp) -> Verdict {
        let caller = RuntimeCaller::new(self.runtime.clone(), app.installed_app_id);
        // The restore rebuilt the chain in this run, so each attempt compares with its own read.
        attempt(&[(caller, app.cell_id)], &FirstSeqs::default()).await
    }

    async fn grant(&self, app: ReleaseApp) -> Result<(), String> {
        let (runtime, app_id, cell_id) = (self.runtime.clone(), app.installed_app_id, app.cell_id);
        detached(async move {
            let grants = runtime.list_capability_grants(app_id, false).await?;
            match grant::missing_participant_grant(&grants, cell_id) {
                Some(grant) => runtime.grant_zome_call_capability(grant).await.map(|_| ()),
                None => Ok(()),
            }
        })
        .await
    }
}

/// Each change runs to its end on its own task. A change that gives no answer in time
/// still goes on while the failure screen waits for Try again and nothing polls it, and a
/// change dropped part way can stay half done.
async fn detached<E: std::fmt::Debug + Send + 'static>(
    change: impl Future<Output = Result<(), E>> + Send + 'static,
) -> Result<(), String> {
    tokio::spawn(change)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:?}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_auth_server_of_this_release_admits_a_restore_of_a_network_not_installed() {
        use Admission::*;
        let answers = [
            (HcAuthStatus::Authorized, Restore, Restore, Restore),
            (HcAuthStatus::NotRegistered, NewInstall, AuthScreen, Restore),
            (HcAuthStatus::Pending, NewInstall, AuthScreen, Restore),
            (HcAuthStatus::Blocked, AuthScreen, AuthScreen, Restore),
            (
                HcAuthStatus::Failed("down".into()),
                Unreachable,
                Unreachable,
                Unreachable,
            ),
        ];
        for (answer, not_installed, not_installed_after_return, installed) in answers {
            assert_eq!(
                admission(&answer, false, false),
                not_installed,
                "{answer:?}"
            );
            assert_eq!(
                admission(&answer, false, true),
                not_installed_after_return,
                "{answer:?}"
            );
            assert_eq!(admission(&answer, true, false), installed, "{answer:?}");
            assert_eq!(admission(&answer, true, true), installed, "{answer:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_press_restarts_unless_holochain_refused_the_disable_and_the_mark_went() {
        let waiting = || {
            let dir = tempfile::tempdir().unwrap();
            marker::write_marker(dir.path(), &marker::RestoreMarker::default()).unwrap();
            dir
        };
        let join_fresh = |dir: &Path| marker::read_marker(dir).unwrap().unwrap().join_fresh;

        let dir = waiting();
        assert!(press_join_fresh(dir.path(), async { Ok(()) }).await.is_ok());
        assert!(join_fresh(dir.path()));

        let dir = waiting();
        let no_answer = std::future::pending();
        assert!(press_join_fresh(dir.path(), no_answer).await.is_ok());
        assert!(join_fresh(dir.path()));

        let dir = waiting();
        let refused = async { Err("app not found".to_string()) };
        let pressed = press_join_fresh(dir.path(), refused).await;
        assert!(
            matches!(&pressed, Err(CommandError::Failed(e)) if e.contains("app not found")),
            "{pressed:?}"
        );
        assert!(!join_fresh(dir.path()));

        let dir = waiting();
        let marker_file = marker::marker_path(dir.path());
        let refused_and_unwritable = async {
            std::fs::remove_file(&marker_file).unwrap();
            std::fs::create_dir(&marker_file).unwrap();
            Err("app not found".to_string())
        };
        assert!(press_join_fresh(dir.path(), refused_and_unwritable)
            .await
            .is_ok());
    }

    #[test]
    fn a_restored_network_has_the_metadata_of_a_join() {
        let data = tempfile::tempdir().unwrap();
        let path = data.path().join("network_metadata.json");
        let network = release::release_network(
            &release::tests::info("seed-alpha"),
            &release::tests::alliance(),
            "1.0",
        )
        .unwrap();

        record_restored(&path, &network, "https://join.example").unwrap();

        let metadata: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let entry = &metadata[&network.installed_app_id];
        assert_eq!(entry["display_name"], "Alpha Net");
        assert_eq!(entry["joining_service_url"], "https://join.example");
        assert_eq!(entry["dna_hash"], network.dna_hash.to_string());
    }
}
