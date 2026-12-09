use std::path::{Path, PathBuf};

use holochain::prelude::{AgentPubKey, AgentPubKeyB64};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::{current_agent_key, write_owner_only};

pub(super) const FLAG_FILE: &str = "agent-key-backup.json";

/// The account key of the last saved or restored backup. It lives at the app root, above
/// every version line, so it outlives an update to a new version line.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct BackupFlag {
    #[serde(deserialize_with = "crate::utils::holochain::b64_hash")]
    pub agent_key: AgentPubKeyB64,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct BackupStatus {
    backed_up: bool,
    has_passphrase: bool,
}

/// Where the flag lives, or `None` when this run keeps none: the mock runtime, and a
/// desktop dev run whose keystore is in a temporary directory.
pub fn flag_root() -> Option<PathBuf> {
    flag_root_for(
        crate::runtime::mock::is_mock_runtime(),
        crate::runtime::boot::holochain::production_version_dir().map(|(root, _)| root),
    )
}

fn flag_root_for(mock_runtime: bool, app_root: Option<PathBuf>) -> Option<PathBuf> {
    app_root.filter(|_| !mock_runtime)
}

pub fn write_flag(app_root: &Path, agent_key: &AgentPubKey) -> Result<(), String> {
    let flag = BackupFlag {
        agent_key: agent_key.clone().into(),
    };
    let json = serde_json::to_vec_pretty(&flag).map_err(|e| e.to_string())?;
    write_owner_only(&app_root.join(FLAG_FILE), &json).map_err(|e| e.to_string())
}

fn read_flag(app_root: &Path) -> Option<BackupFlag> {
    let path = app_root.join(FLAG_FILE);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            tracing::error!(target: "unyt::runtime", "could not read the backup flag at {}: {e}", path.display());
            return None;
        }
    };
    serde_json::from_slice(&bytes)
        .inspect_err(|e| {
            tracing::error!(target: "unyt::runtime", "the backup flag at {} is unreadable: {e}", path.display())
        })
        .ok()
}

fn backed_up(app_root: &Path, agent_key: &AgentPubKey) -> bool {
    read_flag(app_root).is_some_and(|flag| AgentPubKey::from(flag.agent_key) == *agent_key)
}

#[tauri::command]
pub async fn backup_status(app_handle: AppHandle) -> Result<BackupStatus, String> {
    let backed_up = match flag_root() {
        Some(app_root) => backed_up(&app_root, &current_agent_key(&app_handle)?),
        None => true,
    };
    let has_passphrase = crate::runtime::boot::lair::unlocked_keystore()
        .is_ok_and(|keystore| keystore.has_passphrase);
    Ok(BackupStatus {
        backed_up,
        has_passphrase,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_flag_of_the_account_key_means_backed_up() {
        let dir = tempfile::tempdir().unwrap();
        let key = |byte| AgentPubKey::from_raw_32(vec![byte; 32]);
        assert!(!backed_up(dir.path(), &key(1)), "no flag");
        write_flag(dir.path(), &key(1)).unwrap();
        assert!(backed_up(dir.path(), &key(1)));
        assert!(!backed_up(dir.path(), &key(2)), "another account");
        std::fs::write(dir.path().join(FLAG_FILE), "{").unwrap();
        assert!(!backed_up(dir.path(), &key(1)), "a flag that does not read");
        assert_eq!(
            serde_json::to_value(BackupStatus {
                backed_up: false,
                has_passphrase: true
            })
            .unwrap(),
            serde_json::json!({ "backed_up": false, "has_passphrase": true })
        );
    }

    #[test]
    fn the_mock_runtime_and_a_dev_temp_dir_keep_no_flag() {
        let root = PathBuf::from("/data/co.unyt.app");
        assert_eq!(flag_root_for(false, Some(root.clone())), Some(root.clone()));
        assert_eq!(flag_root_for(true, Some(root)), None);
        assert_eq!(flag_root_for(false, None), None);
    }
}
