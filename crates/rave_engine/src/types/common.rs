use hdi::prelude::*;

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq, Default)]
pub enum Payload {
    SimpleNote(String),
    JSON(String),
    YAML(String),
    #[default]
    None,
}

/// The one form whose b64 string parses back. Holochain decodes a key without
/// checking its location bytes, so two keys can share one core.
pub(crate) fn canonical_agent(key: &AgentPubKey) -> AgentPubKey {
    AgentPubKey::from_raw_32(key.get_raw_32().to_vec())
}

/// holo_hash slices off the first byte before checking anything, and its panic
/// would trap validation, so text not opening on `u` is refused here.
pub fn parse_hash<P: PrimitiveHashType>(text: &str) -> Result<HoloHash<P>, String> {
    if !text.starts_with('u') {
        return Err("a hash string starts with u".to_string());
    }
    HoloHash::<P>::try_from(text).map_err(|e| e.to_string())
}
