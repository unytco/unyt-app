//! Reads and writes the lair store beside the running lair, with the key derivation and
//! pragmas of lair 0.7.1 (lair_keystore_api `priv_srv.rs`, lair_keystore `store_sqlite.rs`).

use std::fmt::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};

use holochain::prelude::AgentPubKey;
use lair_keystore::dependencies::hc_seed_bundle::{SharedLockedArray, SharedSizedLockedArray};
use lair_keystore::dependencies::lair_keystore_api::prelude::{
    LairEntryInner, LairServerConfigInner,
};
use lair_keystore::dependencies::rusqlite::{self, OpenFlags, OptionalExtension};
use lair_keystore::dependencies::sodoken::{self, SizedLockedArray};
use zeroize::Zeroizing;

use super::file::passphrase_secret;
use crate::runtime::boot::identity::LAIR_CONFIG;

pub enum OpenFailure {
    WrongPassphrase,
    Keystore(String),
}

pub struct Store {
    db: rusqlite::Connection,
    seed_key: SharedSizedLockedArray<32>,
}

impl Store {
    pub fn open(holochain_dir: &Path, passphrase: &SharedLockedArray) -> Result<Self, OpenFailure> {
        let keystore = |e: &dyn std::fmt::Display| OpenFailure::Keystore(e.to_string());
        let config = std::fs::read(holochain_dir.join(LAIR_CONFIG))
            .map_err(|e| keystore(&e))
            .and_then(|bytes| {
                LairServerConfigInner::from_bytes(&bytes).map_err(|e| keystore(&e))
            })?;
        let mut context_key = context_key(&config, passphrase)?;
        let seed_key = derive(&mut context_key, 42, b"CtxSecKy").map_err(|e| keystore(&e))?;
        let db_key = derive(&mut context_key, 142, b"DbKSecKy").map_err(|e| keystore(&e))?;
        let db = connect(&config, db_key).map_err(|e| keystore(&e))?;
        Ok(Self {
            db,
            seed_key: Arc::new(Mutex::new(seed_key)),
        })
    }

    pub fn seed(&self, key: &AgentPubKey) -> Result<SharedSizedLockedArray<32>, String> {
        let LairEntryInner::Seed { seed, .. } = self.entry(key)? else {
            return Err(format!("the entry of {key} is not a seed"));
        };
        let seed = futures::executor::block_on(seed.decrypt(self.seed_key.clone()))
            .map_err(|e| format!("the seed of {key} does not decrypt: {e}"))?;
        Ok(Arc::new(Mutex::new(seed)))
    }

    /// Lair inserts entries and never updates one, so the update loses no write of the
    /// running lair, which keeps its cached entry until it restarts.
    pub fn set_exportable(&self, key: &AgentPubKey) -> Result<(), String> {
        let mut entry = self.entry(key)?;
        let LairEntryInner::Seed { seed_info, .. } = &mut entry else {
            return Err(format!("the entry of {key} is not a seed"));
        };
        if seed_info.exportable {
            return Ok(());
        }
        seed_info.exportable = true;
        let data = entry.encode().map_err(|e| e.to_string())?;
        self.db
            .execute(
                "UPDATE lair_keystore SET data = ?1 WHERE ed25519_pub_key = ?2",
                rusqlite::params![&*data, key.get_raw_32()],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    pub(super) fn entry(&self, key: &AgentPubKey) -> Result<LairEntryInner, String> {
        let data: Vec<u8> = self
            .db
            .query_row(
                "SELECT data FROM lair_keystore WHERE ed25519_pub_key = ?1",
                [key.get_raw_32()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("the store holds no seed for {key}"))?;
        LairEntryInner::decode(&data).map_err(|e| e.to_string())
    }
}

/// Only the right passphrase decrypts the context key.
fn context_key(
    config: &LairServerConfigInner,
    passphrase: &SharedLockedArray,
) -> Result<SizedLockedArray<32>, OpenFailure> {
    let keystore = |e: std::io::Error| OpenFailure::Keystore(e.to_string());
    let mut pre_secret = passphrase_secret(
        passphrase,
        &config.runtime_secrets_salt.cloned_inner(),
        config.runtime_secrets_ops_limit,
        config.runtime_secrets_mem_limit,
    )
    .map_err(keystore)?;
    let ctx_secret = derive(&mut pre_secret, 42, b"CtxSecKy").map_err(keystore)?;
    futures::executor::block_on(
        config
            .runtime_secrets_context_key
            .decrypt(Arc::new(Mutex::new(ctx_secret))),
    )
    .map_err(|_| OpenFailure::WrongPassphrase)
}

fn derive(
    key: &mut SizedLockedArray<32>,
    subkey: u64,
    context: &[u8; 8],
) -> std::io::Result<SizedLockedArray<32>> {
    let mut derived = SizedLockedArray::<32>::new()?;
    sodoken::kdf::derive_from_key(&mut *derived.lock(), subkey, context, &key.lock())?;
    Ok(derived)
}

fn connect(
    config: &LairServerConfigInner,
    mut db_key: SizedLockedArray<32>,
) -> rusqlite::Result<rusqlite::Connection> {
    let db = rusqlite::Connection::open_with_flags(
        &config.store_file,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    db.busy_timeout(std::time::Duration::from_secs(30))?;
    let key = hex_pragma("key", &*db_key.lock());
    let salt = hex_pragma("cipher_salt", &config.database_salt.cloned_inner()[..]);
    for pragma in [
        key.as_str(),
        salt.as_str(),
        "PRAGMA cipher_compatibility = 4;",
        "PRAGMA cipher_plaintext_header_size = 32;",
    ] {
        db.query_row(pragma, [], |_| Ok(())).optional()?;
    }
    Ok(db)
}

/// Sized from the statement, so the key never moves to an allocation that is not zeroed.
fn hex_pragma(name: &str, bytes: &[u8]) -> Zeroizing<String> {
    let (head, tail) = (format!("PRAGMA {name} = \"x'"), "'\";");
    let mut pragma = Zeroizing::new(String::with_capacity(
        head.len() + 2 * bytes.len() + tail.len(),
    ));
    pragma.push_str(&head);
    for byte in bytes {
        write!(pragma, "{byte:02X}").expect("a String takes every write");
    }
    pragma.push_str(tail);
    pragma
}

#[cfg(test)]
mod tests {
    use super::hex_pragma;

    #[test]
    fn a_key_pragma_fills_the_buffer_it_starts_in() {
        let pragma = hex_pragma("key", &[0xAB; 32]);
        assert_eq!(*pragma, format!("PRAGMA key = \"x'{}'\";", "AB".repeat(32)));
        assert_eq!(pragma.capacity(), pragma.len());
    }
}
