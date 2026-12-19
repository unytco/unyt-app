use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{App, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const SPLASH_COMMANDS: &[&str] = &[
    "get_runtime_status",
    "unlock_lair",
    "export_agent_key",
    "backup_status",
    "choose_keystore_backup",
    "read_keystore_backup",
    "check_backup_passphrase",
    "discard_pending_restore",
    "restore_account",
    "check_account_again",
    "retry_account_restore",
    "abandon_account_restore",
    "join_fresh_after_restore",
    "generate_agent_key",
    "sign_reconnect_timestamp",
    "complete_hc_auth_and_restart",
    "retry_network_setup",
    "quit_app",
    "plugin:event|listen",
    "plugin:event|unlisten",
    "plugin:notification|is_permission_granted",
    "plugin:log|log",
];

const SPLASH_REFUSED_PLUGIN_COMMANDS: &[&str] = &[
    "plugin:shell|open",
    "plugin:dialog|open",
    "plugin:http|fetch",
    "plugin:event|emit",
    "plugin:notification|notify",
    "plugin:window|close",
    "plugin:webview|internal_toggle_devtools",
];

const MAIN_PLUGIN_COMMANDS: &[&str] = &[
    "plugin:shell|open",
    "plugin:dialog|open",
    "plugin:http|fetch",
    "plugin:event|listen",
    "plugin:event|unlisten",
    "plugin:log|log",
];

/// Left out of both windows: `sign_payload`, which signs any bytes with any key lair holds, and
/// `set_user_network_config`, which repoints the conductor's bootstrap and relay.
const MAIN_HOLOCHAIN_COMMANDS: &[&str] = &[
    "plugin:holochain|sign_zome_call",
    "plugin:holochain|app_request",
    "plugin:holochain|get_user_network_config",
    "plugin:holochain|default_user_network_config",
];

struct Registered {
    name: String,
    android_only: bool,
}

fn registered_commands() -> Vec<Registered> {
    let (_, handlers) = include_str!("../src/lib.rs")
        .split_once("generate_handler![")
        .expect("run registers its commands");
    let (list, _) = handlers.split_once("])").expect("the list closes");
    let commands: Vec<Registered> = list
        .split(',')
        .filter_map(|entry| {
            let path = entry.trim();
            let name = path.rsplit("::").next().filter(|name| !name.is_empty())?;
            Some(Registered {
                name: name.to_string(),
                android_only: path.contains(r#"#[cfg(target_os = "android")]"#),
            })
        })
        .collect();
    assert!(!commands.is_empty(), "no commands read from lib.rs");
    assert!(
        commands.iter().any(|command| command.android_only),
        "no Android command read from lib.rs"
    );
    commands
}

fn acl_manifests() -> serde_json::Value {
    serde_json::from_str(include_str!("../gen/schemas/acl-manifests.json"))
        .expect("the build writes the ACL manifests")
}

fn holochain_commands() -> Vec<String> {
    let mut commands: Vec<String> = acl_manifests()["holochain"]["permissions"]
        .as_object()
        .expect("the holochain plugin declares permissions")
        .values()
        .filter_map(|permission| permission["commands"]["allow"].as_array())
        .flatten()
        .filter_map(|command| command.as_str())
        .map(|command| format!("plugin:holochain|{command}"))
        .collect();
    commands.sort();
    commands.dedup();
    assert!(
        !commands.is_empty(),
        "no holochain commands read from the ACL manifests"
    );
    commands
}

type Window = WebviewWindow<MockRuntime>;

fn app_windows() -> (App<MockRuntime>, Window, Window) {
    let app = mock_builder()
        .build(tauri::generate_context!(test = true))
        .expect("the app builds from its own config");
    let open = |label: &str| {
        WebviewWindowBuilder::new(&app, label, WebviewUrl::default())
            .build()
            .expect("the window opens")
    };
    let (splash, main) = (open("splashscreen"), open("main"));
    (app, splash, main)
}

fn app_url() -> &'static str {
    if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    }
}

/// Only a "not allowed" error counts as refused: this mock app registers none of the
/// app's commands or plugins, so a call the capabilities allow can still fail after the
/// check.
fn allowed_from(window: &Window, page: &str, cmd: &str) -> bool {
    let response = get_ipc_response(
        window,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: page.parse().unwrap(),
            body: InvokeBody::default(),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    );
    match response {
        Ok(_) => true,
        Err(error) => {
            let error = error.to_string();
            assert!(
                !error.contains("Command not found") && !error.contains("Plugin not found"),
                "the ACL does not know {cmd}: {error}"
            );
            !error.contains("not allowed")
        }
    }
}

fn allowed(window: &Window, cmd: &str) -> bool {
    allowed_from(window, app_url(), cmd)
}

#[test]
fn the_splash_reaches_only_its_boot_commands() {
    let (_app, splash, _main) = app_windows();
    let registered = registered_commands();
    for cmd in registered
        .iter()
        .map(|command| command.name.as_str())
        .chain(SPLASH_REFUSED_PLUGIN_COMMANDS.iter().copied())
    {
        assert_eq!(
            allowed(&splash, cmd),
            SPLASH_COMMANDS.contains(&cmd),
            "splashscreen calling {cmd}"
        );
    }
    for cmd in SPLASH_COMMANDS {
        assert!(allowed(&splash, cmd), "splashscreen calling {cmd}");
    }
}

/// Runs on a desktop, which grants no Android command.
#[test]
fn the_main_window_reaches_every_command_its_platform_has() {
    let (_app, _splash, main) = app_windows();
    for command in registered_commands() {
        let cmd = command.name.as_str();
        assert_eq!(
            allowed(&main, cmd),
            !command.android_only,
            "main calling {cmd}"
        );
    }
    for cmd in MAIN_PLUGIN_COMMANDS {
        assert!(allowed(&main, cmd), "main calling {cmd}");
    }
}

#[test]
fn each_window_reaches_only_the_holochain_commands_it_is_given() {
    let (_app, splash, main) = app_windows();
    let holochain = holochain_commands();
    for cmd in MAIN_HOLOCHAIN_COMMANDS {
        assert!(
            holochain.iter().any(|known| known == cmd),
            "the holochain plugin has no {cmd}"
        );
    }
    for cmd in &holochain {
        assert_eq!(
            allowed(&main, cmd),
            MAIN_HOLOCHAIN_COMMANDS.contains(&cmd.as_str()),
            "main calling {cmd}"
        );
        assert!(!allowed(&splash, cmd), "splashscreen calling {cmd}");
    }
}

#[test]
fn no_window_reaches_the_process_plugin() {
    assert!(
        acl_manifests().get("process").is_none(),
        "the ACL knows the process plugin"
    );
}

#[test]
fn no_window_reaches_the_fs_plugin_or_reads_a_link_from_the_deep_link_plugin() {
    let (_app, splash, main) = app_windows();
    for cmd in [
        "plugin:fs|read_file",
        "plugin:fs|write_file",
        "plugin:fs|open",
        "plugin:deep-link|get_current",
    ] {
        assert!(!allowed(&splash, cmd), "splashscreen calling {cmd}");
        assert!(!allowed(&main, cmd), "main calling {cmd}");
    }
}

#[test]
fn a_page_outside_the_app_reaches_nothing() {
    let (_app, splash, main) = app_windows();
    for window in [&splash, &main] {
        for cmd in [
            "get_runtime_status",
            "install_network_app",
            "plugin:holochain|app_request",
        ] {
            assert!(
                !allowed_from(window, "https://example.com/", cmd),
                "{} calling {cmd} from an outside page",
                window.label()
            );
        }
    }
}
