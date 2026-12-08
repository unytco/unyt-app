use crate::prelude::{invalid_or_host_error, AllianceDnaProps, MembraneProofEnvelope};
use hdi::prelude::*;

/// Peer validation's freshness window, symmetric around `action.timestamp()`.
const FRESHNESS_WINDOW_MICROS: i64 = 72 * 60 * 60 * 1_000_000;

#[hdk_extern]
pub fn genesis_self_check(data: GenesisSelfCheckData) -> ExternResult<ValidateCallbackResult> {
    check_membrane_proof(data.agent_key, data.membrane_proof, None)
}

/// `freshness_reference` is the `AgentValidationPkg` action's own `action.timestamp()`,
/// supplied by `validate()`'s two peer-validation arms; `genesis_self_check` has no such
/// action yet and passes `None`, which skips the freshness check entirely.
pub fn check_membrane_proof(
    agent_pub_key: AgentPubKey,
    membrane_proof: Option<MembraneProof>,
    freshness_reference: Option<Timestamp>,
) -> ExternResult<ValidateCallbackResult> {
    let props = match AllianceDnaProps::new() {
        Ok(props) => props,
        Err(e) => return invalid_or_host_error(e),
    };
    let Some(joining_server_signer) = props.joining_server_signer else {
        return Ok(ValidateCallbackResult::Valid);
    };

    let Some(serialized_proof) = membrane_proof else {
        return Ok(ValidateCallbackResult::Invalid(
            "Membrane proof required".to_string(),
        ));
    };

    let envelope =
        MembraneProofEnvelope::try_from((*serialized_proof).clone()).map_err(|e| wasm_error!(e))?;

    if envelope.signer != joining_server_signer {
        return Ok(ValidateCallbackResult::Invalid(
            "Signer is not the authorized progenitor".to_string(),
        ));
    }

    if envelope.data.for_agent != agent_pub_key {
        return Ok(ValidateCallbackResult::Invalid(
            "Membrane proof is not for this agent".to_string(),
        ));
    }

    if envelope.data.dna_hash != dna_info()?.hash {
        return Ok(ValidateCallbackResult::Invalid(
            "Membrane proof is not for this DNA".to_string(),
        ));
    }

    if let Some(action_timestamp) = freshness_reference {
        if !is_fresh(&envelope.data.timestamp, action_timestamp) {
            return Ok(ValidateCallbackResult::Invalid(
                "Membrane proof timestamp is outside the freshness window".to_string(),
            ));
        }
    }

    // verify_signature re-serializes envelope.data with rmp_serde::to_vec_named and
    // verifies the ed25519 signature.
    if verify_signature(joining_server_signer, envelope.signature, envelope.data)? {
        Ok(ValidateCallbackResult::Valid)
    } else {
        Ok(ValidateCallbackResult::Invalid(
            "Membrane proof signature is invalid".to_string(),
        ))
    }
}

// Neither genesis_self_check nor validate() may read the system clock (both deny the
// non_determinism permission, and hdi binds no sys_time extern), so freshness compares two
// values already fixed inside the op instead: the joining-service's signed timestamp against
// the record's own action header timestamp. A proof timestamp that fails to parse is treated
// as outside the window, the same as any other malformed signer-controlled field.
fn is_fresh(proof_timestamp: &str, action_timestamp: Timestamp) -> bool {
    let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(proof_timestamp) else {
        return false;
    };
    let diff = action_timestamp.as_micros() as i128 - parsed.timestamp_micros() as i128;
    diff.abs() <= FRESHNESS_WINDOW_MICROS as i128
}
