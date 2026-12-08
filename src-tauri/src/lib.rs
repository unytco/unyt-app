mod account_check;
mod account_restore;
mod agent_key_backup;
mod app_config;
mod arc_factor;
mod command_error;
mod joining;
mod keystore_restore;
mod launch_values;
mod navigation;
mod runtime;
#[cfg(desktop)]
mod updater;
mod utils;
mod vouchers;

mod consts {
    include!(concat!(env!("OUT_DIR"), "/consts.rs"));
}

pub use app_config::{get_version, AppConfig};
use consts::DEEP_LINK_SCHEME;
pub use consts::{APP_ID_PREFIX, IDENTIFIER_DIR};

use crate::runtime::status::{EnvRuntimeStatus, EnvStatusManager};

use std::sync::Arc;
use tauri::{Emitter, Listener, Manager};
use tauri_plugin_deep_link::DeepLinkExt;
use tracing::{error, info};

#[cfg(not(mobile))]
mod menu;

/// Local-testnet build only (compiled under `--features testnet`): bake the
/// software-rendering environment and local-rendezvous defaults so the
/// self-contained AppImage "just runs" on any Linux host — no manual env exports,
/// no Xvfb/Xephyr. Called as the first thing in [`run`], before any Tauri/GTK/WebKit
/// init. A build without the `testnet` feature never compiles this, so it keeps its native
/// GPU path.
///
/// Every value is set only when the variable is unset, so an operator's launch-time
/// value always wins (default semantics): override the rendezvous with a fleet's
/// gateway-IP `UNYT_BOOTSTRAP_URL`/`UNYT_RELAY_URL`, or force the GPU path back on by
/// exporting the WebKit vars yourself.
#[cfg(feature = "testnet")]
fn apply_testnet_env() {
    fn set_if_unset(key: &str, value: &str) {
        if std::env::var_os(key).is_none() {
            // Sound: run() is single-threaded here (this is its first statement,
            // before any thread or async runtime is spawned).
            std::env::set_var(key, value);
        }
    }

    // Software-render the WebKitGTK webview via system Mesa (llvmpipe/swrast), which
    // draws on any host regardless of GPU-driver state — sidestepping the black-window
    // trap the GBM/DMABUF GPU path hits on hosts without a working driver.
    #[cfg(target_os = "linux")]
    {
        set_if_unset("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        set_if_unset("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        set_if_unset("LIBGL_ALWAYS_SOFTWARE", "1");
        // Force GTK's X11 backend only when an X server is actually REACHABLE —
        // not merely when DISPLAY is set. A stale/dead DISPLAY on a Wayland host
        // (the X server exited, or never ran) would otherwise pin x11, and GTK's
        // X11 backend then dials that dead socket via Xlib and comes up with NO
        // window. So we require BOTH: a non-empty DISPLAY (Xlib needs it to pick a
        // display) AND a successful connect to that display's local X socket at
        // /tmp/.X11-unix/X<n> — live on a real X11 host, or on a Wayland host whose
        // XWayland is running. A pure-Wayland host with no live X server fails the
        // probe, so we leave GDK_BACKEND unset and GTK picks the native Wayland
        // backend. Still set-if-unset, so an operator override always wins.
        fn x_socket_path(display: &str) -> Option<String> {
            // DISPLAY is "[host]:<n>[.<screen>]"; the local X server listens on
            // the unix socket /tmp/.X11-unix/X<n> (screen number is irrelevant).
            let after_colon = display.rsplit_once(':')?.1;
            let num = after_colon.split('.').next()?;
            if num.is_empty() || !num.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            Some(format!("/tmp/.X11-unix/X{num}"))
        }
        let x11_reachable = std::env::var("DISPLAY")
            .ok()
            .filter(|d| !d.is_empty())
            .and_then(|d| x_socket_path(&d))
            .is_some_and(|path| std::os::unix::net::UnixStream::connect(path).is_ok());
        if x11_reachable {
            set_if_unset("GDK_BACKEND", "x11");
        }
    }

    // Default peer discovery at the local rendezvous (bootstrap :8888 / relay :8889).
    // Read at runtime by
    // `runtime::boot::holochain::network_config`; unset leaves the production defaults.
    // An operator running the container fleet overrides these at launch with the
    // fleet's gateway-IP rendezvous so app and containers share one relay home
    // (app-under-test.md).
    // A URL set at build time wins over these defaults, as a launch-time one does.
    for (key, value) in [
        ("UNYT_BOOTSTRAP_URL", "http://localhost:8888"),
        ("UNYT_RELAY_URL", "http://localhost:8889"),
    ] {
        if crate::runtime::boot::holochain::network_env(key).is_none() {
            set_if_unset(key, value);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(feature = "testnet")]
    apply_testnet_env();

    tracing::debug!(target: "unyt", "Starting Tauri application");
    tracing::debug!(target: "unyt", "Building Tauri application with plugins");

    let mut builder = tauri::Builder::default().invoke_handler(tauri::generate_handler![
        runtime::events::get_runtime_status,
        runtime::boot::progenitor::is_authorized_progenitor,
        utils::tauri::open_network,
        utils::tauri::open_dashboard,
        utils::tauri::retry_network_setup,
        runtime::events::open_logs_folder,
        runtime::events::ui_ready,
        runtime::boot::lair::unlock_lair,
        joining::generate_agent_key,
        joining::get_onboarding_identity,
        runtime::boot::holochain::get_joining_service_url,
        joining::sign_reconnect_timestamp,
        vouchers::sign_voucher_request,
        joining::install_network_app,
        joining::list_installed_apps,
        joining::uninstall_network_app,
        joining::reset_joining_state,
        joining::complete_hc_auth_and_restart,
        agent_key_backup::export_agent_key,
        agent_key_backup::flag::backup_status,
        keystore_restore::choose_keystore_backup,
        keystore_restore::read_keystore_backup,
        keystore_restore::check_backup_passphrase,
        keystore_restore::discard_pending_restore,
        keystore_restore::restore_account,
        account_check::check_account_again,
        account_restore::retry_account_restore,
        account_restore::abandon_account_restore,
        account_restore::join_fresh_after_restore,
        agent_key_backup::quit_app,
        #[cfg(desktop)]
        updater::install_update,
    ]);

    tracing::debug!(target: "unyt", "Added logging plugin and runtime commands");

    builder = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init());
    tracing::debug!(target: "unyt", "Added deep-link and notification plugins");

    builder = builder.plugin(tauri_plugin_process::init());
    tracing::debug!(target: "unyt", "Added process plugin");

    builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init());
    tracing::debug!(target: "unyt", "Added dialog and fs plugins");

    builder = builder.plugin(tauri_plugin_http::init());
    tracing::debug!(target: "unyt", "Added HTTP plugin");

    builder = builder.plugin(tauri_plugin_shell::init());
    tracing::debug!(target: "unyt", "Added shell plugin");

    // The log bridge owns the global logger, so webview lines take its filter and file.
    builder = builder.plugin(tauri_plugin_log::Builder::new().skip_logger().build());

    builder = builder.plugin(navigation::init());
    builder = builder.plugin(launch_values::init());

    #[cfg(desktop)]
    {
        builder = builder.plugin(updater::plugin());
        tracing::debug!(target: "unyt", "Added updater plugin");
    }

    // Full-mock test builds only: forward the launch-time UNYT_MOCK_SCENARIO to the webview
    // as `window.__unytMockScenario` BEFORE the app entry runs, so ONE mock binary serves
    // every scenario at launch instead of baking one per scenario. index.ts / mock-conductor.ts
    // already read this global first and fall back to the build-time VITE_MOCK_SCENARIO, and
    // js_init_script runs before the page's own scripts on every load — so the synchronous
    // scenario read (and the specs' early __unytMockScenarioActive read) see it, no frontend
    // change needed. is_mock_runtime() is false in production, so this is never registered there.
    // Only inject when a scenario is actually named at launch. An empty/unset var leaves the
    // global undefined so index.ts falls back to the build-time VITE_MOCK_SCENARIO — `??`
    // treats "" as a value, not a fallback, so injecting "" would clobber a baked-scenario
    // dev build's fallback.
    if crate::runtime::mock::is_mock_runtime() {
        if let Some(scenario) = std::env::var("UNYT_MOCK_SCENARIO")
            .ok()
            .filter(|s| !s.is_empty())
        {
            let script = format!(
                "window.__unytMockScenario = {};",
                serde_json::to_string(&scenario).unwrap_or_else(|_| "\"\"".to_string())
            );
            builder = builder.plugin(
                tauri::plugin::Builder::<tauri::Wry, ()>::new("mock-scenario")
                    .js_init_script(script)
                    .build(),
            );
            tracing::debug!(target: "unyt", "Added mock-scenario init-script plugin (scenario '{scenario}')");
        }
    }

    builder = builder.on_window_event(|window, event| {
        if let tauri::WindowEvent::CloseRequested { .. } = event {
            if window.label() == "main" {
                tracing::info!(target: "unyt", "Main window closed, exiting application");
                window.app_handle().exit(0);
            }
        }
    });

    // `unlock_lair` boots the conductor through `start_with_config` with the real
    // config, so this config is a placeholder.
    {
        use crate::runtime::boot::holochain::{holochain_dir, network_config};
        builder = builder.plugin(tauri_plugin_holochain::init_deferred(
            tauri_plugin_holochain::HolochainPluginConfig::new(
                holochain_dir(),
                network_config().network,
            ),
        ));
    }
    info!("Added holochain plugin (direct mode, deferred boot)");

    builder = builder.setup(move |app| {
        app.manage(keystore_restore::RestoreSession::default());
        keystore_restore::remove_staging_at_start();

        if let Ok(wasm_log) = std::env::var("UNYT_WASM_LOG") {
            std::env::set_var("WASM_LOG", wasm_log);
        } else {
            let log_config = runtime::logs::LogConfig::load(app.handle());
            std::env::set_var("WASM_LOG", &log_config.wasm_level);
        }

        runtime::init(app.handle())?;
        joining::init(app.handle());
        tracing::debug!(target: "unyt", "Tauri setup initialized");

        // Sync menu log-level check marks with the persisted config.
        // build_menu() used defaults because PathResolver wasn't ready yet.
        #[cfg(not(mobile))]
        {
            let log_config = runtime::logs::LogConfig::load(app.handle());
            menu::sync_log_checks(app.handle(), &log_config);
        }

        let handle = app.handle().clone();

        #[cfg(mobile)]
        {
            tracing::debug!(target: "unyt", "Mobile platform detected, adding mobile-specific plugins");
            app.handle().plugin(tauri_plugin_barcode_scanner::init())?;
            tracing::debug!(target: "unyt", "Added barcode scanner plugin");
            app.handle()
                .plugin(tauri_plugin_safe_area_insets_css::init())?;
            tracing::debug!(target: "unyt", "Added safe area insets CSS plugin");
        }

        #[cfg(not(mobile))]
        {
            tracing::debug!(target: "unyt", "Desktop platform detected, adding desktop-specific plugins");

            let agent_id = std::env::var("AGENT_ID").unwrap_or_else(|_| "".into());
            if agent_id.is_empty() {
                app.handle()
                    .plugin(tauri_plugin_single_instance::init(move |app, argv, _cwd| {
                        info!("Second instance detected, focusing the app");
                        utils::tauri::focus_front_window(app);

                        // On Linux/Windows, deep link URLs arrive as argv when a second
                        // instance is launched. Forward them through the same event channel
                        // so the frontend deep-link service handles them uniformly.
                        let scheme_prefix = format!("{DEEP_LINK_SCHEME}://");
                        for arg in argv.iter() {
                            if arg.starts_with(&scheme_prefix) {
                                tracing::info!(target: "unyt", "Deep link received via single-instance argv: {}", arg);
                                let _ = app.emit("unyt://deep-link", arg.clone());
                            }
                        }
                    }))?;
            } else {
                tracing::debug!(target: "unyt", "AGENT_ID set, skipping single_instance plugin to allow multiple instances");
            }
        }

        // On Linux and Windows this registers the scheme for the running binary, so it works
        // where no installer has run. macOS takes the scheme from the app bundle instead.
        #[cfg(desktop)]
        {
            if let Err(e) = app.deep_link().register(DEEP_LINK_SCHEME) {
                tracing::warn!(target: "unyt", "Failed to register {DEEP_LINK_SCHEME}:// scheme: {}", e);
            } else {
                tracing::debug!(target: "unyt", "Registered {DEEP_LINK_SCHEME}:// scheme handler");
            }
        }

        let handle_for_links = handle.clone();
        app.deep_link().on_open_url(move |event| {
            for url in event.urls() {
                let url_str = url.to_string();
                tracing::info!(target: "unyt", "Deep link received: {}", url_str);
                utils::tauri::focus_front_window(&handle_for_links);
                let _ = handle_for_links.emit("unyt://deep-link", url_str);
            }
        });

        // Drive app setup off the `LairReady` runtime status rather than the
        // plugin's raw `holochain://ready` event. `unlock_lair` boots the
        // conductor (which fires `holochain://ready`) but only marks `LairReady`
        // when the conductor is actually ready to serve — i.e. open mode, or
        // authenticated mode once the agent key is authorized. In the interim
        // hc-auth states (`HcAuthRequired`/`HcAuthFailed`) it deliberately does
        // NOT set `LairReady`, so setup waits until `complete_hc_auth_and_restart`
        // drives the conductor the rest of the way. (Matches the `develop` flow.)
        let setup_triggered = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

        let setup_triggered_clone = setup_triggered.clone();
        let handle_ready = handle.clone();
        app.handle()
            .listen("runtime://status-update", move |event| {
                let status: EnvRuntimeStatus = match serde_json::from_str(event.payload()) {
                    Ok(s) => s,
                    Err(_) => return,
                };
                if status != EnvRuntimeStatus::LairReady
                    || setup_triggered_clone.swap(true, std::sync::atomic::Ordering::SeqCst)
                {
                    return;
                }
                info!("Lair ready, triggering application setup");
                let window_handle = handle_ready.clone();
                let setup_flag = setup_triggered_clone.clone();
                tauri::async_runtime::spawn(async move {
                    match utils::tauri::setup(window_handle.clone()).await {
                        Ok(port) => {
                            info!("Setup completed successfully");
                            utils::tauri::post_conductor_ready(window_handle, port).await;
                        }
                        Err(err) => {
                            let error_msg = format!("Failed to setup: {err:?}");
                            error!("{error_msg}");
                            let state_manager = window_handle.state::<Arc<EnvStatusManager>>();
                            state_manager
                                .update_status(EnvRuntimeStatus::AppInstallationError(error_msg));
                            setup_flag.store(false, std::sync::atomic::Ordering::SeqCst);
                        }
                    }
                });
            });

        let handle_failed = handle.clone();
        app.handle()
            .listen(tauri_plugin_holochain::EVENT_SETUP_FAILED, move |event| {
                let msg = event.payload().to_string();
                error!("Holochain conductor setup failed: {msg}");
                let state_manager = handle_failed.state::<Arc<EnvStatusManager>>();
                state_manager.update_status(EnvRuntimeStatus::ConductorError(msg));
            });

        // Kick off the initial lair-unlock attempt with no password. If the lair
        // is unencrypted (or `UNYT_BYPASS_PASSWORD` is set) this boots the
        // conductor straight away and the `holochain://ready` listener above runs
        // setup. If a password is required, `unlock_lair` surfaces
        // `LairAwaitingPassword` and the UI prompts; the user-entered password
        // re-invokes `unlock_lair`, which then boots and fires `holochain://ready`.
        let handle_for_unlock = handle.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) =
                runtime::boot::lair::unlock_lair(handle_for_unlock.clone(), None).await
            {
                info!("Lair is locked or awaiting initial password: {}", e);
            }
        });

        tracing::debug!(target: "unyt", "Tauri application setup completed");
        Ok(())
    });

    #[cfg(not(mobile))]
    {
        tracing::debug!(target: "unyt", "Adding desktop menu");
        builder = builder.menu(menu::build_menu);
        tracing::debug!(target: "unyt", "Desktop menu added");
    }

    tracing::debug!(target: "unyt", "Starting Tauri application run loop");
    builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                // The main window persists (app switches are in-place rebinds), so
                // the only zero-window moment is the one-time boot replace of a
                // pre-existing `main` — suppress auto-exit just for that. Real
                // quits (the user closing the window) happen with the flag clear
                // and exit naturally so Holochain's Drop handlers flush.
                if crate::utils::tauri::is_replacing_main() {
                    tracing::debug!(target: "unyt", "Exit requested during boot main-window replace — preventing");
                    api.prevent_exit();
                } else {
                    tracing::info!(target: "unyt", "Exit requested, allowing clean shutdown via drop handlers");
                }
            }
        });
}

#[cfg(test)]
#[path = "../build/identity.rs"]
mod build_identity;

#[cfg(test)]
mod tests {
    use super::build_identity::{consts_rs, joining_service_url, release_repo, resolve};
    use super::consts::{APP_ID_PREFIX, DEEP_LINK_SCHEME, IDENTIFIER_DIR};
    use crate::updater::tests::PUBKEY;
    use serde_json::{json, Value};
    use std::env::VarError;

    const CONFIG: &str = include_str!("../tauri.conf.json");
    const TESTNET_CONFIG: &str = include_str!("../tauri.testnet.conf.json");

    fn parse(config: &str) -> Value {
        serde_json::from_str(config).unwrap()
    }

    fn identity() -> String {
        json!({
            "identifier": "org.example.release",
            "productName": "Example Release",
            "mainBinaryName": "example-release",
            "plugins": {
                "updater": { "pubkey": PUBKEY },
                "deep-link": {
                    "mobile": [{ "scheme": ["example-release"] }],
                    "desktop": { "schemes": ["example-release"] }
                }
            }
        })
        .to_string()
    }

    fn env<'a>(vars: &'a [(&str, &str)]) -> impl Fn(&str) -> Result<String, VarError> + 'a {
        |name| {
            vars.iter()
                .find(|(var, _)| *var == name)
                .map(|(_, value)| value.to_string())
                .ok_or(VarError::NotPresent)
        }
    }

    #[test]
    fn identity_defaults_come_from_tauri_conf() {
        let conf = parse(CONFIG);
        assert_eq!(IDENTIFIER_DIR, conf["identifier"]);
        assert_eq!(APP_ID_PREFIX, conf["mainBinaryName"]);
        assert_eq!(
            DEEP_LINK_SCHEME,
            conf["plugins"]["deep-link"]["desktop"]["schemes"][0]
        );
    }

    #[test]
    fn without_an_identity_file_the_app_is_unyt_dev_with_no_updater_key() {
        let dev = resolve(CONFIG, None);
        let conf = parse(CONFIG);
        assert_eq!(conf["productName"], "Unyt Dev");
        assert_eq!(dev.identifier_dir, "co.unyt.unyt-app.dev");
        assert_eq!(dev.app_id_prefix, "unyt-app-dev");
        assert_eq!(dev.deep_link_scheme, "unyt-app-dev");
        assert_eq!(
            conf["plugins"]["deep-link"]["mobile"][0]["scheme"][0],
            "unyt-app-dev"
        );
        assert_eq!(dev.updater_pubkey, "");
    }

    #[test]
    fn an_identity_file_names_the_app_and_keeps_the_rest_of_tauri_conf() {
        let release = resolve(CONFIG, Some(&identity()));
        assert_eq!(release.identifier_dir, "org.example.release");
        assert_eq!(release.app_id_prefix, "example-release");
        assert_eq!(release.deep_link_scheme, "example-release");
        assert_eq!(release.updater_pubkey, PUBKEY);

        let mut merged = parse(CONFIG);
        json_patch::merge(&mut merged, &parse(&identity()));
        assert_eq!(merged["productName"], "Example Release");
        assert_eq!(merged["plugins"]["updater"]["requireSignedVersion"], true);
        assert_eq!(merged["app"], parse(CONFIG)["app"]);
    }

    #[test]
    fn the_build_bakes_the_identity_and_release_repo_its_environment_names() {
        let identity = identity();
        let release = consts_rs(
            CONFIG,
            env(&[
                ("TAURI_CONFIG", &identity),
                ("UNYT_RELEASE_REPO", "example/app"),
                ("HOLOCHAIN_ARC_FACTOR", "0"),
                ("UNYT_JOINING_SERVICE_URL", "https://joining.example"),
            ]),
            "0.7.0",
        );
        for line in [
            r#"HOLOCHAIN_ARC_FACTOR: &str = "0";"#,
            r#"HOLOCHAIN_VERSION: &str = "0.7.0";"#,
            r#"IDENTIFIER_DIR: &str = "org.example.release";"#,
            r#"APP_ID_PREFIX: &str = "example-release";"#,
            r#"DEEP_LINK_SCHEME: &str = "example-release";"#,
            r#"JOINING_SERVICE_URL: &str = "https://joining.example";"#,
            r#"RELEASE_REPO: Option<&str> = Some("example/app");"#,
        ] {
            assert!(release.contains(line), "{line} is not in\n{release}");
        }

        let dev = consts_rs(CONFIG, env(&[]), "0.7.0");
        for line in [
            r#"HOLOCHAIN_ARC_FACTOR: &str = "";"#,
            r#"IDENTIFIER_DIR: &str = "co.unyt.unyt-app.dev";"#,
            r#"DEEP_LINK_SCHEME: &str = "unyt-app-dev";"#,
            r#"JOINING_SERVICE_URL: &str = "https://joining.unyt.dev";"#,
            "RELEASE_REPO: Option<&str> = None;",
        ] {
            assert!(dev.contains(line), "{line} is not in\n{dev}");
        }
    }

    #[test]
    #[should_panic(expected = "pins no plugins.updater.pubkey")]
    fn the_build_fails_on_a_release_repo_without_an_identity_file_that_pins_a_key() {
        consts_rs(
            CONFIG,
            env(&[("UNYT_RELEASE_REPO", "example/app")]),
            "0.7.0",
        );
    }

    #[test]
    fn the_testnet_config_gives_the_testnet_build_its_own_identity() {
        let dev = resolve(CONFIG, None);
        let testnet = resolve(CONFIG, Some(TESTNET_CONFIG));
        let conf = parse(TESTNET_CONFIG);
        assert_eq!(testnet.identifier_dir, conf["identifier"]);
        assert_eq!(testnet.app_id_prefix, conf["mainBinaryName"]);
        assert_eq!(
            testnet.deep_link_scheme,
            conf["plugins"]["deep-link"]["desktop"]["schemes"][0]
        );
        assert_ne!(testnet.identifier_dir, dev.identifier_dir);
        assert_ne!(testnet.app_id_prefix, dev.app_id_prefix);
        assert_ne!(testnet.deep_link_scheme, dev.deep_link_scheme);
    }

    #[test]
    fn the_build_fails_on_an_identity_file_that_keeps_part_of_the_base_identity() {
        let mut desktop_only = parse(&identity());
        desktop_only["plugins"]["deep-link"]
            .as_object_mut()
            .unwrap()
            .remove("mobile");
        for partial in [
            json!({ "identifier": "org.example.release" }),
            json!({ "mainBinaryName": "example-release" }),
            json!({ "plugins": { "deep-link": { "desktop": { "schemes": ["other"] } } } }),
            json!({ "identifier": "org.example.release", "mainBinaryName": "example-release" }),
            desktop_only,
        ] {
            let refused = std::panic::catch_unwind(|| resolve(CONFIG, Some(&partial.to_string())))
                .err()
                .and_then(|panic| panic.downcast::<String>().ok());
            assert!(
                refused.is_some_and(|message| message.contains("keeps tauri.conf.json's")),
                "{partial} was not refused for keeping part of the base identity"
            );
        }
        resolve(CONFIG, Some(r#"{"productName":"Example"}"#));
    }

    #[test]
    fn a_build_joins_through_testnets_joining_service_unless_it_names_another_or_none() {
        assert_eq!(
            joining_service_url(Err(VarError::NotPresent)),
            "https://joining.unyt.dev"
        );
        assert_eq!(joining_service_url(Ok(String::new())), "");
        assert_eq!(
            joining_service_url(Ok("https://joining.example".into())),
            "https://joining.example"
        );
    }

    #[test]
    fn a_build_that_names_no_release_repo_and_pins_no_key_never_updates_itself() {
        assert_eq!(release_repo(Err(VarError::NotPresent), ""), None);
        assert_eq!(release_repo(Ok(String::new()), ""), None);
    }

    #[test]
    fn a_build_updates_from_the_release_repo_it_names() {
        for repo in ["example/app", "a-1/b_2.c"] {
            assert_eq!(release_repo(Ok(repo.into()), PUBKEY).as_deref(), Some(repo));
        }
    }

    #[test]
    #[should_panic(expected = "pins no plugins.updater.pubkey")]
    fn the_build_fails_on_a_release_repo_with_no_updater_key_to_verify_it() {
        release_repo(Ok("example/app".into()), "");
    }

    #[test]
    #[should_panic(expected = "names no GitHub repo to update from")]
    fn the_build_fails_on_an_updater_key_with_no_release_repo_to_update_from() {
        release_repo(Err(VarError::NotPresent), PUBKEY);
    }

    #[test]
    fn the_build_fails_on_an_updater_key_the_updater_cannot_read() {
        use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
        let raw = String::from_utf8(BASE64.decode(PUBKEY).unwrap()).unwrap();
        for key in [
            "TO BE SET: the release key".to_owned(),
            raw,
            format!("{PUBKEY}\n"),
            format!(" {PUBKEY}"),
            BASE64.encode("untrusted comment: minisign public key\nnot a key\n"),
        ] {
            let built = std::panic::catch_unwind(|| release_repo(Ok("example/app".into()), &key));
            assert!(built.is_err(), "{key:?} was accepted");
        }
    }

    #[cfg(unix)]
    #[test]
    #[should_panic(expected = "not UTF-8")]
    fn the_build_fails_on_a_release_repo_that_is_not_utf8() {
        use std::os::unix::ffi::OsStringExt;
        release_repo(
            Err(VarError::NotUnicode(std::ffi::OsString::from_vec(
                b"example/\xffapp".to_vec(),
            ))),
            PUBKEY,
        );
    }

    #[test]
    fn the_build_fails_on_a_release_repo_that_is_not_an_owner_and_name() {
        for value in [
            "example",
            "example/",
            "/app",
            "example/app/releases",
            "https://github.com/example/app",
            "example/..",
            "exam ple/app",
            "example/app\"",
        ] {
            let built = std::panic::catch_unwind(|| release_repo(Ok(value.into()), PUBKEY));
            assert!(built.is_err(), "{value:?} was accepted");
        }
    }
}
