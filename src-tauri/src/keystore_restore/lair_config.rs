use std::io;
use std::path::{Path, PathBuf};

use lair_keystore::dependencies::lair_keystore_api::{
    config::LairServerSignatureFallback, dependencies::url::Url, prelude::*,
};

use crate::runtime::boot::identity::LAIR_STORE;

const PID_FILE: &str = "pid_file";

/// A backup names this root in place of the data root that saved it, which can hold the
/// OS user name.
const BACKUP_ROOT: &str = "/keystore";

const FIELDS: [&str; 10] = [
    "connectionUrl",
    "pidFile",
    "storeFile",
    "signatureFallback",
    "databaseSalt",
    "runtimeSecretsSalt",
    "runtimeSecretsMemLimit",
    "runtimeSecretsOpsLimit",
    "runtimeSecretsContextKey",
    "runtimeSecretsIdSeed",
];

/// The lair configuration of a backup, holding only values our app writes. The backup
/// is untrusted input: lair runs a command named in `signatureFallback`, binds the
/// socket in `connectionUrl`, writes `pidFile` and opens `storeFile`, and the argon2id
/// limits set what the passphrase check allocates. No path it names reaches a
/// filesystem call: a UNC path makes Windows open an SMB share.
pub struct BackupLairConfig {
    config: LairServerConfigInner,
}

impl BackupLairConfig {
    /// Refuses, with the rule it breaks, a configuration lair cannot parse or our app
    /// could not have written. The argon2id limits are at most the moderate ones
    /// Holochain writes.
    pub fn check(bytes: &[u8]) -> Result<Self, &'static str> {
        let text = String::from_utf8(bytes.to_vec()).map_err(|_| "not UTF-8")?;
        let fields: std::collections::BTreeMap<String, yaml_serde::Value> =
            yaml_serde::from_str(&text).map_err(|_| "not a YAML map")?;
        if !fields.keys().all(|field| FIELDS.contains(&field.as_str())) {
            return Err("a field lair does not define");
        }
        let config =
            LairServerConfigInner::from_bytes(bytes).map_err(|_| "lair cannot parse it")?;
        let limits = PwHashLimits::Moderate;
        if !matches!(config.signature_fallback, LairServerSignatureFallback::None) {
            return Err("a fallback signer");
        }
        if config.runtime_secrets_mem_limit > limits.as_mem_limit()
            || config.runtime_secrets_ops_limit > limits.as_ops_limit()
        {
            return Err("argon2id limits above moderate");
        }
        if config.get_server_pub_key().is_err() {
            return Err("a connection URL without a server key");
        }
        if !side_by_side(&config) {
            return Err("a store and pid file not side by side as store_file and pid_file");
        }
        Ok(Self { config })
    }

    pub fn for_staged_store(&self, store_file: PathBuf) -> LairServerConfigInner {
        let mut config = self.config.clone();
        config.store_file = store_file;
        config.signature_fallback = LairServerSignatureFallback::None;
        config
    }

    /// The values of the backup open the store: the salts and runtime secrets
    /// decrypt it, and the server key derives from `runtimeSecretsIdSeed`. `data_root`
    /// must exist.
    pub fn for_data_root(&self, data_root: &Path) -> io::Result<String> {
        let url = connection_url(
            data_root,
            &self.config.get_server_pub_key().map_err(invalid)?,
        )?;
        Ok(relocated(self.config.clone(), url, |name| {
            data_root.join(name)
        }))
    }
}

pub fn for_backup(config: &[u8]) -> io::Result<String> {
    let config = LairServerConfigInner::from_bytes(config).map_err(invalid)?;
    let server_key = config.get_server_pub_key().map_err(invalid)?;
    let url = unix_url(&format!("{BACKUP_ROOT}/socket"), &server_key)?;
    Ok(relocated(config, url, |name| {
        PathBuf::from(format!("{BACKUP_ROOT}/{name}"))
    }))
}

fn relocated(
    mut config: LairServerConfigInner,
    connection_url: Url,
    file: impl Fn(&str) -> PathBuf,
) -> String {
    config.connection_url = connection_url;
    config.store_file = file(LAIR_STORE);
    config.pid_file = file(PID_FILE);
    config.to_string()
}

/// Whether the store and the pid file sit in one directory, compared as text.
fn side_by_side(config: &LairServerConfigInner) -> bool {
    let root_of = |path: &Path, name: &str| {
        path.to_str()?
            .strip_suffix(name)?
            .strip_suffix(['/', '\\'])
            .filter(|root| !root.is_empty())
            .map(str::to_owned)
    };
    root_of(&config.store_file, LAIR_STORE)
        .is_some_and(|root| root_of(&config.pid_file, PID_FILE) == Some(root))
}

/// The form `LairServerConfigInner::new` writes (lair_keystore_api 0.7.1 `config.rs`).
#[cfg(not(windows))]
fn connection_url(data_root: &Path, server_key: &BinDataSized<32>) -> io::Result<Url> {
    let socket = data_root.canonicalize()?.join("socket");
    let socket = socket
        .to_str()
        .ok_or_else(|| invalid("the data root is not UTF-8"))?;
    unix_url(socket, server_key)
}

fn unix_url(socket: &str, server_key: &BinDataSized<32>) -> io::Result<Url> {
    Url::parse(&format!("unix://{socket}?k={server_key}")).map_err(invalid)
}

#[cfg(windows)]
fn connection_url(_data_root: &Path, server_key: &BinDataSized<32>) -> io::Result<Url> {
    use lair_keystore::dependencies::lair_keystore_api::dependencies::nanoid::nanoid;
    Url::parse(&format!(
        "named-pipe:\\\\.\\pipe\\{}?k={server_key}",
        nanoid!()
    ))
    .map_err(invalid)
}

fn invalid(e: impl ToString) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, e.to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use tauri_plugin_holochain::vec_to_locked;

    /// A configuration as Holochain writes it for `dir`, at the minimum argon2id limits.
    pub async fn lair_config(dir: &Path, passphrase: &[u8]) -> LairServerConfigInner {
        PwHashLimits::Minimum
            .with_exec(|| LairServerConfigInner::new(dir, vec_to_locked(passphrase.to_vec())))
            .await
            .unwrap()
    }

    /// The same configuration as lair writes it on Windows.
    fn on_windows(config: &LairServerConfigInner) -> LairServerConfigInner {
        let root = r"C:\Users\Ana\AppData\Local\co.unyt.unyt-app\1.0\holochain";
        let mut config = config.clone();
        config.store_file = PathBuf::from(format!(r"{root}\store_file"));
        config.pid_file = PathBuf::from(format!(r"{root}\pid_file"));
        config.connection_url = Url::parse(&format!(
            r"named-pipe:\\.\pipe\V1StGXR8_Z5jdHi6B-myT?k={}",
            config.get_server_pub_key().unwrap()
        ))
        .unwrap();
        config
    }

    pub fn is_path_field(line: &str) -> bool {
        ["connectionUrl:", "pidFile:", "storeFile:"]
            .iter()
            .any(|field| line.starts_with(field))
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_unix_or_windows_configuration_moves_to_this_data_root() {
        let source = tempfile::tempdir().unwrap();
        let dest = tempfile::tempdir().unwrap();
        let unix = lair_config(source.path(), b"passphrase").await;
        let windows = on_windows(&unix);
        let socket = dest.path().canonicalize().unwrap().join("socket");
        let expected_url = format!(
            "unix://{}?k={}",
            socket.display(),
            unix.get_server_pub_key().unwrap()
        );

        for written in [unix.to_string(), windows.to_string()] {
            let checked = BackupLairConfig::check(written.as_bytes()).unwrap();
            let rewritten = checked.for_data_root(dest.path()).unwrap();

            let landed = LairServerConfigInner::from_bytes(rewritten.as_bytes()).unwrap();
            assert_eq!(landed.store_file, dest.path().join("store_file"));
            assert_eq!(landed.pid_file, dest.path().join("pid_file"));
            assert_eq!(landed.connection_url.as_str(), expected_url);
            let kept = |text: &str| -> Vec<String> {
                text.split('\n')
                    .filter(|line| !is_path_field(line))
                    .map(str::to_owned)
                    .collect()
            };
            assert_eq!(kept(&rewritten), kept(&written), "{written}");
        }
    }

    /// A path of the backup is only text to [`BackupLairConfig`]: the data root here does
    /// not exist, so any filesystem call on it would fail the check.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_paths_of_a_backup_never_reach_the_landed_configuration() {
        let source = tempfile::tempdir().unwrap();
        let dest = tempfile::tempdir().unwrap();
        let config = lair_config(source.path(), b"").await;
        for (root, separator) in [(r"\\attacker\share", '\\'), ("/net/attacker/share", '/')] {
            let mut hostile = config.clone();
            hostile.store_file = PathBuf::from(format!("{root}{separator}store_file"));
            hostile.pid_file = PathBuf::from(format!("{root}{separator}pid_file"));
            let checked = BackupLairConfig::check(hostile.to_string().as_bytes()).unwrap();

            let landed_text = checked.for_data_root(dest.path()).unwrap();

            assert!(!landed_text.contains("attacker"), "{landed_text}");
            let landed = LairServerConfigInner::from_bytes(landed_text.as_bytes()).unwrap();
            let mut expected = config.clone();
            expected.store_file = dest.path().join("store_file");
            expected.pid_file = dest.path().join("pid_file");
            expected.connection_url = landed.connection_url.clone();
            assert_eq!(
                serde_json::to_value(&landed).unwrap(),
                serde_json::to_value(&expected).unwrap()
            );
            assert!(landed.connection_url.as_str().contains(&format!(
                "{}",
                dest.path().canonicalize().unwrap().display()
            )));
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_configuration_our_app_could_not_have_written_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let config = lair_config(dir.path(), b"").await;
        let written = config.to_string();
        assert!(BackupLairConfig::check(written.as_bytes()).is_ok());

        let replace = |field: &str, value: &str| -> String {
            written
                .split('\n')
                .map(|line| {
                    if line.starts_with(&format!("{field}:")) {
                        format!("{field}: {value}")
                    } else {
                        line.to_string()
                    }
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        let refused = [
            (
                "a fallback signer",
                replace(
                    "signatureFallback",
                    "!command\n  program: /bin/sh\n  args: [\"-c\", \"id\"]",
                ),
            ),
            (
                "a memory limit above moderate",
                replace(
                    "runtimeSecretsMemLimit",
                    &(PwHashLimits::Moderate.as_mem_limit() + 1).to_string(),
                ),
            ),
            (
                "an ops limit above moderate",
                replace(
                    "runtimeSecretsOpsLimit",
                    &(PwHashLimits::Moderate.as_ops_limit() + 1).to_string(),
                ),
            ),
            (
                "a store outside the data root",
                replace("storeFile", "/etc/store_file"),
            ),
            (
                "a pid file outside the data root",
                replace("pidFile", "/tmp/pid_file"),
            ),
            ("a store under another name", {
                let store = config.store_file.display().to_string();
                replace("storeFile", &store.replace("store_file", "other_file"))
            }),
            (
                "a field lair does not define",
                format!("{written}extra: 1\n"),
            ),
            ("text lair cannot parse", "connectionUrl: [".to_string()),
        ];
        let (cannot_parse, parsed_by_lair) = refused.split_last().unwrap();
        for (case, text) in parsed_by_lair {
            assert!(
                LairServerConfigInner::from_bytes(text.as_bytes()).is_ok(),
                "lair parses {case}"
            );
            assert!(
                BackupLairConfig::check(text.as_bytes()).is_err(),
                "{case} must be refused"
            );
        }
        assert!(BackupLairConfig::check(cannot_parse.1.as_bytes()).is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_staged_open_never_runs_a_fallback_signer() {
        let dir = tempfile::tempdir().unwrap();
        let mut config = lair_config(dir.path(), b"").await;
        config.signature_fallback = LairServerSignatureFallback::Command {
            program: PathBuf::from("/bin/sh"),
            args: None,
        };
        let backup = BackupLairConfig { config };
        let staged = backup.for_staged_store(dir.path().join("staged_store"));
        assert!(matches!(
            staged.signature_fallback,
            LairServerSignatureFallback::None
        ));
        assert_eq!(staged.store_file, dir.path().join("staged_store"));
    }
}
