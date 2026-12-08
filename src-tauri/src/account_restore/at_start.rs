use std::path::Path;

use super::marker::{marker_path, read_present};
use crate::consts::APP_ID_PREFIX;
use crate::runtime::boot::identity::{cleanup_partial, LAIR_CONFIG};

/// Runs before identity carry-forward and before any conductor runs. A restore runs only
/// on a version line with no keystore, so everything in its holochain directory, and every
/// network metadata entry of its version line, came from the restore.
pub fn at_start(holochain_dir: &Path, metadata_path: &Path) -> std::io::Result<()> {
    let marker_file = marker_path(holochain_dir);
    if !marker_file.try_exists().map_err(at(&marker_file))? {
        return Ok(());
    }
    let marker = read_present(holochain_dir);
    if marker.is_some_and(|marker| marker.abandoned) {
        remove(&holochain_dir.join(LAIR_CONFIG))?;
        return delete_restored(holochain_dir, metadata_path);
    }
    let config = holochain_dir.join(LAIR_CONFIG);
    if !config.try_exists().map_err(at(&config))? {
        return unfinished_landing(holochain_dir);
    }
    Ok(())
}

fn delete_restored(holochain_dir: &Path, metadata_path: &Path) -> std::io::Result<()> {
    let marker_file = marker_path(holochain_dir);
    for entry in std::fs::read_dir(holochain_dir).map_err(at(holochain_dir))? {
        let entry = entry.map_err(at(holochain_dir))?;
        if entry.path() != marker_file {
            remove(&entry.path())?;
        }
    }
    forget_restore(holochain_dir, metadata_path)
}

/// The marker goes last, so a stop part way leaves a marker that the next start finishes.
pub fn forget_restore(holochain_dir: &Path, metadata_path: &Path) -> std::io::Result<()> {
    let version_line = crate::get_version();
    crate::joining::forget_network_metadata(metadata_path, |app_id| {
        on_version_line(app_id, &version_line)
    })?;
    let marker_file = marker_path(holochain_dir);
    std::fs::remove_file(&marker_file).map_err(at(&marker_file))
}

/// Whether `app_id` is `{APP_ID_PREFIX}-{slug}-{version_line}`, the id a restore installs.
/// A slug holds no dot.
fn on_version_line(app_id: &str, version_line: &str) -> bool {
    app_id
        .strip_prefix(&format!("{APP_ID_PREFIX}-"))
        .and_then(|rest| rest.strip_suffix(&format!("-{version_line}")))
        .is_some_and(|slug| !slug.is_empty() && !slug.contains('.'))
}

fn unfinished_landing(holochain_dir: &Path) -> std::io::Result<()> {
    let leftovers = cleanup_partial(holochain_dir);
    if !leftovers.is_empty() {
        return Err(crate::keystore_restore::not_removed(&leftovers));
    }
    let marker_file = marker_path(holochain_dir);
    std::fs::remove_file(&marker_file).map_err(at(&marker_file))
}

fn remove(path: &Path) -> std::io::Result<()> {
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(meta) if meta.is_dir() => std::fs::remove_dir_all(path),
        Ok(_) => std::fs::remove_file(path),
    }
    .map_err(at(path))
}

fn at(path: &Path) -> impl Fn(std::io::Error) -> std::io::Error + '_ {
    move |e| std::io::Error::new(e.kind(), format!("{}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::super::marker::{write_marker, RestoreMarker};
    use super::*;
    use crate::runtime::boot::identity::{AUTH_KEY, LAIR_STORE, STORE_SIDECARS};

    fn metadata(path: &Path) -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    fn listing(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// A version line holding a restored keystore, a conductor database and `marker`, and
    /// network metadata with an entry of this version line, one of another and one more.
    fn restored(data: &Path, marker: RestoreMarker) -> (std::path::PathBuf, std::path::PathBuf) {
        let holochain_dir = data.join("holochain");
        std::fs::create_dir_all(holochain_dir.join("databases/dht")).unwrap();
        let landed = [LAIR_CONFIG, LAIR_STORE, AUTH_KEY]
            .into_iter()
            .chain(STORE_SIDECARS);
        for name in landed.chain(["databases/dht/db.sqlite"]) {
            std::fs::write(holochain_dir.join(name), "landed").unwrap();
        }
        write_marker(&holochain_dir, &marker).unwrap();
        let metadata_path = data.join("network_metadata.json");
        let entries = serde_json::json!({
            format!("{APP_ID_PREFIX}-alpha-{}", crate::get_version()): {},
            format!("{APP_ID_PREFIX}-alpha-9.9"): {},
            "joined": {},
        });
        std::fs::write(&metadata_path, entries.to_string()).unwrap();
        (holochain_dir, metadata_path)
    }

    fn other_entries() -> serde_json::Value {
        serde_json::json!({ format!("{APP_ID_PREFIX}-alpha-9.9"): {}, "joined": {} })
    }

    #[test]
    fn an_abandoned_restore_deletes_the_version_line_even_with_join_fresh() {
        let data = tempfile::tempdir().unwrap();
        let marker = RestoreMarker {
            abandoned: true,
            join_fresh: true,
            ..RestoreMarker::default()
        };
        let (holochain_dir, metadata_path) = restored(data.path(), marker);

        at_start(&holochain_dir, &metadata_path).unwrap();

        assert_eq!(listing(&holochain_dir), Vec::<String>::new());
        assert_eq!(metadata(&metadata_path), other_entries());
    }

    #[test]
    fn a_join_fresh_deletes_no_file_and_its_end_forgets_only_the_restore() {
        for chain_returned in [false, true] {
            let data = tempfile::tempdir().unwrap();
            let marker = RestoreMarker {
                join_fresh: true,
                chain_returned,
                ..RestoreMarker::default()
            };
            let (holochain_dir, metadata_path) = restored(data.path(), marker);
            let landed = listing(&holochain_dir);
            let entries = metadata(&metadata_path);

            at_start(&holochain_dir, &metadata_path).unwrap();

            assert_eq!(
                (listing(&holochain_dir), metadata(&metadata_path)),
                (landed.clone(), entries),
                "chain_returned: {chain_returned}"
            );
            assert!(std::fs::read(holochain_dir.join("databases/dht/db.sqlite")).is_ok());

            forget_restore(&holochain_dir, &metadata_path).unwrap();

            let marker_file = marker_path(&holochain_dir);
            let marker_name = marker_file.file_name().unwrap().to_string_lossy();
            let kept: Vec<String> = landed
                .into_iter()
                .filter(|name| *name != marker_name)
                .collect();
            assert_eq!(listing(&holochain_dir), kept);
            assert_eq!(metadata(&metadata_path), other_entries());
        }
    }

    #[test]
    fn an_abandon_keeps_its_marker_while_the_metadata_does_not_read() {
        let data = tempfile::tempdir().unwrap();
        let holochain_dir = data.path().join("holochain");
        std::fs::create_dir(&holochain_dir).unwrap();
        let abandoned = RestoreMarker {
            abandoned: true,
            ..RestoreMarker::default()
        };
        write_marker(&holochain_dir, &abandoned).unwrap();
        let metadata_path = data.path().join("network_metadata.json");
        std::fs::create_dir(&metadata_path).unwrap();

        let error = at_start(&holochain_dir, &metadata_path).unwrap_err();

        assert!(
            error.to_string().contains("network_metadata.json"),
            "{error}"
        );
        assert!(marker_path(&holochain_dir).exists());
    }

    #[test]
    fn a_landing_that_did_not_finish_leaves_a_first_start() {
        let data = tempfile::tempdir().unwrap();
        std::fs::write(data.path().join(LAIR_STORE), "landed").unwrap();
        std::fs::write(marker_path(data.path()), "{").unwrap();

        at_start(data.path(), &data.path().join("network_metadata.json")).unwrap();

        assert_eq!(listing(data.path()), Vec::<String>::new());
    }

    #[test]
    fn a_landed_restore_continues_and_no_marker_changes_nothing() {
        let data = tempfile::tempdir().unwrap();
        let metadata_path = data.path().join("network_metadata.json");
        at_start(data.path(), &metadata_path).unwrap();

        std::fs::write(data.path().join(LAIR_CONFIG), "landed").unwrap();
        write_marker(data.path(), &RestoreMarker::default()).unwrap();
        at_start(data.path(), &metadata_path).unwrap();

        assert!(data.path().join(LAIR_CONFIG).exists());
        assert!(marker_path(data.path()).exists());
    }

    #[test]
    fn an_app_id_names_the_version_line_a_join_wrote_it_on() {
        for id in ["alpha-1.0", "net-2-1.0", "caf\u{e9}-1.0"] {
            assert!(
                on_version_line(&format!("{APP_ID_PREFIX}-{id}"), "1.0"),
                "{id}"
            );
        }
        for id in ["alpha-1.1", "alpha-11.0", "-1.0", "alpha-1.0-x", "a.b-1.0"] {
            assert!(
                !on_version_line(&format!("{APP_ID_PREFIX}-{id}"), "1.0"),
                "{id}"
            );
        }
        assert!(!on_version_line("other-alpha-1.0", "1.0"));
    }
}
