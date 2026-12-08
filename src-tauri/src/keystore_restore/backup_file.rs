use std::io::{Cursor, Read};

use serde::Serialize;

use super::lair_config::BackupLairConfig;
use crate::agent_key_backup::manifest::{BackupManifest, FORMAT, MANIFEST, VERSION};
use crate::agent_key_backup::OLD_FORMAT_HEADER;
use crate::runtime::boot::identity::{KeystoreFile, LAIR_CONFIG, LAIR_STORE, STORE_SIDECARS};

pub const MAX_BACKUP_BYTES: u64 = 64 * 1024 * 1024;

const KIB: u64 = 1024;
const MANIFEST_LIMIT: u64 = 1024 * KIB;

/// A store and its write-ahead log fit in the file. With pages of 1 KiB or more, the
/// shared-memory index of a 64 MiB log is 512 KiB at most.
const ENTRIES: [(&str, u64); 5] = [
    (MANIFEST, MANIFEST_LIMIT),
    (LAIR_CONFIG, 16 * KIB),
    (LAIR_STORE, MAX_BACKUP_BYTES),
    (STORE_SIDECARS[0], MAX_BACKUP_BYTES),
    (STORE_SIDECARS[1], 1024 * KIB),
];

fn entry_limit(name: &[u8]) -> Option<u64> {
    ENTRIES
        .iter()
        .find(|(entry, _)| entry.as_bytes() == name)
        .map(|(_, limit)| *limit)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    NotABackup,
    OldFormat,
    Damaged,
}

/// A backup that passed every test, and its keystore files as they are in the zip.
pub struct ValidBackup {
    pub manifest: BackupManifest,
    pub lair_config: BackupLairConfig,
    pub files: Vec<KeystoreFile>,
}

/// Reads at most one byte past [`MAX_BACKUP_BYTES`], enough for [`check_backup`] to
/// refuse a larger file.
pub fn read_capped(reader: impl Read) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(MAX_BACKUP_BYTES + 1).read_to_end(&mut bytes)?;
    Ok(bytes)
}

type Archive<'a> = zip::ZipArchive<Cursor<&'a [u8]>>;

/// The checks run in a fixed order, and the first that fails gives the refusal.
pub fn check_backup(bytes: &[u8]) -> Result<ValidBackup, Refusal> {
    use Refusal::*;
    if bytes.len() as u64 > MAX_BACKUP_BYTES {
        return Err(refused(NotABackup, "larger than 64 MiB"));
    }
    if bytes.starts_with(OLD_FORMAT_HEADER) {
        return Err(refused(OldFormat, "the header of a .bak file"));
    }
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| refused(NotABackup, "not a zip"))?;
    let manifest = raw_manifest(&mut archive)?;
    let header: serde_json::Value = serde_json::from_slice(&manifest)
        .map_err(|_| refused(NotABackup, "a manifest that is not JSON"))?;
    if header["format"] != FORMAT || header["version"] != VERSION {
        return Err(refused(NotABackup, "another format or version"));
    }
    check_entries(&mut archive)?;
    let files = read_files(&mut archive)?;
    let file = |wanted: &str| files.iter().find(|(name, _)| *name == wanted);
    if file(LAIR_STORE).is_none() {
        return Err(refused(Damaged, "no store"));
    }
    let (_, config) = file(LAIR_CONFIG).ok_or_else(|| refused(Damaged, "no lair configuration"))?;
    let manifest: BackupManifest = serde_json::from_slice(&manifest)
        .map_err(|_| refused(Damaged, "an agent_key that is not an agent key"))?;
    let lair_config = BackupLairConfig::check(config).map_err(|rule| refused(Damaged, rule))?;
    Ok(ValidBackup {
        manifest,
        lair_config,
        files,
    })
}

fn refused(reason: Refusal, rule: &str) -> Refusal {
    tracing::warn!(target: "unyt::runtime", "a backup is refused as {reason:?}: {rule}");
    reason
}

/// Test 3. The bytes as stored, so a compressed manifest fails to read as JSON at test 4.
fn raw_manifest(archive: &mut Archive) -> Result<Vec<u8>, Refusal> {
    let not_a_backup = |rule| refused(Refusal::NotABackup, rule);
    let index = archive
        .index_for_name(MANIFEST)
        .ok_or_else(|| not_a_backup("no manifest"))?;
    let mut bytes = Vec::new();
    archive
        .by_index_raw(index)
        .and_then(|entry| Ok(entry.take(MANIFEST_LIMIT + 1).read_to_end(&mut bytes)?))
        .map_err(|_| not_a_backup("a manifest that does not read"))?;
    Ok(bytes)
}

/// Tests 5 and 6, on the raw entries, so a checksum failure is left to test 7.
fn check_entries(archive: &mut Archive) -> Result<(), Refusal> {
    let not_a_backup = |rule| refused(Refusal::NotABackup, rule);
    let mut spans = Vec::new();
    for index in 0..archive.len() {
        let entry = archive
            .by_index_raw(index)
            .map_err(|_| not_a_backup("an entry that does not read"))?;
        let Some(limit) = entry_limit(entry.name_raw()) else {
            return Err(not_a_backup("an unknown entry"));
        };
        if entry.compression() != zip::CompressionMethod::Stored || entry.encrypted() {
            return Err(not_a_backup("a compressed or encrypted entry"));
        }
        if entry.size() > limit || entry.compressed_size() > limit {
            return Err(not_a_backup("an entry over its limit"));
        }
        let data_start = entry
            .data_start()
            .ok_or_else(|| not_a_backup("an entry without data"))?;
        spans.push((entry.header_start(), data_start + entry.compressed_size()));
    }
    spans.sort_unstable();
    if spans.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err(not_a_backup("entries that share bytes"));
    }
    Ok(())
}

/// Test 7 reads every checksum. The keystore files alone, without the manifest.
fn read_files(archive: &mut Archive) -> Result<Vec<KeystoreFile>, Refusal> {
    let damaged = |rule| refused(Refusal::Damaged, rule);
    let mut files = Vec::new();
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| damaged("an entry that does not read"))?;
        let (name, limit) = ENTRIES
            .into_iter()
            .find(|(name, _)| name.as_bytes() == entry.name_raw())
            .ok_or_else(|| refused(Refusal::NotABackup, "an unknown entry"))?;
        let mut bytes = Vec::new();
        (&mut entry)
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| damaged("a failed checksum"))?;
        if bytes.len() as u64 > limit {
            return Err(damaged("an entry over its limit"));
        }
        if name != MANIFEST {
            files.push((name, bytes));
        }
    }
    Ok(files)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::agent_key_backup::zip_files;
    use crate::keystore_restore::lair_config::tests::lair_config;
    use holochain::prelude::{AgentPubKey, DnaHash};

    pub fn zipped(entries: &[KeystoreFile], manifest: &impl Serialize) -> Vec<u8> {
        let mut files = entries.to_vec();
        files.push((MANIFEST, serde_json::to_vec(manifest).unwrap()));
        zip_files(&files).unwrap()
    }

    fn agent() -> AgentPubKey {
        AgentPubKey::from_raw_32(vec![7; 32])
    }

    fn manifest() -> serde_json::Value {
        serde_json::to_value(BackupManifest::new(agent())).unwrap()
    }

    /// Keystore entries that pass every test, over a store no lair opens here.
    async fn entries() -> Vec<KeystoreFile> {
        let dir = tempfile::tempdir().unwrap();
        vec![
            (
                LAIR_CONFIG,
                lair_config(dir.path(), b"").await.to_string().into_bytes(),
            ),
            (LAIR_STORE, b"STORE_BYTES".to_vec()),
        ]
    }

    fn without(entries: &[KeystoreFile], name: &str) -> Vec<KeystoreFile> {
        entries
            .iter()
            .filter(|(n, _)| *n != name)
            .cloned()
            .collect()
    }

    fn replaced(entries: &[KeystoreFile], name: &'static str, bytes: &[u8]) -> Vec<KeystoreFile> {
        let mut entries = without(entries, name);
        entries.push((name, bytes.to_vec()));
        entries
    }

    /// Marks the first entry as deflated in its local and central headers.
    fn mark_first_entry_deflated(mut zip: Vec<u8>) -> Vec<u8> {
        for (signature, offset) in [(b"PK\x03\x04", 8), (b"PK\x01\x02", 10)] {
            let at = zip.windows(4).position(|w| w == signature).unwrap() + offset;
            zip[at..at + 2].copy_from_slice(&8u16.to_le_bytes());
        }
        zip
    }

    /// A zip whose `store_file` data holds a whole `store_file-wal` entry, which the
    /// central directory also lists.
    fn with_an_entry_inside_another(entries: &[KeystoreFile]) -> Vec<u8> {
        let inner = zip_files(&[(STORE_SIDECARS[0], b"WAL".to_vec())]).unwrap();
        let inner_central = central_directory_start(&inner);
        let mut files = replaced(entries, LAIR_STORE, &inner[..inner_central]);
        files.push((MANIFEST, serde_json::to_vec(&manifest()).unwrap()));
        let mut outer = zip_files(&files).unwrap();
        let store_data = outer
            .windows(inner_central)
            .position(|w| w == &inner[..inner_central])
            .unwrap();
        let mut wal_central = inner[inner_central..eocd(&inner)].to_vec();
        wal_central[42..46].copy_from_slice(&(store_data as u32).to_le_bytes());
        let end = eocd(&outer);
        outer.splice(end..end, wal_central.iter().copied());
        let end = eocd(&outer);
        for (at, by) in [(8, 1u16), (10, 1u16)] {
            let count = u16::from_le_bytes([outer[end + at], outer[end + at + 1]]) + by;
            outer[end + at..end + at + 2].copy_from_slice(&count.to_le_bytes());
        }
        let size = u32::from_le_bytes(outer[end + 12..end + 16].try_into().unwrap())
            + wal_central.len() as u32;
        outer[end + 12..end + 16].copy_from_slice(&size.to_le_bytes());
        outer
    }

    fn eocd(zip: &[u8]) -> usize {
        zip.windows(4).rposition(|w| w == b"PK\x05\x06").unwrap()
    }

    fn central_directory_start(zip: &[u8]) -> usize {
        let end = eocd(zip);
        u32::from_le_bytes(zip[end + 16..end + 20].try_into().unwrap()) as usize
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_backup_that_passes_every_test_is_accepted_and_keeps_its_keystore_files() {
        let entries = entries().await;
        let mut later = manifest();
        later["written_by"] = "a later release".into();

        let backup = check_backup(&zipped(&entries, &later)).unwrap();

        assert_eq!(backup.manifest, BackupManifest::new(agent()));
        assert_eq!(backup.files, entries);
    }

    #[test]
    fn row_1_a_file_over_64_mib_is_not_a_backup() {
        let file = tempfile::tempfile().unwrap();
        file.set_len(MAX_BACKUP_BYTES + 10).unwrap();
        let bytes = read_capped(file).unwrap();
        assert_eq!(bytes.len() as u64, MAX_BACKUP_BYTES + 1);
        assert_eq!(check_backup(&bytes).err(), Some(Refusal::NotABackup));
    }

    /// Each fixture passes every earlier row and fails its own.
    #[tokio::test(flavor = "multi_thread")]
    async fn rows_2_to_9_each_refuse_their_fixture_with_their_reason() {
        use Refusal::*;
        let entries = entries().await;
        let with_manifest = |edit: fn(&mut serde_json::Value)| {
            let mut manifest = manifest();
            edit(&mut manifest);
            zipped(&entries, &manifest)
        };
        let mut old_format = OLD_FORMAT_HEADER.to_vec();
        old_format.extend([0; 76]);
        let mut unknown_entry = entries.clone();
        unknown_entry.push(("hc-auth-agent-key", agent().to_string().into_bytes()));
        let flipped = {
            let mut zip = zipped(&entries, &manifest());
            let at = zip.windows(11).position(|w| w == b"STORE_BYTES").unwrap();
            zip[at] ^= 1;
            zip
        };

        let rows = [
            (2, "the header of a .bak file", old_format, OldFormat),
            (3, "not a zip", b"just some text".to_vec(), NotABackup),
            (3, "no manifest", zip_files(&entries).unwrap(), NotABackup),
            (
                4,
                "another format",
                with_manifest(|m| m["format"] = "something-else".into()),
                NotABackup,
            ),
            (
                4,
                "another version",
                with_manifest(|m| m["version"] = 2.into()),
                NotABackup,
            ),
            (
                5,
                "an unknown entry",
                zipped(&unknown_entry, &manifest()),
                NotABackup,
            ),
            (
                5,
                "a compressed entry",
                mark_first_entry_deflated(zipped(&entries, &manifest())),
                NotABackup,
            ),
            (
                6,
                "an entry over its limit",
                zipped(
                    &replaced(&entries, LAIR_CONFIG, &[b' '; 16 * 1024 + 1]),
                    &manifest(),
                ),
                NotABackup,
            ),
            (
                6,
                "an entry inside another",
                with_an_entry_inside_another(&entries),
                NotABackup,
            ),
            (7, "a failed checksum", flipped, Damaged),
            (
                7,
                "no store",
                zipped(&without(&entries, LAIR_STORE), &manifest()),
                Damaged,
            ),
            (
                7,
                "no lair configuration",
                zipped(&without(&entries, LAIR_CONFIG), &manifest()),
                Damaged,
            ),
            (
                8,
                "a DNA hash for agent_key",
                with_manifest(|m| {
                    m["agent_key"] = DnaHash::from_raw_32(vec![2; 32]).to_string().into()
                }),
                Damaged,
            ),
            (
                9,
                "a lair configuration lair cannot parse",
                zipped(
                    &replaced(&entries, LAIR_CONFIG, b"connectionUrl: ["),
                    &manifest(),
                ),
                Damaged,
            ),
        ];
        for (row, case, bytes, reason) in rows {
            assert_eq!(
                check_backup(&bytes).err(),
                Some(reason),
                "row {row}: {case}"
            );
        }
    }
}
