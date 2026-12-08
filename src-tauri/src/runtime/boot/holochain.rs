use crate::app_config::get_version;
use crate::arc_factor::is_zero_arc;
use crate::consts;
use crate::consts::IDENTIFIER_DIR;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri_plugin_holochain::{hc_auth::HcAuthConfig, NetworkConfig};

static IDENTIFIER: OnceLock<String> = OnceLock::new();

pub fn holochain_dir() -> PathBuf {
    tracing::debug!(target: "unyt", "holochain_dir: Determining holochain directory path");
    let use_persistent_dev = std::env::var("UNYT_PERSISTENT_DEV").is_ok();

    let identifier: &'static str = app_identifier();

    let agent_id = std::env::var("AGENT_ID").unwrap_or_else(|_| "".into());

    if tauri::is_dev() && cfg!(not(mobile)) && !use_persistent_dev {
        tracing::info!(target: "unyt", "holochain_dir: Development mode on desktop, creating temporary directory for agent {}", agent_id);
        let tmp_dir = tempfile::Builder::new()
            .prefix(identifier)
            .tempdir()
            .expect("Could not create temporary directory");
        tracing::info!(target: "unyt", "holochain_dir: Temporary directory created: {:?}", tmp_dir.path());

        let tmp_path = tmp_dir.keep();
        tracing::info!(target: "unyt", "holochain_dir: Using temporary path: {:?}", tmp_path);
        tmp_path
    } else {
        tracing::debug!(target: "unyt", "holochain_dir: Production mode or mobile, using app data directory");
        let holochain_path = stable_holochain_dir().expect("Could not get app root");
        tracing::info!(target: "unyt", "holochain_dir: Final holochain path: {:?}", holochain_path);
        holochain_path
    }
}

/// The holochain dir of this version line, or `None` in the desktop dev mode, where
/// every [`holochain_dir`] call makes a new temporary one.
pub fn stable_holochain_dir() -> Option<PathBuf> {
    production_version_dir().map(|(_, version_dir)| version_dir.join("holochain"))
}

/// The stable per-install identifier that keys the app's data root — `IDENTIFIER_DIR`,
/// optionally suffixed by `AGENT_ID` for parallel dev agents. Cached in [`IDENTIFIER`].
fn app_identifier() -> &'static str {
    IDENTIFIER
        .get_or_init(|| {
            let agent_id = std::env::var("AGENT_ID").unwrap_or_else(|_| "".into());
            if agent_id.is_empty() {
                IDENTIFIER_DIR.to_string()
            } else {
                format!("{}-{}", IDENTIFIER_DIR, agent_id)
            }
        })
        .as_str()
}

/// The production data root and current-lineage version dir (`{app_root}`, `{app_root}/{major.minor}`),
/// or `None` in the dev/desktop temp-dir mode where there is no stable per-lineage root.
///
/// Unlike [`holochain_dir`]'s dev branch it never creates a temp directory, so callers that only
/// need the PATH don't spin up a throwaway conductor dir. It does create `app_root`.
pub fn production_version_dir() -> Option<(PathBuf, PathBuf)> {
    let use_persistent_dev = std::env::var("UNYT_PERSISTENT_DEV").is_ok();
    if tauri::is_dev() && cfg!(not(mobile)) && !use_persistent_dev {
        return None;
    }
    let user_data = app_dirs2::get_data_root(app_dirs2::AppDataType::UserData).ok()?;
    let app_root = data_root(&user_data, app_identifier());
    std::fs::create_dir_all(&app_root).ok()?;
    let version_dir = app_root.join(get_version());
    Some((app_root, version_dir))
}

/// The data root of the app `identifier` under the platform's user-data dir `user_data`
/// (`%LOCALAPPDATA%` on Windows): `<user_data>/<identifier>` on every platform.
///
/// Off Windows this is exactly app_dirs2's `app_root`. On Windows `app_root` puts an author
/// folder between the two, and the runtime refuses a data root whose lair socket path,
/// `<root>/<major.minor>/holochain/socket`, runs past 107 bytes.
fn data_root(user_data: &Path, identifier: &str) -> PathBuf {
    user_data.join(app_dirs2::sanitized(identifier))
}

/// The value for a network env var at build time.
/// `""` (the var was unset for this build) reads as absent.
fn build_time_env(var: &str) -> Option<&'static str> {
    let value = match var {
        "UNYT_JOINING_SERVICE_URL" => consts::JOINING_SERVICE_URL,
        "UNYT_BOOTSTRAP_URL" => consts::BOOTSTRAP_URL,
        "UNYT_RELAY_URL" => consts::RELAY_URL,
        "UNYT_AUTH_SERVER_URL" => consts::AUTH_SERVER_URL,
        "UNYT_AUTH_RELAY" => consts::AUTH_RELAY,
        _ => "",
    };
    Some(value).filter(|s| !s.is_empty())
}

/// A network setting: the env var at runtime if set and non-empty, else the value
/// set at build time. A runtime value replaces a build-time one but cannot clear it.
pub fn network_env(var: &str) -> Option<String> {
    runtime_over_build_time(std::env::var(var).ok(), build_time_env(var))
}

fn runtime_over_build_time(runtime: Option<String>, build_time: Option<&str>) -> Option<String> {
    runtime
        .filter(|s| !s.is_empty())
        .or_else(|| build_time.map(str::to_string))
}

pub fn joining_service_url() -> Option<String> {
    network_env("UNYT_JOINING_SERVICE_URL")
}

#[tauri::command]
pub fn get_joining_service_url() -> Option<String> {
    joining_service_url()
}

pub struct AppNetworkConfig {
    pub network: NetworkConfig,
    /// Whether hc-auth material should be attached to bootstrap requests.
    pub auth_bootstrap: bool,
    /// Whether hc-auth material should be attached to relay requests.
    pub auth_relay: bool,
}

/// Today's hardcoded endpoints for the given mode — the production defaults every
/// build gets when no override env is set. Kept pure so tests can pin the exact
/// URLs per mode (the bootstrap and relay URL overrides must be provably inert when unset).
fn base_network_config(authenticated: bool) -> NetworkConfig {
    let mut network_config = NetworkConfig::default();
    if authenticated {
        network_config.bootstrap_url =
            url2::Url2::parse("https://hc-auth-iroh-unyt.holochain.org/");
        // Flip auth_relay to true when switching to authenticated relays; until then
        // UNYT_AUTH_RELAY=1 turns it on per run, see auth_flags:
        network_config.relay_url = url2::Url2::parse("https://iroh-relay-unyt.holochain.org");
    } else {
        network_config.bootstrap_url =
            url2::Url2::parse("https://dev-test-bootstrap2.holochain.org");
        network_config.relay_url =
            url2::Url2::parse("https://use1-1.relay.n0.iroh-canary.iroh.link./");
    }
    network_config
}

/// Overrides the bootstrap and relay URLs from `UNYT_BOOTSTRAP_URL` / `UNYT_RELAY_URL`
/// (see [`network_env`]) in both network modes. Unset or empty keeps the default; an
/// invalid URL panics naming the variable.
///
/// An `http://` relay also sets `irohTransport.relayAllowPlainText`, which production
/// holochain requires for a plain-text relay. An existing value is never overwritten.
fn apply_network_env_overrides(
    network_config: &mut NetworkConfig,
    env: impl Fn(&str) -> Option<String>,
) {
    let env_url = |var: &str| -> Option<url2::Url2> {
        let raw = env(var).filter(|s| !s.is_empty())?;
        match url2::Url2::try_parse(&raw) {
            Ok(u) => Some(u),
            Err(e) => panic!("{var} is not a valid URL ({raw:?}): {e}"),
        }
    };

    if let Some(u) = env_url("UNYT_BOOTSTRAP_URL") {
        tracing::info!(target: "unyt", "network_config: UNYT_BOOTSTRAP_URL override: {u}");
        network_config.bootstrap_url = u;
    }
    if let Some(u) = env_url("UNYT_RELAY_URL") {
        tracing::info!(target: "unyt", "network_config: UNYT_RELAY_URL override: {u}");
        if u.scheme() == "http" {
            let advanced = network_config
                .advanced
                .get_or_insert_with(|| serde_json::json!({}));
            if let Some(root) = advanced.as_object_mut() {
                let iroh = root
                    .entry("irohTransport")
                    .or_insert_with(|| serde_json::json!({}));
                if let Some(iroh) = iroh.as_object_mut() {
                    iroh.entry("relayAllowPlainText")
                        .or_insert(serde_json::Value::Bool(true));
                }
            }
        }
        network_config.relay_url = u;
    }
}

/// Returns `(bootstrap_auth, relay_auth)`: whether hc-auth material is attached to each.
///
/// Authenticated mode always auths the bootstrap; the relay only with `UNYT_AUTH_RELAY=1`.
/// A relay with an auth hook silently denies unauthenticated connections, so the peer
/// never appears while the node looks healthy. Invalid values panic rather than read as off.
fn auth_flags(authenticated: bool, env: impl Fn(&str) -> Option<String>) -> (bool, bool) {
    if !authenticated {
        return (false, false);
    }
    let relay = match env("UNYT_AUTH_RELAY").filter(|s| !s.is_empty()) {
        None => false,
        Some(v) => match v.as_str() {
            "1" | "true" => true,
            "0" | "false" => false,
            other => panic!("UNYT_AUTH_RELAY is not a boolean ({other:?}): use 1 or 0"),
        },
    };
    (true, relay)
}

pub fn network_config() -> AppNetworkConfig {
    tracing::debug!(target: "unyt", "network_config: Creating network configuration");

    let authenticated = joining_service_url().is_some();
    let mut network_config = base_network_config(authenticated);
    if authenticated {
        tracing::info!(target: "unyt", "network_config: Authenticated mode (hc-auth-iroh-unyt)");
    } else {
        tracing::info!(target: "unyt", "network_config: Open mode (dev-test-bootstrap2)");
    }
    let (auth_bootstrap, auth_relay) = auth_flags(authenticated, network_env);

    apply_network_env_overrides(&mut network_config, network_env);
    tracing::info!(target: "unyt", "network_config: Bootstrap URL set to: {:?}", network_config.bootstrap_url);
    tracing::info!(target: "unyt", "network_config: auth_bootstrap={}, auth_relay={}", auth_bootstrap, auth_relay);

    tracing::info!(target: "unyt", "network_config: HOLOCHAIN_ARC_FACTOR: {:?}", consts::HOLOCHAIN_ARC_FACTOR);
    if is_zero_arc(consts::HOLOCHAIN_ARC_FACTOR) {
        tracing::debug!(target: "unyt", "network_config: zero arc mode, this node stores no shard of the DHT");
        network_config.target_arc_factor = 0;
    } else {
        tracing::info!(target: "unyt", "network_config: using Holochain's default arc factor");
    }

    tracing::debug!(target: "unyt", "network_config: Network configuration created successfully");
    AppNetworkConfig {
        network: network_config,
        auth_bootstrap,
        auth_relay,
    }
}

const DEFAULT_AUTH_SERVER_URL: &str = "https://hc-auth-iroh-unyt.holochain.org";

/// The hc-auth server URL: `UNYT_AUTH_SERVER_URL` if set (runtime env, else set at
/// build time, see [`network_env`]), else the production default.
/// Unset or empty uses the default. Panics when an invalid URL is set.
/// The raw value is passed through unnormalized.
fn auth_server_url(env: impl Fn(&str) -> Option<String>) -> String {
    let Some(raw) = env("UNYT_AUTH_SERVER_URL").filter(|s| !s.is_empty()) else {
        return DEFAULT_AUTH_SERVER_URL.to_string();
    };
    if let Err(e) = url2::Url2::try_parse(&raw) {
        panic!("UNYT_AUTH_SERVER_URL is not a valid URL ({raw:?}): {e}");
    }
    tracing::info!(target: "unyt", "hc_auth_config: UNYT_AUTH_SERVER_URL override: {raw}");
    raw
}

/// hc-auth config for authenticated mode. `Some` iff a joining service is
/// configured (the same condition `network_config()` uses to switch to the
/// authenticated bootstrap/relay). The `auth_bootstrap`/`auth_relay` flags
/// mirror that config so the auth material is attached to the right requests.
pub fn hc_auth_config(app_net_cfg: &AppNetworkConfig) -> Option<HcAuthConfig> {
    joining_service_url().map(|_| HcAuthConfig {
        auth_server_url: auth_server_url(network_env),
        auth_bootstrap: app_net_cfg.auth_bootstrap,
        auth_relay: app_net_cfg.auth_relay,
        use_device_key: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An env getter over a fixed set — the overrides are tested without touching
    /// process env (process env is shared across the parallel test harness).
    fn env_of<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |var| {
            pairs
                .iter()
                .find(|(k, _)| *k == var)
                .map(|(_, v)| v.to_string())
        }
    }

    #[test]
    fn base_open_mode_pins_todays_urls() {
        let cfg = base_network_config(false);
        assert_eq!(
            cfg.bootstrap_url.as_str(),
            "https://dev-test-bootstrap2.holochain.org/"
        );
        assert_eq!(
            cfg.relay_url.as_str(),
            "https://use1-1.relay.n0.iroh-canary.iroh.link./"
        );
        assert!(cfg.advanced.is_none());
    }

    #[test]
    fn base_authenticated_mode_pins_todays_urls() {
        let cfg = base_network_config(true);
        assert_eq!(
            cfg.bootstrap_url.as_str(),
            "https://hc-auth-iroh-unyt.holochain.org/"
        );
        assert_eq!(
            cfg.relay_url.as_str(),
            "https://iroh-relay-unyt.holochain.org/"
        );
        assert!(cfg.advanced.is_none());
    }

    #[test]
    fn no_overrides_is_byte_identical_in_both_modes() {
        // AC: with neither variable set, network behaviour is byte-identical to today.
        // Pin it at the strongest level available: the full serialized config.
        for authenticated in [false, true] {
            let mut cfg = base_network_config(authenticated);
            let before = serde_json::to_value(&cfg).expect("serializes");
            apply_network_env_overrides(&mut cfg, env_of(&[]));
            let after = serde_json::to_value(&cfg).expect("serializes");
            assert_eq!(before, after, "authenticated={authenticated}");
        }
    }

    #[test]
    fn empty_env_values_behave_as_unset() {
        let mut cfg = base_network_config(false);
        let before = serde_json::to_value(&cfg).expect("serializes");
        apply_network_env_overrides(
            &mut cfg,
            env_of(&[("UNYT_BOOTSTRAP_URL", ""), ("UNYT_RELAY_URL", "")]),
        );
        assert_eq!(before, serde_json::to_value(&cfg).expect("serializes"));
    }

    #[test]
    fn overrides_apply_in_both_modes() {
        for authenticated in [false, true] {
            let mut cfg = base_network_config(authenticated);
            apply_network_env_overrides(
                &mut cfg,
                env_of(&[
                    ("UNYT_BOOTSTRAP_URL", "http://127.0.0.1:9910"),
                    ("UNYT_RELAY_URL", "http://127.0.0.1:9920"),
                ]),
            );
            assert_eq!(cfg.bootstrap_url.as_str(), "http://127.0.0.1:9910/");
            assert_eq!(cfg.relay_url.as_str(), "http://127.0.0.1:9920/");
        }
    }

    #[test]
    fn http_relay_override_allows_plain_text_relay() {
        // Production holochain rejects an http relay URL at kitsune2 config validation
        // unless irohTransport.relayAllowPlainText is set — the override must carry it.
        let mut cfg = base_network_config(false);
        apply_network_env_overrides(
            &mut cfg,
            env_of(&[("UNYT_RELAY_URL", "http://127.0.0.1:9920")]),
        );
        assert_eq!(
            cfg.advanced,
            Some(serde_json::json!({ "irohTransport": { "relayAllowPlainText": true } }))
        );
    }

    #[test]
    fn https_relay_override_leaves_advanced_untouched() {
        let mut cfg = base_network_config(false);
        apply_network_env_overrides(
            &mut cfg,
            env_of(&[("UNYT_RELAY_URL", "https://relay.local.example")]),
        );
        assert_eq!(cfg.relay_url.as_str(), "https://relay.local.example/");
        assert!(cfg.advanced.is_none());
    }

    #[test]
    fn http_relay_override_merges_into_existing_advanced() {
        // An advanced config someone already set must be merged into, never replaced —
        // and an explicit relayAllowPlainText value must not be overwritten.
        let mut cfg = base_network_config(false);
        cfg.advanced = Some(serde_json::json!({
            "coreSpace": { "reSignFreqMs": 1000 },
            "irohTransport": { "relayAllowPlainText": false }
        }));
        apply_network_env_overrides(
            &mut cfg,
            env_of(&[("UNYT_RELAY_URL", "http://127.0.0.1:9920")]),
        );
        assert_eq!(
            cfg.advanced,
            Some(serde_json::json!({
                "coreSpace": { "reSignFreqMs": 1000 },
                "irohTransport": { "relayAllowPlainText": false }
            }))
        );
    }

    #[test]
    fn auth_relay_is_off_unless_asked_for() {
        assert_eq!(auth_flags(true, env_of(&[])), (true, false));
        assert_eq!(
            auth_flags(true, env_of(&[("UNYT_AUTH_RELAY", "")])),
            (true, false),
            "an empty value behaves as unset, as it does for the URL overrides"
        );
        assert_eq!(
            auth_flags(true, env_of(&[("UNYT_AUTH_RELAY", "0")])),
            (true, false)
        );
    }

    #[test]
    fn unyt_auth_relay_attaches_auth_material_to_the_relay() {
        for on in ["1", "true"] {
            assert_eq!(
                auth_flags(true, env_of(&[("UNYT_AUTH_RELAY", on)])),
                (true, true),
                "UNYT_AUTH_RELAY={on} should turn relay auth on"
            );
        }
    }

    /// Open mode attaches nothing anywhere, and asking for relay auth does not change
    /// that - without a joining service there is no hc-auth material to attach.
    #[test]
    fn unyt_auth_relay_does_nothing_in_open_mode() {
        assert_eq!(
            auth_flags(false, env_of(&[("UNYT_AUTH_RELAY", "1")])),
            (false, false)
        );
    }

    #[test]
    #[should_panic(expected = "UNYT_AUTH_RELAY")]
    fn invalid_auth_relay_override_fails_loudly_naming_the_variable() {
        auth_flags(true, env_of(&[("UNYT_AUTH_RELAY", "yes")]));
    }

    #[test]
    fn runtime_env_overrides_the_build_time_value() {
        let build_time = Some("https://build-time.example");
        assert_eq!(runtime_over_build_time(None, None), None);
        assert_eq!(
            runtime_over_build_time(None, build_time).as_deref(),
            build_time
        );
        assert_eq!(
            runtime_over_build_time(Some("".into()), build_time).as_deref(),
            build_time,
            "an empty runtime value behaves as unset"
        );
        assert_eq!(
            runtime_over_build_time(Some("https://runtime.example".into()), build_time).as_deref(),
            Some("https://runtime.example")
        );
    }

    #[test]
    fn auth_server_url_defaults_unless_overridden() {
        assert_eq!(auth_server_url(env_of(&[])), DEFAULT_AUTH_SERVER_URL);
        assert_eq!(
            auth_server_url(env_of(&[("UNYT_AUTH_SERVER_URL", "")])),
            DEFAULT_AUTH_SERVER_URL
        );
        assert_eq!(
            auth_server_url(env_of(&[("UNYT_AUTH_SERVER_URL", "http://127.0.0.1:9930")])),
            "http://127.0.0.1:9930"
        );
    }

    #[test]
    #[should_panic(expected = "UNYT_AUTH_SERVER_URL")]
    fn invalid_auth_server_override_fails_loudly_naming_the_variable() {
        auth_server_url(env_of(&[("UNYT_AUTH_SERVER_URL", "not a url")]));
    }

    #[test]
    #[should_panic(expected = "UNYT_BOOTSTRAP_URL")]
    fn invalid_bootstrap_override_fails_loudly_naming_the_variable() {
        let mut cfg = base_network_config(false);
        apply_network_env_overrides(&mut cfg, env_of(&[("UNYT_BOOTSTRAP_URL", "not a url")]));
    }

    #[test]
    #[should_panic(expected = "UNYT_RELAY_URL")]
    fn invalid_relay_override_fails_loudly_naming_the_variable() {
        let mut cfg = base_network_config(false);
        apply_network_env_overrides(&mut cfg, env_of(&[("UNYT_RELAY_URL", "127.0.0.1:9920")]));
    }

    #[test]
    fn windows_data_root_has_no_author_folder() {
        let local = Path::new(r"C:\Users\joelu\AppData\Local");
        assert_eq!(
            data_root(local, "co.unyt.unyt.sandbox"),
            local.join("co.unyt.unyt.sandbox")
        );
    }

    /// Off Windows the data root must stay exactly where app_dirs2's `app_root` put it, so an
    /// upgrade finds the data there. The test host's app_dirs2 is the reference; the `/` in the
    /// identifier checks that both sanitize it the same way.
    #[cfg(not(windows))]
    #[test]
    fn data_root_off_windows_is_app_dirs2s_app_root() {
        use app_dirs2::{get_app_root, get_data_root, AppDataType, AppInfo};
        let identifier = "co.unyt.unyt.sandbox-agent/1";
        let user_data = get_data_root(AppDataType::UserData).expect("user data dir");
        let app_dirs2_root = get_app_root(
            AppDataType::UserData,
            &AppInfo {
                name: identifier,
                author: std::env!("CARGO_PKG_AUTHORS"),
            },
        )
        .expect("app_dirs2 app root");
        assert_eq!(data_root(&user_data, identifier), app_dirs2_root);
    }
}
