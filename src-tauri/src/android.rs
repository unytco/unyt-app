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

/// Ends the webview at the top of the keyboard, or at the bottom of the screen when the keyboard
/// is down. An edge-to-edge window keeps its size when the keyboard opens, so the UI calls this
/// on each keyboard event the safe area plugin sends.
#[tauri::command]
pub fn fit_to_keyboard(webview: tauri::Webview) -> Result<(), String> {
    webview
        .with_webview(|webview| {
            webview.jni_handle().exec(|env, _, webview| {
                let fitted = (|| -> Result<(), Box<dyn std::error::Error>> {
                    // Android 10 and older have no keyboard inset to read, so the page keeps its
                    // full height there.
                    let sdk = env.get_static_field("android/os/Build$VERSION", "SDK_INT", "I")?;
                    if sdk.i()? < 30 {
                        return Ok(());
                    }
                    let insets = env
                        .call_method(
                            webview,
                            "getRootWindowInsets",
                            "()Landroid/view/WindowInsets;",
                            &[],
                        )?
                        .l()?;
                    if insets.is_null() {
                        return Ok(());
                    }
                    let ime = env
                        .call_static_method("android/view/WindowInsets$Type", "ime", "()I", &[])?
                        .i()?;
                    let keyboard = env
                        .call_method(
                            &insets,
                            "getInsets",
                            "(I)Landroid/graphics/Insets;",
                            &[ime.into()],
                        )?
                        .l()?;
                    let height = env.get_field(&keyboard, "bottom", "I")?.i()?;
                    let parent = env
                        .call_method(webview, "getParent", "()Landroid/view/ViewParent;", &[])?
                        .l()?;
                    env.call_method(
                        &parent,
                        "setPadding",
                        "(IIII)V",
                        &[0.into(), 0.into(), 0.into(), height.into()],
                    )?;
                    Ok(())
                })();
                if let Err(e) = fitted {
                    tracing::error!("keyboard: the page was not fitted above it: {e}");
                    let _ = env.exception_describe();
                    let _ = env.exception_clear();
                }
            })
        })
        .map_err(|e| e.to_string())
}
