//! Keystore restore: a first start lands the keystore of a backup instead of creating one.

use std::path::{Path, PathBuf};

use holochain::prelude::AgentPubKey;
use secrecy::SecretString;
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_fs::FilePath;

use crate::account_restore::marker::{remove_marker, write_marker, RestoreMarker};
use crate::agent_key_backup::flag::{flag_root, write_flag};
use crate::agent_key_backup::local_path;
use crate::runtime::boot::identity::{cleanup_partial, land_keystore, AUTH_KEY, LAIR_CONFIG};

pub(crate) mod backup_file;
pub(crate) mod lair_config;
mod staged;

use backup_file::{check_backup, read_capped, Refusal, ValidBackup};
use staged::{check_passphrase, remove_staging, stage, PassphraseCheck};

#[derive(Default)]
pub struct RestoreSession(tokio::sync::Mutex<SessionState>);

#[derive(Default)]
struct SessionState {
    chosen: Option<FilePath>,
    pending: Option<PendingRestore>,
}

impl SessionState {
    fn discard(&mut self) {
        if let Some(pending) = self.pending.take() {
            remove_staging(&pending.holochain_dir);
        }
    }
}

/// An accepted backup, kept with its staged copy until a restore or a discard.
struct PendingRestore {
    backup: ValidBackup,
    holochain_dir: PathBuf,
    /// Set once the passphrase opened the staged keystore and passed the key test.
    passphrase: Option<SecretString>,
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
    Accepted { needs_passphrase: bool },
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum PassphraseOutcome {
    Accepted,
    WrongPassphrase,
    Refused { reason: Refusal },
}

pub fn remove_staging_at_start() {
    if let Some(holochain_dir) = crate::runtime::boot::holochain::stable_holochain_dir() {
        remove_staging(&holochain_dir);
    }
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
        .add_filter("Unyt keystore backup", &["zip"])
        .blocking_pick_file()
    else {
        return Ok(ChooseOutcome::Cancelled);
    };
    let file_name = chosen_file_name(&chosen);
    let mut session = session.0.lock().await;
    session.discard();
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
    session.discard();
    let chosen = session.chosen.clone().ok_or("No backup file is chosen")?;
    let bytes = read_chosen(&app_handle, chosen)?;
    let checked = tauri::async_runtime::spawn_blocking(move || check_backup(&bytes))
        .await
        .map_err(|e| format!("The backup check stopped: {e}"))?;
    let backup = match checked {
        Ok(backup) => backup,
        Err(reason) => {
            session.chosen = None;
            return Ok(ReadOutcome::Refused { reason });
        }
    };
    let holochain_dir = crate::runtime::boot::holochain::holochain_dir();
    stage(&holochain_dir, &backup).map_err(|e| {
        remove_staging(&holochain_dir);
        format!("Cannot stage the backup: {e}")
    })?;
    let lands_here = backup
        .lair_config
        .for_data_root(&holochain_dir)
        .inspect_err(|e| {
            tracing::warn!(target: "unyt::runtime", "a backup is refused as Damaged: its lair configuration does not move here: {e}")
        })
        .is_ok();
    let empty = SecretString::new(String::new());
    let check = if lands_here {
        check_passphrase(&holochain_dir, &backup, &empty).await
    } else {
        PassphraseCheck::Damaged
    };
    let (needs_passphrase, passphrase) = match check {
        PassphraseCheck::Accepted => (false, Some(empty)),
        PassphraseCheck::Wrong => (true, None),
        PassphraseCheck::Damaged => {
            remove_staging(&holochain_dir);
            session.chosen = None;
            return Ok(ReadOutcome::Refused {
                reason: Refusal::Damaged,
            });
        }
    };
    session.pending = Some(PendingRestore {
        backup,
        holochain_dir,
        passphrase,
    });
    Ok(ReadOutcome::Accepted { needs_passphrase })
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
        .and_then(read_capped)
        .map_err(|e| format!("Cannot read the backup file: {e}"))
}

#[tauri::command]
pub async fn check_backup_passphrase(
    session: State<'_, RestoreSession>,
    passphrase: SecretString,
) -> Result<PassphraseOutcome, String> {
    let mut session = session.0.lock().await;
    let pending = session.pending.as_mut().ok_or("No backup is accepted")?;
    match check_passphrase(&pending.holochain_dir, &pending.backup, &passphrase).await {
        PassphraseCheck::Accepted => {
            pending.passphrase = Some(passphrase);
            Ok(PassphraseOutcome::Accepted)
        }
        PassphraseCheck::Wrong => Ok(PassphraseOutcome::WrongPassphrase),
        PassphraseCheck::Damaged => {
            session.discard();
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
    session.discard();
    session.chosen = None;
    Ok(())
}

/// An error means the keystore did not land, and the staged copy stays for a retry. Once
/// it lands, the conductor start reports through the runtime status, as unlock does.
#[tauri::command]
pub async fn restore_account(
    app_handle: AppHandle,
    session: State<'_, RestoreSession>,
) -> Result<(), String> {
    let _start = crate::runtime::boot::lair::KEYSTORE_START.lock().await;
    let mut session = session.0.lock().await;
    let pending = match session.pending.take() {
        Some(pending) if pending.passphrase.is_some() => pending,
        other => {
            session.pending = other;
            return Err("No backup with an accepted passphrase is pending".to_string());
        }
    };
    let authenticated = crate::runtime::boot::holochain::joining_service_url().is_some();
    if let Err(e) = land_pending(&pending, flag_root().as_deref(), authenticated) {
        tracing::error!(target: "unyt::runtime", "the restored keystore did not land: {e}");
        session.pending = Some(pending);
        return Err(format!("The keystore did not land: {e}"));
    }
    session.chosen = None;
    drop(session);

    if let Err(e) = crate::runtime::boot::lair::boot_conductor(
        &app_handle,
        pending.holochain_dir,
        pending.passphrase,
        crate::runtime::boot::lair::Start::Restore,
    )
    .await
    {
        tracing::error!(target: "unyt::runtime", "the restored keystore landed but the conductor did not start: {e}");
    }
    Ok(())
}

/// Files an earlier landing left without a configuration are no keystore, so they go
/// first. A flag that fails to write is logged, as in an export.
fn land_pending(
    pending: &PendingRestore,
    flag_root: Option<&Path>,
    authenticated: bool,
) -> std::io::Result<()> {
    if pending.holochain_dir.join(LAIR_CONFIG).try_exists()? {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "this version already has a keystore",
        ));
    }
    let leftovers = cleanup_partial(&pending.holochain_dir);
    if !leftovers.is_empty() {
        return Err(not_removed(&leftovers));
    }
    land(&pending.holochain_dir, &pending.backup, authenticated)?;
    remove_staging(&pending.holochain_dir);
    if let Some(app_root) = flag_root {
        let agent_key = AgentPubKey::from(pending.backup.manifest.agent_key.clone());
        if let Err(e) = write_flag(app_root, &agent_key) {
            tracing::error!(target: "unyt::runtime", "the keystore is restored but its backup flag is not: {e}");
        }
    }
    Ok(())
}

pub(crate) fn not_removed(leftovers: &[PathBuf]) -> std::io::Error {
    let paths: Vec<String> = leftovers.iter().map(|p| p.display().to_string()).collect();
    std::io::Error::other(format!("cannot remove {}", paths.join(", ")))
}

/// In an authenticated build, writes the restore marker first, and lands the account key
/// as the hc-auth key, which the runtime then reuses. The configuration is renamed into
/// place last. A failure before that rename removes every landed file, then the marker. A
/// landed file that cannot be removed keeps the marker.
fn land(holochain_dir: &Path, backup: &ValidBackup, authenticated: bool) -> std::io::Result<()> {
    std::fs::create_dir_all(holochain_dir)?;
    let mut files: Vec<_> = backup
        .files
        .iter()
        .filter(|(name, _)| *name != LAIR_CONFIG)
        .cloned()
        .collect();
    let marked = if authenticated {
        let agent_key = AgentPubKey::from(backup.manifest.agent_key.clone());
        files.push((AUTH_KEY, agent_key.to_string().into_bytes()));
        write_marker(holochain_dir, &RestoreMarker::default())
    } else {
        Ok(())
    };
    let landed = marked
        .and_then(|()| backup.lair_config.for_data_root(holochain_dir))
        .and_then(|config| land_keystore(holochain_dir, &files, config.as_bytes()));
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account_restore::marker::{marker_path, read_marker};
    use crate::agent_key_backup::flag::BackupFlag;
    use crate::agent_key_backup::keystore_backup_zip;
    use crate::runtime::boot::identity::{LAIR_CONFIG_INCOMING, LAIR_STORE, STORE_SIDECARS};
    use lair_keystore::dependencies::lair_keystore_api::prelude::*;
    use tauri_plugin_holochain::vec_to_locked;

    const PASSPHRASE: &str = "correct horse";

    fn secret(text: &str) -> SecretString {
        SecretString::new(text.to_string())
    }

    /// A keystore as the app keeps it in `dir`, holding the hc-auth key: a seed that is
    /// not exportable, as `new_sign_keypair_random` makes it. Returns that key.
    async fn keystore_with_auth_key(dir: &Path, passphrase: &str) -> AgentPubKey {
        let config = lair_config::tests::lair_config(dir, passphrase.as_bytes()).await;
        std::fs::write(dir.join(LAIR_CONFIG), config.to_string()).unwrap();
        let (_keystore, client) =
            staged::open_in_process(config, vec_to_locked(passphrase.as_bytes().to_vec()))
                .await
                .unwrap();
        let seed = client
            .new_seed("hc-auth".into(), None, false)
            .await
            .unwrap();
        let key = AgentPubKey::from_raw_32(seed.ed25519_pub_key.0.to_vec());
        std::fs::write(dir.join(AUTH_KEY), key.to_string()).unwrap();
        key
    }

    /// A keystore whose only row names a key in its lookup column but holds the seed of
    /// another key. Lair keeps the column out of reach, so this writes it with the store
    /// key lair 0.7.1 derives in `SqlPool::new_sync`. Returns the key of the column.
    async fn keystore_with_a_row_that_signs_as_another_key(
        dir: &Path,
        passphrase: &str,
    ) -> AgentPubKey {
        use lair_keystore::dependencies::lair_keystore_api::in_proc_keystore::InProcKeystore;
        use lair_keystore::dependencies::lair_keystore_api::lair_store::traits::AsLairStoreFactory;
        use lair_keystore::dependencies::rusqlite::OptionalExtension;
        use lair_keystore::dependencies::{rusqlite, sodoken};
        use std::sync::{Arc, Mutex};

        type Unlock = Arc<Mutex<Option<SharedSizedLockedArray<32>>>>;
        struct Capture(LairStoreFactory, Unlock);
        impl AsLairStoreFactory for Capture {
            fn connect_to_store(
                &self,
                unlock_secret: SharedSizedLockedArray<32>,
            ) -> futures::future::BoxFuture<'static, LairResult<LairStore>> {
                *self.1.lock().unwrap() = Some(unlock_secret.clone());
                self.0 .0.connect_to_store(unlock_secret)
            }
        }

        let config = lair_config::tests::lair_config(dir, passphrase.as_bytes()).await;
        std::fs::write(dir.join(LAIR_CONFIG), config.to_string()).unwrap();
        let unlock = Unlock::default();
        let store =
            lair_keystore::create_sql_pool_factory(&config.store_file, &config.database_salt);
        let keystore = InProcKeystore::new(
            Arc::new(config.clone()),
            LairStoreFactory(Arc::new(Capture(store, unlock.clone()))),
            vec_to_locked(passphrase.as_bytes().to_vec()),
        )
        .await
        .unwrap();
        let client = keystore.new_client().await.unwrap();
        let held = client.new_seed("held".into(), None, false).await.unwrap();

        let unlock = unlock.lock().unwrap().take().unwrap();
        let mut store_key = [0; 32];
        sodoken::kdf::derive_from_key(
            &mut store_key,
            142,
            b"DbKSecKy",
            &unlock.lock().unwrap().lock(),
        )
        .unwrap();
        let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02X}")).collect::<String>();
        let db = rusqlite::Connection::open(&config.store_file).unwrap();
        for pragma in [
            format!(r#"PRAGMA key = "x'{}'";"#, hex(&store_key)),
            format!(
                r#"PRAGMA cipher_salt = "x'{}'";"#,
                hex(&*config.database_salt.0)
            ),
            "PRAGMA cipher_compatibility = 4;".into(),
            "PRAGMA cipher_plaintext_header_size = 32;".into(),
        ] {
            db.query_row(&pragma, [], |_| Ok(())).optional().unwrap();
        }
        let named = AgentPubKey::from_raw_32(vec![9; 32]);
        let moved = db
            .execute(
                "UPDATE lair_keystore SET ed25519_pub_key = ?1 WHERE ed25519_pub_key = ?2",
                [named.get_raw_32(), &held.ed25519_pub_key[..]],
            )
            .unwrap();
        assert_eq!(moved, 1);
        named
    }

    async fn accepted(source: &Path, holochain_dir: &Path, passphrase: &str) -> ValidBackup {
        let agent = keystore_with_auth_key(source, passphrase).await;
        let backup = check_backup(&keystore_backup_zip(source, &agent).unwrap()).unwrap();
        stage(holochain_dir, &backup).unwrap();
        backup
    }

    fn listing(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_non_exportable_key_survives_export_landing_and_signing() {
        let source = tempfile::tempdir().unwrap();
        let device = tempfile::tempdir().unwrap();
        let holochain_dir = device.path().join("1.0").join("holochain");
        let backup = accepted(source.path(), &holochain_dir, PASSPHRASE).await;
        assert_eq!(
            check_passphrase(&holochain_dir, &backup, &secret(PASSPHRASE)).await,
            PassphraseCheck::Accepted
        );
        let agent = AgentPubKey::from(backup.manifest.agent_key.clone());
        let pending = PendingRestore {
            backup,
            holochain_dir: holochain_dir.clone(),
            passphrase: Some(secret(PASSPHRASE)),
        };
        source.close().unwrap();

        land_pending(&pending, Some(device.path()), true).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&holochain_dir)
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o700);
        }

        let config = LairServerConfigInner::from_bytes(
            &std::fs::read(holochain_dir.join(LAIR_CONFIG)).unwrap(),
        )
        .unwrap();
        assert_eq!(config.store_file, holochain_dir.join(LAIR_STORE));
        let (_keystore, client) =
            staged::open_in_process(config, vec_to_locked(PASSPHRASE.as_bytes().to_vec()))
                .await
                .unwrap();
        let mut raw = [0; 32];
        raw.copy_from_slice(agent.get_raw_32());
        let signature = client
            .sign_by_pub_key(raw.into(), None, b"after the restore".to_vec().into())
            .await
            .unwrap();
        let public: Ed25519PubKey = raw.into();
        assert!(
            public
                .verify_detached(signature, b"after the restore".to_vec().into())
                .await
        );
        assert!(
            client
                .export_seed_by_tag("hc-auth".into(), [0; 32].into(), [0; 32].into(), None)
                .await
                .is_err(),
            "the restored key stays non-exportable"
        );

        assert_eq!(
            read_marker(&holochain_dir),
            Ok(Some(RestoreMarker::default()))
        );
        assert_eq!(
            std::fs::read_to_string(holochain_dir.join(AUTH_KEY)).unwrap(),
            agent.to_string(),
            "the runtime takes the account key as its hc-auth key"
        );
        let flag: BackupFlag = serde_json::from_slice(
            &std::fs::read(device.path().join("agent-key-backup.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(AgentPubKey::from(flag.agent_key), agent);
        assert!(!staged::staging_dir(&holochain_dir).exists());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_passphrase_is_accepted_wrong_or_the_key_test_finds_damage() {
        let source = tempfile::tempdir().unwrap();
        let holochain_dir = tempfile::tempdir().unwrap();
        let backup = accepted(source.path(), holochain_dir.path(), PASSPHRASE).await;
        let check = |passphrase: &'static str| {
            let backup = &backup;
            let dir = holochain_dir.path();
            async move { check_passphrase(dir, backup, &secret(passphrase)).await }
        };
        assert_eq!(check("").await, PassphraseCheck::Wrong);
        assert_eq!(check("wrong horse").await, PassphraseCheck::Wrong);
        assert_eq!(check(PASSPHRASE).await, PassphraseCheck::Accepted);

        damage_staged_store(holochain_dir.path());
        assert_eq!(check("wrong horse").await, PassphraseCheck::Wrong);
        assert_eq!(check(PASSPHRASE).await, PassphraseCheck::Damaged);
        stage(holochain_dir.path(), &backup).unwrap();

        let mut unknown_key = backup;
        unknown_key.manifest.agent_key = AgentPubKey::from_raw_32(vec![9; 32]).into();
        assert_eq!(
            check_passphrase(holochain_dir.path(), &unknown_key, &secret(PASSPHRASE)).await,
            PassphraseCheck::Damaged
        );

        let crafted = tempfile::tempdir().unwrap();
        let named = keystore_with_a_row_that_signs_as_another_key(crafted.path(), PASSPHRASE).await;
        let backup = check_backup(&keystore_backup_zip(crafted.path(), &named).unwrap()).unwrap();
        stage(holochain_dir.path(), &backup).unwrap();
        assert_eq!(
            check_passphrase(holochain_dir.path(), &backup, &secret(PASSPHRASE)).await,
            PassphraseCheck::Damaged,
            "a row whose blob signs as another key than its column names"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_keystore_with_no_passphrase_opens_with_the_empty_one_unless_its_store_is_damaged() {
        let source = tempfile::tempdir().unwrap();
        let holochain_dir = tempfile::tempdir().unwrap();
        let backup = accepted(source.path(), holochain_dir.path(), "").await;
        assert_eq!(
            check_passphrase(holochain_dir.path(), &backup, &secret("")).await,
            PassphraseCheck::Accepted
        );

        damage_staged_store(holochain_dir.path());
        assert_eq!(
            check_passphrase(holochain_dir.path(), &backup, &secret("")).await,
            PassphraseCheck::Damaged
        );
    }

    /// The write-ahead log holds every page of a new store, so it goes too.
    fn damage_staged_store(holochain_dir: &Path) {
        let staging = staged::staging_dir(holochain_dir);
        std::fs::write(staging.join(LAIR_STORE), b"not a database").unwrap();
        for sidecar in STORE_SIDECARS {
            let _ = std::fs::remove_file(staging.join(sidecar));
        }
    }

    fn pending(backup: ValidBackup, holochain_dir: &Path) -> PendingRestore {
        PendingRestore {
            backup,
            holochain_dir: holochain_dir.to_path_buf(),
            passphrase: Some(secret("")),
        }
    }

    /// The configuration write follows a link into a directory that does not exist.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_failure_before_the_config_rename_leaves_nothing_behind() {
        let source = tempfile::tempdir().unwrap();
        let holochain_dir = tempfile::tempdir().unwrap();
        let backup = accepted(source.path(), holochain_dir.path(), "").await;
        remove_staging(holochain_dir.path());
        std::os::unix::fs::symlink(
            holochain_dir.path().join("missing/config"),
            holochain_dir.path().join(LAIR_CONFIG_INCOMING),
        )
        .unwrap();

        assert!(land(holochain_dir.path(), &backup, true).is_err());

        assert_eq!(listing(holochain_dir.path()), Vec::<String>::new());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_landed_file_that_cannot_be_removed_keeps_the_marker() {
        let source = tempfile::tempdir().unwrap();
        let holochain_dir = tempfile::tempdir().unwrap();
        let backup = accepted(source.path(), holochain_dir.path(), "").await;
        remove_staging(holochain_dir.path());
        std::fs::create_dir(holochain_dir.path().join(LAIR_CONFIG_INCOMING)).unwrap();

        let error = land(holochain_dir.path(), &backup, true)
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
        let source = tempfile::tempdir().unwrap();
        let holochain_dir = tempfile::tempdir().unwrap();
        let mut backup = accepted(source.path(), holochain_dir.path(), "").await;
        backup
            .files
            .retain(|(name, _)| !STORE_SIDECARS.contains(name));
        std::fs::write(holochain_dir.path().join(STORE_SIDECARS[0]), "ORPHAN").unwrap();

        land_pending(&pending(backup, holochain_dir.path()), None, false).unwrap();

        assert!(!holochain_dir.path().join(STORE_SIDECARS[0]).exists());
        assert!(holochain_dir.path().join(LAIR_CONFIG).exists());
        assert!(
            !marker_path(holochain_dir.path()).exists(),
            "an open build writes no marker"
        );
        assert!(
            !holochain_dir.path().join(AUTH_KEY).exists(),
            "and no hc-auth key"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_keystore_already_on_this_version_is_never_landed_over() {
        let source = tempfile::tempdir().unwrap();
        let holochain_dir = tempfile::tempdir().unwrap();
        let backup = accepted(source.path(), holochain_dir.path(), "").await;
        std::fs::write(holochain_dir.path().join(LAIR_CONFIG), "EXISTING").unwrap();
        std::fs::write(holochain_dir.path().join(LAIR_STORE), "EXISTING").unwrap();

        assert!(land_pending(&pending(backup, holochain_dir.path()), None, true).is_err());

        assert_eq!(
            std::fs::read(holochain_dir.path().join(LAIR_STORE)).unwrap(),
            b"EXISTING"
        );
        assert!(!marker_path(holochain_dir.path()).exists());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_discard_deletes_the_staged_copy() {
        let source = tempfile::tempdir().unwrap();
        let holochain_dir = tempfile::tempdir().unwrap();
        let backup = accepted(source.path(), holochain_dir.path(), "").await;
        assert!(staged::staging_dir(holochain_dir.path()).exists());
        let mut session = SessionState {
            chosen: None,
            pending: Some(PendingRestore {
                backup,
                holochain_dir: holochain_dir.path().to_path_buf(),
                passphrase: None,
            }),
        };

        session.discard();

        assert!(session.pending.is_none());
        assert!(!staged::staging_dir(holochain_dir.path()).exists());
    }

    #[test]
    fn a_chosen_file_is_named_by_its_path_or_its_uri() {
        let path = FilePath::Path(PathBuf::from(
            "/home/ana/unyt-keystore-backup-2026-11-11.zip",
        ));
        assert_eq!(
            chosen_file_name(&path),
            "unyt-keystore-backup-2026-11-11.zip"
        );
        let uri = |text: &str| FilePath::Url(tauri::Url::parse(text).unwrap());
        assert_eq!(
            chosen_file_name(&uri("content://com.android.externalstorage.documents/document/primary%3ADownload%2Fbackup.zip")),
            "primary:Download/backup.zip".rsplit('/').next().unwrap()
        );
        assert_eq!(
            chosen_file_name(&uri(
                "content://com.android.providers.downloads.documents/document/msf%3A34"
            )),
            "msf:34"
        );
    }
}
