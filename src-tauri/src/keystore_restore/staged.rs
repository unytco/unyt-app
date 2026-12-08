use std::path::{Path, PathBuf};
use std::sync::Arc;

use holochain::prelude::AgentPubKey;
use lair_keystore::dependencies::lair_keystore_api::{
    in_proc_keystore::InProcKeystore, mem_store::create_mem_store_factory, prelude::*,
};
use secrecy::SecretString;

use super::backup_file::ValidBackup;
use crate::runtime::boot::identity::LAIR_STORE;
use crate::runtime::boot::lair::locked_passphrase;
use crate::utils::owner_only;

const STAGING_DIR: &str = "restore-staging";
const SIGNED_MESSAGE: &[u8] = b"unyt keystore backup key test";

pub fn staging_dir(holochain_dir: &Path) -> PathBuf {
    holochain_dir.join(STAGING_DIR)
}

/// Writes the keystore files of `backup` into a fresh staging directory, owner-only on
/// Unix.
pub fn stage(holochain_dir: &Path, backup: &ValidBackup) -> std::io::Result<()> {
    remove_staging(holochain_dir);
    owner_only::create_dir_all(holochain_dir)?;
    let dir = staging_dir(holochain_dir);
    owner_only::create_dir(&dir)?;
    for (name, bytes) in &backup.files {
        std::fs::write(dir.join(name), bytes)?;
    }
    Ok(())
}

pub fn remove_staging(holochain_dir: &Path) {
    let dir = staging_dir(holochain_dir);
    match std::fs::remove_dir_all(&dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            tracing::error!(target: "unyt::runtime", "the staged keystore is still at {}: {e}", dir.display())
        }
        _ => {}
    }
}

#[derive(Debug, PartialEq)]
pub enum PassphraseCheck {
    Accepted,
    Wrong,
    Damaged,
}

/// The runtime secrets of the configuration open first and decrypt only with the right
/// passphrase, which tells a wrong passphrase from a store that does not open.
pub async fn check_passphrase(
    holochain_dir: &Path,
    backup: &ValidBackup,
    passphrase: &SecretString,
) -> PassphraseCheck {
    let config = backup
        .lair_config
        .for_staged_store(staging_dir(holochain_dir).join(LAIR_STORE));
    if let Err(e) = InProcKeystore::new(
        Arc::new(config.clone()),
        create_mem_store_factory(),
        locked_passphrase(passphrase),
    )
    .await
    {
        tracing::info!(target: "unyt::runtime", "the passphrase does not open the lair configuration: {e}");
        return PassphraseCheck::Wrong;
    }
    let (_keystore, client) = match open_in_process(config, locked_passphrase(passphrase)).await {
        Ok(opened) => opened,
        Err(e) => {
            tracing::warn!(target: "unyt::runtime", "the staged store does not open with the passphrase of its configuration: {e}");
            return PassphraseCheck::Damaged;
        }
    };
    let key = AgentPubKey::from(backup.manifest.agent_key.clone());
    let public = ed25519(&key);
    let signature = match client
        .sign_by_pub_key(public.clone(), None, SIGNED_MESSAGE.into())
        .await
    {
        Ok(signature) => signature,
        Err(e) => {
            tracing::warn!(target: "unyt::runtime", "the staged keystore cannot sign with {key}: {e}");
            return PassphraseCheck::Damaged;
        }
    };
    if !public
        .verify_detached(signature, SIGNED_MESSAGE.into())
        .await
    {
        tracing::warn!(target: "unyt::runtime", "the staged keystore signs as another key than {key}");
        return PassphraseCheck::Damaged;
    }
    PassphraseCheck::Accepted
}

/// Lair over the store the config names, with no socket and no pid file. Holochain's
/// in-process spawn starts the standalone server and leaks it, so it is not used here.
pub async fn open_in_process(
    config: LairServerConfigInner,
    passphrase: SharedLockedArray,
) -> LairResult<(InProcKeystore, LairClient)> {
    let store = lair_keystore::create_sql_pool_factory(&config.store_file, &config.database_salt);
    let keystore = InProcKeystore::new(Arc::new(config), store, passphrase).await?;
    let client = keystore.new_client().await?;
    Ok((keystore, client))
}

fn ed25519(key: &AgentPubKey) -> Ed25519PubKey {
    let mut raw = [0; 32];
    raw.copy_from_slice(key.get_raw_32());
    raw.into()
}
