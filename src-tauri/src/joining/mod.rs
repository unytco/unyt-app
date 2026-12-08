use crate::app_config::{get_version, AppConfig};
use crate::command_error::CommandError;
use crate::consts::APP_ID_PREFIX;
use crate::runtime::status::{EnvRuntimeStatus, EnvStatusManager, StatusSink};
use crate::utils::holochain::{happ_bundle, HAPP_BYTES};
use chrono::{DateTime, TimeDelta, Utc};
use holochain::conductor::api::{AppInfo, CellInfo, ProvisionedCell};
use holochain::prelude::{
    AgentPubKey, AppBundleSource, AppManifest, AppStatus, DnaModifiersOpt, InitProperties,
    InstallAppPayload, RoleSettings, RoleSettingsMap, SerializedBytes, UnsafeBytes, YamlProperties,
};
use rave_engine::types::entries::migration::v0_2::MigrationInitRequest;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_holochain::{ConductorError, HolochainExt, RuntimeError};
use tokio::sync::Mutex;
use tracing::{error, info, warn};

/// Persistent state shared across the joining flow.
pub struct JoiningState {
    pub agent_key: Option<AgentPubKey>,
    /// The boot-resolved `has_existing_key` (carried-forward / hc-auth key vs. a
    /// freshly-minted device key). Captured once at boot so `get_onboarding_identity`
    /// can surface it verbatim — recomputing it after boot would read the just-persisted
    /// device key and wrongly flip a clean install to `true`. `None` until boot resolves it.
    pub has_existing_key: Option<bool>,
}

impl JoiningState {
    pub fn new() -> Self {
        Self {
            agent_key: None,
            has_existing_key: None,
        }
    }
}

pub type SharedJoiningState = Arc<Mutex<JoiningState>>;

pub fn init(app_handle: &AppHandle) {
    app_handle.manage(Arc::new(Mutex::new(JoiningState::new())));
}

/// Tauri's `app_local_data_dir`, not the Roaming `app_data_dir` on Windows: these files
/// belong to this machine, like the conductor and its keystore.
fn data_dir(app_handle: &AppHandle) -> PathBuf {
    let dir = app_handle
        .path()
        .app_local_data_dir()
        .expect("Could not resolve app local data dir");
    std::fs::create_dir_all(&dir).ok();
    dir
}

// ---------------------------------------------------------------------------
// Per-network metadata persistence (display_name, joining_service_url)
// ---------------------------------------------------------------------------

pub(crate) fn network_metadata_path(app_handle: &AppHandle) -> PathBuf {
    data_dir(app_handle).join("network_metadata.json")
}

fn load_network_metadata(app_handle: &AppHandle) -> HashMap<String, serde_json::Value> {
    metadata_at(&network_metadata_path(app_handle))
}

fn metadata_at(path: &Path) -> HashMap<String, serde_json::Value> {
    read_network_metadata(path)
        .inspect_err(|e| error!("[joining] Failed to read network metadata: {e}"))
        .unwrap_or_default()
}

pub(crate) fn display_name_at(path: &Path, app_id: &str) -> String {
    network_display_name(&metadata_at(path), app_id)
}

/// A file that does not parse holds no entry the app can read, so it reads as empty and
/// the next write replaces it. A file that does not open is an error, and nothing
/// replaces it.
fn read_network_metadata(path: &Path) -> std::io::Result<HashMap<String, serde_json::Value>> {
    let contents = match std::fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(HashMap::new()),
        Err(e) => {
            return Err(std::io::Error::new(
                e.kind(),
                format!("{}: {e}", path.display()),
            ))
        }
    };
    Ok(serde_json::from_str(&contents)
        .inspect_err(|e| {
            error!(
                "[joining] Network metadata at {} is unreadable: {e}",
                path.display()
            )
        })
        .unwrap_or_default())
}

fn write_network_metadata(
    path: &Path,
    metadata: &HashMap<String, serde_json::Value>,
) -> std::io::Result<()> {
    let json = serde_json::to_vec_pretty(metadata)?;
    crate::agent_key_backup::write_owner_only(path, &json)
        .map_err(|e| std::io::Error::new(e.kind(), format!("{}: {e}", path.display())))
}

pub(crate) fn record_network_metadata(
    path: &Path,
    app_id: &str,
    display_name: &str,
    dna_hash: Option<&str>,
    joining_service_url: Option<&str>,
) -> std::io::Result<()> {
    let mut metadata = read_network_metadata(path)?;
    let entry = metadata
        .entry(app_id.to_string())
        .or_insert_with(|| serde_json::json!({}));
    if let Some(obj) = entry.as_object_mut() {
        obj.insert("display_name".into(), serde_json::json!(display_name));
        obj.insert("installed_version".into(), serde_json::json!(get_version()));
        if let Some(dna_hash) = dna_hash {
            obj.insert("dna_hash".into(), serde_json::json!(dna_hash));
        }
        if let Some(url) = joining_service_url.filter(|url| !url.is_empty()) {
            obj.insert("joining_service_url".into(), serde_json::json!(url));
        }
    }
    write_network_metadata(path, &metadata)
}

pub(crate) fn forget_network_metadata(
    path: &Path,
    forget: impl Fn(&str) -> bool,
) -> std::io::Result<()> {
    let mut metadata = read_network_metadata(path)?;
    let before = metadata.len();
    metadata.retain(|app_id, _| !forget(app_id));
    if metadata.len() == before {
        return Ok(());
    }
    write_network_metadata(path, &metadata)
}

fn recorded(
    metadata: &HashMap<String, serde_json::Value>,
    app_id: &str,
    field: &str,
) -> Option<String> {
    metadata
        .get(app_id)
        .and_then(|v| v.get(field))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// The name recorded at the join, else one rebuilt from the app id for apps installed
/// before the name was recorded.
fn network_display_name(metadata: &HashMap<String, serde_json::Value>, app_id: &str) -> String {
    if let Some(name) = recorded(metadata, app_id, "display_name") {
        return name;
    }
    let stripped = app_id
        .strip_prefix(&format!("{APP_ID_PREFIX}-"))
        .unwrap_or(app_id);
    if let Some(last_dash) = stripped.rfind('-') {
        let suffix = &stripped[last_dash + 1..];
        if suffix.contains('.') && suffix.chars().all(|c| c.is_ascii_digit() || c == '.') {
            return stripped[..last_dash].replace('-', " ");
        }
    }
    stripped.replace('-', " ")
}

pub(crate) fn alliance_cell(app: &AppInfo) -> Option<&ProvisionedCell> {
    match app.cell_info.get("alliance")?.first()? {
        CellInfo::Provisioned(cell) => Some(cell),
        _ => None,
    }
}

/// A Unyt network in the conductor, enabled or not, with what the app recorded at its join.
pub(crate) struct InstalledNetwork {
    pub app: AppInfo,
    pub display_name: String,
    pub joining_service_url: Option<String>,
}

pub(crate) async fn installed_networks(
    app_handle: &AppHandle,
) -> Result<Vec<InstalledNetwork>, String> {
    let apps = app_handle
        .holochain()
        .map_err(|e| format!("{e:?}"))?
        .runtime()
        .list_apps()
        .await
        .map_err(|e| format!("{e:?}"))?;
    let metadata = load_network_metadata(app_handle);
    Ok(apps
        .into_iter()
        .filter(|app| app.installed_app_id.starts_with(APP_ID_PREFIX))
        .map(|app| InstalledNetwork {
            display_name: network_display_name(&metadata, &app.installed_app_id),
            joining_service_url: recorded(&metadata, &app.installed_app_id, "joining_service_url"),
            app,
        })
        .collect())
}

// ---------------------------------------------------------------------------
// First-screen resolution — the ONE place every onboarding entry point decides
// "does this agent have a usable Unyt network, and if not what does the first-run
// screen need?" `setup` and `complete_hc_auth_and_restart` both route through
// `resolve_first_screen`, so identical on-disk state can never route to two
// different screens (the B78 regression was two copies of this drifting apart).
// ---------------------------------------------------------------------------

/// True when the user has at least one usable **Unyt network** installed — an
/// ENABLED app whose id carries [`APP_ID_PREFIX`]. Each item is
/// `(installed_app_id, is_enabled)`; a disabled/errored leftover (a failed install,
/// a disabled predecessor) is passed with `is_enabled = false` and does not count,
/// so it can't strand a fresh user on an empty dashboard.
pub(crate) fn has_our_network_app<'a>(apps: impl IntoIterator<Item = (&'a str, bool)>) -> bool {
    apps.into_iter()
        .any(|(id, is_enabled)| is_enabled && id.starts_with(APP_ID_PREFIX))
}

/// Whether the first-run screen offers "use this account" rather than a clean
/// create/import: a reusable identity already exists. True when the shared ladder
/// REUSED a key (an hc-auth key, or one persisted by an earlier incomplete
/// onboarding) OR a prior version's identity was carried forward (`carried_forward`)
/// — the last is the open-mode in-place upgrade case the standalone path used to
/// miss (the device key IS the returning user once `boot::identity` carries the
/// prior lair forward).
fn first_run_has_existing_key(reused: bool, carried_forward: bool) -> bool {
    reused || carried_forward
}

/// The single agent-key resolution ladder, shared by every onboarding entry point
/// that doesn't reuse an existing network's cell key (`resolve_first_screen`,
/// `generate_agent_key`): an hc-auth/carried key → a key persisted by an earlier
/// incomplete onboarding → a freshly minted **device key** (deterministic and
/// backup-able — the SAME primitive the install path mints, so no two paths can
/// produce different identities; the join command used to mint a random key here).
/// Returns the key and whether it was REUSED (vs freshly minted), which the
/// first-run screen turns into `has_existing_key`.
fn resolve_agent_key(app_handle: &AppHandle) -> Result<(AgentPubKey, bool), String> {
    let holochain = app_handle.holochain().map_err(|e| format!("{e:?}"))?;
    let runtime = holochain.runtime();
    if let Some(key) = runtime.hc_auth_agent_key() {
        info!("[joining] Agent key: using hc-auth key");
        return Ok((key, true));
    }
    if let Some(key) = load_persisted_agent_key(app_handle) {
        info!("[joining] Agent key: reusing persisted pre-install key");
        return Ok((key, true));
    }
    info!("[joining] Agent key: minting a fresh device key");
    let key = runtime.device_agent_key();
    save_persisted_agent_key(app_handle, &key);
    Ok((key, false))
}

/// Assemble the first-run status from the resolved facts: `Ready` when a Unyt
/// network is installed, else `NetworkSetupRequired` carrying the agent key and
/// `has_existing_key`. Pure and total, so the B78 guard ("no network must route to
/// the join page, NEVER the dashboard") is unit-testable without a conductor.
fn first_screen_status(
    has_network: bool,
    agent_key: String,
    has_existing_key: bool,
) -> EnvRuntimeStatus {
    if has_network {
        EnvRuntimeStatus::Ready
    } else {
        EnvRuntimeStatus::NetworkSetupRequired {
            agent_key,
            has_existing_key,
        }
    }
}

/// `list_apps` can fail for a moment while the conductor comes up, right after boot or
/// an hc-auth restart, and nothing triggers the first screen again.
pub(crate) async fn retrying<T, F: Future<Output = Result<T, String>>>(
    what: &str,
    call: impl Fn() -> F,
) -> Result<T, String> {
    const ATTEMPTS: u32 = 3;
    let mut last_err = String::new();
    for attempt in 1..=ATTEMPTS {
        match call().await {
            Ok(value) => return Ok(value),
            Err(e) => {
                last_err = e;
                if attempt < ATTEMPTS {
                    warn!("{what}: attempt {attempt}/{ATTEMPTS} failed ({last_err}); retrying");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                }
            }
        }
    }
    Err(last_err)
}

pub async fn resolve_first_screen(app_handle: &AppHandle) -> Result<EnvRuntimeStatus, String> {
    retrying("resolve_first_screen", || {
        resolve_first_screen_once(app_handle)
    })
    .await
}

/// Resolve the post-conductor first-run status for the CONNECTED runtime — the
/// decision shared by every onboarding entry point. `Ready` when an enabled Unyt
/// network is installed; otherwise `NetworkSetupRequired`, carrying the agent key
/// resolved by the shared ladder (hc-auth key → a key persisted by an earlier
/// incomplete onboarding → a freshly minted, persisted device key), with
/// `has_existing_key` set when a key was reused OR a prior version's identity was
/// carried forward. Side effects match the
/// fresh-install path: a minted key is persisted, and `JoiningState` records the
/// agent key + the boot-resolved `has_existing_key` so a later join — and
/// `get_onboarding_identity` — resolve the same identity.
async fn resolve_first_screen_once(app_handle: &AppHandle) -> Result<EnvRuntimeStatus, String> {
    let holochain = app_handle.holochain().map_err(|e| format!("{e:?}"))?;
    let runtime = holochain.runtime();
    let installed_apps = runtime
        .list_apps()
        .await
        .map_err(|e| format!("resolve_first_screen: list_apps failed: {e:?}"))?;

    let has_network = has_our_network_app(installed_apps.iter().map(|a| {
        (
            a.installed_app_id.as_str(),
            matches!(a.status, AppStatus::Enabled),
        )
    }));
    if has_network {
        info!("resolve_first_screen: enabled Unyt network installed — Ready");
        // Capture the returning user's identity into JoiningState so
        // `get_onboarding_identity` reports the truth if the home-dashboard onboarding
        // renders transiently (a cold-boot networks-refresh gap, or a networks→empty
        // transition) — "Welcome back" with the real key, not a clean-install "Create your
        // key". Resolve from the network's alliance cell, falling back to the hc-auth /
        // persisted key; `has_existing_key` follows whether one actually resolved.
        let agent_pub_key = installed_network_agent_key(&installed_apps)
            .or_else(|| runtime.hc_auth_agent_key())
            .or_else(|| load_persisted_agent_key(app_handle));
        {
            let joining_state = app_handle.state::<SharedJoiningState>();
            let mut state = joining_state.lock().await;
            state.has_existing_key = Some(agent_pub_key.is_some());
            state.agent_key = agent_pub_key;
        }
        return Ok(first_screen_status(true, String::new(), false));
    }

    let carried_forward = crate::runtime::boot::identity::identity_carried_forward();
    let (agent_pub_key, reused) = resolve_agent_key(app_handle)?;
    let has_existing_key = first_run_has_existing_key(reused, carried_forward);
    let agent_key = format!("{agent_pub_key}");

    // Keep JoiningState consistent so a later join command resolves the same key, and
    // record the boot-resolved `has_existing_key` so `get_onboarding_identity` can surface
    // it on the home-dashboard onboarding without recomputing (a recompute would read the
    // just-persisted device key and flip a clean install to `true`).
    {
        let joining_state = app_handle.state::<SharedJoiningState>();
        let mut state = joining_state.lock().await;
        state.agent_key = Some(agent_pub_key);
        state.has_existing_key = Some(has_existing_key);
    }

    info!(
        "resolve_first_screen: no Unyt network — NetworkSetupRequired (has_existing_key={has_existing_key}, carried_forward={carried_forward})"
    );
    Ok(first_screen_status(false, agent_key, has_existing_key))
}

// ---------------------------------------------------------------------------
// Pre-install agent-key persistence
//
// The freshly-generated agent key lives only in the in-memory `JoiningState`
// until the first network is installed. If the app restarts in that window
// (e.g. the user closes it on the network dashboard), boot would otherwise
// mint a NEW key — silently invalidating a key the user may have already
// submitted to a joining service. We persist the generated key (scoped to the
// current version, since a prior version's identity is carried forward via
// lair, not this file) so boot can reuse it across that restart.
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
struct PersistedAgentKey {
    version: String,
    /// The 36 raw bytes (32 hash + 4 location) after the 3-byte type prefix.
    raw_36: Vec<u8>,
}

fn persisted_agent_key_path(app_handle: &AppHandle) -> PathBuf {
    data_dir(app_handle).join("joining_agent_key.json")
}

/// Persist a generated agent key for the current version.
pub fn save_persisted_agent_key(app_handle: &AppHandle, key: &AgentPubKey) {
    let rec = PersistedAgentKey {
        version: get_version(),
        raw_36: key.get_raw_39()[3..].to_vec(),
    };
    match serde_json::to_string(&rec) {
        Ok(json) => {
            if let Err(e) = std::fs::write(persisted_agent_key_path(app_handle), json) {
                warn!("[joining] Failed to persist pre-install agent key: {e}");
            }
        }
        Err(e) => warn!("[joining] Failed to serialize pre-install agent key: {e}"),
    }
}

/// Load a previously-persisted pre-install agent key, but only when it belongs
/// to the current version. A mismatch (or absent file) returns `None`.
pub fn load_persisted_agent_key(app_handle: &AppHandle) -> Option<AgentPubKey> {
    let s = std::fs::read_to_string(persisted_agent_key_path(app_handle)).ok()?;
    let rec: PersistedAgentKey = serde_json::from_str(&s).ok()?;
    if rec.version != get_version() || rec.raw_36.len() != 36 {
        return None;
    }
    Some(AgentPubKey::from_raw_36(rec.raw_36))
}

/// Remove the persisted pre-install key (e.g. the user imported a different one).
pub fn clear_persisted_agent_key(app_handle: &AppHandle) {
    let path = persisted_agent_key_path(app_handle);
    if path.exists() {
        if let Err(e) = std::fs::remove_file(&path) {
            warn!("[joining] Failed to clear persisted pre-install agent key: {e}");
        }
    }
}

/// The agent key of the first installed unyt network's alliance cell — the identity
/// a returning user is already running. Used both to reuse one identity across a
/// user's networks at install time and to resolve boot's "existing key" for the
/// dashboard branch. `None` when no unyt network (or provisioned alliance cell) is
/// present yet.
pub fn installed_network_agent_key(apps: &[AppInfo]) -> Option<AgentPubKey> {
    apps.iter()
        .find(|a| a.installed_app_id.starts_with(APP_ID_PREFIX))
        .and_then(alliance_cell)
        .map(|cell| cell.cell_id.agent_pubkey().clone())
}

// ---------------------------------------------------------------------------
// Tauri Commands
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct GenerateAgentKeyResult {
    pub agent_key: String,
}

/// Generate (or reuse) the agent key for the joining flow.
///
/// In authenticated mode the hc-auth agent key (created at boot) is reused; in
/// open mode a fresh key is generated in lair via the in-process runtime. The
/// key is stashed in [`JoiningState`] for the subsequent install.
#[tauri::command]
pub async fn generate_agent_key(app_handle: AppHandle) -> Result<GenerateAgentKeyResult, String> {
    if crate::runtime::mock::is_mock_runtime() {
        return Ok(GenerateAgentKeyResult {
            agent_key: MOCK_AGENT_KEY.to_string(),
        });
    }
    // The shared ladder — hc-auth/carried key → persisted pre-install key → a
    // freshly minted, persisted device key — so this command resolves the SAME
    // identity the install path will, and a restart that lands here doesn't churn a
    // key the user may already have submitted to a joining service. (It used to mint
    // a random key here, diverging from install's device key.)
    let (agent_pub_key, _reused) = resolve_agent_key(&app_handle)?;

    let b64 = format!("{}", agent_pub_key);

    let joining_state = app_handle.state::<SharedJoiningState>();
    {
        let mut state = joining_state.lock().await;
        state.agent_key = Some(agent_pub_key);
    }

    info!(
        "[joining] Generated agent key: {}…",
        &b64[..b64.len().min(20)]
    );
    Ok(GenerateAgentKeyResult { agent_key: b64 })
}

#[derive(Serialize)]
pub struct OnboardingIdentity {
    pub agent_key: String,
    pub has_existing_key: bool,
}

/// Read-only snapshot of the boot-resolved onboarding identity, for the
/// home-dashboard empty-state onboarding flow (which — unlike the first-launch
/// boot view — is not handed `agent_key`/`has_existing_key` as props).
///
/// Returns **only** `{ agent_key, has_existing_key }`: the onboarding UI keys the
/// detect branch on `has_existing_key` alone. Both fields are the values
/// [`resolve_first_screen`] captured into [`JoiningState`] at boot; this getter never
/// recomputes them (a recompute would read the persisted device key and flip a clean
/// install's `has_existing_key` true).
#[tauri::command]
pub async fn get_onboarding_identity(app_handle: AppHandle) -> Result<OnboardingIdentity, String> {
    if crate::runtime::mock::is_mock_runtime() {
        return Ok(OnboardingIdentity {
            agent_key: MOCK_AGENT_KEY.to_string(),
            has_existing_key: false,
        });
    }
    let joining_state = app_handle.state::<SharedJoiningState>();
    let state = joining_state.lock().await;
    Ok(OnboardingIdentity {
        agent_key: state
            .agent_key
            .as_ref()
            .map(|k| format!("{k}"))
            .unwrap_or_default(),
        has_existing_key: state.has_existing_key.unwrap_or(false),
    })
}

/// The agent key to sign a joining-service request with: whatever [`JoiningState`]
/// already resolved this session, via the same ladder `POST /v1/join` used
/// ([`resolve_agent_key`], `generate_agent_key`). Never re-resolves: the
/// joining-service verifies the signature against the key on file for the
/// agent's ready session, so a re-resolve landing on a different identity
/// (e.g. hc-auth completing between join and reconnect) would sign correctly
/// but for the wrong agent, which is a rejected request, not a visible error.
/// `None` means no join has run yet this session, which is a real error here,
/// not a key to guess.
fn reconnect_signing_key(state: &JoiningState) -> Result<AgentPubKey, String> {
    state
        .agent_key
        .clone()
        .ok_or_else(|| "No agent key resolved for this session yet".to_string())
}

/// [`sign_reconnect_timestamp`]'s result. Carries `agent_key` alongside the
/// signature (not just the signature alone) so the caller can check it
/// signed with the identity it expects before ever putting the signature on
/// the wire: a mismatch here is the one class of bug this command exists to
/// avoid, and it must never reach the joining-service as an opaque
/// `invalid_signature` rejection.
#[derive(Serialize)]
pub struct SignReconnectTimestampResult {
    pub agent_key: String,
    /// The raw 64-byte Ed25519 signature in padded standard base64, the encoding the
    /// joining-service's `signature` fields expect (`Buffer.from(sig, 'base64')`).
    pub signature: String,
}

/// The joining-service's default `reconnect.timestamp_tolerance_seconds`, either side of now.
const RECONNECT_TIMESTAMP_TOLERANCE: TimeDelta = TimeDelta::seconds(300);

/// Refuses anything but an RFC 3339 time within `tolerance` of `now`, so a signing
/// command has the agent key sign a current time and nothing else.
pub(crate) fn check_current_timestamp(
    timestamp: &str,
    now: DateTime<Utc>,
    tolerance: TimeDelta,
) -> Result<(), String> {
    let signed_at = DateTime::parse_from_rfc3339(timestamp)
        .map_err(|_| "Timestamp is not an RFC 3339 time".to_string())?;
    if (signed_at.with_timezone(&Utc) - now).abs() > tolerance {
        return Err("Timestamp is not the current time".to_string());
    }
    Ok(())
}

fn check_reconnect_timestamp(timestamp: &str, now: DateTime<Utc>) -> Result<(), String> {
    check_current_timestamp(timestamp, now, RECONNECT_TIMESTAMP_TOLERANCE)
}

#[derive(Deserialize)]
#[serde(try_from = "String")]
pub struct ReconnectTimestamp(String);

impl TryFrom<String> for ReconnectTimestamp {
    type Error = String;

    fn try_from(timestamp: String) -> Result<Self, String> {
        check_reconnect_timestamp(&timestamp, Utc::now())?;
        Ok(Self(timestamp))
    }
}

/// The joining-service verifies each signed request over its own payload, so a
/// signature made for one endpoint is refused by the others.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SigningPurpose {
    Join {
        /// The exact `claims.email` the join sends, empty when it sends none.
        email: String,
    },
    Resume,
    Reconnect,
}

impl SigningPurpose {
    fn payload(&self, timestamp: &str) -> String {
        match self {
            Self::Join { email } => format!("join:{timestamp}:{email}"),
            Self::Resume => format!("resume:{timestamp}"),
            Self::Reconnect => timestamp.to_string(),
        }
    }
}

/// Sign a joining-service request with the agent key this session resolved.
#[tauri::command]
pub async fn sign_reconnect_timestamp(
    app_handle: AppHandle,
    timestamp: ReconnectTimestamp,
    purpose: SigningPurpose,
) -> Result<SignReconnectTimestampResult, String> {
    use base64::Engine;

    if crate::runtime::mock::is_mock_runtime() {
        return Ok(SignReconnectTimestampResult {
            agent_key: MOCK_AGENT_KEY.to_string(),
            signature: base64::engine::general_purpose::STANDARD.encode([0u8; 64]),
        });
    }

    let agent_key = {
        let joining_state = app_handle.state::<SharedJoiningState>();
        let state = joining_state.lock().await;
        reconnect_signing_key(&state)?
    };

    let holochain = app_handle.holochain().map_err(|e| format!("{e:?}"))?;
    let runtime = holochain.runtime();
    let signature = runtime
        .sign_payload(
            agent_key.clone(),
            purpose.payload(&timestamp.0).into_bytes(),
        )
        .await
        .map_err(|e| format!("{e:?}"))?;

    Ok(SignReconnectTimestampResult {
        agent_key: format!("{agent_key}"),
        signature: base64::engine::general_purpose::STANDARD.encode(signature),
    })
}

#[derive(Deserialize)]
pub struct InstallNetworkAppInput {
    pub name: String,
    pub network_seed: String,
    pub properties: Option<serde_json::Value>,
    pub membrane_proofs: HashMap<String, String>,
    #[serde(default, deserialize_with = "secure_joining_service_url")]
    pub joining_service_url: Option<String>,
    /// Present only for a migrating (restore) install: the fetched closing
    /// package `{ payload, notary_signatures, close_action }` the UI got from the
    /// migration router. Carried as the alliance role's `init_properties` so the
    /// DNA's `init` opens the chain at genesis — no post-install `migration_init`.
    #[serde(default)]
    pub migration_package: Option<MigrationInitRequest>,
}

#[derive(Serialize)]
pub struct InstallNetworkAppResult {
    pub installed_app_id: String,
    pub port: u16,
    pub token: Vec<u8>,
}

pub(crate) fn slugify(name: &str) -> String {
    name.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

pub(crate) fn build_yaml_properties(
    properties: Option<serde_json::Value>,
) -> Option<YamlProperties> {
    properties.and_then(|props| {
        let yaml_val = yaml_serde::to_value(&props).ok()?;
        info!("[joining] Forwarding DNA properties: {:?}", yaml_val);
        Some(YamlProperties::new(yaml_val))
    })
}

pub(crate) fn build_roles_settings(
    manifest: &AppManifest,
    network_seed: &str,
    membrane_proofs: &HashMap<String, String>,
    yaml_properties: Option<YamlProperties>,
    migration_package: Option<&MigrationInitRequest>,
) -> Result<RoleSettingsMap, String> {
    let mut roles_settings: RoleSettingsMap = RoleSettingsMap::new();
    let mut package_applied = false;

    for role in manifest.app_roles() {
        let membrane_proof = match membrane_proofs.get(&role.name) {
            Some(b64_proof) => {
                use base64::Engine;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(b64_proof)
                    .map_err(|e| format!("Invalid base64 membrane proof: {e}"))?;
                Some(Arc::new(SerializedBytes::from(UnsafeBytes::from(bytes))))
            }
            None => None,
        };

        // A migrating (restore) install carries the fetched package as the
        // alliance role's `init_properties`; the DNA's `init` reads it and opens
        // the chain at genesis. A normal join — or any non-alliance role — carries
        // none.
        let init_properties = match migration_package {
            Some(pkg) if role.name == "alliance" => {
                package_applied = true;
                Some(migration_init_properties(pkg)?)
            }
            _ => None,
        };

        roles_settings.insert(
            role.name.clone(),
            RoleSettings::Provisioned {
                membrane_proof,
                modifiers: Some(DnaModifiersOpt::<YamlProperties> {
                    network_seed: Some(network_seed.to_string()),
                    properties: yaml_properties.clone(),
                }),
                init_properties,
            },
        );
    }

    // A migrating install must land its notary-signed package on exactly the
    // alliance role; if the bundle has no such role the package would be silently
    // dropped and the agent would come up on an empty, unmigrated chain.
    if migration_package.is_some() && !package_applied {
        return Err(
            "migration package provided but the app bundle has no \"alliance\" role to carry it"
                .to_string(),
        );
    }

    Ok(roles_settings)
}

/// Encode a migration package as install-time `init_properties` for the DNA's
/// `init` to read. Pure msgpack serialization — no hdk host call — so it mirrors
/// the DNA's `MigrationInitRequest::try_from(init_properties.0)` decode exactly.
fn migration_init_properties(pkg: &MigrationInitRequest) -> Result<InitProperties, String> {
    SerializedBytes::try_from(pkg)
        .map(InitProperties)
        .map_err(|e| format!("Failed to encode migration init_properties: {e:?}"))
}

/// How long the network-dependent `install_app` await may run before we give up and
/// surface [`EnvRuntimeStatus::NetworkUnreachable`]. During genesis/init the DNA waits
/// for the successor Global Definition — and, for a migration, the notary-signed
/// predecessor close — to become readable from the network; if the local testnet isn't
/// serving this network yet, that await never resolves. Generous on purpose so a
/// slow-but-succeeding install is never cut off — this fires only on a genuine stall.
/// Tunable.
const INSTALL_APP_TIMEOUT: Duration = Duration::from_secs(90);

/// Await the network-dependent install `fut`, bounded by `timeout`. On elapse, publish
/// [`EnvRuntimeStatus::NetworkUnreachable`] through `sink` and return `Err(())`; the
/// awaited future is dropped at the timeout (cancelled — no leaked task), turning a
/// silent hang into a visible, retryable boot state. A completion within the bound is
/// returned verbatim (`Ok(inner)`) so a real install error is never masked as success
/// and a fast success is never delayed. Sink-based + generic so the timeout→status
/// mapping is unit-testable without a live conductor or `AppHandle`.
async fn await_install_bounded<T, E>(
    sink: &impl StatusSink,
    timeout: Duration,
    fut: impl Future<Output = Result<T, E>>,
) -> Result<Result<T, E>, ()> {
    match tokio::time::timeout(timeout, fut).await {
        Ok(inner) => Ok(inner),
        Err(_elapsed) => {
            sink.set_status(EnvRuntimeStatus::NetworkUnreachable);
            Err(())
        }
    }
}

pub(crate) fn secure_joining_service_url<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    let url = Option::<String>::deserialize(deserializer)?;
    check_joining_service_url(url.as_deref()).map_err(serde::de::Error::custom)?;
    Ok(url)
}

/// The UI's `isSecureJoiningServiceUrl`, rule for rule: `https`, or plain `http` to this
/// machine for development. The service's replies define the network being installed.
fn check_joining_service_url(url: Option<&str>) -> Result<(), String> {
    let Some(url) = url.filter(|url| !url.is_empty()) else {
        return Ok(());
    };
    let secure = tauri::Url::parse(url).is_ok_and(|parsed| match parsed.scheme() {
        "https" => true,
        "http" => matches!(parsed.host_str(), Some("localhost" | "127.0.0.1")),
        _ => false,
    });
    if secure {
        Ok(())
    } else {
        Err(format!("Refusing an insecure joining service URL: {url}"))
    }
}

/// Install (and enable) a new network app via the in-process runtime — no admin
/// websocket. Agent key is reused from an existing unyt network if present (so
/// one identity spans networks), otherwise install auto-generates one.
///
/// Direct mode: the returned `port`/`token` are vestigial (0 / empty) — entering
/// the network is a window concern, not a credential one. The caller installs
/// here, then opens the network's window.
#[tauri::command]
pub async fn install_network_app(
    app_handle: AppHandle,
    input: InstallNetworkAppInput,
) -> Result<InstallNetworkAppResult, String> {
    // Mock runtime: no conductor to install into. Return a mock app id derived from
    // the requested name (like the real path) so the app enters a consistent network;
    // the frontend's mock client fakes that network's zome calls.
    if crate::runtime::mock::is_mock_runtime() {
        let app_id = format!("{APP_ID_PREFIX}-{}-{}", slugify(&input.name), get_version());
        info!("UNYT_MOCK_RUNTIME=1 — install_network_app: mock install '{app_id}'");
        // Register the network so list_installed_apps (hence the dashboard + migration
        // update-detection) reflects the just-onboarded network.
        let mut reg = mock_apps_seeded();
        if !reg.apps.iter().any(|a| a.installed_app_id == app_id) {
            reg.apps.push(mock_seed_entry(&app_id, &input.name));
        }
        drop(reg);
        return Ok(InstallNetworkAppResult {
            installed_app_id: app_id,
            port: 0,
            token: Vec::new(),
        });
    }
    if crate::account_restore::in_progress() {
        return Err("A join waits until the account restore ends".to_string());
    }
    let holochain = app_handle.holochain().map_err(|e| format!("{e:?}"))?;
    let runtime = holochain.runtime();

    let version = get_version();
    let slug = slugify(&input.name);
    let base_app_id = format!("{APP_ID_PREFIX}-{slug}-{version}");

    let existing_apps = runtime.list_apps().await.map_err(|e| format!("{e:?}"))?;

    let mut new_app_id = base_app_id.clone();
    let mut suffix = 2u32;
    while existing_apps
        .iter()
        .any(|a| a.installed_app_id == new_app_id)
    {
        new_app_id = format!("{base_app_id}-{suffix}");
        suffix += 1;
    }
    info!("[joining] Installing network app: {}", new_app_id);

    // Resolve the agent key in priority order, so one identity spans networks and
    // survives a restart-before-install (the key-continuity an in-place version
    // upgrade relies on):
    //   1. reuse an existing unyt network's alliance-cell key;
    //   2. the hc-auth / carried-forward key (boot::identity);
    //   3. a key pre-generated this session and stashed in JoiningState;
    //   4. a key persisted by an earlier incomplete onboarding of this version;
    //   5. mint the deterministic device key (backup-able) and persist it.
    let reused_key: Option<AgentPubKey> = installed_network_agent_key(&existing_apps);

    let agent_key: Option<AgentPubKey> = if let Some(key) = reused_key {
        info!("[joining] Reusing agent key from existing network");
        Some(key)
    } else if let Some(key) = runtime.hc_auth_agent_key() {
        info!("[joining] Using hc-auth / carried-forward agent key");
        Some(key)
    } else {
        let stashed = {
            let joining_state = app_handle.state::<SharedJoiningState>();
            let state = joining_state.lock().await;
            state.agent_key.clone()
        };
        let key = if let Some(key) = stashed {
            info!("[joining] Using pre-generated agent key from JoiningState");
            key
        } else if let Some(key) = load_persisted_agent_key(&app_handle) {
            info!("[joining] Reusing persisted pre-install agent key");
            key
        } else {
            info!("[joining] No existing key, minting the device agent key");
            let key = runtime.device_agent_key();
            save_persisted_agent_key(&app_handle, &key);
            key
        };
        // Keep JoiningState consistent so a later command resolves the same key.
        let joining_state = app_handle.state::<SharedJoiningState>();
        joining_state.lock().await.agent_key = Some(key.clone());
        Some(key)
    };

    let network_seed = if input.network_seed.is_empty() {
        AppConfig::new(&app_handle).network_seed
    } else {
        input.network_seed.clone()
    };

    let yaml_properties = build_yaml_properties(input.properties);
    let bundle = happ_bundle();
    let roles_settings = build_roles_settings(
        bundle.manifest(),
        &network_seed,
        &input.membrane_proofs,
        yaml_properties,
        input.migration_package.as_ref(),
    )?;

    let bundle_bytes = HAPP_BYTES.to_vec();
    // Bound the network-dependent install so a not-yet-ready local testnet fails
    // gracefully (a retryable NetworkUnreachable) instead of hanging silently: the
    // successor Global Definition / notary close may never become readable if the
    // network isn't serving this app yet.
    let status_manager = app_handle.state::<Arc<EnvStatusManager>>();
    let installed_dna_hash = match await_install_bounded(
        status_manager.inner().as_ref(),
        INSTALL_APP_TIMEOUT,
        runtime.install_app(InstallAppPayload {
            source: AppBundleSource::Bytes(bundle_bytes.into()),
            agent_key,
            installed_app_id: Some(new_app_id.clone()),
            network_seed: None, // applied per-role via roles_settings
            roles_settings: Some(roles_settings),
            ignore_genesis_failure: false,
            // Must stay false: `true` suppresses genesis and rebuilds the chain from
            // the DHT, but this install's whole point is to RUN genesis so `init`
            // applies the migration init_properties and opens the chain.
            restore_from_dht: false,
        }),
    )
    .await
    {
        Err(()) => {
            // The stalled `install_app` future was dropped at the timeout. If genesis had
            // partially persisted at the boundary, a disabled, metadata-less app may remain
            // under `new_app_id`; that is harmless here — it is not enabled, so setup's
            // `has_our_network_app` ignores it, and a later retry either adopts it
            // (`AppAlreadyInstalled`, handled below) or installs a fresh suffixed id. We do
            // NOT try to uninstall it: a half-applied conductor mutation is not safe to
            // unwind here, and leaving it inert is the lesser evil.
            error!(
                "[joining] install of '{}' timed out after {}s — network unreachable",
                new_app_id,
                INSTALL_APP_TIMEOUT.as_secs()
            );
            return Err(format!(
                "Timed out reaching the network after {}s. It may not be ready yet.",
                INSTALL_APP_TIMEOUT.as_secs()
            ));
        }
        Ok(Ok(info)) => {
            info!(
                "[joining] App '{}' installed, status={:?}",
                new_app_id, info.status
            );
            // The alliance cell's DNA hash identifies this network's lineage on disk; persist it
            // (below) as part of the network's recorded metadata.
            alliance_cell(&info).map(|p| format!("{}", p.cell_id.dna_hash()))
        }
        Ok(Err(e)) => {
            if !matches!(&e, RuntimeError::Conductor(ce)
                if matches!(&**ce, ConductorError::AppAlreadyInstalled(_)))
            {
                error!("[joining] install failed: {e:?}");
                return Err(format!("Failed to install app: {e:?}"));
            }
            info!(
                "[joining] App '{}' already installed, continuing",
                new_app_id
            );
            None
        }
    };

    // Persist metadata BEFORE the enable check so the alliance-cell dna_hash captured at
    // install is recorded even if enable then fails: a retry after an enable failure hits
    // AppAlreadyInstalled (dna_hash = None) and would otherwise drop it. Metadata for an
    // installed-but-disabled network is still accurate.
    if let Err(e) = record_network_metadata(
        &network_metadata_path(&app_handle),
        &new_app_id,
        &input.name,
        installed_dna_hash.as_deref(),
        input.joining_service_url.as_deref(),
    ) {
        error!("[joining] Failed to record the metadata of {new_app_id}: {e}");
    }

    if let Err(e) = runtime.enable_app(new_app_id.clone()).await {
        // An "already enabled" error is benign (a re-join of a live network) and must NOT
        // depend on a follow-up list_apps — a transient list_apps hiccup there would
        // wrongly fail a join that already succeeded. So short-circuit it on the error
        // itself. Any OTHER enable error is real: verify against the live app list and
        // fail the join unless we can POSITIVELY confirm the app is Enabled — leaving it
        // Disabled makes the enabled-filter read the network as absent and strands the
        // user on first-run (B80), and reporting a spurious success leaves them in a
        // broken "joined" state. A fail re-installs (AppAlreadyInstalled, benign) + re-enables.
        if format!("{e:?}").to_lowercase().contains("already") {
            info!("[joining] enable_app: '{new_app_id}' already enabled ({e:?}) — benign");
        } else {
            match runtime.list_apps().await {
                Ok(apps) => {
                    let enabled = apps.iter().any(|a| {
                        a.installed_app_id == new_app_id && matches!(a.status, AppStatus::Enabled)
                    });
                    if !enabled {
                        error!("[joining] enable_app failed and '{new_app_id}' is confirmed not enabled: {e:?}");
                        return Err(format!("Failed to enable network after install: {e:?}"));
                    }
                    info!("[joining] enable_app errored but '{new_app_id}' is enabled: {e:?}");
                }
                Err(list_err) => {
                    error!("[joining] enable_app errored ({e:?}) and the verifying list_apps also failed ({list_err:?}); can't confirm the network is enabled");
                    return Err(format!("Failed to enable network after install: {e:?}"));
                }
            }
        }
    }

    crate::utils::holochain::spawn_heartbeat(app_handle);

    Ok(InstallNetworkAppResult {
        installed_app_id: new_app_id,
        port: 0,
        token: Vec::new(),
    })
}

// ---------------------------------------------------------------------------
// list_installed_apps command (ported to direct runtime())
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
pub struct InstalledAppEntry {
    pub installed_app_id: String,
    pub status: String,
    pub display_name: String,
    pub network_seed: String,
    pub properties: Option<String>,
    pub dna_hash: String,
    pub agent_pub_key: String,
    pub joining_service_url: Option<String>,
}

// ---------------------------------------------------------------------------
// TEST-ONLY installed-app registry for UNYT_MOCK_RUNTIME
// ---------------------------------------------------------------------------
// The real path reads the in-process conductor for the installed-app list; the mock
// runtime has no conductor, so install_network_app and list_installed_apps must share
// an in-memory list or onboarding's freshly-created network is invisible to detection
// and the dashboard. Lazily seeded from UNYT_MOCK_SCENARIO on first access (empty/unset →
// onboarding starts with none; a populated scenario advertises one pre-installed mock
// network), then mutated by install/uninstall. Process-scoped: it persists across a webview
// RELOAD (the process lives on) but resets on a process restart. NB: asymmetric with the
// frontend mock DHT (mock-conductor.ts), which resets on reload unless __unytMockPersist is
// set — so a reload after onboarding under a non-persisting scenario keeps the network listed
// here while its global-def is gone; the reload specs set the persist flag to match.

#[derive(Default)]
struct MockAppRegistry {
    seeded: bool,
    apps: Vec<InstalledAppEntry>,
}

// Valid, round-tripping base64 hashes matching the frontend mock client (mock-conductor.ts
// fakeDnaHash / fakeAgentPubKey — 39-byte). So refreshNetworks' decodeHashFromBase64 round-
// trips and any DNA-hash / pubkey comparison against the client's appInfo matches.
pub(crate) const MOCK_DNA_HASH: &str = "uhC0kAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB";
pub(crate) const MOCK_AGENT_KEY: &str = "uhCAkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB";

fn mock_seed_entry(installed_app_id: &str, display_name: &str) -> InstalledAppEntry {
    InstalledAppEntry {
        installed_app_id: installed_app_id.to_string(),
        status: "enabled".to_string(),
        display_name: display_name.to_string(),
        network_seed: "mock".to_string(),
        properties: None,
        dna_hash: MOCK_DNA_HASH.to_string(),
        agent_pub_key: MOCK_AGENT_KEY.to_string(),
        joining_service_url: None,
    }
}

/// Lock the mock registry, seeding it once from UNYT_MOCK_SCENARIO on first access.
fn mock_apps_seeded() -> std::sync::MutexGuard<'static, MockAppRegistry> {
    static REG: std::sync::OnceLock<std::sync::Mutex<MockAppRegistry>> = std::sync::OnceLock::new();
    let mut reg = REG
        .get_or_init(|| std::sync::Mutex::new(MockAppRegistry::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if !reg.seeded {
        reg.seeded = true;
        let scenario = std::env::var("UNYT_MOCK_SCENARIO").unwrap_or_default();
        // Auto-enter convention (mirrors mock-scenarios.ts + index.ts): a non-empty
        // scenario pre-installs one network, EXCEPT a "-open" scenario, which starts at
        // the picker so the join/restore flow can install the network from scratch.
        let pre_installs_network =
            !(scenario.is_empty() || scenario == "empty" || scenario.ends_with("-open"));
        if pre_installs_network {
            reg.apps
                .push(mock_seed_entry("unyt-app-mock", "Mock Network"));
        }
    }
    reg
}

#[tauri::command]
pub async fn list_installed_apps(app_handle: AppHandle) -> Result<Vec<InstalledAppEntry>, String> {
    info!("[joining] list_installed_apps called");
    // Mock runtime: no conductor. Networks come from the scenario — the "empty"/unset
    // scenario has none (onboarding); any populated scenario advertises a single mock
    // network whose id matches the frontend mock client's appInfo ("unyt-app-mock").
    if crate::runtime::mock::is_mock_runtime() {
        // Registry is lazily seeded from the scenario; install_network_app appends to it,
        // so a network onboarded in-session is listed here too.
        return Ok(mock_apps_seeded().apps.clone());
    }
    let networks = installed_networks(&app_handle).await?;
    let mut entries = Vec::new();
    for network in networks {
        let status = match &network.app.status {
            AppStatus::Enabled => "enabled".to_string(),
            _ => "disabled".to_string(),
        };

        let mut network_seed = String::new();
        let mut properties = None;
        let mut dna_hash = String::new();
        let mut agent_pub_key = String::new();

        if let Some(p) = alliance_cell(&network.app) {
            network_seed = p.dna_modifiers.network_seed.clone();
            properties = serde_json::to_string(&p.dna_modifiers.properties).ok();
            dna_hash = format!("{}", p.cell_id.dna_hash());
            agent_pub_key = format!("{}", p.cell_id.agent_pubkey());
        }

        entries.push(InstalledAppEntry {
            installed_app_id: network.app.installed_app_id,
            status,
            display_name: network.display_name,
            network_seed,
            properties,
            dna_hash,
            agent_pub_key,
            joining_service_url: network.joining_service_url,
        });
    }

    info!(
        "[joining] list_installed_apps DONE: returning {} apps with prefix '{}'",
        entries.len(),
        APP_ID_PREFIX
    );

    Ok(entries)
}

// ---------------------------------------------------------------------------
// uninstall command (ported to direct runtime())
//
// Per-app enable/disable was removed (the UI no longer exposes a user-facing
// network disable/enable); networks are entered/left by window swap instead.
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn uninstall_network_app(app_handle: AppHandle, app_id: String) -> Result<(), String> {
    // The mock seeds `unyt-app-mock`, whatever this build's prefix.
    if crate::runtime::mock::is_mock_runtime() {
        info!("UNYT_MOCK_RUNTIME=1 — uninstall_network_app: mock uninstall '{app_id}'");
        mock_apps_seeded()
            .apps
            .retain(|a| a.installed_app_id != app_id);
        let _ = app_handle.emit("runtime://force-go-home", &app_id);
        return Ok(());
    }

    if !app_id.starts_with(APP_ID_PREFIX) {
        return Err(format!("Invalid app_id: must start with '{APP_ID_PREFIX}'"));
    }

    let holochain = app_handle.holochain().map_err(|e| format!("{e:?}"))?;

    // Disable first (uninstall requires the app to not be running)
    let _ = holochain.runtime().disable_app(app_id.clone()).await;

    holochain
        .runtime()
        .uninstall_app(app_id.clone())
        .await
        .map_err(|e| format!("Failed to uninstall app {}: {e:?}", app_id))?;

    if let Err(e) = forget_network_metadata(&network_metadata_path(&app_handle), |id| id == app_id)
    {
        error!("[joining] Failed to forget the metadata of {app_id}: {e}");
    }

    let _ = app_handle.emit("runtime://force-go-home", &app_id);
    info!("[joining] Uninstalled app and cleaned metadata: {}", app_id);
    Ok(())
}

// ---------------------------------------------------------------------------
// Deferred joining / hc-auth commands
// ---------------------------------------------------------------------------

/// Clear the cached joining state, regenerate the agent key, and re-enter the
/// `JoiningRequired` status so the user can restart the joining flow.
#[tauri::command]
pub async fn reset_joining_state(app_handle: AppHandle) -> Result<GenerateAgentKeyResult, String> {
    use crate::runtime::status::{EnvRuntimeStatus, EnvStatusManager};

    let joining_state = app_handle.state::<SharedJoiningState>();
    {
        let mut state = joining_state.lock().await;
        state.agent_key = None;
    }
    // A reset discards the staged pre-install identity too, so the freshly
    // generated key below is not shadowed by a previously persisted one.
    clear_persisted_agent_key(&app_handle);

    let result = generate_agent_key(app_handle.clone()).await?;

    let state_manager = app_handle.state::<Arc<EnvStatusManager>>();
    state_manager.update_status(EnvRuntimeStatus::JoiningRequired {
        agent_key: result.agent_key.clone(),
    });

    info!(
        "[joining] State reset, new agent key: {}…",
        &result.agent_key[..result.agent_key.len().min(20)]
    );
    Ok(result)
}

#[derive(Serialize)]
pub struct HcAuthRestartResult {
    pub status: String,
    pub agent_key: Option<String>,
    pub raw_ed25519_b64url: Option<String>,
}

/// Restart the conductor with fresh hc-auth material once the user's key has been
/// authorized by the joining service, keeping lair (and the agent identity)
/// running. After the hot restart this routes the runtime status to
/// `NetworkSetupRequired` (no networks yet) or `Ready` (networks present), then
/// converges with the normal post-conductor-ready path.
#[tauri::command]
pub async fn complete_hc_auth_and_restart(
    app_handle: AppHandle,
) -> Result<HcAuthRestartResult, CommandError> {
    use crate::runtime::status::EnvRuntimeStatus;
    use tauri_plugin_holochain::hc_auth::HcAuthStatus;

    info!("[joining] complete_hc_auth_and_restart: restarting conductor with hc-auth");

    let status_manager = app_handle.state::<Arc<crate::runtime::status::EnvStatusManager>>();
    crate::runtime::boot::lair::restart_with_hc_auth(&app_handle)
        .await
        .inspect_err(|e| error!("[joining] complete_hc_auth_and_restart FAILED: {e}"))?;

    let runtime = app_handle
        .holochain()
        .map_err(|e| format!("{e:?}"))?
        .runtime();
    let auth_status = runtime.hc_auth_status();
    let agent_key = runtime.hc_auth_agent_key().map(|k| format!("{}", k));
    let raw_key = runtime.hc_auth_raw_ed25519_b64url();

    let status_str = match &auth_status {
        HcAuthStatus::Authorized => "authorized",
        HcAuthStatus::Pending => "pending",
        HcAuthStatus::NotRegistered => "not_registered",
        HcAuthStatus::Blocked => "blocked",
        HcAuthStatus::Failed(_) => "failed",
    };

    info!(
        "[joining] complete_hc_auth_and_restart: done, auth_status={}, admin_port={}",
        status_str,
        runtime.admin_port()
    );

    if crate::account_restore::in_progress() {
        match crate::runtime::boot::lair::started_status(&runtime).await {
            Ok(EnvRuntimeStatus::LairReady) => {}
            Ok(held) => {
                let refusal = held_refusal(&held);
                crate::runtime::boot::lair::publish_started(&app_handle, held);
                return Err(refusal);
            }
            Err(e) => {
                status_manager.update_status(EnvRuntimeStatus::ConductorError(e.clone()));
                return Err(e.into());
            }
        }
    }

    // Determine the post-restart status synchronously (before returning) so the
    // frontend doesn't transiently see LairReady and skip ahead. The SAME resolver
    // `setup` uses — so an hc-auth restart and a plain boot route identical on-disk
    // state to the same screen, and this path picks up the enabled-filter it used to
    // drop (a disabled leftover no longer reads as "has a network").
    let status = match crate::account_check::first_screen(&app_handle).await {
        Ok(status) => status,
        Err(e) => {
            status_manager.update_status(EnvRuntimeStatus::AppInstallationError(e.clone()));
            return Err(e.into());
        }
    };
    let is_ready = matches!(status, EnvRuntimeStatus::Ready);
    info!(
        "[joining] complete_hc_auth_and_restart: first screen -> {}",
        if is_ready {
            "Ready"
        } else {
            "NetworkSetupRequired"
        }
    );
    status_manager.update_status(status);
    // `_port` is unused by post_conductor_ready; the Ready/first-run signal is kept
    // for intent parity with the plain-boot path.
    let port = if is_ready { Some(0) } else { None };
    crate::utils::tauri::post_conductor_ready(app_handle.clone(), port).await;

    Ok(HcAuthRestartResult {
        status: status_str.to_string(),
        agent_key,
        raw_ed25519_b64url: raw_key,
    })
}

/// Why a verification left the restore waiting, read from the status it waits on.
fn held_refusal(held: &EnvRuntimeStatus) -> CommandError {
    let message = format!("The restore waits on {held:?}");
    match held {
        EnvRuntimeStatus::RestoreFailed { .. } => CommandError::Unreachable(message),
        EnvRuntimeStatus::HcAuthFailed { .. } => CommandError::Blocked(message),
        _ => CommandError::NotAdmitted(message),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        await_install_bounded, build_yaml_properties, check_joining_service_url,
        check_reconnect_timestamp, first_run_has_existing_key, first_screen_status,
        forget_network_metadata, has_our_network_app, held_refusal, read_network_metadata,
        reconnect_signing_key, record_network_metadata, recorded, retrying, InstallNetworkAppInput,
        JoiningState, ReconnectTimestamp, SigningPurpose,
    };
    use crate::command_error::CommandError;
    use crate::consts::APP_ID_PREFIX;
    use crate::runtime::status::RestoreFailure;

    #[test]
    fn a_verification_that_did_not_admit_a_restore_names_why() {
        let required = EnvRuntimeStatus::HcAuthRequired {
            agent_key: "uhCAk".into(),
            joining_service_url: "https://join.example".into(),
        };
        let unreachable = EnvRuntimeStatus::RestoreFailed {
            reason: RestoreFailure::Unreachable,
        };
        let blocked = EnvRuntimeStatus::HcAuthFailed {
            error: "blocked".into(),
        };
        assert!(matches!(
            held_refusal(&required),
            CommandError::NotAdmitted(_)
        ));
        assert!(matches!(
            held_refusal(&unreachable),
            CommandError::Unreachable(_)
        ));
        assert!(matches!(held_refusal(&blocked), CommandError::Blocked(_)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_call_that_fails_for_a_moment_is_tried_again() {
        let calls = std::sync::atomic::AtomicU32::new(0);
        let flaky = || async {
            match calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) {
                0 | 1 => Err("not up yet".to_string()),
                _ => Ok(7),
            }
        };
        assert_eq!(retrying("flaky", flaky).await, Ok(7));
        let down = || async { Err::<(), _>("down".to_string()) };
        assert_eq!(retrying("down", down).await, Err("down".to_string()));
    }

    #[test]
    fn a_metadata_file_that_does_not_open_is_never_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("network_metadata.json");
        std::fs::create_dir(&path).unwrap();
        assert!(record_network_metadata(&path, "unyt-a-1.0", "A", None, None).is_err());
        assert!(forget_network_metadata(&path, |_| true).is_err());
        assert!(path.is_dir());

        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, "{").unwrap();
        record_network_metadata(&path, "unyt-a-1.0", "A", None, Some("https://join.example"))
            .unwrap();
        forget_network_metadata(&path, |id| id == "unyt-b-1.0").unwrap();
        let metadata = read_network_metadata(&path).unwrap();
        assert_eq!(metadata.len(), 1);
        assert_eq!(
            recorded(&metadata, "unyt-a-1.0", "joining_service_url").as_deref(),
            Some("https://join.example")
        );
        forget_network_metadata(&path, |id| id == "unyt-a-1.0").unwrap();
        assert!(read_network_metadata(&path).unwrap().is_empty());
    }
    use crate::runtime::status::{EnvRuntimeStatus, StatusSink};
    use chrono::{DateTime, TimeDelta, Utc};
    use holochain::prelude::AgentPubKey;
    use serde_json::json;
    use std::sync::Mutex;
    use std::time::Duration;

    /// DNA properties are part of the DNA hash, so a shape change here silently lands the
    /// agent on a network nobody else is on. Pins the JSON→YAML mapping value-for-value.
    #[test]
    fn build_yaml_properties_preserves_every_value_shape() {
        let props = serde_json::json!({
            "progenitor_pubkey": "uhCAkAAAA",
            "nested": { "a": 1, "b": [1, 2, 3] },
            "flag": true,
            "absent": serde_json::Value::Null,
            "float": 1.5,
        });

        let yaml = build_yaml_properties(Some(props.clone())).expect("some properties in");
        let back: serde_json::Value =
            serde_json::to_value(yaml.into_inner()).expect("yaml value re-serializes");

        assert_eq!(back, props, "properties must survive the JSON→YAML mapping");
    }

    #[test]
    fn build_yaml_properties_passes_absence_through() {
        assert!(build_yaml_properties(None).is_none());
    }

    #[test]
    fn first_screen_status_no_network_routes_to_the_join_page() {
        // The B78 regression guard: no installed network MUST route to the first-run join
        // page (NetworkSetupRequired), never straight to the dashboard (Ready). BOTH onboarding
        // entry points — `setup` (plain boot) and `complete_hc_auth_and_restart` (hc-auth restart)
        // — route through `resolve_first_screen` → this decision, so it covers both. The status
        // carries no gate fields (the self-defense gate is retired); `has_existing_key` alone
        // drives the "use this account / create" UI.
        assert_eq!(
            first_screen_status(false, "key-b64".to_string(), false),
            EnvRuntimeStatus::NetworkSetupRequired {
                agent_key: "key-b64".to_string(),
                has_existing_key: false,
            }
        );
    }

    #[test]
    fn first_screen_status_with_a_network_is_ready() {
        assert_eq!(
            first_screen_status(true, String::new(), false),
            EnvRuntimeStatus::Ready
        );
    }

    #[test]
    fn first_screen_status_carries_has_existing_key() {
        // A returning user (a reused key, or a prior version's identity carried forward)
        // gets has_existing_key=true so the first-run screen offers "use this account"
        // rather than a clean create. (The retired self-defense gate is gone; the join
        // dialog's W8 check owns migration-open.)
        assert_eq!(
            first_screen_status(false, "key-b64".to_string(), true),
            EnvRuntimeStatus::NetworkSetupRequired {
                agent_key: "key-b64".to_string(),
                has_existing_key: true,
            }
        );
    }

    #[test]
    fn has_our_network_app_counts_only_enabled_prefixed_apps() {
        let ours = format!("{APP_ID_PREFIX}-demo-1.0.0");
        assert!(!has_our_network_app(Vec::<(&str, bool)>::new()));
        // Not one of ours, even if enabled.
        assert!(!has_our_network_app([("some-other-app", true)]));
        // Ours and enabled → the user has a Unyt network.
        assert!(has_our_network_app([(ours.as_str(), true)]));
        // Ours but disabled/errored (a failed install or disabled predecessor) must
        // NOT count — otherwise a fresh user is stranded on the dashboard.
        assert!(!has_our_network_app([(ours.as_str(), false)]));
        // A disabled leftover alongside a real enabled network still counts.
        assert!(has_our_network_app([
            (ours.as_str(), false),
            (ours.as_str(), true),
        ]));
    }

    #[test]
    fn has_existing_key_counts_reuse_or_a_carried_forward_identity() {
        // The B80 fix: an open-mode in-place upgrade reuses no key (reused=false) —
        // no hc-auth key, no version-scoped persisted key — but `boot::identity`
        // carried the prior lair forward, so the device key IS the returning user;
        // `carried_forward` alone must mark the identity reusable ("use this account").
        assert!(first_run_has_existing_key(false, true));
        // A reused key (hc-auth or persisted) counts too.
        assert!(first_run_has_existing_key(true, false));
        // A genuinely clean install offers create/import.
        assert!(!first_run_has_existing_key(false, false));
    }

    /// Records every status published, so a test can assert the timeout→status mapping
    /// without a real `EnvStatusManager` (which needs an `AppHandle` to emit).
    #[derive(Default)]
    struct FakeSink {
        published: Mutex<Vec<EnvRuntimeStatus>>,
    }
    impl StatusSink for FakeSink {
        fn set_status(&self, status: EnvRuntimeStatus) {
            self.published.lock().unwrap().push(status);
        }
    }

    // The core behaviour this change exists for: a stalled install (the successor GD /
    // notary never becomes readable) must surface a visible, retryable NetworkUnreachable
    // status and return Err — never hang forever, never resolve to a false success.
    #[tokio::test]
    async fn stalled_install_publishes_network_unreachable_and_errs() {
        let sink = FakeSink::default();
        let never = std::future::pending::<Result<(), ()>>();
        let res = await_install_bounded(&sink, Duration::from_millis(30), never).await;
        assert!(res.is_err(), "a stalled install must not resolve to Ok");
        assert_eq!(
            *sink.published.lock().unwrap(),
            vec![EnvRuntimeStatus::NetworkUnreachable],
            "a timed-out install must publish exactly NetworkUnreachable"
        );
    }

    // A fast, successful install is returned verbatim and publishes no status of its own,
    // so a healthy network is never cut off or spuriously flagged unreachable.
    #[tokio::test]
    async fn fast_success_is_returned_verbatim_without_status_churn() {
        let sink = FakeSink::default();
        let ok = std::future::ready(Ok::<u8, ()>(7));
        let res = await_install_bounded(&sink, Duration::from_secs(30), ok).await;
        assert_eq!(res, Ok(Ok(7)));
        assert!(
            sink.published.lock().unwrap().is_empty(),
            "a completed install must not churn the boot status"
        );
    }

    // A real install error within the bound is surfaced as-is — never swallowed into a
    // false success, and it does not trip the network-unreachable path.
    #[tokio::test]
    async fn real_error_within_bound_is_not_masked() {
        let sink = FakeSink::default();
        let err = std::future::ready(Err::<u8, &str>("genesis failed"));
        let res = await_install_bounded(&sink, Duration::from_secs(30), err).await;
        assert_eq!(res, Ok(Err("genesis failed")));
        assert!(sink.published.lock().unwrap().is_empty());
    }

    // Reconnect must sign with the exact key this session already joined
    // with, never a freshly re-resolved one, so it reads JoiningState rather
    // than re-running the resolution ladder.
    #[test]
    fn reconnect_signing_key_reads_the_session_state_key() {
        let key = AgentPubKey::from_raw_36(vec![7u8; 36]);
        let state = JoiningState {
            agent_key: Some(key.clone()),
            has_existing_key: None,
        };
        assert_eq!(reconnect_signing_key(&state), Ok(key));
    }

    // No join has run yet this session: an explicit error, never a guessed key.
    #[test]
    fn reconnect_signing_key_errs_when_nothing_resolved_yet() {
        let state = JoiningState {
            agent_key: None,
            has_existing_key: None,
        };
        assert!(reconnect_signing_key(&state).is_err());
    }

    #[test]
    fn a_joining_service_is_reached_over_https_or_loopback_http() {
        for url in [
            "https://join.example",
            "https://join.example:8443/base",
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "HTTP://LOCALHOST:3000",
        ] {
            assert_eq!(check_joining_service_url(Some(url)), Ok(()), "{url}");
        }
    }

    #[test]
    fn an_install_without_a_joining_service_has_nothing_to_check() {
        assert_eq!(check_joining_service_url(None), Ok(()));
        assert_eq!(check_joining_service_url(Some("")), Ok(()));
    }

    #[test]
    fn any_other_joining_service_url_is_refused() {
        for url in [
            "http://join.example",
            "http://localhost.join.example",
            "http://127.0.0.1.join.example",
            "http://localhost@join.example",
            "http://10.0.0.1:3000",
            "http://[::1]:3000",
            "ws://localhost:3000",
            "ftp://join.example",
            "join.example",
            " ",
        ] {
            assert!(check_joining_service_url(Some(url)).is_err(), "{url}");
        }
    }

    #[test]
    fn an_install_request_carries_only_a_secure_joining_service_url() {
        let input = |url: serde_json::Value| {
            serde_json::from_value::<InstallNetworkAppInput>(serde_json::json!({
                "name": "n",
                "network_seed": "s",
                "membrane_proofs": {},
                "joining_service_url": url,
            }))
        };
        assert!(input("https://join.example".into()).is_ok());
        assert!(input(serde_json::Value::Null).is_ok());
        assert!(input("".into()).is_ok());
        assert!(input("http://join.example".into()).is_err());
    }

    fn now() -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-09-26T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn a_current_reconnect_timestamp_is_signed() {
        for timestamp in [
            // What the UI sends: `new Date().toISOString()`.
            "2026-09-26T12:00:00.000Z",
            "2026-09-26T12:05:00Z",
            "2026-09-26T11:55:00Z",
            "2026-09-26T14:04:59+02:00",
        ] {
            assert_eq!(
                check_reconnect_timestamp(timestamp, now()),
                Ok(()),
                "{timestamp}"
            );
        }
    }

    #[test]
    fn a_stale_or_future_reconnect_timestamp_is_refused() {
        let late = now() - TimeDelta::seconds(301);
        let early = now() + TimeDelta::seconds(301);
        for timestamp in [
            late.to_rfc3339(),
            early.to_rfc3339(),
            "2020-01-01T00:00:00Z".into(),
        ] {
            assert!(
                check_reconnect_timestamp(&timestamp, now()).is_err(),
                "{timestamp}"
            );
        }
    }

    #[test]
    fn anything_but_a_timestamp_is_refused() {
        for payload in [
            "",
            "hello",
            "1790000000",
            "2026-09-26",
            "2026-09-26 12:00:00",
            " 2026-09-26T12:00:00Z",
            "2026-09-26T12:00:00Z\0",
            "2026-09-26T12:00:00Zextra",
        ] {
            assert!(
                check_reconnect_timestamp(payload, now()).is_err(),
                "{payload:?}"
            );
        }
    }

    #[test]
    fn a_signature_covers_a_current_timestamp_under_the_request_it_is_for() {
        let timestamp = |value: String| serde_json::from_value::<ReconnectTimestamp>(value.into());
        assert!(timestamp(Utc::now().to_rfc3339()).is_ok());
        assert!(timestamp("2020-01-01T00:00:00Z".into()).is_err());
        assert!(timestamp("hello".into()).is_err());

        let payload = |purpose: serde_json::Value| {
            serde_json::from_value::<SigningPurpose>(purpose).map(|p| p.payload("T"))
        };
        for (purpose, signed) in [
            (
                json!({ "kind": "join", "email": "a@b.example" }),
                "join:T:a@b.example",
            ),
            (json!({ "kind": "join", "email": "" }), "join:T:"),
            (json!({ "kind": "resume" }), "resume:T"),
            (json!({ "kind": "reconnect" }), "T"),
        ] {
            assert_eq!(payload(purpose).unwrap(), signed);
        }
        for refused in [
            json!({ "kind": "join" }),
            json!({ "kind": "other" }),
            json!({}),
        ] {
            assert!(payload(refused.clone()).is_err(), "{refused}");
        }
    }
}
