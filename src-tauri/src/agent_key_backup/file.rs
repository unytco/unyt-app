//! The backup file: an hcSeedBundle holding the account key's seed under a passphrase, and
//! app data naming the key.

use std::io::Read;

use holochain::prelude::AgentPubKey;
use lair_keystore::dependencies::hc_seed_bundle::{
    LockedSeedCipher, PwHashLimits, SharedLockedArray, SharedSizedLockedArray, UnlockedSeedBundle,
};
use lair_keystore::dependencies::rmpv::{self, Value};
use lair_keystore::dependencies::sodoken::{self, SizedLockedArray};
use serde::Serialize;

pub const FORMAT: &str = "unyt-agent-key-backup";
pub const VERSION: u32 = 1;
pub const EXTENSION: &str = "unytkey";

const MAX_BYTES: u64 = 64 * 1024;
/// The `.bak` and zip files that earlier versions of Export Agent Key wrote.
const OLD_FORMAT_HEADERS: [&[u8]; 2] = [b"UNYT_KEY1", b"PK\x03\x04"];
const BUNDLE: &str = "hcsb0";
const PASSPHRASE_CIPHER: &str = "pw";
const SALT_BYTES: usize = sodoken::argon2::ARGON2_ID_SALTBYTES;
const SEED_CIPHER_BYTES: usize = 32 + sodoken::secretstream::ABYTES;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    NotABackup,
    OldFormat,
    Damaged,
}

#[derive(Debug, PartialEq)]
pub enum UnlockFailure {
    WrongPassphrase,
    Damaged,
}

pub struct Backup {
    agent_key: AgentPubKey,
    bytes: Vec<u8>,
}

pub fn proposed_name(date: chrono::NaiveDate) -> String {
    format!(
        "unyt-agent-key-v{VERSION}-{}.{EXTENSION}",
        date.format("%Y-%m-%d")
    )
}

/// A copy of hc_seed_bundle 0.7.1's private `pw_enc`: the crate locks only seeds it generates.
pub fn write(
    seed: &SharedSizedLockedArray<32>,
    agent_key: &AgentPubKey,
    passphrase: &SharedLockedArray,
) -> std::io::Result<Vec<u8>> {
    let limits = PwHashLimits::Moderate;
    let mut salt = [0; SALT_BYTES];
    sodoken::random::randombytes_buf(&mut salt)?;
    let mut secret = passphrase_secret(
        passphrase,
        &salt,
        limits.as_ops_limit(),
        limits.as_mem_limit(),
    )?;
    let mut stream = sodoken::secretstream::State::default();
    let mut header = [0; sodoken::secretstream::HEADERBYTES];
    sodoken::secretstream::init_push(&mut stream, &mut header, &secret.lock())?;
    let mut cipher = [0; SEED_CIPHER_BYTES];
    sodoken::secretstream::push(
        &mut stream,
        &mut cipher,
        &*seed.lock().unwrap().lock(),
        None,
        sodoken::secretstream::Tag::Final,
    )?;

    let app_data = Value::Map(vec![
        ("format".into(), FORMAT.into()),
        ("version".into(), VERSION.into()),
        ("agent_key".into(), agent_key.to_string().into()),
    ]);
    let pw_cipher = Value::Array(vec![
        PASSPHRASE_CIPHER.into(),
        Value::Binary(salt.to_vec()),
        limits.as_mem_limit().into(),
        limits.as_ops_limit().into(),
        Value::Binary(header.to_vec()),
        Value::Binary(cipher.to_vec()),
    ]);
    let bundle = Value::Array(vec![
        BUNDLE.into(),
        Value::Array(vec![pw_cipher]),
        Value::Binary(encode(&app_data)),
    ]);
    Ok(encode(&bundle))
}

/// argon2id of the blake2b-512 hash of the passphrase, as hc_seed_bundle and lair both
/// derive a key from a passphrase.
pub(super) fn passphrase_secret(
    passphrase: &SharedLockedArray,
    salt: &[u8; SALT_BYTES],
    ops_limit: u32,
    mem_limit: u32,
) -> std::io::Result<SizedLockedArray<32>> {
    let mut pw_hash = SizedLockedArray::<64>::new()?;
    sodoken::blake2b::blake2b_hash(
        &mut *pw_hash.lock(),
        &passphrase.lock().unwrap().lock(),
        None,
    )?;
    let mut secret = SizedLockedArray::<32>::new()?;
    sodoken::argon2::blocking_argon2id(
        &mut *secret.lock(),
        &*pw_hash.lock(),
        salt,
        ops_limit,
        mem_limit,
    )?;
    Ok(secret)
}

fn encode(value: &Value) -> Vec<u8> {
    let mut bytes = Vec::new();
    rmpv::encode::write_value(&mut bytes, value).expect("a Vec takes every write");
    bytes
}

/// Reads one byte past [`MAX_BYTES`], so [`read`] refuses a larger file.
pub fn read_capped(reader: impl Read) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Limits above moderate are refused because hc_seed_bundle runs argon2id at whatever
/// limits the file names.
pub fn read(bytes: &[u8]) -> Result<Backup, Refusal> {
    use Refusal::*;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(refused(NotABackup, "larger than 64 KiB"));
    }
    if OLD_FORMAT_HEADERS
        .iter()
        .any(|header| bytes.starts_with(header))
    {
        return Err(refused(OldFormat, "the header of a .bak or zip file"));
    }
    let bundle = decode(bytes).ok_or_else(|| refused(NotABackup, "not msgpack"))?;
    let Some([id, Value::Array(ciphers), Value::Binary(app_data)]) =
        bundle.as_array().map(Vec::as_slice)
    else {
        return Err(refused(NotABackup, "not a bundle"));
    };
    if id.as_str() != Some(BUNDLE) {
        return Err(refused(NotABackup, "not a bundle"));
    }
    let [cipher] = ciphers.as_slice() else {
        return Err(refused(NotABackup, "more or fewer than one cipher"));
    };
    let (mem_limit, ops_limit) =
        pw_limits(cipher).ok_or_else(|| refused(NotABackup, "a cipher that is not pw"))?;
    let app_data = decode(app_data).unwrap_or(Value::Nil);
    let field = |name: &str| {
        app_data
            .as_map()?
            .iter()
            .find(|(key, _)| key.as_str() == Some(name))
            .map(|(_, value)| value)
    };
    if field("format").and_then(Value::as_str) != Some(FORMAT)
        || field("version").and_then(Value::as_u64) != Some(VERSION.into())
    {
        return Err(refused(NotABackup, "another format or version"));
    }
    let moderate = PwHashLimits::Moderate;
    if mem_limit > moderate.as_mem_limit() || ops_limit > moderate.as_ops_limit() {
        return Err(refused(NotABackup, "argon2id limits above moderate"));
    }
    let agent_key = field("agent_key")
        .and_then(Value::as_str)
        .and_then(|key| AgentPubKey::try_from(key).ok())
        .ok_or_else(|| refused(Damaged, "an agent_key that is not an agent key"))?;
    Ok(Backup {
        agent_key,
        bytes: bytes.to_vec(),
    })
}

fn decode(bytes: &[u8]) -> Option<Value> {
    let mut rest = bytes;
    rmpv::decode::read_value(&mut rest)
        .ok()
        .filter(|_| rest.is_empty())
}

/// The argon2id limits of a `pw` cipher whose fields have the sizes hc_seed_bundle reads.
fn pw_limits(cipher: &Value) -> Option<(u32, u32)> {
    let Some(
        [kind, Value::Binary(salt), mem_limit, ops_limit, Value::Binary(header), Value::Binary(seed)],
    ) = cipher.as_array().map(Vec::as_slice)
    else {
        return None;
    };
    let sized = salt.len() == SALT_BYTES
        && header.len() == sodoken::secretstream::HEADERBYTES
        && seed.len() == SEED_CIPHER_BYTES;
    if kind.as_str() != Some(PASSPHRASE_CIPHER) || !sized {
        return None;
    }
    let limit = |value: &Value| u32::try_from(value.as_u64()?).ok();
    Some((limit(mem_limit)?, limit(ops_limit)?))
}

fn refused(reason: Refusal, rule: &str) -> Refusal {
    tracing::warn!(target: "unyt::runtime", "a backup is refused as {reason:?}: {rule}");
    reason
}

impl Backup {
    pub fn agent_key(&self) -> &AgentPubKey {
        &self.agent_key
    }

    /// The cipher authenticates the seed and its parameters, so any change to them reads as
    /// a wrong passphrase. Nothing authenticates the app data, so the key check ties it to
    /// the seed.
    pub async fn unlock(
        &self,
        passphrase: SharedLockedArray,
    ) -> Result<SharedSizedLockedArray<32>, UnlockFailure> {
        let cipher = match UnlockedSeedBundle::from_locked(&self.bytes).await {
            Ok(mut ciphers) => ciphers.pop(),
            Err(e) => {
                tracing::warn!(target: "unyt::runtime", "hc_seed_bundle does not read a checked backup: {e}");
                None
            }
        };
        let Some(LockedSeedCipher::PwHash(cipher)) = cipher else {
            return Err(UnlockFailure::Damaged);
        };
        let unlocked = cipher.unlock(passphrase).await.map_err(|e| {
            tracing::warn!(target: "unyt::runtime", "a backup does not unlock: {e}");
            UnlockFailure::WrongPassphrase
        })?;
        if unlocked.get_sign_pub_key()[..] != self.agent_key.get_raw_32()[..] {
            tracing::warn!(target: "unyt::runtime", "a backup names {} but holds the seed of another key", self.agent_key);
            return Err(UnlockFailure::Damaged);
        }
        Ok(unlocked.get_seed())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use holochain::prelude::DnaHash;
    use std::sync::{Arc, Mutex};
    use tauri_plugin_holochain::vec_to_locked;

    const PASSPHRASE: &[u8] = b"correct horse";

    pub fn locked(passphrase: &[u8]) -> SharedLockedArray {
        vec_to_locked(passphrase.to_vec())
    }

    pub fn seed_and_key() -> (SharedSizedLockedArray<32>, AgentPubKey) {
        let mut seed = SizedLockedArray::<32>::new().unwrap();
        sodoken::random::randombytes_buf(&mut *seed.lock()).unwrap();
        let key = key_of(&mut seed);
        (Arc::new(Mutex::new(seed)), key)
    }

    pub fn key_of(seed: &mut SizedLockedArray<32>) -> AgentPubKey {
        let mut public = [0; sodoken::sign::PUBLICKEYBYTES];
        let mut secret = SizedLockedArray::<{ sodoken::sign::SECRETKEYBYTES }>::new().unwrap();
        sodoken::sign::seed_keypair(&mut public, &mut secret.lock(), &seed.lock()).unwrap();
        AgentPubKey::from_raw_32(public.to_vec())
    }

    fn same_seed(a: &SharedSizedLockedArray<32>, b: &SharedSizedLockedArray<32>) -> bool {
        *a.lock().unwrap().lock() == *b.lock().unwrap().lock()
    }

    fn bundle(bytes: &[u8]) -> Vec<Value> {
        let Some(Value::Array(parts)) = decode(bytes) else {
            panic!("not a bundle");
        };
        parts
    }

    fn edited(bytes: &[u8], edit: impl FnOnce(&mut Vec<Value>)) -> Vec<u8> {
        let mut parts = bundle(bytes);
        edit(&mut parts);
        encode(&Value::Array(parts))
    }

    fn cipher_field(index: usize, value: Value) -> impl FnOnce(&mut Vec<Value>) {
        move |parts| {
            let Value::Array(ciphers) = &mut parts[1] else {
                panic!("no ciphers");
            };
            let Value::Array(cipher) = &mut ciphers[0] else {
                panic!("no cipher");
            };
            cipher[index] = value;
        }
    }

    fn app_data_field(name: &'static str, value: Value) -> impl FnOnce(&mut Vec<Value>) {
        move |parts| {
            let Value::Binary(app_data) = &parts[2] else {
                panic!("no app data");
            };
            let Some(Value::Map(mut fields)) = decode(app_data) else {
                panic!("no map");
            };
            for (key, field) in &mut fields {
                if key.as_str() == Some(name) {
                    *field = value.clone();
                }
            }
            parts[2] = Value::Binary(encode(&Value::Map(fields)));
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_written_backup_unlocks_through_hc_seed_bundle_and_through_read() {
        let (seed, key) = seed_and_key();
        let bytes = write(&seed, &key, &locked(PASSPHRASE)).unwrap();
        assert!(bytes.len() < 1024, "{} bytes", bytes.len());

        let Some(LockedSeedCipher::PwHash(cipher)) =
            UnlockedSeedBundle::from_locked(&bytes).await.unwrap().pop()
        else {
            panic!("not a pw cipher");
        };
        let unlocked = cipher.unlock(locked(PASSPHRASE)).await.unwrap();
        assert!(same_seed(&unlocked.get_seed(), &seed));
        assert_eq!(
            unlocked.get_app_data::<serde_json::Value>().unwrap(),
            serde_json::json!({ "format": FORMAT, "version": VERSION, "agent_key": key.to_string() })
        );

        let backup = read(&bytes).unwrap();
        assert_eq!(backup.agent_key(), &key);
        assert!(same_seed(
            &backup.unlock(locked(PASSPHRASE)).await.unwrap(),
            &seed
        ));
        assert_eq!(
            backup.unlock(locked(b"wrong horse")).await.err(),
            Some(UnlockFailure::WrongPassphrase)
        );

        let another = seed_and_key().1;
        let renamed = edited(
            &bytes,
            app_data_field("agent_key", another.to_string().into()),
        );
        assert_eq!(
            read(&renamed)
                .unwrap()
                .unlock(locked(PASSPHRASE))
                .await
                .err(),
            Some(UnlockFailure::Damaged),
            "app data that names another key"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_bundle_from_hc_seed_bundle_reads_and_unlocks() {
        let mut bundle = UnlockedSeedBundle::new_random().await.unwrap();
        let key = AgentPubKey::from_raw_32(bundle.get_sign_pub_key().to_vec());
        bundle
            .set_app_data(&serde_json::json!({
                "format": FORMAT,
                "version": VERSION,
                "agent_key": key.to_string(),
            }))
            .unwrap();
        let bytes = PwHashLimits::Minimum
            .with_exec(|| bundle.lock().add_pwhash_cipher(locked(PASSPHRASE)))
            .lock()
            .await
            .unwrap();

        let backup = read(&bytes).unwrap();

        assert_eq!(backup.agent_key(), &key);
        assert!(same_seed(
            &backup.unlock(locked(PASSPHRASE)).await.unwrap(),
            &bundle.get_seed()
        ));
    }

    #[test]
    fn each_check_refuses_its_file_with_its_reason() {
        use Refusal::*;
        let (seed, key) = seed_and_key();
        let valid = write(&seed, &key, &locked(PASSPHRASE)).unwrap();
        let moderate = PwHashLimits::Moderate;
        let mut too_large = valid.clone();
        too_large.resize(MAX_BYTES as usize + 10, 0);
        let too_large = read_capped(&too_large[..]).unwrap();
        let with_header = |header: &[u8]| [header, &valid].concat();

        let rows = [
            ("larger than 64 KiB", too_large, NotABackup),
            ("a .bak file", with_header(b"UNYT_KEY1"), OldFormat),
            ("a zip file", with_header(b"PK\x03\x04"), OldFormat),
            ("not msgpack", vec![0xc1], NotABackup),
            (
                "another bundle id",
                edited(&valid, |parts| parts[0] = "hcsb1".into()),
                NotABackup,
            ),
            (
                "two ciphers",
                edited(&valid, |parts| {
                    let Value::Array(ciphers) = &mut parts[1] else {
                        panic!("no ciphers");
                    };
                    ciphers.push(ciphers[0].clone());
                }),
                NotABackup,
            ),
            (
                "a cipher that is not pw",
                edited(&valid, cipher_field(0, "qa".into())),
                NotABackup,
            ),
            (
                "another format",
                edited(
                    &valid,
                    app_data_field("format", "unyt-keystore-backup".into()),
                ),
                NotABackup,
            ),
            (
                "an unknown version",
                edited(&valid, app_data_field("version", 2.into())),
                NotABackup,
            ),
            (
                "a memory limit above 256 MiB",
                edited(
                    &valid,
                    cipher_field(2, (moderate.as_mem_limit() + 1).into()),
                ),
                NotABackup,
            ),
            (
                "an ops limit above 3",
                edited(
                    &valid,
                    cipher_field(3, (moderate.as_ops_limit() + 1).into()),
                ),
                NotABackup,
            ),
            (
                "a DNA hash for agent_key",
                edited(
                    &valid,
                    app_data_field(
                        "agent_key",
                        DnaHash::from_raw_32(vec![2; 32]).to_string().into(),
                    ),
                ),
                Damaged,
            ),
        ];

        assert!(read(&valid).is_ok());
        assert_eq!(moderate.as_mem_limit(), 256 * 1024 * 1024);
        assert_eq!(moderate.as_ops_limit(), 3);
        for (case, bytes, reason) in rows {
            assert_eq!(read(&bytes).err(), Some(reason), "{case}");
        }
    }
}
