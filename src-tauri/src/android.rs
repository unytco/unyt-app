/// What Android does with a back press on its root activity, which the UI asks for when it
/// has nothing to close or go back to. Tauri replaces Android's own handling once the UI
/// listens for the back button, and offers no call back to it.
#[tauri::command]
pub fn move_task_to_back(webview: tauri::Webview) -> Result<(), String> {
    webview
        .with_webview(|webview| {
            webview.jni_handle().exec(|env, activity, _| {
                if let Err(e) = env.call_method(activity, "moveTaskToBack", "(Z)Z", &[true.into()])
                {
                    tracing::error!("back button: the app did not move to the background: {e}");
                    let _ = env.exception_describe();
                }
            })
        })
        .map_err(|e| e.to_string())
}
