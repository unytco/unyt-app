use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::agent_key_backup::write_owner_only;
use crate::command_error::CommandError;

const MARKER_FILE: &str = "account-restore.json";

static MARKER: Mutex<()> = Mutex::new(());

#[derive(Debug, Default, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RestoreMarker {
    pub abandoned: bool,
    pub join_fresh: bool,
    /// The enable of a join fresh found no genesis, so a missing app is one that join fresh
    /// uninstalled.
    #[serde(default)]
    pub no_genesis: bool,
    pub chain_returned: bool,
}

pub fn marker_path(holochain_dir: &Path) -> PathBuf {
    holochain_dir.join(MARKER_FILE)
}

/// A marker whose presence cannot be read counts.
pub fn has_marker(holochain_dir: &Path) -> bool {
    marker_path(holochain_dir).try_exists().unwrap_or(true)
}

pub fn write_marker(holochain_dir: &Path, marker: &RestoreMarker) -> std::io::Result<()> {
    let json = serde_json::to_vec_pretty(marker)?;
    write_owner_only(&marker_path(holochain_dir), &json)
}

pub fn read_marker(holochain_dir: &Path) -> Result<Option<RestoreMarker>, String> {
    match std::fs::read(marker_path(holochain_dir)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// A marker that does not read counts as one whose history came back, so no join starts
/// beside that history, and the next change replaces it.
pub fn read_present(holochain_dir: &Path) -> Option<RestoreMarker> {
    read_marker(holochain_dir).unwrap_or_else(|reason| {
        tracing::warn!(target: "unyt::runtime", "the restore marker does not read: {reason}");
        Some(RestoreMarker {
            chain_returned: true,
            ..RestoreMarker::default()
        })
    })
}

pub fn chain_returned(holochain_dir: &Path) -> bool {
    read_present(holochain_dir).is_some_and(|marker| marker.chain_returned)
}

fn change<T, E: From<String>>(
    holochain_dir: &Path,
    edit: impl FnOnce(&mut RestoreMarker) -> Result<T, E>,
) -> Result<T, E> {
    let _held = MARKER.lock().map_err(|e| e.to_string())?;
    let mut marker = read_present(holochain_dir)
        .ok_or_else(|| "No account restore is in progress".to_string())?;
    let edited = edit(&mut marker)?;
    write_marker(holochain_dir, &marker).map_err(|e| E::from(e.to_string()))?;
    Ok(edited)
}

/// False, with the marker unchanged, while a join fresh waits for its restart, so no change
/// follows the press.
pub fn mark_chain_returned(holochain_dir: &Path) -> Result<bool, String> {
    change(holochain_dir, |marker| {
        marker.chain_returned |= !marker.join_fresh;
        Ok(marker.chain_returned)
    })
}

/// Refused once the history came back, so a join never starts a second chain beside it.
pub fn mark_join_fresh(holochain_dir: &Path) -> Result<(), CommandError> {
    change(holochain_dir, |marker| {
        if marker.chain_returned {
            return Err(CommandError::HistoryReturned(
                "Your history came back, so the restore goes on".to_string(),
            ));
        }
        marker.join_fresh = true;
        Ok(())
    })
}

pub fn mark_no_genesis(holochain_dir: &Path) -> Result<(), String> {
    change(holochain_dir, |marker| {
        marker.no_genesis = true;
        Ok(())
    })
}

pub fn drop_join_fresh(holochain_dir: &Path) -> Result<(), String> {
    change(holochain_dir, |marker| {
        marker.join_fresh = false;
        marker.no_genesis = false;
        Ok(())
    })
}

pub fn mark_abandoned(holochain_dir: &Path) -> Result<(), String> {
    change(holochain_dir, |marker| {
        marker.abandoned = true;
        Ok(())
    })
}

/// An abandon pressed while the restore ends wins, so the next start acts on it.
pub fn finish_marker(holochain_dir: &Path) -> Result<(), String> {
    let _held = MARKER.lock().map_err(|e| e.to_string())?;
    if read_present(holochain_dir).is_some_and(|marker| marker.abandoned) {
        return Ok(());
    }
    remove_marker(holochain_dir)
}

pub fn remove_marker(holochain_dir: &Path) -> Result<(), String> {
    let path = marker_path(holochain_dir);
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("{}: {e}", path.display()))
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_join_fresh_and_a_returned_chain_exclude_each_other() {
        let dir = tempfile::tempdir().unwrap();
        assert!(
            matches!(mark_join_fresh(dir.path()), Err(CommandError::Failed(_))),
            "no restore in progress"
        );

        write_marker(dir.path(), &RestoreMarker::default()).unwrap();
        mark_join_fresh(dir.path()).unwrap();
        assert_eq!(mark_chain_returned(dir.path()), Ok(false));
        assert!(!chain_returned(dir.path()));
        drop_join_fresh(dir.path()).unwrap();
        assert_eq!(mark_chain_returned(dir.path()), Ok(true));
        assert!(matches!(
            mark_join_fresh(dir.path()),
            Err(CommandError::HistoryReturned(_))
        ));
        finish_marker(dir.path()).unwrap();
        assert_eq!(read_marker(dir.path()), Ok(None));
    }

    #[test]
    fn a_marker_written_before_no_genesis_keeps_its_values() {
        let dir = tempfile::tempdir().unwrap();
        let written = r#"{ "abandoned": true, "join_fresh": true, "chain_returned": false }"#;
        std::fs::write(marker_path(dir.path()), written).unwrap();

        let marker = RestoreMarker {
            abandoned: true,
            join_fresh: true,
            ..RestoreMarker::default()
        };
        assert_eq!(read_marker(dir.path()), Ok(Some(marker)));
    }

    #[test]
    fn an_abandon_outlasts_the_end_of_the_restore_and_a_marker_that_does_not_read_refuses_a_join() {
        let dir = tempfile::tempdir().unwrap();
        assert!(
            mark_abandoned(dir.path()).is_err(),
            "no restore in progress"
        );

        let returned = RestoreMarker {
            chain_returned: true,
            ..RestoreMarker::default()
        };
        write_marker(dir.path(), &returned).unwrap();
        mark_abandoned(dir.path()).unwrap();
        finish_marker(dir.path()).unwrap();
        let abandoned = RestoreMarker {
            abandoned: true,
            ..returned
        };
        assert_eq!(read_marker(dir.path()), Ok(Some(abandoned)));

        std::fs::write(marker_path(dir.path()), "{").unwrap();
        assert!(chain_returned(dir.path()));
        assert!(matches!(
            mark_join_fresh(dir.path()),
            Err(CommandError::HistoryReturned(_))
        ));
        mark_chain_returned(dir.path()).unwrap();
        assert_eq!(read_marker(dir.path()), Ok(Some(returned)));
        std::fs::write(marker_path(dir.path()), "{").unwrap();
        mark_abandoned(dir.path()).unwrap();
        assert_eq!(read_marker(dir.path()), Ok(Some(abandoned)));
    }
}
