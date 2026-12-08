use holochain::prelude::{AgentPubKey, AgentPubKeyB64};
use serde::{Deserialize, Serialize};

pub const MANIFEST: &str = "manifest.json";
pub const FORMAT: &str = "unyt-keystore-backup";
pub const VERSION: u32 = 1;

/// It names no app, version line or network, so every later release restores it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BackupManifest {
    pub format: String,
    pub version: u32,
    #[serde(deserialize_with = "b64_hash")]
    pub agent_key: AgentPubKeyB64,
}

impl BackupManifest {
    pub fn new(agent_key: AgentPubKey) -> Self {
        Self {
            format: FORMAT.to_string(),
            version: VERSION,
            agent_key: agent_key.into(),
        }
    }
}

/// A hash from its `uhC...` string. serde_json hands `HoloHashB64` the string's bytes
/// instead, which never decode.
pub fn b64_hash<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: std::str::FromStr,
    T::Err: std::fmt::Debug,
{
    let text = String::deserialize(deserializer)?;
    text.parse()
        .map_err(|e| serde::de::Error::custom(format!("{e:?}")))
}
