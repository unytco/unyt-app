//! The membrane proof the joining-service signs and a joining agent carries at genesis.
//! Field order and names are the wire format: the signature is checked by re-serializing
//! these structs with `rmp_serde::to_vec_named`, so any change here invalidates every proof
//! already issued.

use hdi::prelude::*;

#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone)]
pub struct MembraneProofData {
    pub for_agent: AgentPubKey,
    pub dna_hash: DnaHash,
    pub timestamp: String,
    pub nonce: String,
    // certificate-redemption: the joining-service does not send this field yet.
    // `skip_serializing_if` omits the key when absent, matching a proof that never carried
    // it. A bare `default` would re-emit `email_hash: null`, a key the signer never signed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email_hash: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct MembraneProofEnvelope {
    pub signature: Signature,
    pub data: MembraneProofData,
    pub signer: AgentPubKey,
}

#[cfg(test)]
mod tests {
    use super::*;

    const TIMESTAMP: &str = "2023-11-14T22:13:20Z";
    const NONCE: &str = "test-nonce";

    fn for_agent() -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![60; 36])
    }

    fn dna_hash() -> DnaHash {
        DnaHash::from_raw_36(vec![0; 36])
    }

    fn proof_data() -> MembraneProofData {
        MembraneProofData {
            for_agent: for_agent(),
            dna_hash: dna_hash(),
            timestamp: TIMESTAMP.to_string(),
            nonce: NONCE.to_string(),
            email_hash: None,
        }
    }

    #[test]
    fn absent_email_hash_round_trips_byte_identically_through_rmp_serde() {
        // The struct's pre-email_hash shape: what a signer that has never heard of the
        // field actually signs.
        #[derive(Serialize)]
        struct LegacyMembraneProofData {
            for_agent: AgentPubKey,
            dna_hash: DnaHash,
            timestamp: String,
            nonce: String,
        }
        let legacy_bytes = rmp_serde::to_vec_named(&LegacyMembraneProofData {
            for_agent: for_agent(),
            dna_hash: dna_hash(),
            timestamp: TIMESTAMP.to_string(),
            nonce: NONCE.to_string(),
        })
        .expect("encode legacy shape");

        let decoded: MembraneProofData =
            rmp_serde::from_slice(&legacy_bytes).expect("a legacy 4-key map deserializes");
        assert_eq!(decoded.email_hash, None);

        // The signature is checked against a fresh re-serialization, not the received bytes,
        // so this must reproduce them exactly. A bare `#[serde(default)]` would emit five
        // keys here, not four, failing every proof a pre-email_hash signer ever signed.
        let re_encoded = rmp_serde::to_vec_named(&decoded).expect("re-encode");
        assert_eq!(re_encoded, legacy_bytes);
    }

    #[test]
    fn present_email_hash_round_trips_byte_identically_through_rmp_serde() {
        let data = MembraneProofData {
            email_hash: Some("deadbeef".to_string()),
            ..proof_data()
        };
        let bytes = rmp_serde::to_vec_named(&data).expect("encode");

        let decoded: MembraneProofData = rmp_serde::from_slice(&bytes).expect("decode");
        assert_eq!(decoded.email_hash, Some("deadbeef".to_string()));

        let re_encoded = rmp_serde::to_vec_named(&decoded).expect("re-encode");
        assert_eq!(re_encoded, bytes);
    }
}
