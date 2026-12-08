pub mod boot;
pub mod events;
pub mod logs;
pub mod mock;
pub mod status;

use tauri::AppHandle;

/// Initialize logs and status during runtime.
///
/// (The app-interface port manager is gone: in direct mode the webview reaches
/// the conductor over Tauri IPC, so there is no loopback app-interface port.)
pub fn init(handle: &AppHandle) -> anyhow::Result<()> {
    logs::init(handle.clone())?;
    status::init(handle.clone())?;
    Ok(())
}
