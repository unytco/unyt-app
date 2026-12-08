use hdi::prelude::*;

lazy_static::lazy_static! {
    pub static ref INIT_AGENT_PATH: Path = Path::from("init_agent");
    pub static ref CODE_TEMPLATE_LIB_PATH: Path = Path::from("code_templates_lib");
}

/// Upper bound on the number of stateful agreements carried across a single
/// migration. An agent with more than this cannot close-to-migrate (generation
/// errors; the close validator rejects a hand-crafted oversized section). Not a
/// DNA property: a fixed code-level limit, kept here with the other consts.
pub const MAX_CARRY_FORWARD_AGREEMENTS: usize = 256;

/// The last chain sequence `init`'s own writes may sit at. An `InitAgent` link
/// can be written once per agent and never deleted, so its chain position is
/// the only bound validation can put on it: an honest one is at sequence 4,
/// behind genesis and the init capability grant. An opening summary follows it
/// in the same `init`. The limit leaves room for `init` to gain writes without
/// breaking every install.
pub const INIT_AGENT_MAX_ACTION_SEQ: u32 = 10;

/// Set both keys on any production network. Leaving them unset makes an open
/// network, meant for testing only.
#[derive(Debug, Default, Serialize, Deserialize, SerializedBytes, Clone)]
pub struct AllianceDnaProps {
    /// The key that signs the membrane proofs agents join with.
    pub joining_server_signer: Option<AgentPubKey>,
    /// The progenitor's key, the one author of the network's rules.
    pub progenitor_pubkey: Option<AgentPubKey>,
}

impl AllianceDnaProps {
    /// Properties that were never set (no bytes, the nil a DNA packed with
    /// `properties: ~` carries, or the empty map the create dialog sends) read as
    /// unset. Properties that are set but do not decode are refused as a `Guest`
    /// error, never `Host`: the blob is part of the DNA hash, so every node reads
    /// the same bytes and a retry could not read them differently. `dna_info()` is
    /// bound in genesis self-check as well as validation, so its failure is this
    /// node's alone and propagates.
    pub fn new() -> ExternResult<Self> {
        let properties = dna_info()?.modifiers.properties;
        if properties.bytes().is_empty() {
            return Ok(Self::default());
        }
        let decoded: Option<Self> = holochain_serialized_bytes::decode(properties.bytes())
            .map_err(|e| {
                wasm_error!(WasmErrorInner::Guest(format!(
                    "DNA properties do not decode: expected a map whose optional \
                     progenitor_pubkey and joining_server_signer are agent keys: {e:?}"
                )))
            })?;
        Ok(decoded.unwrap_or_default())
    }

    #[cfg(feature = "test-utils")]
    #[doc(hidden)]
    pub fn for_test(progenitor: Option<AgentPubKey>) -> Self {
        Self {
            joining_server_signer: None,
            progenitor_pubkey: progenitor,
        }
    }
}
