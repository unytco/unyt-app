use crate::app_config::AppConfig;
use holochain::conductor::api::CellInfo;
use holochain::prelude::{decode, AgentPubKey, SerializedBytes};
use serde::Deserialize;
use tauri::AppHandle;
use tauri_plugin_holochain::HolochainExt;

/// The one DNA property this check reads. `progenitor_pubkey` is stored as a
/// **base64 string** — the create dialog writes it as a string, carried through
/// YAML into the DNA's msgpack properties (it is NOT `AgentPubKey` bytes), so it
/// must be read as a `String` and compared against the agent's base64 form.
#[derive(Debug, Default, Deserialize)]
struct ProgenitorProps {
    #[serde(default)]
    progenitor_pubkey: Option<String>,
}

/// Resolve the progenitor flag from a cell's DNA `properties` for `my_pub_key`.
///
/// `properties` is the conductor's msgpack `SerializedBytes`, NOT JSON — decoding
/// it with `serde_json` reads the raw msgpack envelope as a byte array and always
/// fails, so it must be msgpack-decoded. Empty properties or an absent
/// `progenitor_pubkey` both mean "no progenitor was designated" → this agent is
/// the default progenitor (`install_network_app` writes no `progenitor_pubkey`
/// when the create dialog omits one, so this default-true branch is
/// load-bearing). A designated key resolves to whether it equals `my_pub_key`'s
/// base64 form (`AgentPubKey`'s `Display` is the `uhCAk…` base64 string the
/// property holds).
fn progenitor_flag_from_props(
    properties: &SerializedBytes,
    my_pub_key: &AgentPubKey,
) -> std::result::Result<bool, String> {
    // Empty properties → no designation → default progenitor.
    if properties.bytes().is_empty() {
        return Ok(true);
    }

    // Decode into `Option<_>` so both msgpack-null (no properties) and a map
    // (e.g. `{}` when the create dialog omits a progenitor) resolve cleanly to
    // "no designation" rather than a decode error.
    let props: Option<ProgenitorProps> = decode(properties.bytes())
        .map_err(|e| format!("Failed to decode DNA properties: {e:?}"))?;

    match props.and_then(|p| p.progenitor_pubkey) {
        Some(designated) => {
            let me = my_pub_key.to_string();
            let is_match = designated == me;
            tracing::info!(target: "unyt::progenitor", "Progenitor check: DNA={designated} Me={me} Match={is_match}");
            Ok(is_match)
        }
        None => {
            tracing::info!(target: "unyt::progenitor", "No progenitor_pubkey in DNA properties; current agent is the default progenitor.");
            Ok(true)
        }
    }
}

/// Whether the current agent is the progenitor of the given app. `app_id`
/// selects which installed app to inspect — the frontend passes the connected
/// network's id (`connectionService.currentAppId`), which for a network
/// created/joined in-session is a dynamic `{prefix}-{slug}-{version}` id, not
/// the static default-network id. When `None` or empty, falls back to the static
/// `AppConfig` id (the first-boot default network).
#[tauri::command]
pub async fn is_authorized_progenitor(
    app_handle: AppHandle,
    app_id: Option<String>,
) -> std::result::Result<bool, String> {
    // Mock runtime: no conductor to inspect. The mock agent is the progenitor of
    // its (faked) network — the frontend's appInfo mock carries the matching
    // progenitor pubkey — so report true for this direct probe.
    if crate::runtime::mock::is_mock_runtime() {
        tracing::debug!(target: "unyt::runtime", "UNYT_MOCK_RUNTIME=1 — is_authorized_progenitor: true");
        return Ok(true);
    }
    let holochain = app_handle.holochain().map_err(|e| format!("{:?}", e))?;

    // `app_id` selects which installed network to inspect. In the multi-network
    // model the caller (the network window's boot service) passes the current
    // network's slugged id (`{prefix}-{slug}-{version}`); fall back to the static
    // default-network `AppConfig.app_id` only when none/empty is supplied. Direct
    // mode reads app info via `runtime().list_apps()` below — no admin websocket.
    let target_app_id = app_id
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| AppConfig::new(&app_handle).app_id);

    // Get app info to find our pubkey and DNA modifiers (direct, no admin ws).
    let apps = holochain
        .runtime()
        .list_apps()
        .await
        .map_err(|e| format!("{:?}", e))?;
    let app = apps
        .iter()
        .find(|a| a.installed_app_id.as_str() == target_app_id)
        .ok_or_else(|| format!("App not found: {target_app_id}"))?;

    let my_pub_key = app.agent_pub_key.clone();

    // Look for the unyt (alliance) cell to read its DNA properties.
    if let Some(cells) = app.cell_info.get("alliance") {
        for cell in cells {
            if let CellInfo::Provisioned(provisioned) = cell {
                return progenitor_flag_from_props(
                    &provisioned.dna_modifiers.properties,
                    &my_pub_key,
                );
            }
        }
    }

    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(seed: u8) -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![seed; 36])
    }

    /// Build properties the way they reach the command at runtime: a msgpack map
    /// (the YAML-sourced DNA properties), with `progenitor_pubkey` as a base64
    /// string when present.
    fn props(map: serde_json::Value) -> SerializedBytes {
        SerializedBytes::from(holochain::prelude::UnsafeBytes::from(
            holochain::prelude::encode(&map).unwrap(),
        ))
    }

    #[test]
    fn empty_properties_default_to_progenitor() {
        // Genuinely-empty properties (zero bytes) → default true.
        let me = key(1);
        let empty = SerializedBytes::from(holochain::prelude::UnsafeBytes::from(Vec::new()));
        assert!(progenitor_flag_from_props(&empty, &me).unwrap());
    }

    #[test]
    fn null_properties_default_to_progenitor() {
        // msgpack-null properties (no designation) → default true.
        let me = key(1);
        let p = props(serde_json::Value::Null);
        assert!(progenitor_flag_from_props(&p, &me).unwrap());
    }

    #[test]
    fn absent_progenitor_pubkey_defaults_to_progenitor() {
        let me = key(1);
        assert!(progenitor_flag_from_props(&props(serde_json::json!({})), &me).unwrap());
    }

    #[test]
    fn designated_progenitor_matches_self() {
        let me = key(7);
        // Stored as the base64 string, exactly as the create dialog writes it.
        let p = props(serde_json::json!({ "progenitor_pubkey": me.to_string() }));
        assert!(progenitor_flag_from_props(&p, &me).unwrap());
    }

    #[test]
    fn designated_progenitor_rejects_other() {
        let me = key(7);
        let other = key(8);
        let p = props(serde_json::json!({ "progenitor_pubkey": other.to_string() }));
        assert!(!progenitor_flag_from_props(&p, &me).unwrap());
    }

    #[test]
    fn extra_properties_keys_are_ignored() {
        // Real properties carry more than progenitor_pubkey; the decode must
        // tolerate unknown keys rather than erroring.
        let me = key(7);
        let p = props(serde_json::json!({
            "progenitor_pubkey": me.to_string(),
            "joining_server_signer": serde_json::Value::Null,
            "some_future_field": 42,
        }));
        assert!(progenitor_flag_from_props(&p, &me).unwrap());
    }
}
