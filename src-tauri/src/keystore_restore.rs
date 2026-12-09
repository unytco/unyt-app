//! Keystore restore: a first start builds its keystore around the account key of a backup.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use holochain::prelude::AgentPubKey;
use lair_keystore::dependencies::hc_seed_bundle::SharedSizedLockedArray;
use lair_keystore::dependencies::lair_keystore_api::in_proc_keystore::InProcKeystore;
use lair_keystore::dependencies::lair_keystore_api::prelude::{LairResult, LairServerConfigInner};
use secrecy::SecretString;
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_fs::FilePath;

use crate::account_restore::marker::{remove_marker, write_marker, RestoreMarker};
use crate::agent_key_backup::file::{self, Backup, Refusal, UnlockFailure};
use crate::agent_key_backup::flag::{flag_root, write_flag};
use crate::agent_key_backup::local_path;
use crate::runtime::boot::identity::{
    cleanup_partial, land_keystore, AUTH_KEY, LAIR_CONFIG, LAIR_STORE, STORE_SIDECARS,
};
use crate::runtime::boot::lair::locked_passphrase;
use crate::utils::owner_only;

/// `DEVICE_SEED_LAIR_TAG` of holochain-conductor-runtime 0.2.0, which
/// tauri-plugin-holochain does not re-export.
const DEVICE_SEED_TAG: &str = "device-seed";

#[derive(Default)]
pub struct RestoreSession(tokio::sync::Mutex<SessionState>);

#[derive(Default)]
struct SessionState {
    chosen: Option<FilePath>,
    pending: Option<PendingRestore>,
}

struct PendingRestore {
    backup: Backup,
    accepted: Option<Accepted>,
}

struct Accepted {
    seed: SharedSizedLockedArray<32>,
    passphrase: SecretString,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum ChooseOutcome {
    Cancelled,
    Chosen { file_name: String },
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum ReadOutcome {
    Refused { reason: Refusal },
    Accepted,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum PassphraseOutcome {
    Accepted,
    WrongPassphrase,
    Refused { reason: Refusal },
}

#[tauri::command]
pub async fn choose_keystore_backup(
    app_handle: AppHandle,
    session: State<'_, RestoreSession>,
) -> Result<ChooseOutcome, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(chosen) = app_handle
        .dialog()
        .file()
        .add_filter("Unyt agent key backup", &[file::EXTENSION])
        .blocking_pick_file()
    else {
        return Ok(ChooseOutcome::Cancelled);
    };
    let file_name = chosen_file_name(&chosen);
    let mut session = session.0.lock().await;
    session.pending = None;
    session.chosen = Some(chosen);
    Ok(ChooseOutcome::Chosen { file_name })
}

/// The name of a path, or the last segment of a URI. An Android content URI names no
/// file, so its last segment is the document id of the provider, which often ends in
/// the name.
fn chosen_file_name(chosen: &FilePath) -> String {
    if let Some(name) =
        local_path(chosen).and_then(|path| path.file_name().map(|n| n.to_os_string()))
    {
        return name.to_string_lossy().into_owned();
    }
    let FilePath::Url(url) = chosen else {
        return String::new();
    };
    let segment = url
        .path_segments()
        .and_then(|mut segments| segments.next_back())
        .unwrap_or_default();
    let decoded = percent_encoding::percent_decode_str(segment).decode_utf8_lossy();
    decoded.rsplit('/').next().unwrap_or_default().to_string()
}

#[tauri::command]
pub async fn read_keystore_backup(
    app_handle: AppHandle,
    session: State<'_, RestoreSession>,
) -> Result<ReadOutcome, String> {
    let mut session = session.0.lock().await;
    session.pending = None;
    let chosen = session.chosen.clone().ok_or("No backup file is chosen")?;
    match file::read(&read_chosen(&app_handle, chosen)?) {
        Ok(backup) => {
            session.pending = Some(PendingRestore {
                backup,
                accepted: None,
            });
            Ok(ReadOutcome::Accepted)
        }
        Err(reason) => {
            session.chosen = None;
            Ok(ReadOutcome::Refused { reason })
        }
    }
}

/// An Android content URI has no path, so tauri-plugin-fs opens it through the
/// ContentResolver.
fn read_chosen(app_handle: &AppHandle, chosen: FilePath) -> Result<Vec<u8>, String> {
    use tauri_plugin_fs::{FsExt, OpenOptions};
    let mut options = OpenOptions::new();
    options.read(true);
    app_handle
        .fs()
        .open(chosen, options)
        .and_then(file::read_capped)
        .map_err(|e| format!("Cannot read the backup file: {e}"))
}

#[tauri::command]
pub async fn check_backup_passphrase(
    session: State<'_, RestoreSession>,
    passphrase: SecretString,
) -> Result<PassphraseOutcome, String> {
    let mut session = session.0.lock().await;
    let pending = session.pending.as_mut().ok_or("No backup is accepted")?;
    pending.accepted = None;
    match pending.backup.unlock(locked_passphrase(&passphrase)).await {
        Ok(seed) => {
            pending.accepted = Some(Accepted { seed, passphrase });
            Ok(PassphraseOutcome::Accepted)
        }
        Err(UnlockFailure::WrongPassphrase) => Ok(PassphraseOutcome::WrongPassphrase),
        Err(UnlockFailure::Damaged) => {
            session.pending = None;
            session.chosen = None;
            Ok(PassphraseOutcome::Refused {
                reason: Refusal::Damaged,
            })
        }
    }
}

#[tauri::command]
pub async fn discard_pending_restore(session: State<'_, RestoreSession>) -> Result<(), String> {
    let mut session = session.0.lock().await;
    session.pending = None;
    session.chosen = None;
    Ok(())
}

/// An error means the keystore did not land, and the accepted backup stays for a retry.
/// Once it lands, the conductor start reports through the runtime status, as unlock does.
#[tauri::command]
pub async fn restore_account(
    app_handle: AppHandle,
    session: State<'_, RestoreSession>,
) -> Result<(), String> {
    let _start = crate::runtime::boot::lair::KEYSTORE_START.lock().await;
    let mut session = session.0.lock().await;
    let (backup, accepted) = match session.pending.take() {
        Some(PendingRestore {
            backup,
            accepted: Some(accepted),
        }) => (backup, accepted),
        other => {
            session.pending = other;
            return Err("No backup with an accepted passphrase is pending".to_string());
        }
    };
    let holochain_dir = crate::runtime::boot::holochain::holochain_dir();
    let authenticated = crate::runtime::boot::holochain::joining_service_url().is_some();
    let landed = land_pending(
        &holochain_dir,
        backup.agent_key(),
        &accepted,
        flag_root().as_deref(),
        authenticated,
    )
    .await;
    if let Err(e) = landed {
        tracing::error!(target: "unyt::runtime", "the restored keystore did not land: {e}");
        session.pending = Some(PendingRestore {
            backup,
            accepted: Some(accepted),
        });
        return Err(format!("The keystore did not land: {e}"));
    }
    session.chosen = None;
    drop(session);
    let Accepted { seed, passphrase } = accepted;
    drop(seed);

    if let Err(e) = crate::runtime::boot::lair::boot_conductor(
        &app_handle,
        holochain_dir,
        Some(passphrase),
        crate::runtime::boot::lair::Start::Restore,
    )
    .await
    {
        tracing::error!(target: "unyt::runtime", "the restored keystore landed but the conductor did not start: {e}");
    }
    Ok(())
}

/// Files an earlier landing left without a configuration are no keystore, so they go
/// first.
async fn land_pending(
    holochain_dir: &Path,
    agent_key: &AgentPubKey,
    accepted: &Accepted,
    flag_root: Option<&Path>,
    authenticated: bool,
) -> std::io::Result<()> {
    if holochain_dir.join(LAIR_CONFIG).try_exists()? {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "this version already has a keystore",
        ));
    }
    let leftovers = cleanup_partial(holochain_dir);
    if !leftovers.is_empty() {
        return Err(not_removed(&leftovers));
    }
    land(holochain_dir, agent_key, accepted, authenticated).await?;
    if let Some(app_root) = flag_root {
        if let Err(e) = write_flag(app_root, agent_key) {
            tracing::error!(target: "unyt::runtime", "the keystore is restored but its backup flag is not: {e}");
        }
    }
    Ok(())
}

pub(crate) fn not_removed(leftovers: &[PathBuf]) -> std::io::Error {
    let paths: Vec<String> = leftovers.iter().map(|p| p.display().to_string()).collect();
    std::io::Error::other(format!("cannot remove {}", paths.join(", ")))
}

/// A failure removes every landed file, then the marker. A file that cannot be removed
/// keeps the marker.
async fn land(
    holochain_dir: &Path,
    agent_key: &AgentPubKey,
    accepted: &Accepted,
    authenticated: bool,
) -> std::io::Result<()> {
    owner_only::create_dir_all(holochain_dir)?;
    let marked = if authenticated {
        write_marker(holochain_dir, &RestoreMarker::default())
    } else {
        Ok(())
    };
    let landed = match marked {
        Ok(()) => new_keystore(holochain_dir, agent_key, accepted, authenticated).await,
        Err(e) => Err(e),
    };
    let Err(e) = landed else {
        return Ok(());
    };
    let leftovers = cleanup_partial(holochain_dir);
    if !leftovers.is_empty() {
        return Err(std::io::Error::other(format!(
            "{e}, and {}",
            not_removed(&leftovers)
        )));
    }
    remove_marker(holochain_dir).map_err(|marker_err| {
        std::io::Error::other(format!("{e}, and cannot remove {marker_err}"))
    })?;
    Err(e)
}

/// SQLite gives the sidecars of a store the mode of its file, so the store is created
/// owner-only before lair opens it.
async fn new_keystore(
    holochain_dir: &Path,
    agent_key: &AgentPubKey,
    accepted: &Accepted,
    authenticated: bool,
) -> std::io::Result<()> {
    let passphrase = locked_passphrase(&accepted.passphrase);
    let config = LairServerConfigInner::new(holochain_dir, passphrase.clone())
        .await
        .map_err(std::io::Error::other)?;
    owner_only::write_synced(&config.store_file, &[])?;
    insert_device_seed(&config, accepted.seed.clone(), passphrase)
        .await
        .map_err(std::io::Error::other)?;
    sync_store(holochain_dir)?;
    let auth_key = authenticated.then(|| (AUTH_KEY, agent_key.to_string().into_bytes()));
    land_keystore(
        holochain_dir,
        auth_key.as_slice(),
        config.to_string().as_bytes(),
    )
}

/// Lair commits with `synchronous = NORMAL`, so the seed can sit unsynced in the WAL.
fn sync_store(holochain_dir: &Path) -> std::io::Result<()> {
    for name in [LAIR_STORE, STORE_SIDECARS[0]] {
        match std::fs::OpenOptions::new()
            .write(true)
            .open(holochain_dir.join(name))
        {
            Ok(file) => file.sync_all()?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// Every connection to the store closes when the keystore drops, before the
/// configuration lands.
async fn insert_device_seed(
    config: &LairServerConfigInner,
    seed: SharedSizedLockedArray<32>,
    passphrase: lair_keystore::dependencies::hc_seed_bundle::SharedLockedArray,
) -> LairResult<()> {
    let store = lair_keystore::create_sql_pool_factory(&config.store_file, &config.database_salt);
    let keystore = InProcKeystore::new(Arc::new(config.clone()), store, passphrase).await?;
    keystore
        .store()
        .await?
        .insert_seed(seed, DEVICE_SEED_TAG.into(), true)
        .await?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::account_restore::marker::marker_path;
    use crate::agent_key_backup::file::tests::seed_and_key;
    use crate::agent_key_backup::tests::{secret, PASSPHRASE};
    use crate::runtime::boot::identity::LAIR_CONFIG_INCOMING;

    fn accepted() -> (AgentPubKey, Accepted) {
        let (seed, key) = seed_and_key();
        let accepted = Accepted {
            seed,
            passphrase: secret(PASSPHRASE),
        };
        (key, accepted)
    }

    pub(crate) async fn land_backup(
        backup: &[u8],
        passphrase: &str,
        holochain_dir: &Path,
        flag_root: &Path,
        authenticated: bool,
    ) {
        let backup = file::read(backup).unwrap();
        let accepted = Accepted {
            seed: backup
                .unlock(locked_passphrase(&secret(passphrase)))
                .await
                .unwrap(),
            passphrase: secret(passphrase),
        };
        land_pending(
            holochain_dir,
            backup.agent_key(),
            &accepted,
            Some(flag_root),
            authenticated,
        )
        .await
        .unwrap();
    }

    fn listing(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// The configuration write follows a link into a directory that does not exist.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_failure_before_the_config_rename_leaves_nothing_behind() {
        let holochain_dir = tempfile::tempdir().unwrap();
        let (key, accepted) = accepted();
        std::os::unix::fs::symlink(
            holochain_dir.path().join("missing/config"),
            holochain_dir.path().join(LAIR_CONFIG_INCOMING),
        )
        .unwrap();

        assert!(land(holochain_dir.path(), &key, &accepted, true)
            .await
            .is_err());

        assert_eq!(listing(holochain_dir.path()), Vec::<String>::new());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_landed_file_that_cannot_be_removed_keeps_the_marker() {
        let holochain_dir = tempfile::tempdir().unwrap();
        let (key, accepted) = accepted();
        std::fs::create_dir(holochain_dir.path().join(LAIR_CONFIG_INCOMING)).unwrap();

        let error = land(holochain_dir.path(), &key, &accepted, true)
            .await
            .unwrap_err()
            .to_string();

        assert!(error.contains(LAIR_CONFIG_INCOMING), "{error}");
        assert_eq!(
            listing(holochain_dir.path()),
            ["account-restore.json", LAIR_CONFIG_INCOMING]
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn files_an_earlier_landing_left_go_before_a_landing() {
        let holochain_dir = tempfile::tempdir().unwrap();
        let (key, accepted) = accepted();
        std::fs::write(holochain_dir.path().join(AUTH_KEY), "ORPHAN").unwrap();

        land_pending(holochain_dir.path(), &key, &accepted, None, false)
            .await
            .unwrap();

        assert!(holochain_dir.path().join(LAIR_CONFIG).exists());
        assert!(
            !holochain_dir.path().join(AUTH_KEY).exists(),
            "an open build lands no hc-auth key"
        );
        assert!(!marker_path(holochain_dir.path()).exists(), "and no marker");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_keystore_already_on_this_version_is_never_landed_over() {
        let holochain_dir = tempfile::tempdir().unwrap();
        let (key, accepted) = accepted();
        std::fs::write(holochain_dir.path().join(LAIR_CONFIG), "EXISTING").unwrap();
        std::fs::write(holochain_dir.path().join(LAIR_STORE), "EXISTING").unwrap();

        assert!(
            land_pending(holochain_dir.path(), &key, &accepted, None, true)
                .await
                .is_err()
        );

        assert_eq!(
            std::fs::read(holochain_dir.path().join(LAIR_STORE)).unwrap(),
            b"EXISTING"
        );
        assert!(!marker_path(holochain_dir.path()).exists());
    }

    #[test]
    fn a_chosen_file_is_named_by_its_path_or_its_uri() {
        let path = FilePath::Path(PathBuf::from(
            "/home/ana/unyt-agent-key-v1-2026-12-08.unytkey",
        ));
        assert_eq!(
            chosen_file_name(&path),
            "unyt-agent-key-v1-2026-12-08.unytkey"
        );
        let uri = |text: &str| FilePath::Url(tauri::Url::parse(text).unwrap());
        assert_eq!(
            chosen_file_name(&uri("content://com.android.externalstorage.documents/document/primary%3ADownload%2Fbackup.unytkey")),
            "primary:Download/backup.unytkey".rsplit('/').next().unwrap()
        );
        assert_eq!(
            chosen_file_name(&uri(
                "content://com.android.providers.downloads.documents/document/msf%3A34"
            )),
            "msf:34"
        );
    }
}
