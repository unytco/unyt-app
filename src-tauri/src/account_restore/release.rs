use std::collections::HashMap;
use std::time::Duration;

use holochain::conductor::api::AppInfo;
use holochain::prelude::{
    AgentPubKey, AppBundleSource, AppManifest, AppStatus, CellId, DnaDef, DnaHash, DnaHashB64,
    DnaModifiersOpt, InstallAppPayload, InstalledAppId, YamlProperties,
};
use serde::Deserialize;

use crate::consts::APP_ID_PREFIX;

const INFO_LIMIT: Duration = Duration::from_secs(20);

/// The network that the joining service of this build serves at `GET /v1/info`.
#[derive(Debug, Clone, PartialEq)]
pub struct ReleaseNetwork {
    pub installed_app_id: InstalledAppId,
    pub name: String,
    pub network_seed: String,
    pub properties: Option<YamlProperties>,
    pub dna_hash: DnaHash,
}

/// The release network as this conductor has it installed.
#[derive(Debug, Clone, PartialEq)]
pub struct ReleaseApp {
    pub installed_app_id: InstalledAppId,
    pub cell_id: CellId,
    pub status: AppStatus,
}

/// The app whose alliance cell this app's bundle makes, whatever id it was installed under.
pub fn release_app(apps: &[AppInfo], alliance: &DnaDef) -> Option<ReleaseApp> {
    apps.iter().find_map(|app| {
        let cell = crate::joining::alliance_cell(app)?;
        let mut made = alliance.clone();
        made.modifiers = cell.dna_modifiers.clone();
        (DnaHash::with_data_sync(&made) == *cell.cell_id.dna_hash()).then(|| ReleaseApp {
            installed_app_id: app.installed_app_id.clone(),
            cell_id: cell.cell_id.clone(),
            status: app.status.clone(),
        })
    })
}

#[derive(Deserialize)]
struct Info {
    network_name: String,
    roles: Roles,
}

#[derive(Deserialize)]
struct Roles {
    alliance: Role,
}

#[derive(Deserialize)]
struct Role {
    #[serde(deserialize_with = "crate::agent_key_backup::manifest::b64_hash")]
    dna_hash: DnaHashB64,
    dna_modifiers: Modifiers,
}

#[derive(Deserialize)]
struct Modifiers {
    network_seed: String,
    #[serde(default)]
    properties: serde_json::Map<String, serde_json::Value>,
}

/// The body has no size cap: it comes from the joining service that this build names, and
/// `INFO_LIMIT` also ends the read of the body.
pub async fn read_info(joining_service_url: &str) -> Result<Vec<u8>, String> {
    let url = format!("{}/v1/info", joining_service_url.trim_end_matches('/'));
    let response = tauri_plugin_http::reqwest::Client::new()
        .get(&url)
        .timeout(INFO_LIMIT)
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|e| format!("GET {url}: {e}"))?;
    let body = response
        .bytes()
        .await
        .map_err(|e| format!("GET {url}: {e}"))?;
    Ok(body.to_vec())
}

/// The network a join of the offered join code installs, refused unless this app makes
/// the DNA that `/v1/info` names, since a restore into another DNA waits without end.
pub fn release_network(
    info: &[u8],
    alliance: &DnaDef,
    version_line: &str,
) -> Result<ReleaseNetwork, String> {
    let Info {
        network_name,
        roles: Roles { alliance: role },
    } = serde_json::from_slice(info).map_err(|e| format!("/v1/info does not read: {e}"))?;
    let network_seed = role.dna_modifiers.network_seed;
    let properties = joined_properties(role.dna_modifiers.properties);
    let modifiers = DnaModifiersOpt {
        network_seed: Some(network_seed.clone()),
        properties: properties.clone(),
    }
    .serialized()
    .map_err(|e| format!("the properties of /v1/info do not serialize: {e}"))?;
    let dna_hash = DnaHash::from(role.dna_hash);
    if DnaHash::with_data_sync(&alliance.update_modifiers(modifiers)) != dna_hash {
        return Err(format!(
            "this app does not make the DNA {dna_hash} of /v1/info"
        ));
    }
    Ok(ReleaseNetwork {
        installed_app_id: format!(
            "{APP_ID_PREFIX}-{}-{version_line}",
            crate::joining::slugify(&network_name)
        ),
        name: network_name,
        network_seed,
        properties,
        dna_hash,
    })
}

/// The properties a join of the offered join code installs with: the ones
/// `normalizeAllianceProperties` of the UI keeps, in its order.
fn joined_properties(
    properties: serde_json::Map<String, serde_json::Value>,
) -> Option<YamlProperties> {
    let kept: serde_json::Map<_, _> = [
        "progenitor_pubkey",
        "joining_server_signer",
        "notary_agents",
    ]
    .into_iter()
    .filter_map(|key| {
        let value = properties.get(key).filter(|value| !value.is_null())?;
        Some((key.to_string(), value.clone()))
    })
    .collect();
    if kept.is_empty() {
        return None;
    }
    crate::joining::build_yaml_properties(Some(serde_json::Value::Object(kept)))
}

pub fn restore_payload(
    network: &ReleaseNetwork,
    agent_key: &AgentPubKey,
    manifest: &AppManifest,
    bundle: &[u8],
) -> Result<InstallAppPayload, String> {
    let roles_settings = crate::joining::build_roles_settings(
        manifest,
        &network.network_seed,
        &HashMap::new(),
        network.properties.clone(),
        None,
    )?;
    Ok(InstallAppPayload {
        source: AppBundleSource::Bytes(bundle.to_vec().into()),
        agent_key: Some(agent_key.clone()),
        installed_app_id: Some(network.installed_app_id.clone()),
        network_seed: None,
        roles_settings: Some(roles_settings),
        ignore_genesis_failure: false,
        restore_from_dht: true,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use holochain::conductor::api::CellInfo;
    use holochain::prelude::{AppManifestV0, DnaDefBuilder, DnaModifiers, RoleSettings, Timestamp};

    pub fn alliance() -> DnaDef {
        DnaDefBuilder::default()
            .name("alliance".to_string())
            .modifiers(DnaModifiers {
                network_seed: "from the bundle".to_string(),
                properties: ().try_into().unwrap(),
            })
            .integrity_zomes(Vec::new())
            .coordinator_zomes(Vec::new())
            .build()
            .unwrap()
    }

    /// The properties a join installs with, as `normalizeAllianceProperties` leaves them.
    fn joined() -> YamlProperties {
        let joined = serde_json::json!({
            "progenitor_pubkey": "uhCAkprogenitor",
            "notary_agents": ["uhCAknotary"],
        });
        YamlProperties::new(yaml_serde::to_value(joined).unwrap())
    }

    /// `/v1/info` of a network this app makes from `seed`, with properties a join drops.
    pub fn info(seed: &str) -> Vec<u8> {
        let modifiers = DnaModifiersOpt {
            network_seed: Some(seed.to_string()),
            properties: Some(joined()),
        };
        let dna_hash =
            DnaHash::with_data_sync(&alliance().update_modifiers(modifiers.serialized().unwrap()));
        serde_json::to_vec(&serde_json::json!({
            "happ": { "id": "unyt", "name": "Unyt" },
            "network_name": "Alpha Net",
            "roles": { "alliance": {
                "dna_hash": DnaHashB64::from(dna_hash).to_string(),
                "dna_modifiers": {
                    "network_seed": "seed-alpha",
                    "properties": {
                        "progenitor_pubkey": "uhCAkprogenitor",
                        "notary_agents": ["uhCAknotary"],
                        "joining_server_signer": null,
                        "unit_name": "dropped by a join",
                    },
                },
            }},
        }))
        .unwrap()
    }

    /// An app installed under `app_id` whose alliance cell has `dna_hash` and the modifiers of
    /// `network`.
    pub fn app_info(
        app_id: &str,
        network: &ReleaseNetwork,
        dna_hash: DnaHash,
        status: AppStatus,
    ) -> AppInfo {
        let agent = AgentPubKey::from_raw_32(vec![7; 32]);
        let modifiers = DnaModifiersOpt {
            network_seed: Some(network.network_seed.clone()),
            properties: network.properties.clone(),
        };
        let made = alliance().update_modifiers(modifiers.serialized().unwrap());
        let cell = CellInfo::new_provisioned(
            CellId::new(dna_hash, agent.clone()),
            made.modifiers,
            made.name,
        );
        AppInfo {
            installed_app_id: app_id.to_string(),
            cell_info: [("alliance".to_string(), vec![cell])].into_iter().collect(),
            status,
            agent_pub_key: agent,
            manifest: AppManifest::V0(AppManifestV0 {
                name: "unyt".to_string(),
                description: None,
                roles: Vec::new(),
                allow_deferred_memproofs: false,
                bootstrap_url: None,
                relay_url: None,
            }),
            installed_at: Timestamp::now(),
        }
    }

    #[test]
    fn a_restore_installs_the_network_of_v1_info_only_when_this_app_makes_its_dna() {
        let manifest: AppManifest =
            yaml_serde::from_str(include_str!("../../../workdir/happ.yaml")).unwrap();
        let agent = AgentPubKey::from_raw_32(vec![1; 32]);
        let network = release_network(&info("seed-alpha"), &alliance(), "1.0").unwrap();

        let payload = restore_payload(&network, &agent, &manifest, b"bundle").unwrap();

        assert_eq!(network.name, "Alpha Net");
        assert!(payload.restore_from_dht);
        assert!(!payload.ignore_genesis_failure);
        assert_eq!(payload.network_seed, None);
        assert_eq!(payload.agent_key, Some(agent));
        assert_eq!(
            payload.installed_app_id,
            Some(format!("{APP_ID_PREFIX}-alpha-net-1.0"))
        );
        assert!(matches!(payload.source, AppBundleSource::Bytes(bytes) if &bytes[..] == b"bundle"));
        let roles = payload.roles_settings.unwrap();
        assert_eq!(roles.len(), 1);
        let Some(RoleSettings::Provisioned {
            membrane_proof: None,
            modifiers:
                Some(DnaModifiersOpt {
                    network_seed: Some(seed),
                    properties: Some(properties),
                }),
            init_properties: None,
        }) = roles.get("alliance")
        else {
            panic!("the alliance role is {:?}", roles.get("alliance"));
        };
        assert_eq!(seed, "seed-alpha");
        assert_eq!(*properties, joined());

        assert!(
            release_network(&info("another seed"), &alliance(), "1.0").is_err(),
            "a DNA hash this app does not make from the seed and properties of /v1/info"
        );
    }
}
