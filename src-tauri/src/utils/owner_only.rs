//! Targets other than Unix keep default permissions.

use std::fs::{DirBuilder, OpenOptions};
use std::io::Write;
use std::path::Path;

#[cfg(unix)]
const FILE_MODE: u32 = 0o600;

pub fn file_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, FILE_MODE);
    options
}

pub fn write_synced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = file_options().create(true).truncate(true).open(path)?;
    // The mode of `file_options` reaches only a file that `open` creates.
    #[cfg(unix)]
    file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(FILE_MODE))?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// Missing parents are created owner-only too, and a directory that exists keeps its mode.
pub fn create_dir_all(path: &Path) -> std::io::Result<()> {
    create(path, true)
}

pub fn create_dir(path: &Path) -> std::io::Result<()> {
    create(path, false)
}

fn create(path: &Path, recursive: bool) -> std::io::Result<()> {
    let mut builder = DirBuilder::new();
    builder.recursive(recursive);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(path)
}
