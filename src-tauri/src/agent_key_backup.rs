use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};

use holochain::prelude::AgentPubKey;
use secrecy::{ExposeSecret, SecretString};
use tauri::AppHandle;
use tauri_plugin_fs::FilePath;
use tauri_plugin_holochain::vec_to_locked;

use crate::command_error::CommandError;
use crate::runtime::boot::lair::locked_passphrase;
use crate::utils::holochain::try_runtime;
use crate::utils::owner_only;

pub mod file;
pub mod flag;
mod store;

use flag::{flag_root, write_flag};
use store::{OpenFailure, Store};

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum ExportOutcome {
    Saved { file_name: String },
    Cancelled,
    WrongPassphrase,
}

/// A debug build saves an export here instead of asking, because a smoke test cannot
/// drive the native save dialog.
const SAVE_PATH_VAR: &str = "UNYT_BACKUP_SAVE_PATH";

pub fn current_agent_key(app_handle: &AppHandle) -> Result<AgentPubKey, String> {
    let runtime = try_runtime(app_handle)?;
    agent_key_of(
        runtime.is_hc_auth_configured(),
        runtime.hc_auth_agent_key(),
        runtime.device_agent_key(),
    )
}

/// An authenticated build has no hc-auth key only when the hc-auth flow failed at start.
fn agent_key_of(
    authenticated: bool,
    hc_auth_key: Option<AgentPubKey>,
    device_key: AgentPubKey,
) -> Result<AgentPubKey, String> {
    match hc_auth_key {
        Some(key) => Ok(key),
        None if authenticated => {
            Err("The hc-auth flow did not load the account key at start".into())
        }
        None => Ok(device_key),
    }
}

#[tauri::command]
pub async fn export_agent_key(
    app_handle: AppHandle,
    passphrase: SecretString,
) -> Result<ExportOutcome, CommandError> {
    let keystore =
        crate::runtime::boot::lair::unlocked_keystore().map_err(CommandError::Keystore)?;
    let agent_key = current_agent_key(&app_handle).map_err(CommandError::Keystore)?;
    tauri::async_runtime::spawn_blocking(move || {
        export(
            &keystore.dir,
            keystore.has_passphrase,
            &agent_key,
            &passphrase,
            |proposed_name, file| save(&app_handle, proposed_name, file),
            flag_root().as_deref(),
        )
    })
    .await
    .map_err(|e| CommandError::Failed(format!("The export stopped: {e}")))?
}

/// The store opens before the save dialog, so a wrong passphrase saves nothing. The key is
/// marked exportable and the flag written only once the file is saved.
fn export(
    holochain_dir: &Path,
    has_passphrase: bool,
    agent_key: &AgentPubKey,
    passphrase: &SecretString,
    save: impl FnOnce(&str, &[u8]) -> std::io::Result<Option<String>>,
    flag_root: Option<&Path>,
) -> Result<ExportOutcome, CommandError> {
    if passphrase.expose_secret().is_empty() {
        return Ok(ExportOutcome::WrongPassphrase);
    }
    let backup_passphrase = locked_passphrase(passphrase);
    let store_passphrase = if has_passphrase {
        backup_passphrase.clone()
    } else {
        vec_to_locked(vec![])
    };
    let store = match Store::open(holochain_dir, &store_passphrase) {
        Ok(store) => store,
        Err(OpenFailure::WrongPassphrase) => return Ok(ExportOutcome::WrongPassphrase),
        Err(OpenFailure::Keystore(e)) => return Err(CommandError::Keystore(e)),
    };
    let seed = store.seed(agent_key).map_err(CommandError::Keystore)?;
    let backup = file::write(&seed, agent_key, &backup_passphrase)
        .map_err(|e| CommandError::Failed(format!("Failed to make the backup: {e}")))?;
    drop(seed);
    let proposed_name = file::proposed_name(chrono::Local::now().date_naive());
    let Some(file_name) = save(&proposed_name, &backup)
        .map_err(|e| CommandError::Write(format!("Failed to write the backup: {e}")))?
    else {
        return Ok(ExportOutcome::Cancelled);
    };
    if let Err(e) = store.set_exportable(agent_key) {
        tracing::error!(target: "unyt::runtime", "the backup is saved but its key is not marked exportable: {e}");
    }
    if let Some(root) = flag_root {
        if let Err(e) = write_flag(root, agent_key) {
            tracing::error!(target: "unyt::runtime", "the backup is saved but its flag is not: {e}");
        }
    }
    Ok(ExportOutcome::Saved { file_name })
}

/// `None` when the dialog is cancelled.
fn save(
    app_handle: &AppHandle,
    proposed_name: &str,
    file: &[u8],
) -> std::io::Result<Option<String>> {
    let Some(target) = save_target(app_handle, proposed_name) else {
        return Ok(None);
    };
    write_target(app_handle, &target, file)?;
    Ok(Some(
        file_name(&target).unwrap_or_else(|| proposed_name.to_string()),
    ))
}

fn save_target(app_handle: &AppHandle, proposed_name: &str) -> Option<FilePath> {
    let debug_build = cfg!(debug_assertions);
    if let Some(path) = save_path_override(debug_build, std::env::var_os(SAVE_PATH_VAR)) {
        return Some(FilePath::Path(path));
    }
    use tauri_plugin_dialog::DialogExt;
    app_handle
        .dialog()
        .file()
        .set_title("Export Agent Key")
        .set_file_name(proposed_name)
        .add_filter("Unyt agent key backup", &[file::EXTENSION])
        .blocking_save_file()
}

fn save_path_override(debug_build: bool, value: Option<OsString>) -> Option<PathBuf> {
    value
        .filter(|value| debug_build && !value.is_empty())
        .map(PathBuf::from)
}

/// The path of a file the dialog returned. An Android content URI has none.
pub fn local_path(target: &FilePath) -> Option<PathBuf> {
    target.clone().into_path().ok()
}

fn file_name(target: &FilePath) -> Option<String> {
    local_path(target)?.file_name()?.to_str().map(str::to_owned)
}

/// A content URI is written in place, so only a path gets the atomic write.
fn write_target(app_handle: &AppHandle, target: &FilePath, file: &[u8]) -> std::io::Result<()> {
    if let Some(path) = local_path(target) {
        return write_owner_only(&path, file);
    }
    use tauri_plugin_fs::{FsExt, OpenOptions};
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    let mut handle = app_handle.fs().open(target.clone(), options)?;
    handle.write_all(file)?;
    handle.sync_all()
}

/// Writes through a synced sibling file renamed over `path`, so a failed write leaves
/// any earlier file whole. Once the rename is done the file is replaced, so a folder that
/// does not sync after it is logged, not returned.
pub fn write_owner_only(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut partial = path.as_os_str().to_owned();
    partial.push(".partial");
    let partial = PathBuf::from(partial);
    match std::fs::remove_file(&partial) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let written = owner_only::file_options()
        .create_new(true)
        .open(&partial)
        .and_then(|mut file| {
            file.write_all(bytes)?;
            file.sync_all()
        })
        .and_then(|()| std::fs::rename(&partial, path));
    if let Err(e) = written {
        let _ = std::fs::remove_file(&partial);
        return Err(e);
    }
    if let Err(e) = sync_folder(path) {
        tracing::warn!(target: "unyt::runtime", "{} is written but its folder is not synced: {e}", path.display());
    }
    Ok(())
}

/// The rename survives a power loss only once its folder is synced. Windows cannot open a
/// folder as a file.
fn sync_folder(path: &Path) -> std::io::Result<()> {
    match path.parent() {
        Some(folder) if cfg!(unix) => std::fs::File::open(folder)?.sync_all(),
        _ => Ok(()),
    }
}

/// The app has no process plugin, so a window quits through this command.
#[tauri::command]
pub fn quit_app(app_handle: AppHandle) {
    tracing::info!(target: "unyt::runtime", "quit_app: exiting");
    app_handle.exit(0);
}

#[cfg(test)]
pub(crate) mod tests {
    use super::flag::{BackupFlag, FLAG_FILE};
    use super::*;
    use crate::agent_key_backup::file::tests::{key_of, locked};
    use crate::runtime::boot::identity::{AUTH_KEY, LAIR_CONFIG, STORE_SIDECARS};
    use holochain_keystore::MetaLairClient;
    use lair_keystore::dependencies::hc_seed_bundle::PwHashLimits;
    use lair_keystore::dependencies::lair_keystore_api::in_proc_keystore::InProcKeystore;
    use lair_keystore::dependencies::lair_keystore_api::prelude::*;
    use std::sync::Arc;

    pub const PASSPHRASE: &str = "correct horse";

    fn agent() -> AgentPubKey {
        AgentPubKey::from_raw_32(vec![1; 32])
    }

    pub fn secret(text: &str) -> SecretString {
        SecretString::new(text.to_string())
    }

    /// A keystore as the app makes it, its lair still running: an exportable device seed and
    /// an unexportable hc-auth key from `new_sign_keypair_random`.
    pub async fn running_keystore(dir: &Path, passphrase: &str) -> (MetaLairClient, AgentPubKey) {
        std::fs::create_dir_all(dir).unwrap();
        let config = PwHashLimits::Minimum
            .with_exec(|| LairServerConfigInner::new(dir, locked(passphrase.as_bytes())))
            .await
            .unwrap();
        std::fs::write(dir.join(LAIR_CONFIG), config.to_string()).unwrap();
        let lair = holochain_keystore::lair_keystore::spawn_lair_keystore_in_proc(
            &dir.join(LAIR_CONFIG),
            locked(passphrase.as_bytes()),
        )
        .await
        .unwrap();
        lair.lair_client()
            .new_seed("device-seed".into(), None, true)
            .await
            .unwrap();
        let account = lair.new_sign_keypair_random().await.unwrap();
        (lair, account)
    }

    /// A lair started over `dir`, with nothing cached from before.
    pub async fn fresh_lair(dir: &Path, passphrase: &str) -> (InProcKeystore, LairClient) {
        let config =
            LairServerConfigInner::from_bytes(&std::fs::read(dir.join(LAIR_CONFIG)).unwrap())
                .unwrap();
        let store =
            lair_keystore::create_sql_pool_factory(&config.store_file, &config.database_salt);
        let keystore = InProcKeystore::new(Arc::new(config), store, locked(passphrase.as_bytes()))
            .await
            .unwrap();
        let client = keystore.new_client().await.unwrap();
        (keystore, client)
    }

    pub async fn seed_entry(client: &LairClient, key: &AgentPubKey) -> (Arc<str>, SeedInfo) {
        client
            .list_entries()
            .await
            .unwrap()
            .into_iter()
            .find_map(|entry| match entry {
                LairEntryInfo::Seed { tag, seed_info }
                    if seed_info.ed25519_pub_key[..] == key.get_raw_32()[..] =>
                {
                    Some((tag, seed_info))
                }
                _ => None,
            })
            .unwrap()
    }

    pub async fn export_by_tag(client: &LairClient, tag: Arc<str>) -> LairResult<()> {
        let LairEntryInfo::Seed { seed_info, .. } = client.get_entry("device-seed".into()).await?
        else {
            panic!("the device seed is not a seed");
        };
        let x25519 = seed_info.x25519_pub_key;
        client
            .export_seed_by_tag(tag, x25519.clone(), x25519, None)
            .await
            .map(|_| ())
    }

    async fn exportable(dir: &Path, passphrase: &str, key: &AgentPubKey) -> bool {
        let (_keystore, client) = fresh_lair(dir, passphrase).await;
        seed_entry(&client, key).await.1.exportable
    }

    pub async fn backup_key(bytes: &[u8], passphrase: &str) -> AgentPubKey {
        let seed = file::read(bytes)
            .unwrap()
            .unlock(locked(passphrase.as_bytes()))
            .await
            .unwrap();
        let key = key_of(&mut seed.lock().unwrap());
        key
    }

    fn account_row(dir: &Path, key: &AgentPubKey) -> Box<[u8]> {
        let store = Store::open(dir, &locked(PASSPHRASE.as_bytes()))
            .ok()
            .unwrap();
        store.entry(key).unwrap().encode().unwrap()
    }

    fn saved_flag(root: &Path) -> Option<BackupFlag> {
        let bytes = std::fs::read(root.join(FLAG_FILE)).ok()?;
        Some(serde_json::from_slice(&bytes).unwrap())
    }

    #[test]
    fn an_authenticated_build_names_no_account_key_without_its_hc_auth_key() {
        let device = AgentPubKey::from_raw_32(vec![2; 32]);
        assert_eq!(
            agent_key_of(true, Some(agent()), device.clone()),
            Ok(agent())
        );
        assert!(agent_key_of(true, None, device.clone()).is_err());
        assert_eq!(agent_key_of(false, None, device.clone()), Ok(device));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_backup_saved_beside_the_running_lair_lands_a_keystore_of_the_account_key() {
        let device = tempfile::tempdir().unwrap();
        let dir = device.path().join("holochain");
        let (lair, account) = running_keystore(&dir, PASSPHRASE).await;
        let (tag, _) = seed_entry(&lair.lair_client(), &account).await;
        assert!(export_by_tag(&lair.lair_client(), tag.clone())
            .await
            .is_err());
        let today = chrono::Local::now().date_naive().format("%Y-%m-%d");
        let target = device.path().join("saved.unytkey");

        let outcome = tokio::task::block_in_place(|| {
            export(
                &dir,
                true,
                &account,
                &secret(PASSPHRASE),
                |proposed_name, file| {
                    assert_eq!(proposed_name, format!("unyt-agent-key-v1-{today}.unytkey"));
                    write_owner_only(&target, file)?;
                    Ok(Some("saved.unytkey".into()))
                },
                Some(device.path()),
            )
        });

        assert_eq!(
            outcome,
            Ok(ExportOutcome::Saved {
                file_name: "saved.unytkey".into()
            })
        );
        assert_eq!(
            backup_key(&std::fs::read(&target).unwrap(), PASSPHRASE).await,
            account
        );
        assert_eq!(
            saved_flag(device.path()),
            Some(BackupFlag {
                agent_key: account.clone().into()
            })
        );
        let (_keystore, fresh) = fresh_lair(&dir, PASSPHRASE).await;
        export_by_tag(&fresh, tag).await.unwrap();
        assert!(
            signs_as(&lair, &account).await,
            "the running lair still signs"
        );

        let new_device = tempfile::tempdir().unwrap();
        let landed = new_device.path().join("1.0").join("holochain");
        let backup = std::fs::read(&target).unwrap();
        crate::keystore_restore::tests::land_backup(
            &backup,
            PASSPHRASE,
            &landed,
            new_device.path(),
            true,
        )
        .await;

        #[cfg(target_os = "linux")]
        assert!(
            std::fs::read_dir("/proc/self/fd")
                .unwrap()
                .filter_map(|fd| std::fs::read_link(fd.unwrap().path()).ok())
                .all(|file| !file.starts_with(&landed)),
            "no connection to the store outlives the landing"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&landed), 0o700);
            assert!(landed.join(STORE_SIDECARS[0]).exists());
            for file in std::fs::read_dir(&landed).unwrap() {
                let path = file.unwrap().path();
                assert_eq!(mode(&path), 0o600, "{}", path.display());
            }
        }
        assert_eq!(
            std::fs::read_to_string(landed.join(AUTH_KEY)).unwrap(),
            account.to_string()
        );
        assert!(crate::account_restore::marker::marker_path(&landed).exists());
        assert_eq!(
            saved_flag(new_device.path()),
            Some(BackupFlag {
                agent_key: account.clone().into()
            })
        );
        let restored = holochain_keystore::lair_keystore::spawn_lair_keystore_in_proc(
            &landed.join(LAIR_CONFIG),
            locked(PASSPHRASE.as_bytes()),
        )
        .await
        .unwrap();
        assert!(signs_as(&restored, &account).await);
        let (tag, device_seed) = seed_entry(&restored.lair_client(), &account).await;
        assert_eq!(&*tag, "device-seed");
        assert!(device_seed.exportable);
        export_by_tag(&restored.lair_client(), tag).await.unwrap();
    }

    async fn signs_as(lair: &MetaLairClient, key: &AgentPubKey) -> bool {
        let message: Arc<[u8]> = b"signed".to_vec().into();
        let signature = lair.sign(key.clone(), message.clone()).await.unwrap();
        let mut raw = [0; 32];
        raw.copy_from_slice(key.get_raw_32());
        Ed25519PubKey::from(raw)
            .verify_detached(Ed25519Signature::from(signature.0), message)
            .await
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_store_changes_only_once_a_backup_is_saved_and_only_the_first_time() {
        let device = tempfile::tempdir().unwrap();
        let dir = device.path().join("holochain");
        let (_lair, account) = running_keystore(&dir, PASSPHRASE).await;
        let target = device.path().join("saved.unytkey");
        let run = |passphrase: &str, save: &dyn Fn(&[u8]) -> std::io::Result<Option<String>>| {
            tokio::task::block_in_place(|| {
                export(
                    &dir,
                    true,
                    &account,
                    &secret(passphrase),
                    |_, file| save(file),
                    Some(device.path()),
                )
            })
        };
        let unchanged = account_row(&dir, &account);

        let outcome = run("wrong horse", &|_| {
            panic!("a wrong passphrase reaches the save")
        });
        assert_eq!(outcome, Ok(ExportOutcome::WrongPassphrase));
        assert_eq!(run(PASSPHRASE, &|_| Ok(None)), Ok(ExportOutcome::Cancelled));
        let outcome = run(PASSPHRASE, &|_| Err(std::io::Error::other("disk full")));
        assert!(matches!(outcome, Err(CommandError::Write(e)) if e.contains("disk full")));
        assert_eq!(account_row(&dir, &account), unchanged);
        assert!(!exportable(&dir, PASSPHRASE, &account).await);
        assert_eq!(saved_flag(device.path()), None);

        let save = |file: &[u8]| write_owner_only(&target, file).map(|()| Some("saved".into()));
        assert!(matches!(
            run(PASSPHRASE, &save),
            Ok(ExportOutcome::Saved { .. })
        ));
        let first = std::fs::read(&target).unwrap();
        let exported = account_row(&dir, &account);
        assert!(matches!(
            run(PASSPHRASE, &save),
            Ok(ExportOutcome::Saved { .. })
        ));
        let second = std::fs::read(&target).unwrap();

        assert_eq!(account_row(&dir, &account), exported);
        assert_ne!(first, second);
        assert_eq!(backup_key(&first, PASSPHRASE).await, account);
        assert_eq!(backup_key(&second, PASSPHRASE).await, account);
        assert!(exportable(&dir, PASSPHRASE, &account).await);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_keystore_without_a_passphrase_saves_under_the_one_given_even_when_the_flag_fails() {
        let device = tempfile::tempdir().unwrap();
        let dir = device.path().join("holochain");
        let (_lair, account) = running_keystore(&dir, "").await;
        let target = device.path().join("saved.unytkey");
        let missing_root = device.path().join("missing");
        let run = |passphrase: &str| {
            tokio::task::block_in_place(|| {
                export(
                    &dir,
                    false,
                    &account,
                    &secret(passphrase),
                    |_, file| write_owner_only(&target, file).map(|()| Some("saved".into())),
                    Some(&missing_root),
                )
            })
        };

        assert_eq!(run(""), Ok(ExportOutcome::WrongPassphrase));
        assert!(!target.exists());
        assert!(matches!(run("chosen"), Ok(ExportOutcome::Saved { .. })));
        assert_eq!(
            backup_key(&std::fs::read(&target).unwrap(), "chosen").await,
            account
        );
        assert!(exportable(&dir, "", &account).await);
        assert_eq!(saved_flag(&missing_root), None);
    }

    #[test]
    fn only_a_debug_build_saves_to_the_path_in_the_environment() {
        let path = Some(OsString::from("/tmp/backup.unytkey"));
        assert_eq!(
            save_path_override(true, path.clone()),
            Some(PathBuf::from("/tmp/backup.unytkey"))
        );
        assert_eq!(save_path_override(false, path), None, "a release build");
        assert_eq!(save_path_override(true, Some(OsString::new())), None);
        assert_eq!(save_path_override(true, None), None);
    }

    #[test]
    fn a_failed_write_leaves_the_earlier_file_whole() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("backup.unytkey");
        let partial = dir.path().join("backup.unytkey.partial");
        std::fs::write(&path, "EARLIER").unwrap();
        std::fs::create_dir(&partial).unwrap();
        assert!(write_owner_only(&path, b"LATER").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"EARLIER");

        std::fs::remove_dir(&partial).unwrap();
        write_owner_only(&path, b"LATER").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"LATER");
        assert!(!partial.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);

            let folder_mode = |mode| {
                std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(mode)).unwrap()
            };
            folder_mode(0o300);
            let unsynced = write_owner_only(&path, b"LAST");
            folder_mode(0o700);
            assert!(
                unsynced.is_ok(),
                "a rename whose folder does not open to sync"
            );
            assert_eq!(std::fs::read(&path).unwrap(), b"LAST");
        }
    }

    #[test]
    fn only_a_content_uri_is_written_through_plugin_fs() {
        let uri = FilePath::Url(
            tauri::Url::parse(
                "content://com.android.externalstorage.documents/document/primary%3Abackup.unytkey",
            )
            .unwrap(),
        );
        assert_eq!(local_path(&uri), None);
        assert_eq!(file_name(&uri), None);

        let path = FilePath::Path(PathBuf::from("/home/ana/backup.unytkey"));
        assert_eq!(
            local_path(&path),
            Some(PathBuf::from("/home/ana/backup.unytkey"))
        );
        assert_eq!(file_name(&path).as_deref(), Some("backup.unytkey"));
        let file_url = FilePath::Url(tauri::Url::parse("file:///home/ana/backup.unytkey").unwrap());
        assert_eq!(
            local_path(&file_url),
            Some(PathBuf::from("/home/ana/backup.unytkey"))
        );
    }
}
