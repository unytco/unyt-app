use std::str::FromStr;

use crate::rhai_engine::RhaiEngine;
use crate::utils::deterministic_error;
use hdi::prelude::AgentPubKeyB64;
use hdi::prelude::{AgentPubKey, ExternResult, Record, Signature};
use hdk::prelude::SerializedBytes;
use hdk::prelude::UnsafeBytes;
use rhai::Array;
use rhai::Map;
use rmp_serde;

/// Utility functions for type conversion and data handling in the RAVE engine.
/// This module provides functions for converting between Rhai and Holochain data types.
///
/// Attempts to convert a Rhai Map into a Holochain Record.
///
/// # Arguments
///
/// * `record` - A Rhai Map containing the record data
///
/// # Returns
///
/// * `ExternResult<Record>` - The converted Record on success,
///   or an error if conversion fails
///
/// # Details
///
/// This function performs the following steps:
/// 1. Converts the Rhai Map to JSON
/// 2. Serializes the JSON to MessagePack format
/// 3. Converts the bytes to a Holochain Record
///
/// # Errors
///
/// Returns an error if:
/// * JSON serialization fails
/// * Record conversion fails
pub fn try_into_record(record: Map) -> ExternResult<Record> {
    let json = RhaiEngine::rhai_map_to_json(record)?;

    let bytes = rmp_serde::to_vec(&json)
        .map_err(|e| deterministic_error!("Failed to serialize record: {}", e))?;

    let bytes = SerializedBytes::from(UnsafeBytes::from(bytes));
    Record::try_from(bytes).map_err(|e| deterministic_error!("Failed to convert to Record: {}", e))
}

/// Attempts to convert a byte array into an AgentPubKey.
///
/// # Arguments
///
/// * `bytes` - A Rhai Array containing the raw bytes of the public key
///
/// # Returns
///
/// * `ExternResult<AgentPubKey>` - The converted AgentPubKey on success,
///   or an error if conversion fails
///
/// # Errors
///
/// Returns an error if:
/// * The byte array cannot be converted to a valid AgentPubKey
pub fn _try_into_agent_pubkey(bytes: Array) -> ExternResult<AgentPubKey> {
    // Convert Rhai Array to bytes and create AgentPubKey
    AgentPubKey::try_from_raw_39(
        bytes
            .iter()
            // An element that is not an integer becomes a zero byte, which
            // yields a key no signature verifies against: the script's mistake
            // reads as a failed verification on every node alike.
            .map(|b| b.as_int().unwrap_or(0) as u8)
            .collect::<Vec<u8>>(),
    )
    .map_err(|e| deterministic_error!("Invalid agent key: {e}"))
}

pub fn try_from_string_to_agent_pubkey(string: String) -> ExternResult<AgentPubKey> {
    AgentPubKeyB64::from_str(&string)
        .map_err(|e| deterministic_error!("Invalid agent key: {e}"))
        .map(|hash| hash.into())
}

/// Attempts to convert a byte array into a Signature.
///
/// # Arguments
///
/// * `bytes` - A Rhai Array containing the raw bytes of the signature
///
/// # Returns
///
/// * `ExternResult<Signature>` - The converted Signature on success,
///   or an error if conversion fails
///
/// # Details
///
/// This function expects exactly 64 bytes for the signature.
///
/// # Errors
///
/// Returns an error if:
/// * The input array does not contain exactly 64 bytes
pub fn try_into_signature(bytes: Array) -> ExternResult<Signature> {
    // Convert Rhai Array to fixed-size signature array
    let signature_bytes: [u8; 64] = bytes
        .iter()
        // Same as `_try_into_agent_pubkey`: a non-integer element becomes a
        // zero byte, and the signature then fails to verify everywhere.
        .map(|b| b.as_int().unwrap_or(0) as u8)
        .collect::<Vec<u8>>()
        .try_into()
        .map_err(|_| deterministic_error!("Invalid signature length"))?;

    Ok(Signature::from(signature_bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bounded::MAX_DETAIL_BYTES;
    use rhai::Dynamic;

    #[test]
    fn a_map_that_is_not_a_record_is_refused_bounded() {
        let mut record = Map::new();
        record.insert(
            "signed_action".into(),
            Dynamic::from("x".repeat(10 * MAX_DETAIL_BYTES)),
        );
        let refusal = try_into_record(record)
            .expect_err("a string is not a signed action")
            .to_string();
        assert!(refusal.contains("Failed to convert to Record"), "{refusal}");
        assert!(
            refusal.len() < 2 * MAX_DETAIL_BYTES,
            "the refusal quoted the value whole: {} bytes",
            refusal.len()
        );
    }
}
