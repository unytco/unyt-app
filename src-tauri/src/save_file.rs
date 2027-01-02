use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Runtime};
use tauri_plugin_fs::FilePath;

use crate::agent_key_backup::write_owner_only;
use crate::command_error::CommandError;

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum SaveOutcome {
    Saved { file_name: String },
    Cancelled,
}

/// `None` when the user cancels, and when the Android picker fails.
pub fn choose<R: Runtime>(
    app_handle: &AppHandle<R>,
    title: Option<&str>,
    proposed_name: &str,
    filter: Option<(&str, &str)>,
) -> Option<FilePath> {
    use tauri_plugin_dialog::DialogExt;
    let mut dialog = app_handle.dialog().file().set_file_name(proposed_name);
    if let Some(title) = title {
        dialog = dialog.set_title(title);
    }
    if let Some((name, extension)) = filter {
        dialog = dialog.add_filter(name, &[extension]);
    }
    dialog.blocking_save_file()
}

/// The path of a file the dialog returned. An Android content URI has none.
pub fn local_path(target: &FilePath) -> Option<PathBuf> {
    target.clone().into_path().ok()
}

/// A content URI has no path to read the file's name from, so its document provider names it.
fn saved_name(
    target: &FilePath,
    provider_name: impl FnOnce(&str) -> Option<String>,
) -> Option<String> {
    match target {
        FilePath::Url(url) if url.scheme() == "content" => provider_name(url.as_str()),
        _ => local_path(target)?.file_name()?.to_str().map(str::to_owned),
    }
}

#[cfg(target_os = "android")]
use crate::android::display_name as provider_name;

#[cfg(not(target_os = "android"))]
fn provider_name(_: &str) -> Option<String> {
    None
}

/// A content URI is written in place, so only a path gets the atomic write.
pub fn write<R: Runtime>(
    app_handle: &AppHandle<R>,
    target: &FilePath,
    bytes: &[u8],
) -> std::io::Result<()> {
    if let Some(path) = local_path(target) {
        return write_owner_only(&path, bytes);
    }
    use tauri_plugin_fs::{FsExt, OpenOptions};
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    let mut file = app_handle.fs().open(target.clone(), options)?;
    file.write_all(bytes)?;
    file.sync_all()
}

#[tauri::command]
pub async fn save_text_file(
    app_handle: AppHandle,
    file_name: String,
    contents: String,
) -> Result<SaveOutcome, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let file_type = file_type(&file_name);
        let filter = file_type
            .as_ref()
            .map(|(name, extension)| (name.as_str(), *extension));
        save(
            || choose(&app_handle, None, &file_name, filter),
            |target, bytes| write(&app_handle, target, bytes),
            &file_name,
            contents.as_bytes(),
        )
    })
    .await
    .map_err(|e| CommandError::Failed(format!("The save stopped: {e}")))?
}

fn file_type(file_name: &str) -> Option<(String, &str)> {
    let extension = Path::new(file_name).extension()?.to_str()?;
    Some((extension.to_uppercase(), extension))
}

/// The name of the saved file, or `None` when the user cancels.
pub fn save_to(
    choose: impl FnOnce() -> Option<FilePath>,
    write: impl FnOnce(&FilePath, &[u8]) -> std::io::Result<()>,
    proposed_name: &str,
    bytes: &[u8],
) -> std::io::Result<Option<String>> {
    let Some(target) = choose() else {
        return Ok(None);
    };
    write(&target, bytes)?;
    Ok(Some(
        saved_name(&target, provider_name).unwrap_or_else(|| proposed_name.to_string()),
    ))
}

fn save(
    choose: impl FnOnce() -> Option<FilePath>,
    write: impl FnOnce(&FilePath, &[u8]) -> std::io::Result<()>,
    proposed_name: &str,
    bytes: &[u8],
) -> Result<SaveOutcome, CommandError> {
    match save_to(choose, write, proposed_name, bytes) {
        Ok(Some(file_name)) => Ok(SaveOutcome::Saved { file_name }),
        Ok(None) => Ok(SaveOutcome::Cancelled),
        Err(e) => Err(CommandError::Write(format!(
            "Failed to save {proposed_name}: {e}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn content_uri() -> FilePath {
        FilePath::Url(
            tauri::Url::parse(
                "content://com.android.externalstorage.documents/document/primary%3Abackup.zip",
            )
            .unwrap(),
        )
    }

    #[test]
    fn only_a_content_uri_is_written_through_plugin_fs() {
        assert_eq!(local_path(&content_uri()), None);

        let path = FilePath::Path(PathBuf::from("/home/ana/backup.zip"));
        assert_eq!(
            local_path(&path),
            Some(PathBuf::from("/home/ana/backup.zip"))
        );
        let file_url = FilePath::Url(tauri::Url::parse("file:///home/ana/backup.zip").unwrap());
        assert_eq!(
            local_path(&file_url),
            Some(PathBuf::from("/home/ana/backup.zip"))
        );
    }

    #[test]
    fn a_text_file_is_saved_where_the_user_picks_under_the_name_they_give() {
        let dir = tempfile::tempdir().unwrap();
        let picked = dir.path().join("my-history.csv");
        let target = FilePath::Path(picked.clone());

        let outcome = save(
            || Some(target),
            |target, bytes| write_owner_only(&local_path(target).unwrap(), bytes),
            "transaction-history-2026-12-08.csv",
            "\"Date\",\"Amount\"\n".as_bytes(),
        );

        assert_eq!(
            outcome,
            Ok(SaveOutcome::Saved {
                file_name: "my-history.csv".to_string()
            })
        );
        assert_eq!(
            std::fs::read_to_string(&picked).unwrap(),
            "\"Date\",\"Amount\"\n"
        );
    }

    #[test]
    fn a_saved_file_is_named_as_the_user_named_it_in_the_picker() {
        let path = FilePath::Path(PathBuf::from("/home/ana/my-lanes.json"));
        assert_eq!(
            saved_name(&path, |_| panic!("a path names itself")).as_deref(),
            Some("my-lanes.json")
        );
        let named_by_provider = saved_name(&content_uri(), |uri| {
            assert_eq!(uri, content_uri().to_string());
            Some("my-lanes.json".to_string())
        });
        assert_eq!(named_by_provider.as_deref(), Some("my-lanes.json"));
    }

    #[test]
    fn a_file_saved_to_a_content_uri_its_provider_does_not_name_keeps_the_proposed_name() {
        let outcome = save(
            || Some(content_uri()),
            |_, _| Ok(()),
            "transaction-history.csv",
            b"",
        );
        assert_eq!(
            outcome,
            Ok(SaveOutcome::Saved {
                file_name: "transaction-history.csv".to_string()
            })
        );
    }

    #[test]
    fn a_cancelled_save_writes_nothing() {
        let outcome = save(
            || None,
            |_, _| panic!("nothing is written"),
            "history.csv",
            b"",
        );
        assert_eq!(outcome, Ok(SaveOutcome::Cancelled));
    }

    #[test]
    fn a_failed_write_is_an_error_another_folder_can_fix() {
        let outcome = save(
            || Some(content_uri()),
            |_, _| Err(std::io::Error::other("disk full")),
            "history.csv",
            b"",
        );
        assert!(matches!(outcome, Err(CommandError::Write(e)) if e.contains("disk full")));
    }

    #[test]
    fn the_dialog_offers_the_file_type_the_name_ends_in() {
        assert_eq!(
            file_type("transaction-history.csv"),
            Some(("CSV".to_string(), "csv"))
        );
        assert_eq!(file_type("notes"), None);
        assert_eq!(file_type(".csv"), None);
    }
}
