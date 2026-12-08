//! The constants build.rs bakes into `consts.rs` from tauri.conf.json and the build's environment.
//! The lib's tests include this file too.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde_json::Value;
use std::env::VarError;

const TESTNET_JOINING_SERVICE_URL: &str = "https://joining.unyt.dev";

/// The source of `consts.rs` for tauri.conf.json `config`, built in the environment `env` reads.
pub fn consts_rs(
    config: &str,
    env: impl Fn(&str) -> Result<String, VarError>,
    holochain_version: &str,
) -> String {
    let set = |name: &str| env(name).ok();
    let identity = resolve(config, set("TAURI_CONFIG").as_deref());
    let release_repo = release_repo(env("UNYT_RELEASE_REPO"), &identity.updater_pubkey);
    format!(
        "pub const HOLOCHAIN_ARC_FACTOR: &str = {:?};\n\
         pub const HOLOCHAIN_VERSION: &str = {:?};\n\
         pub const IDENTIFIER_DIR: &str = {:?};\n\
         pub const APP_ID_PREFIX: &str = {:?};\n\
         pub const DEEP_LINK_SCHEME: &str = {:?};\n\
         pub const JOINING_SERVICE_URL: &str = {:?};\n\
         pub const RELEASE_REPO: Option<&str> = {:?};\n\
         pub const BOOTSTRAP_URL: &str = {:?};\n\
         pub const RELAY_URL: &str = {:?};\n\
         pub const AUTH_SERVER_URL: &str = {:?};\n\
         pub const AUTH_RELAY: &str = {:?};\n",
        set("HOLOCHAIN_ARC_FACTOR").unwrap_or_default(),
        holochain_version,
        identity.identifier_dir,
        identity.app_id_prefix,
        identity.deep_link_scheme,
        joining_service_url(env("UNYT_JOINING_SERVICE_URL")),
        release_repo,
        // Network endpoints set as build-time defaults; the same env vars set at runtime
        // override them (see `runtime::boot::holochain::network_env`). `""` means unset.
        set("UNYT_BOOTSTRAP_URL").unwrap_or_default(),
        set("UNYT_RELAY_URL").unwrap_or_default(),
        set("UNYT_AUTH_SERVER_URL").unwrap_or_default(),
        set("UNYT_AUTH_RELAY").unwrap_or_default(),
    )
}

/// `UNYT_JOINING_SERVICE_URL`, the joining service that admits this build's agents: TestNet's when
/// the build names none, and none, so open networks, when it names the empty string.
pub fn joining_service_url(value: Result<String, VarError>) -> String {
    match value {
        Err(VarError::NotPresent) => TESTNET_JOINING_SERVICE_URL.to_owned(),
        Err(VarError::NotUnicode(value)) => {
            panic!("UNYT_JOINING_SERVICE_URL is {value:?}, which is not UTF-8")
        }
        Ok(value) => value,
    }
}

/// `UNYT_RELEASE_REPO`, the GitHub `owner/name` this build updates from, or `None` when the build
/// names none and so never updates itself. Panics unless the build names one exactly when it pins
/// `updater_pubkey`, a key the updater can read.
pub fn release_repo(value: Result<String, VarError>, updater_pubkey: &str) -> Option<String> {
    let named = |part: &str, extra: &[char]| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || extra.contains(&c))
    };
    let repo = match value {
        Err(VarError::NotUnicode(value)) => {
            panic!("UNYT_RELEASE_REPO is {value:?}, which is not UTF-8")
        }
        Err(VarError::NotPresent) => None,
        Ok(value) if value.is_empty() => None,
        Ok(value) => {
            if !matches!(value.split_once('/'),
                Some((owner, name)) if named(owner, &[]) && named(name, &['.', '_']))
            {
                panic!("UNYT_RELEASE_REPO is {value:?}, not a GitHub owner/name");
            }
            Some(value)
        }
    };
    match (&repo, updater_pubkey.is_empty()) {
        (None, true) => {}
        (None, false) => panic!(
            "The Tauri config pins plugins.updater.pubkey, but UNYT_RELEASE_REPO names no GitHub \
             repo to update from"
        ),
        (Some(repo), true) => panic!(
            "UNYT_RELEASE_REPO names {repo}, but the Tauri config pins no plugins.updater.pubkey \
             to verify its updates"
        ),
        (Some(_), false) => {
            if let Err(e) = updater_key(updater_pubkey) {
                panic!("plugins.updater.pubkey is not a key the updater can read: {e}");
            }
        }
    }
    repo
}

/// Decoded as tauri-plugin-updater decodes it before it verifies an update.
fn updater_key(pubkey: &str) -> Result<minisign_verify::PublicKey, String> {
    let text = BASE64.decode(pubkey).map_err(|e| e.to_string())?;
    let text = String::from_utf8(text).map_err(|e| e.to_string())?;
    minisign_verify::PublicKey::decode(&text).map_err(|e| e.to_string())
}

pub struct Identity {
    pub identifier_dir: String,
    pub app_id_prefix: String,
    pub deep_link_scheme: String,
    pub updater_pubkey: String,
}

const IDENTIFIER: &str = "/identifier";
const BINARY: &str = "/mainBinaryName";
const SCHEME: &str = "/plugins/deep-link/desktop/schemes/0";
const MOBILE_SCHEME: &str = "/plugins/deep-link/mobile/0/scheme/0";

/// `config` is tauri.conf.json and `overrides` the CLI's `--config` JSON, which cargo sees as
/// `TAURI_CONFIG`, merged the way tauri-build merges them. tauri-build also merges a
/// `tauri.<platform>.conf.json`; the app has none, so this does not.
///
/// Panics when `overrides` renames some but not all of the identifier, binary and schemes: a kept
/// one would be shared with the app tauri.conf.json describes.
pub fn resolve(config: &str, overrides: Option<&str>) -> Identity {
    let base: Value = serde_json::from_str(config).expect("tauri.conf.json is not valid JSON");
    let mut config = base.clone();
    if let Some(overrides) = overrides {
        let overrides = serde_json::from_str(overrides).expect("TAURI_CONFIG is not valid JSON");
        json_patch::merge(&mut config, &overrides);
    }
    let string_at = |config: &Value, pointer: &str| {
        config
            .pointer(pointer)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| {
                panic!(
                    "tauri.conf.json, with any --config merged over it, has no string at {pointer}"
                )
            })
    };
    let (renamed, kept): (Vec<_>, Vec<_>) = [IDENTIFIER, BINARY, SCHEME, MOBILE_SCHEME]
        .into_iter()
        .partition(|pointer| string_at(&config, pointer) != string_at(&base, pointer));
    if !renamed.is_empty() && !kept.is_empty() {
        panic!(
            "--config renames the app's {renamed:?} but keeps tauri.conf.json's {kept:?}, which \
             every build without that --config shares"
        );
    }
    Identity {
        identifier_dir: string_at(&config, IDENTIFIER),
        app_id_prefix: string_at(&config, BINARY),
        deep_link_scheme: string_at(&config, SCHEME),
        updater_pubkey: string_at(&config, "/plugins/updater/pubkey"),
    }
}
