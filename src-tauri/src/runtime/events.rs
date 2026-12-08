use crate::runtime::status::{EnvRuntimeStatus, EnvStatusManager};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

#[tauri::command]
pub fn get_runtime_status(
    status_manager: tauri::State<'_, Arc<EnvStatusManager>>,
) -> EnvRuntimeStatus {
    status_manager.get_status()
}

/// The webview has its first screen up: hand the screen over from the splash, and log the
/// line the release install-smoke test greps out of the rolling log, which is its only proof
/// that WebKit loaded the injected bundle and painted. It pushes no runtime status: one the
/// frontend doesn't know falls through its status branches and re-renders the boot view over
/// the live UI.
#[tauri::command]
pub fn ui_ready(app_handle: AppHandle) {
    ui_ready_with(|| crate::utils::tauri::ui_painted(&app_handle));
}

/// The command's body, with the handover passed in so a test can drive it with no windows.
fn ui_ready_with(hand_over: impl FnOnce()) {
    tracing::info!(target: "unyt::runtime", "UI ready: webview mounted the root element");
    hand_over();
}

#[tauri::command]
pub fn open_logs_folder(app_handle: AppHandle) -> Result<(), String> {
    let log_folder = app_handle
        .path()
        .app_log_dir()
        .map_err(|e| format!("Failed to get app log dir: {e}"))?;
    opener::reveal(&log_folder).map_err(|e| format!("Failed to reveal log folder: {e}"))
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    struct CaptureWriter(Arc<Mutex<Vec<u8>>>);

    impl io::Write for CaptureWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0
                .lock()
                .expect("capture buffer poisoned")
                .extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// The install-smoke script greps this line verbatim, so the message text, its level
    /// and its `unyt::runtime` target are a contract — editing any of them breaks the
    /// release gate silently.
    #[test]
    fn ui_ready_logs_the_greppable_breadcrumb_and_hands_over() {
        let buffer = Arc::new(Mutex::new(Vec::new()));
        let writer = buffer.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_writer(move || CaptureWriter(writer.clone()))
            .with_target(true)
            .with_ansi(false)
            .finish();
        let handed_over = Arc::new(AtomicBool::new(false));
        let handover_ran = handed_over.clone();

        tracing::subscriber::with_default(subscriber, || {
            super::ui_ready_with(|| handover_ran.store(true, Ordering::SeqCst))
        });

        let logged =
            String::from_utf8(buffer.lock().expect("capture buffer poisoned").clone()).unwrap();
        assert!(
            logged.contains("UI ready: webview mounted the root element"),
            "breadcrumb message changed; the install-smoke grep would miss it: {logged}"
        );
        assert!(
            logged.contains("unyt::runtime"),
            "wrong log target: {logged}"
        );
        assert!(logged.contains("INFO"), "wrong log level: {logged}");
        assert!(
            handed_over.load(Ordering::SeqCst),
            "ui_ready must hand the screen over to the main window, not just log"
        );
    }
}
