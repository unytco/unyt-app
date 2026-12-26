use jni::objects::{JObject, JString};
use jni::{JNIEnv, JavaVM};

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

/// The name the document provider saved a picked file under, which differs from the name typed in
/// the picker when that name was taken. `None` when the provider names none or the query fails.
pub fn display_name(uri: &str) -> Option<String> {
    let android = ndk_context::android_context();
    // SAFETY: tao's onCreate set the VM and a global reference to the Application before the
    // app's main ran, and both live as long as the process.
    let vm = unsafe { JavaVM::from_raw(android.vm().cast()) };
    let application = unsafe { JObject::from_raw(android.context().cast()) };
    let name = vm.and_then(|vm| {
        let mut env = vm.attach_current_thread()?;
        let name = env.with_local_frame(8, |env| query_display_name(env, &application, uri));
        clear_exception(&env);
        name
    });
    name.unwrap_or_else(|e| {
        tracing::warn!("save: the saved file's name was not read: {e}");
        None
    })
}

fn query_display_name(
    env: &mut JNIEnv,
    context: &JObject,
    uri: &str,
) -> jni::errors::Result<Option<String>> {
    let resolver = env
        .call_method(
            context,
            "getContentResolver",
            "()Landroid/content/ContentResolver;",
            &[],
        )?
        .l()?;
    let text = env.new_string(uri)?;
    let uri = env
        .call_static_method(
            "android/net/Uri",
            "parse",
            "(Ljava/lang/String;)Landroid/net/Uri;",
            &[(&text).into()],
        )?
        .l()?;
    let column = env.new_string("_display_name")?;
    let projection = env.new_object_array(1, "java/lang/String", &column)?;
    let none = JObject::null();
    let cursor = env
        .call_method(
            &resolver,
            "query",
            "(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;",
            &[(&uri).into(), (&projection).into(), (&none).into(), (&none).into(), (&none).into()],
        )?
        .l()?;
    if cursor.is_null() {
        return Ok(None);
    }
    let name = first_value(env, &cursor, &column);
    clear_exception(env);
    env.call_method(&cursor, "close", "()V", &[])?;
    name
}

fn first_value(
    env: &mut JNIEnv,
    cursor: &JObject,
    column: &JString,
) -> jni::errors::Result<Option<String>> {
    let index = env
        .call_method(
            cursor,
            "getColumnIndex",
            "(Ljava/lang/String;)I",
            &[column.into()],
        )?
        .i()?;
    if index < 0 || !env.call_method(cursor, "moveToFirst", "()Z", &[])?.z()? {
        return Ok(None);
    }
    let name = JString::from(
        env.call_method(
            cursor,
            "getString",
            "(I)Ljava/lang/String;",
            &[index.into()],
        )?
        .l()?,
    );
    if name.is_null() {
        return Ok(None);
    }
    let name: String = env.get_string(&name)?.into();
    Ok(Some(name))
}

/// A Java exception left pending makes the next JNI call abort the app.
fn clear_exception(env: &JNIEnv) {
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_describe();
        let _ = env.exception_clear();
    }
}
