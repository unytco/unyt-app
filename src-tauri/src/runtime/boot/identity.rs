//! Agent-identity continuity across app releases.
//!
//! Each new LINEAGE (a major.minor release) uses a fresh, per-lineage Holochain dir
//! (`{app_root}/{major.minor}/holochain`); a patch build on the same lineage reuses that dir, so the
//! identity carry-forward below runs only across a lineage bump, never a patch.
//! The direct-mode runtime keeps its lair keystore at the **data root** of that dir
//! (`lair-keystore-config.yaml` + `store_file`). That keystore always holds the device
//! seed, and — in **authenticated** mode — also an `hc-auth-agent-key`: there the hc-auth
//! key is the on-chain identity, so it (not just the seed) has to survive an upgrade. In
//! **open / unauthenticated** mode (e.g. the local testnet, hc-auth off) that file is never
//! written and the agent key derives from the device seed alone, so the seed IS the whole
//! identity to carry. Without carrying the keystore forward, every new version would boot an
//! empty data-root lair: a NEW agent key (breaking DNA migration, which re-opens the chain
//! as the SAME key), and — in authenticated mode — an hc-auth key whose private half is
//! absent, so `sign_by_pub_key` fails and authenticated bootstrap never authorizes (no peers).
//!
//! On first boot of a new version we carry the identity forward from the most recent
//! previous version that has a **data-root** lair: copy its `store_file` (+ WAL/SHM
//! sidecars), the `hc-auth-agent-key` if present, and a path-rewritten
//! `lair-keystore-config.yaml` into
//! the new version's Holochain dir BEFORE the conductor starts. The conductor then unlocks
//! the carried keystore (same keys, same password). A clean install / new device — or a
//! prior version predating this layout (the old websocket runtime, whose lair lived in a
//! `keystore/` subdir the direct-mode conductor never opens) — finds no data-root identity
//! to carry and falls through to the normal fresh-identity flow. Best-effort: failures are
//! logged and cleaned up, never fatal.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use crate::utils::owner_only;

/// The data-root lair config — also the file `unlock_lair`'s `is_initial_setup`
/// keys on, so a landed copy flips this version out of "first run".
pub const LAIR_CONFIG: &str = "lair-keystore-config.yaml";
/// The sqlcipher keystore holding the device seed + hc-auth key.
pub const LAIR_STORE: &str = "store_file";
/// Records which pubkey the hc-auth flow reuses — written in **authenticated** mode
/// only. Absent in open/unauthenticated mode, where the agent key derives from the
/// device seed, so it is carried when present but is NOT required for a prior to qualify.
pub const AUTH_KEY: &str = "hc-auth-agent-key";
/// sqlcipher WAL/SHM sidecars — part of the store snapshot when present.
pub const STORE_SIDECARS: [&str; 2] = ["store_file-wal", "store_file-shm"];
/// Staging name for the config: written fully, synced, then renamed to
/// [`LAIR_CONFIG`] so the guard file APPEARS atomically — a crash mid-write must
/// not leave a truncated config the guard mistakes for a completed carry.
pub(crate) const LAIR_CONFIG_INCOMING: &str = "lair-keystore-config.yaml.incoming";

/// Whether THIS boot carried a prior version's identity into the current one.
/// Latched true by boot (via [`note_identity_carried_forward`]) from
/// [`carry_forward_identity`]'s result. It is the onboarding "existing key" signal
/// for the carry case: after a carry the runtime's `device_agent_key()` returns the
/// CARRIED identity, not a fresh mint — but the runtime can't tell the two apart (it
/// is a cached field), so `has_existing_key` would otherwise miss it and route a
/// returning user through the clean-install "create your key" path instead of
/// "welcome back / use this account". STICKY: set-true-once, never cleared, so a
/// password-retry that re-enters `unlock_lair` (where carry is now a no-op) cannot
/// reset it within the process.
static IDENTITY_CARRIED_FORWARD: AtomicBool = AtomicBool::new(false);

/// Latch the boot's carry outcome. Only ever sets true (see [`IDENTITY_CARRIED_FORWARD`]);
/// a `false` never clears a prior true, so repeated `unlock_lair` calls are safe.
pub fn note_identity_carried_forward(carried: bool) {
    if carried {
        IDENTITY_CARRIED_FORWARD.store(true, Ordering::Relaxed);
    }
}

/// Whether this boot carried a prior version's identity forward — see
/// [`IDENTITY_CARRIED_FORWARD`]. Read when resolving the first onboarding screen.
pub fn identity_carried_forward() -> bool {
    IDENTITY_CARRIED_FORWARD.load(Ordering::Relaxed)
}

/// Carry the agent identity forward into `holochain_dir` if this version doesn't
/// have one yet. No-op when a data-root lair already exists here, or when no prior
/// version has a data-root lair to carry. Returns `true` only when an identity was
/// actually carried in THIS call — the caller latches it via
/// [`note_identity_carried_forward`] so onboarding can offer "use this account".
pub fn carry_forward_identity(holochain_dir: &Path) -> bool {
    // Guard on the data-root lair config — the exact signal `unlock_lair`'s
    // `is_initial_setup` reads. Present ⇒ this version already has a lair; no-op.
    // Not a carry THIS boot: a same-version restart or the second boot after a
    // completed carry, where the "existing key" is covered by the persisted key
    // (re-stamped to this version on the carry boot). So `false` here is correct.
    if holochain_dir.join(LAIR_CONFIG).exists() {
        return false;
    }
    // holochain_dir = {app_root}/{version}/holochain
    let Some(version_dir) = holochain_dir.parent() else {
        return false;
    };
    let Some(app_root) = version_dir.parent() else {
        return false;
    };

    let Some(source) = latest_prior_holochain_dir(app_root, version_dir) else {
        tracing::info!(target: "unyt::runtime", "identity: no prior data-root identity; using a fresh identity");
        return false;
    };

    tracing::info!(target: "unyt::runtime", "identity: carrying agent identity forward from {:?}", source);
    match carry_data_root_lair(&source, holochain_dir) {
        Ok(()) => {
            tracing::info!(target: "unyt::runtime", "identity: agent identity carried forward into the new version");
            true
        }
        Err(e) => {
            // Remove any partial copy so a store without a matching config can't
            // confuse the retry / fresh-init path on the next boot. NOT a carry:
            // the runtime will mint a fresh device key, so onboarding must show the
            // clean create-key path, not "welcome back" with a key that isn't theirs.
            tracing::warn!(target: "unyt::runtime", "identity: carry failed ({e}); using a fresh identity");
            cleanup_partial(holochain_dir);
            false
        }
    }
}

/// Copy the data-root lair (store + sidecars + auth-key + path-rewritten config)
/// from `source` into `dest` through [`land_keystore`].
fn carry_data_root_lair(source: &Path, dest: &Path) -> std::io::Result<()> {
    let mut files = read_keystore(source)?;
    let (_, config) = files.remove(0);
    let config = String::from_utf8(config)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    land_keystore(
        dest,
        &files,
        rewrite_lair_paths(&config, source, dest).as_bytes(),
    )
}

/// Writes `files` into `dest`, then `config` as [`LAIR_CONFIG`], staged and renamed into
/// place. The rename is the commit point the first-start guard reads: a failure anywhere
/// before it leaves no [`LAIR_CONFIG`].
pub(crate) fn land_keystore(
    dest: &Path,
    files: &[KeystoreFile],
    config: &[u8],
) -> std::io::Result<()> {
    owner_only::create_dir_all(dest)?;
    for (name, bytes) in files {
        owner_only::write_synced(&dest.join(name), bytes)?;
    }
    let incoming = dest.join(LAIR_CONFIG_INCOMING);
    owner_only::write_synced(&incoming, config)?;
    fs::rename(&incoming, dest.join(LAIR_CONFIG))
}

/// Rewrite the Holochain-dir prefix of the paths in a lair config from `source` to
/// `dest`. Only the connectionUrl/pidFile/storeFile path fields carry that prefix;
/// the crypto material (salts, the `?k=` token) does not, so it is untouched. Both
/// the as-passed and canonicalized source forms are replaced, since lair writes the
/// canonicalized path into connectionUrl. The separator after the prefix becomes this
/// platform's, so a config written on Windows moves to Unix and back.
fn rewrite_lair_paths(config: &str, source: &Path, dest: &Path) -> String {
    let dest = format!("{}{}", dest.to_string_lossy(), std::path::MAIN_SEPARATOR);
    let mut prefixes = vec![source.to_path_buf()];
    if let Ok(canon) = source.canonicalize() {
        if !prefixes.contains(&canon) {
            prefixes.push(canon);
        }
    }
    let mut out = config.to_string();
    for prefix in prefixes {
        for separator in ['/', '\\'] {
            out = out.replace(&format!("{}{separator}", prefix.to_string_lossy()), &dest);
        }
    }
    out
}

/// Deletes any files a partial landing may have written into `dest`, and returns those
/// still there. The landing writes [`LAIR_CONFIG`] last, so it is never among them.
pub(crate) fn cleanup_partial(dest: &Path) -> Vec<PathBuf> {
    let mut names = vec![LAIR_CONFIG_INCOMING, LAIR_STORE, AUTH_KEY];
    names.extend_from_slice(&STORE_SIDECARS);
    names
        .into_iter()
        .map(|name| dest.join(name))
        .filter(|path| match fs::remove_file(path) {
            Ok(()) => false,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => {
                tracing::error!(target: "unyt::runtime", "a partly landed keystore file is still at {}: {e}", path.display());
                true
            }
        })
        .collect()
}

/// The prior-version `{prev}/holochain` dir holding a data-root identity — a `store_file`
/// and its `lair-keystore-config.yaml`. The device seed in that store IS the identity (in
/// open/unauthenticated mode it is the whole identity); the `hc-auth-agent-key`, written
/// only in authenticated mode, is carried when present (see [`carry_data_root_lair`]) but is
/// NOT required to qualify — requiring it stranded every unauthenticated (local-testnet)
/// upgrade on a fresh key. Picks the highest version deterministically (parsed semver of the
/// dir name), NOT by mtime, which a backup/restore/rsync/touch can reorder. Skips the current
/// version and any prior version predating the data-root lair layout (its lair in a
/// `keystore/` subdir), which the direct-mode conductor cannot open.
fn latest_prior_holochain_dir(app_root: &Path, current_version_dir: &Path) -> Option<PathBuf> {
    let mut best: Option<(Vec<u64>, PathBuf)> = None;
    for entry in fs::read_dir(app_root).ok()?.flatten() {
        let version_dir = entry.path();
        if !version_dir.is_dir() || version_dir == current_version_dir {
            continue;
        }
        // Qualify on the data-root lair (config + store) only. The store's device seed is
        // the identity; the hc-auth key is authenticated-mode-only and carried when present.
        let holochain = version_dir.join("holochain");
        if !holochain.join(LAIR_CONFIG).exists() || !holochain.join(LAIR_STORE).exists() {
            continue;
        }
        let key = version_dir
            .file_name()
            .and_then(|n| n.to_str())
            .map(version_key)
            .unwrap_or_default();
        if best.as_ref().map_or(true, |(best_key, _)| key > *best_key) {
            best = Some((key, holochain));
        }
    }
    best.map(|(_, p)| p)
}

/// Numeric components of a version dir name ("0.91.0" -> [0,91,0]); pre-release
/// suffix dropped; non-numeric parts sort as 0. Used for deterministic ordering.
fn version_key(name: &str) -> Vec<u64> {
    name.split('-')
        .next()
        .unwrap_or(name)
        .split('.')
        .map(|p| p.parse::<u64>().unwrap_or(0))
        .collect()
}

pub type KeystoreFile = (&'static str, Vec<u8>);

/// The keystore files in `holochain_dir`, read while lair may be writing them.
///
/// Lair holds its store open in SQLite WAL mode. One read can pair a store from
/// before a checkpoint with a WAL restarted after it, which loses or corrupts what
/// the checkpoint moved into the store. Two reads that agree are the files at one
/// instant, which SQLite opens as it opens a store after a crash.
pub fn snapshot_keystore(holochain_dir: &Path) -> Result<Vec<KeystoreFile>, String> {
    read_until_stable(|| {
        read_keystore(holochain_dir).map_err(|e| {
            format!(
                "Failed to read the keystore in {}: {e}",
                holochain_dir.display()
            )
        })
    })
}

/// The keystore files in `holochain_dir`, [`LAIR_CONFIG`] first.
fn read_keystore(holochain_dir: &Path) -> std::io::Result<Vec<KeystoreFile>> {
    let mut files = vec![
        (LAIR_CONFIG, fs::read(holochain_dir.join(LAIR_CONFIG))?),
        (LAIR_STORE, fs::read(holochain_dir.join(LAIR_STORE))?),
    ];
    for name in STORE_SIDECARS.into_iter().chain([AUTH_KEY]) {
        match fs::read(holochain_dir.join(name)) {
            Ok(bytes) => files.push((name, bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(files)
}

fn read_until_stable<T: PartialEq>(
    mut read: impl FnMut() -> Result<T, String>,
) -> Result<T, String> {
    const READS: usize = 6;
    let mut last = read();
    for _ in 1..READS {
        let current = read();
        if matches!((&last, &current), (Ok(a), Ok(b)) if a == b) {
            return current;
        }
        last = current;
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    last.and(Err(
        "The keystore kept changing while it was read. Try again.".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, contents: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    /// A data-root lair config for `dir`, mirroring the shape lair writes: path
    /// fields under `dir`, plus crypto fields that must survive a carry unchanged.
    fn lair_config(dir: &Path) -> String {
        format!(
            "connectionUrl: unix://{d}/socket?k=TOKEN_KEEPME\n\
             pidFile: {d}/pid_file\n\
             storeFile: {d}/store_file\n\
             signatureFallback: none\n\
             databaseSalt: SALT_KEEPME\n\
             runtimeSecretsContextKey:\n- CTX_KEEPME\n",
            d = dir.to_string_lossy()
        )
    }

    /// Create a version dir with a complete data-root lair; returns its holochain dir.
    fn make_data_root_version(app_root: &Path, version: &str) -> PathBuf {
        let hc = app_root.join(version).join("holochain");
        write(&hc.join(LAIR_CONFIG), &lair_config(&hc));
        write(&hc.join(LAIR_STORE), "STORE_BYTES");
        write(&hc.join("store_file-wal"), "WAL_BYTES");
        write(&hc.join(AUTH_KEY), "uhCAkTESTKEY");
        hc
    }

    // The onboarding "existing key" signal (`identity_carried_forward`) is a process-global
    // latch set from the boot caller, not from `carry_forward_identity` itself — so these
    // return-value assertions are the race-free unit contract, and the live app boot is the
    // end-to-end proof. A no-op / no-prior returns false; a real carry returns true.
    #[test]
    fn carry_returns_false_when_no_prior_version_exists() {
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("0.94").join("holochain");
        fs::create_dir_all(&dest).unwrap();
        // No prior version dir → nothing to carry.
        assert!(!carry_forward_identity(&dest));
    }

    #[test]
    fn carry_returns_false_when_this_version_already_has_a_lair() {
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path();
        make_data_root_version(app_root, "0.93");
        // The target already has its own lair config → same-version restart, not a carry.
        let dest = make_data_root_version(app_root, "0.94");
        assert!(!carry_forward_identity(&dest));
    }

    #[test]
    fn carry_returns_true_when_a_prior_identity_is_carried() {
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path();
        make_data_root_version(app_root, "0.93");
        let dest = app_root.join("0.94").join("holochain");
        fs::create_dir_all(&dest).unwrap();
        // A real carry from the prior version → true (the onboarding "welcome back" signal).
        assert!(carry_forward_identity(&dest));
    }

    // Guards the STICKY latch invariant directly — the subtlest line in the fix
    // (`if carried { store(true) }`). If that is ever "simplified" to
    // `store(carried, Relaxed)`, a password-retry that re-enters unlock_lair (where
    // carry is now a no-op returning false) would clear the latch and the
    // "welcome back → create your key" regression silently returns — with every
    // other test still green. Race-free: this is the ONLY test that touches the
    // process-global, so no parallel test can perturb it.
    #[test]
    fn carried_forward_latch_is_sticky_true() {
        // Starts false (nothing else touches the global), a false never sets it.
        assert!(!identity_carried_forward());
        note_identity_carried_forward(false);
        assert!(!identity_carried_forward());
        // A real carry latches it true.
        note_identity_carried_forward(true);
        assert!(identity_carried_forward());
        // A later no-op carry (e.g. a password-retry) must NOT clear it.
        note_identity_carried_forward(false);
        assert!(identity_carried_forward());
    }

    #[test]
    fn carries_data_root_lair_forward_with_rewritten_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path();
        make_data_root_version(app_root, "0.93");
        let dest = app_root.join("0.94").join("holochain");
        fs::create_dir_all(&dest).unwrap();

        carry_forward_identity(&dest);

        // Store, sidecar, and auth key carried verbatim.
        assert_eq!(
            fs::read_to_string(dest.join(LAIR_STORE)).unwrap(),
            "STORE_BYTES"
        );
        assert_eq!(
            fs::read_to_string(dest.join("store_file-wal")).unwrap(),
            "WAL_BYTES"
        );
        assert_eq!(
            fs::read_to_string(dest.join(AUTH_KEY)).unwrap(),
            "uhCAkTESTKEY"
        );

        // Config paths rewritten to the new dir; crypto material preserved.
        let cfg = fs::read_to_string(dest.join(LAIR_CONFIG)).unwrap();
        let d = dest.to_string_lossy();
        assert!(
            cfg.contains(&format!("unix://{d}/socket?k=TOKEN_KEEPME")),
            "socket path + token: {cfg}"
        );
        assert!(
            cfg.contains(&format!("storeFile: {d}/store_file")),
            "storeFile: {cfg}"
        );
        assert!(
            cfg.contains(&format!("pidFile: {d}/pid_file")),
            "pidFile: {cfg}"
        );
        assert!(
            cfg.contains("databaseSalt: SALT_KEEPME"),
            "salt preserved: {cfg}"
        );
        assert!(cfg.contains("CTX_KEEPME"), "context key preserved: {cfg}");
        // No lingering reference to the source version dir.
        assert!(!cfg.contains("0.93/holochain"), "stale source path: {cfg}");
        // The staged config was renamed into place — no temp file left behind.
        assert!(!dest.join(LAIR_CONFIG_INCOMING).exists());
    }

    #[test]
    fn carries_open_mode_prior_without_hc_auth_key() {
        // Open / unauthenticated mode (the local testnet, hc-auth off) never writes an
        // `hc-auth-agent-key`: the prior lair is just a data-root config + store (the device
        // seed). It must still qualify as a carry source — the seed is the identity — and the
        // absent auth key must NOT fail the carry. This is the regression the fix targets:
        // requiring the auth key stranded every local-testnet upgrade on a fresh key.
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path();
        let src = app_root.join("0.1").join("holochain");
        write(&src.join(LAIR_CONFIG), &lair_config(&src));
        write(&src.join(LAIR_STORE), "SEED_STORE_BYTES");
        write(&src.join("store_file-wal"), "WAL_BYTES");
        // Deliberately NO hc-auth-agent-key — open mode never writes one.
        assert!(!src.join(AUTH_KEY).exists());

        let dest = app_root.join("0.2").join("holochain");
        fs::create_dir_all(&dest).unwrap();

        carry_forward_identity(&dest);

        // The seed store + sidecar carried, and the config committed with rewritten paths.
        assert_eq!(
            fs::read_to_string(dest.join(LAIR_STORE)).unwrap(),
            "SEED_STORE_BYTES"
        );
        assert_eq!(
            fs::read_to_string(dest.join("store_file-wal")).unwrap(),
            "WAL_BYTES"
        );
        let cfg = fs::read_to_string(dest.join(LAIR_CONFIG)).unwrap();
        let d = dest.to_string_lossy();
        assert!(
            cfg.contains(&format!("storeFile: {d}/store_file")),
            "storeFile rewritten to dest: {cfg}"
        );
        assert!(
            cfg.contains("databaseSalt: SALT_KEEPME"),
            "crypto material preserved: {cfg}"
        );
        assert!(!cfg.contains("0.1/holochain"), "stale source path: {cfg}");
        // The absent auth key is neither carried nor an error — the carry committed cleanly.
        assert!(
            !dest.join(AUTH_KEY).exists(),
            "no hc-auth key exists in open mode, so none is carried"
        );
        assert!(!dest.join(LAIR_CONFIG_INCOMING).exists());
    }

    #[test]
    fn stale_incoming_config_from_a_crashed_carry_does_not_block_a_retry() {
        // A crash between staging the config and the rename leaves
        // `lair-keystore-config.yaml.incoming` but NO guard file — the retry
        // must run, truncate/replace the relic, and commit cleanly.
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path();
        make_data_root_version(app_root, "0.93");
        let dest = app_root.join("0.94").join("holochain");
        fs::create_dir_all(&dest).unwrap();
        fs::write(dest.join(LAIR_CONFIG_INCOMING), "TRUNCATED_RELIC").unwrap();

        carry_forward_identity(&dest);

        let cfg = fs::read_to_string(dest.join(LAIR_CONFIG)).unwrap();
        assert!(
            cfg.contains("SALT_KEEPME"),
            "carried config committed: {cfg}"
        );
        assert!(!dest.join(LAIR_CONFIG_INCOMING).exists());
    }

    #[cfg(unix)]
    #[test]
    fn every_landed_file_is_owner_only_also_over_an_earlier_file() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("0.94").join("holochain");
        let files: Vec<KeystoreFile> = [LAIR_STORE, STORE_SIDECARS[0], STORE_SIDECARS[1], AUTH_KEY]
            .map(|name| (name, b"KEY".to_vec()))
            .into();
        let landed: Vec<PathBuf> = files
            .iter()
            .map(|(name, _)| *name)
            .chain([LAIR_CONFIG])
            .map(|name| dest.join(name))
            .collect();

        land_keystore(&dest, &files, b"CONFIG").unwrap();
        for path in &landed {
            assert_eq!(mode(path), 0o600, "{}", path.display());
        }
        assert_eq!(mode(&dest), 0o700);

        let incoming = dest.join(LAIR_CONFIG_INCOMING);
        fs::write(&incoming, "RELIC").unwrap();
        for path in landed.iter().chain([&incoming]) {
            fs::set_permissions(path, fs::Permissions::from_mode(0o644)).unwrap();
        }
        land_keystore(&dest, &files, b"CONFIG").unwrap();
        for path in &landed {
            assert_eq!(mode(path), 0o600, "{}", path.display());
        }
    }

    #[test]
    fn no_op_when_this_version_already_has_a_lair() {
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path();
        make_data_root_version(app_root, "0.93");
        let dest = make_data_root_version(app_root, "0.94"); // already has its own config
        fs::write(dest.join(LAIR_STORE), "DEST_OWN_STORE").unwrap();

        carry_forward_identity(&dest);

        // Existing store untouched — no carry ran.
        assert_eq!(
            fs::read_to_string(dest.join(LAIR_STORE)).unwrap(),
            "DEST_OWN_STORE"
        );
    }

    #[test]
    fn skips_prior_without_data_root_lair_and_stays_fresh() {
        // A 0.92-style prior: the old websocket runtime kept its whole lair (store +
        // any hc-auth key) in a `keystore/` subdir, so the DATA ROOT has no
        // `lair-keystore-config.yaml` / `store_file`. Selection keys on those two, so
        // this prior must not be selected → this version stays fresh.
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path();
        let old = app_root.join("0.92").join("holochain");
        write(&old.join("keystore").join(LAIR_STORE), "OLD_STORE");
        write(&old.join("keystore").join(AUTH_KEY), "uhCAkOLD");
        let dest = app_root.join("0.93").join("holochain");
        fs::create_dir_all(&dest).unwrap();

        carry_forward_identity(&dest);

        assert!(
            !dest.join(LAIR_CONFIG).exists(),
            "must stay a fresh install"
        );
        assert!(
            !dest.join(LAIR_STORE).exists(),
            "nothing carried from a keystore/-subdir prior"
        );
    }

    #[test]
    fn picks_highest_prior_version_not_mtime() {
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path();
        make_data_root_version(app_root, "0.93");
        let hc95 = make_data_root_version(app_root, "0.95");
        fs::write(hc95.join(AUTH_KEY), "uhCAkNEWEST").unwrap();
        make_data_root_version(app_root, "0.94");
        let dest = app_root.join("0.96").join("holochain");
        fs::create_dir_all(&dest).unwrap();

        carry_forward_identity(&dest);

        assert_eq!(
            fs::read_to_string(dest.join(AUTH_KEY)).unwrap(),
            "uhCAkNEWEST"
        );
    }

    #[test]
    fn missing_store_leaves_no_partial_carry() {
        // Source has a config + auth-key but the store copy will fail (no store_file);
        // carry must clean up so no orphaned config/auth-key is left behind.
        let tmp = tempfile::tempdir().unwrap();
        let app_root = tmp.path();
        let src = app_root.join("0.93").join("holochain");
        write(&src.join(LAIR_CONFIG), &lair_config(&src));
        write(&src.join(AUTH_KEY), "uhCAkTESTKEY");
        // deliberately no store_file
        // Selection requires store_file to exist, so 0.93 is skipped → fresh.
        let dest = app_root.join("0.94").join("holochain");
        fs::create_dir_all(&dest).unwrap();

        carry_forward_identity(&dest);

        assert!(!dest.join(LAIR_CONFIG).exists());
        assert!(!dest.join(LAIR_CONFIG_INCOMING).exists());
        assert!(!dest.join(AUTH_KEY).exists());
    }

    #[test]
    fn a_read_that_changes_or_fails_is_read_again_until_two_agree() {
        let mut reads = [Ok(1), Err("locked".to_string()), Ok(2), Ok(3), Ok(3)].into_iter();
        assert_eq!(read_until_stable(|| reads.next().unwrap()), Ok(3));
    }

    #[test]
    fn a_keystore_that_never_settles_is_not_snapshotted() {
        let mut n = 0;
        let err = read_until_stable(|| {
            n += 1;
            Ok(n)
        })
        .unwrap_err();
        assert!(err.contains("kept changing"), "unexpected: {err}");
    }
}
