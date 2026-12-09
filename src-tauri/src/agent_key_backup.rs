use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};

use holochain::prelude::AgentPubKey;
use tauri::AppHandle;
use tauri_plugin_fs::FilePath;

use crate::command_error::CommandError;
use crate::keystore_restore::lair_config::for_backup;
use crate::runtime::boot::identity::{snapshot_keystore, KeystoreFile, AUTH_KEY, LAIR_CONFIG};
use crate::utils::holochain::try_runtime;
use crate::utils::owner_only;

pub mod file;
pub mod flag;
pub mod manifest;

use flag::{flag_root, write_flag};
use manifest::{BackupManifest, MANIFEST};

pub const OLD_FORMAT_HEADER: &[u8; 9] = b"UNYT_KEY1";

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum ExportOutcome {
    Saved { file_name: String },
    Cancelled,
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

/// The zip adds no encryption: lair already encrypts the store under the unlock
/// passphrase, which may be empty.
#[tauri::command]
pub async fn export_agent_key(app_handle: AppHandle) -> Result<ExportOutcome, CommandError> {
    let keystore_dir = &crate::runtime::boot::lair::unlocked_keystore()
        .map_err(CommandError::Keystore)?
        .dir;
    let agent_key = current_agent_key(&app_handle).map_err(CommandError::Keystore)?;
    let proposed_name = format!(
        "unyt-keystore-backup-{}.zip",
        chrono::Local::now().format("%Y-%m-%d")
    );
    let Some(target) = save_target(&app_handle, &proposed_name) else {
        return Ok(ExportOutcome::Cancelled);
    };
    let zip = keystore_backup_zip(keystore_dir, &agent_key)?;
    let file_name = file_name(&target).unwrap_or(proposed_name);
    finish_export(
        |zip| save(&app_handle, target, zip),
        &zip,
        flag_root().as_deref(),
        &agent_key,
        file_name,
    )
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
        .add_filter("Unyt keystore backup", &["zip"])
        .blocking_save_file()
}

fn save_path_override(debug_build: bool, value: Option<OsString>) -> Option<PathBuf> {
    value
        .filter(|value| debug_build && !value.is_empty())
        .map(PathBuf::from)
}

/// A flag that fails to write is logged and the backup still counts as saved:
/// `backup_status` then reports from the previous flag.
fn finish_export(
    write: impl FnOnce(&[u8]) -> std::io::Result<()>,
    zip: &[u8],
    flag_root: Option<&Path>,
    agent_key: &AgentPubKey,
    file_name: String,
) -> Result<ExportOutcome, CommandError> {
    write(zip).map_err(|e| CommandError::Write(format!("Failed to write the backup: {e}")))?;
    if let Some(root) = flag_root {
        if let Err(e) = write_flag(root, agent_key) {
            tracing::error!(target: "unyt::runtime", "the backup is saved but its flag is not: {e}");
        }
    }
    Ok(ExportOutcome::Saved { file_name })
}

/// The path of a file the dialog returned. An Android content URI has none.
pub fn local_path(target: &FilePath) -> Option<PathBuf> {
    target.clone().into_path().ok()
}

fn file_name(target: &FilePath) -> Option<String> {
    local_path(target)?.file_name()?.to_str().map(str::to_owned)
}

/// A content URI is written in place, so only a path gets the atomic write.
fn save(app_handle: &AppHandle, target: FilePath, zip: &[u8]) -> std::io::Result<()> {
    if let Some(path) = local_path(&target) {
        return write_owner_only(&path, zip);
    }
    use tauri_plugin_fs::{FsExt, OpenOptions};
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    let mut file = app_handle.fs().open(target, options)?;
    file.write_all(zip)?;
    file.sync_all()
}

/// The hc-auth key file stays out: a landing in an authenticated build writes it from
/// `agent_key`.
pub fn keystore_backup_zip(
    keystore_dir: &Path,
    agent_key: &AgentPubKey,
) -> Result<Vec<u8>, CommandError> {
    let mut files = snapshot_keystore(keystore_dir)
        .map_err(CommandError::Keystore)?
        .into_iter()
        .filter(|(name, _)| *name != AUTH_KEY)
        .map(|(name, bytes)| match name {
            LAIR_CONFIG => for_backup(&bytes)
                .map(|config| (name, config.into_bytes()))
                .map_err(|e| CommandError::Keystore(format!("{LAIR_CONFIG}: {e}"))),
            _ => Ok((name, bytes)),
        })
        .collect::<Result<Vec<KeystoreFile>, _>>()?;
    let manifest = serde_json::to_vec_pretty(&BackupManifest::new(agent_key.clone()))
        .map_err(|e| e.to_string())?;
    files.push((MANIFEST, manifest));
    zip_files(&files).map_err(|e| CommandError::Failed(format!("Failed to build the backup: {e}")))
}

pub fn zip_files(files: &[KeystoreFile]) -> zip::result::ZipResult<Vec<u8>> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let stored =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, bytes) in files {
        zip.start_file(*name, stored)?;
        zip.write_all(bytes)?;
    }
    Ok(zip.finish()?.into_inner())
}

/// Writes through a synced sibling file renamed over `path`, so a failed write leaves
/// any earlier file whole.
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
    if written.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    written
}

/// The app has no process plugin, so a window quits through this command.
#[tauri::command]
pub fn quit_app(app_handle: AppHandle) {
    tracing::info!(target: "unyt::runtime", "quit_app: exiting");
    app_handle.exit(0);
}

#[cfg(test)]
mod tests {
    use super::flag::{BackupFlag, FLAG_FILE};
    use super::*;
    use crate::keystore_restore::lair_config::tests::{is_path_field, lair_config};
    use crate::runtime::boot::identity::{LAIR_STORE, STORE_SIDECARS};
    use lair_keystore::dependencies::lair_keystore_api::prelude::LairServerConfigInner;

    fn agent() -> AgentPubKey {
        AgentPubKey::from_raw_32(vec![1; 32])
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
    async fn a_backup_zip_stores_the_keystore_and_names_only_the_account_key_and_no_path() {
        let home = tempfile::Builder::new().prefix("ana-").tempdir().unwrap();
        let dir = home
            .path()
            .join("co.unyt.unyt-app")
            .join("1.0")
            .join("holochain");
        std::fs::create_dir_all(&dir).unwrap();
        let config = lair_config(&dir, b"").await.to_string();
        let keystore = [
            (LAIR_CONFIG, config.as_str()),
            (LAIR_STORE, "STORE"),
            (STORE_SIDECARS[0], "WAL"),
            (STORE_SIDECARS[1], "SHM"),
        ];
        for (name, bytes) in keystore {
            std::fs::write(dir.join(name), bytes).unwrap();
        }
        std::fs::write(dir.join(AUTH_KEY), agent().to_string()).unwrap();

        assert!(matches!(
            keystore_backup_zip(&dir.join("missing"), &agent()),
            Err(CommandError::Keystore(_))
        ));
        let zip = keystore_backup_zip(&dir, &agent()).unwrap();

        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(zip)).unwrap();
        let mut entries = std::collections::BTreeMap::new();
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            assert_eq!(entry.compression(), zip::CompressionMethod::Stored);
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut entry, &mut bytes).unwrap();
            entries.insert(entry.name().unwrap().into_owned(), bytes);
        }
        let manifest: serde_json::Value =
            serde_json::from_slice(&entries.remove(MANIFEST).unwrap()).unwrap();
        assert_eq!(
            manifest,
            serde_json::json!({
                "format": "unyt-keystore-backup",
                "version": 1,
                "agent_key": agent().to_string(),
            })
        );
        let saved = String::from_utf8(entries.remove(LAIR_CONFIG).unwrap()).unwrap();
        let expected: std::collections::BTreeMap<String, Vec<u8>> = keystore[1..]
            .iter()
            .map(|(name, bytes)| (name.to_string(), bytes.as_bytes().to_vec()))
            .collect();
        assert_eq!(entries, expected);

        let source = dir.canonicalize().unwrap();
        for part in source
            .iter()
            .chain(dir.iter())
            .filter_map(|part| part.to_str())
        {
            assert!(part.len() < 4 || !saved.contains(part), "{part} in {saved}");
        }
        let unchanged = |text: &str| -> Vec<String> {
            text.lines()
                .filter(|line| !is_path_field(line))
                .map(str::to_owned)
                .collect()
        };
        assert_eq!(unchanged(&saved), unchanged(&config));
        let saved = LairServerConfigInner::from_bytes(saved.as_bytes()).unwrap();
        assert_eq!(saved.store_file, PathBuf::from("/keystore/store_file"));
        assert_eq!(saved.pid_file, PathBuf::from("/keystore/pid_file"));
        let server_key = saved.get_server_pub_key().unwrap();
        assert_eq!(
            saved.connection_url.as_str(),
            format!("unix:///keystore/socket?k={server_key}")
        );
    }

    #[test]
    fn only_a_debug_build_saves_to_the_path_in_the_environment() {
        let path = Some(OsString::from("/tmp/backup.zip"));
        assert_eq!(
            save_path_override(true, path.clone()),
            Some(PathBuf::from("/tmp/backup.zip"))
        );
        assert_eq!(save_path_override(false, path), None, "a release build");
        assert_eq!(save_path_override(true, Some(OsString::new())), None);
        assert_eq!(save_path_override(true, None), None);
    }

    #[test]
    fn a_failed_write_leaves_the_earlier_file_whole() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("backup.zip");
        let partial = dir.path().join("backup.zip.partial");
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
        }
    }

    fn saved_flag(root: &Path) -> Option<BackupFlag> {
        let bytes = std::fs::read(root.join(FLAG_FILE)).ok()?;
        Some(serde_json::from_slice(&bytes).unwrap())
    }

    #[test]
    fn the_flag_is_written_before_saved_returns() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("backup.zip");

        let outcome = finish_export(
            |zip| write_owner_only(&target, zip),
            b"ZIP",
            Some(dir.path()),
            &agent(),
            "backup.zip".to_string(),
        );

        assert_eq!(
            outcome,
            Ok(ExportOutcome::Saved {
                file_name: "backup.zip".to_string()
            })
        );
        assert_eq!(std::fs::read(&target).unwrap(), b"ZIP");
        assert_eq!(
            saved_flag(dir.path()),
            Some(BackupFlag {
                agent_key: agent().into()
            })
        );
    }

    #[test]
    fn a_flag_that_fails_to_write_still_returns_saved() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("backup.zip");
        let missing_root = dir.path().join("missing");

        let outcome = finish_export(
            |zip| write_owner_only(&target, zip),
            b"ZIP",
            Some(&missing_root),
            &agent(),
            "backup.zip".to_string(),
        );

        assert!(matches!(outcome, Ok(ExportOutcome::Saved { .. })));
        assert_eq!(std::fs::read(&target).unwrap(), b"ZIP");
        assert_eq!(saved_flag(&missing_root), None);
    }

    #[test]
    fn a_backup_that_fails_to_write_is_an_error_and_flags_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let outcome = finish_export(
            |_| Err(std::io::Error::other("disk full")),
            b"ZIP",
            Some(dir.path()),
            &agent(),
            "backup.zip".to_string(),
        );
        assert!(matches!(outcome, Err(CommandError::Write(e)) if e.contains("disk full")));
        assert_eq!(saved_flag(dir.path()), None);
    }

    #[test]
    fn only_a_content_uri_is_written_through_plugin_fs() {
        let uri = FilePath::Url(
            tauri::Url::parse(
                "content://com.android.externalstorage.documents/document/primary%3Abackup.zip",
            )
            .unwrap(),
        );
        assert_eq!(local_path(&uri), None);
        assert_eq!(file_name(&uri), None);

        let path = FilePath::Path(PathBuf::from("/home/ana/backup.zip"));
        assert_eq!(
            local_path(&path),
            Some(PathBuf::from("/home/ana/backup.zip"))
        );
        assert_eq!(file_name(&path).as_deref(), Some("backup.zip"));
        let file_url = FilePath::Url(tauri::Url::parse("file:///home/ana/backup.zip").unwrap());
        assert_eq!(
            local_path(&file_url),
            Some(PathBuf::from("/home/ana/backup.zip"))
        );
    }
}
