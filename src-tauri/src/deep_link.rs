use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Emitter, Env, Manager, RunEvent, Runtime, State, Url};
use tauri_plugin_deep_link::DeepLinkExt;

use crate::consts::DEEP_LINK_SCHEME;
use crate::utils::tauri::focus_front_window;

const LINKS_WAITING: &str = "unyt://deep-link";

const ACTIONS: [&str; 6] = [
    "pay",
    "request",
    "trade",
    "view",
    "agreement-pay",
    "agreement-request",
];

/// A link waits here until the main window takes it, so one that arrives while that window is
/// not listening is kept.
#[derive(Default)]
pub struct Hold(Mutex<Vec<String>>);

impl Hold {
    fn put(&self, link: String) {
        let mut held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if !held.contains(&link) {
            held.push(link);
        }
    }

    fn take(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }

    fn held(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

/// Starts before the app's setup starts logging, so it logs the links it holds, and a scheme it
/// fails to register, once the app is ready.
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    let start_unread = Arc::new(AtomicBool::new(false));
    let report_unread = start_unread.clone();
    tauri::plugin::Builder::new("links")
        .setup(move |app, _| {
            start_unread.store(!hold_and_listen(app), Ordering::Relaxed);
            Ok(())
        })
        .on_event(move |app, event| {
            if let RunEvent::Ready = event {
                announce(app, report_unread.load(Ordering::Relaxed));
            }
        })
        .build()
}

/// False when the link that started the app could not be read. The error is dropped: its text
/// holds the whole link.
fn hold_and_listen<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.manage(Hold::default());
    let start = app.deep_link().get_current();
    if let Ok(start) = &start {
        let hold = app.state::<Hold>();
        for link in start.iter().flatten() {
            hold.put(link.to_string());
        }
    }
    let handle = app.clone();
    app.deep_link().on_open_url(move |event| {
        hold(&handle, event.urls());
        focus_front_window(&handle);
        let _ = handle.emit(LINKS_WAITING, ());
    });
    start.is_ok()
}

fn announce<R: Runtime>(app: &AppHandle<R>, start_unread: bool) {
    if start_unread {
        tracing::warn!(target: "unyt", "The link that started the app could not be read");
    }
    for link in app.state::<Hold>().held() {
        tracing::info!(target: "unyt", "Holding {}", described(&link));
    }
    // Lets links reach a binary that no installer registered. Elsewhere the app bundle declares
    // the scheme.
    #[cfg(any(target_os = "linux", windows))]
    if let Err(e) = app.deep_link().register(DEEP_LINK_SCHEME) {
        tracing::warn!(target: "unyt", "Failed to register {DEEP_LINK_SCHEME}:// scheme: {e}");
    }
}

fn hold<R: Runtime>(app: &AppHandle<R>, links: Vec<Url>) {
    let hold = app.state::<Hold>();
    for link in links {
        tracing::info!(target: "unyt", "Holding {}", described(link.as_str()));
        hold.put(link.into());
    }
}

#[tauri::command]
pub fn take_open_links(hold: State<'_, Hold>) -> Vec<String> {
    hold.take()
}

#[tauri::command]
pub fn restart_app(app: AppHandle) {
    restart(&app)
}

pub fn restart<R: Runtime>(app: &AppHandle<R>) -> ! {
    let on_loop = app.clone();
    // On the event loop's own thread, `run_on_main_thread` runs the task at once.
    if let Err(e) = app.run_on_main_thread(move || restart_now(&on_loop)) {
        tracing::warn!(target: "unyt", "Restarting off the event loop, which is gone: {e}");
        restart_now(app)
    }
    loop {
        thread::park();
    }
}

#[allow(clippy::disallowed_methods)]
fn restart_now<R: Runtime>(app: &AppHandle<R>) -> ! {
    app.cleanup_before_exit();
    // `process::restart` exits without the exit event on which the single-instance plugin
    // releases its lock, and a new process that finds the lock held quits.
    #[cfg(desktop)]
    tauri_plugin_single_instance::destroy(app);
    tauri::process::restart(&app.env())
}

pub fn without_link_args(mut env: Env) -> Env {
    env.args_os.retain(|arg| {
        !arg.to_str()
            .and_then(|arg| Url::parse(arg).ok())
            .is_some_and(|url| url.scheme() == DEEP_LINK_SCHEME)
    });
    env
}

/// Names only a known action and a well-formed network. The rest of a link carries amounts,
/// agents and memos, which stay out of the log.
fn described(link: &str) -> String {
    let url = Url::parse(link).ok();
    let action = url
        .as_ref()
        .and_then(|url| url.path().strip_prefix('/'))
        .filter(|action| ACTIONS.contains(action))
        .unwrap_or("an unknown action");
    let network = url
        .as_ref()
        .and_then(Url::host_str)
        .filter(|network| is_dna_hash(network))
        .unwrap_or("an unknown network");
    format!("a link to {action} on {network}")
}

fn is_dna_hash(text: &str) -> bool {
    text.len() == 53
        && text.starts_with("uhC0k")
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    const NETWORK: &str = "uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw";
    const AGENT: &str = "uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC";

    fn link(path_and_query: &str) -> String {
        format!("{DEEP_LINK_SCHEME}://{NETWORK}/{path_and_query}")
    }

    fn args_kept(args: Vec<OsString>) -> Vec<OsString> {
        let mut env = Env::default();
        env.args_os = args;
        without_link_args(env).args_os
    }

    #[test]
    fn a_restart_drops_each_link_of_the_builds_scheme_and_keeps_every_other_argument() {
        let kept = [
            "/opt/unyt/unyt-app-dev",
            "--verbose",
            "https://link.unyt.dev/uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw/pay",
            "other-scheme://uhC0k/pay",
            "unyt-app-dev",
        ];
        let links = [
            link("pay?amount=10%20HF"),
            format!("{}://{NETWORK}/view", DEEP_LINK_SCHEME.to_uppercase()),
            format!("{DEEP_LINK_SCHEME}:not-a-network"),
        ];
        let args = [
            kept[0], &links[0], kept[1], kept[2], &links[1], kept[3], &links[2], kept[4],
        ]
        .map(OsString::from)
        .to_vec();
        assert_eq!(args_kept(args), kept.map(OsString::from).to_vec());
    }

    #[cfg(unix)]
    #[test]
    fn a_restart_keeps_an_argument_that_is_not_utf8() {
        use std::os::unix::ffi::OsStringExt;
        let arg = OsString::from_vec(b"\xff".to_vec());
        assert_eq!(args_kept(vec![arg.clone()]), vec![arg]);
    }

    /// The deep-link plugin takes a link from the arguments only on Linux and Windows.
    #[cfg(any(target_os = "linux", windows))]
    mod launch_arguments {
        use super::*;
        use std::sync::atomic::AtomicUsize;
        use tauri::ipc::{CallbackFn, InvokeBody};
        use tauri::test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY};
        use tauri::webview::InvokeRequest;
        use tauri::{App, Listener, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

        use crate::single_instance::first_plugins;

        const BINARY: &str = "/opt/unyt/unyt-app-dev";

        struct Running {
            app: App<MockRuntime>,
            main: WebviewWindow<MockRuntime>,
            splash: WebviewWindow<MockRuntime>,
        }

        /// Builds the app from its own config with its first plugins. The deep-link plugin reads
        /// the process's arguments as it starts, which a test cannot set, so a plugin in the
        /// single-instance check's place hands it `args` before the hold starts.
        fn started(args: &[&str]) -> Running {
            let handed: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
            let arguments = tauri::plugin::Builder::new("arguments")
                .setup(move |app, _| {
                    app.deep_link().handle_cli_arguments(handed.iter());
                    Ok(())
                })
                .build();
            let app = first_plugins(mock_builder(), Some(arguments))
                .invoke_handler(tauri::generate_handler![take_open_links])
                .build(tauri::generate_context!(test = true))
                .expect("the app builds from its own config");
            let open = |label: &str| {
                WebviewWindowBuilder::new(&app, label, WebviewUrl::default())
                    .build()
                    .expect("the window opens")
            };
            let (main, splash) = (open("main"), open("splashscreen"));
            Running { app, main, splash }
        }

        fn take(window: &WebviewWindow<MockRuntime>) -> Result<Vec<String>, String> {
            let page = if cfg!(windows) {
                "http://tauri.localhost/index.html"
            } else {
                "tauri://localhost/index.html"
            };
            get_ipc_response(
                window,
                InvokeRequest {
                    cmd: "take_open_links".into(),
                    callback: CallbackFn(0),
                    error: CallbackFn(1),
                    url: page.parse().unwrap(),
                    body: InvokeBody::default(),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.to_string(),
                },
            )
            .map(|links| links.deserialize().expect("a list of links"))
            .map_err(|error| error.to_string())
        }

        /// With its `deep-link` feature, the single-instance plugin hands a second launch's
        /// arguments to the deep-link plugin like this, then calls the app's callback.
        fn launched_again(running: &Running, link: &str) {
            running
                .app
                .deep_link()
                .handle_cli_arguments([BINARY, link].into_iter());
        }

        #[test]
        fn the_start_link_waits_until_the_main_window_takes_it_once() {
            let start = link("pay?amount=5%20HF&memo=lunch");
            let running = started(&[BINARY, &start]);

            let refused = take(&running.splash).expect_err("the splash screen took the links");
            assert!(refused.contains("not allowed"), "{refused}");
            assert_eq!(take(&running.main), Ok(vec![start]));
            assert_eq!(take(&running.main), Ok(vec![]));
        }

        #[test]
        fn a_second_launch_hands_its_link_to_the_running_app_after_the_start_link() {
            let start = link("pay?amount=5%20HF");
            let running = started(&[BINARY, &start]);
            let announced = Arc::new(AtomicUsize::new(0));
            let count = announced.clone();
            running.app.listen_any(LINKS_WAITING, move |_| {
                count.fetch_add(1, Ordering::SeqCst);
            });

            let later = link("view?transaction=uhCkk");
            launched_again(&running, &later);
            launched_again(&running, &start);

            assert_eq!(announced.load(Ordering::SeqCst), 2);
            assert_eq!(take(&running.main), Ok(vec![start, later.clone()]));
            launched_again(&running, &later);
            assert_eq!(take(&running.main), Ok(vec![later]));
        }
    }

    #[test]
    fn tauri_keeps_the_link_free_env_its_builder_manages() {
        let binary = OsString::from("/opt/unyt/unyt-app-dev");
        let mut env = Env::default();
        env.args_os = vec![binary.clone(), OsString::from(link("pay?memo=x"))];
        let app = tauri::test::mock_builder()
            .manage(without_link_args(env))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("the mock app builds");
        assert_eq!(app.env().args_os, vec![binary]);
    }

    #[test]
    fn the_hold_keeps_one_copy_of_a_link_and_a_take_empties_it() {
        let hold = Hold::default();
        for held in [link("pay"), link("view"), link("pay")] {
            hold.put(held);
        }
        assert_eq!(hold.take(), vec![link("pay"), link("view")]);
        assert_eq!(hold.take(), Vec::<String>::new());
        hold.put(link("pay"));
        assert_eq!(hold.take(), vec![link("pay")]);
    }

    #[test]
    fn a_log_line_names_the_action_and_the_network_and_no_parameter() {
        let query = format!("to={AGENT}&amount=25%20HF&memo=Order%20secret%201042");
        let line = described(&link(&format!("pay?{query}")));
        assert_eq!(line, format!("a link to pay on {NETWORK}"));
        for value in ["to=", AGENT, "25", "HF", "memo", "secret", "1042", "?"] {
            assert!(!line.contains(value), "{line:?} holds {value:?}");
        }
    }

    #[test]
    fn a_log_line_names_no_action_or_network_that_is_not_valid() {
        for (bad, line) in [
            (
                format!("{DEEP_LINK_SCHEME}://{NETWORK}/pay-secret?memo=x"),
                format!("a link to an unknown action on {NETWORK}"),
            ),
            (
                format!("{DEEP_LINK_SCHEME}://{NETWORK}/pay/secret"),
                format!("a link to an unknown action on {NETWORK}"),
            ),
            (
                format!("{DEEP_LINK_SCHEME}://uhC0ksecret/pay"),
                "a link to pay on an unknown network".to_string(),
            ),
            (
                format!("{DEEP_LINK_SCHEME}://{}%20/pay", &NETWORK[..52]),
                "a link to pay on an unknown network".to_string(),
            ),
            (
                format!("{DEEP_LINK_SCHEME}://user:secret@{NETWORK}:99/view"),
                format!("a link to view on {NETWORK}"),
            ),
            (
                "not a link secret".to_string(),
                "a link to an unknown action on an unknown network".to_string(),
            ),
        ] {
            assert_eq!(described(&bad), line, "{bad}");
        }
    }

    #[test]
    fn a_log_line_keeps_the_case_of_the_network() {
        let mixed = format!("{DEEP_LINK_SCHEME}://{NETWORK}/trade");
        assert!(described(&mixed).ends_with(NETWORK));
    }
}
