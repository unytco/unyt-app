pub mod close;
pub mod open;

use crate::properties::MAX_CARRY_FORWARD_AGREEMENTS;
use hdi::prelude::*;
use rave_engine::types::migration::{
    v0_2::{AgreementCarryForward, CloseAttestation, NotarySignature},
    MigrationError,
};
use std::collections::HashSet;

/// Structural checks on a committed carry-forward section, shared by the close
/// and open validators: the section is within the size cap and keyed by a
/// unique predecessor agreement hash (the open validator cannot recompute the
/// section from the new chain, so these are its only defenses; the close
/// validator gets them for free ahead of its full recompute).
pub fn validate_carry_forward_structure(section: &[AgreementCarryForward]) -> Result<(), String> {
    if section.len() > MAX_CARRY_FORWARD_AGREEMENTS {
        return Err(format!(
            "Agreement carry-forward section has {} entries; limit is {}",
            section.len(),
            MAX_CARRY_FORWARD_AGREEMENTS
        ));
    }
    let mut seen: HashSet<ActionHash> = HashSet::new();
    for acf in section {
        if !seen.insert(acf.smart_agreement_hash.clone()) {
            return Err(format!(
                "Duplicate agreement in carry-forward section: {:?}",
                acf.smart_agreement_hash
            ));
        }
    }
    Ok(())
}

/// A direction whose notary list is empty or whose threshold is zero is
/// disabled: every close or open in it is refused rather than passing
/// trivially.
pub fn refuse_if_disabled(
    notaries: &[AgentPubKey],
    threshold: u32,
) -> Option<ValidateCallbackResult> {
    (threshold == 0 || notaries.is_empty()).then(|| {
        ValidateCallbackResult::Invalid(MigrationError::MigrationDisabled.message(
            "migration is disabled in this direction: the GlobalDefinition's notary \
             list is empty or its threshold is zero",
        ))
    })
}

/// Verify the notary signatures over `attestation` against the opening pair
/// trusted for its source. Strict: every carried signature must come from a
/// distinct listed notary other than the migrating agent itself and must
/// verify over the attestation bytes, and at least `threshold` of them must be
/// present.
pub fn verify_notary_threshold(
    attestation: &CloseAttestation,
    signatures: &[NotarySignature],
    notaries: &[AgentPubKey],
    threshold: u32,
) -> ExternResult<ValidateCallbackResult> {
    if let Some(disabled) = refuse_if_disabled(notaries, threshold) {
        return Ok(disabled);
    }
    let mut signers: HashSet<AgentPubKey> = HashSet::new();
    for notary_signature in signatures {
        if !signers.insert(notary_signature.notary.clone()) {
            return Ok(ValidateCallbackResult::Invalid(
                MigrationError::DuplicateNotarySigner.message(format!(
                    "Duplicate notary signer: {:?}",
                    notary_signature.notary
                )),
            ));
        }
        if notary_signature.notary == attestation.payload.agent_pubkey {
            return Ok(ValidateCallbackResult::Invalid(
                MigrationError::SelfNotarizedClose
                    .message("A migrating agent cannot notarise its own close"),
            ));
        }
        if !notaries.contains(&notary_signature.notary) {
            return Ok(ValidateCallbackResult::Invalid(
                MigrationError::NotaryNotConfigured.message(format!(
                    "Signer is not a configured notary: {:?}",
                    notary_signature.notary
                )),
            ));
        }
        // `verify_signature` is a host call; propagate its errors so
        // unresolved-dependency-style failures retry instead of being
        // collapsed into `Invalid`.
        if !verify_signature(
            notary_signature.notary.clone(),
            notary_signature.signature.clone(),
            attestation,
        )? {
            return Ok(ValidateCallbackResult::Invalid(
                MigrationError::SignatureDoesNotVerify.message(format!(
                    "Notary signature does not verify over the payload and close action: {:?}",
                    notary_signature.notary
                )),
            ));
        }
    }
    if (signatures.len() as u32) < threshold {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::NotaryThresholdNotMet.message(format!(
                "Open carries {} valid notary signature(s); the threshold is {}",
                signatures.len(),
                threshold
            )),
        ));
    }
    Ok(ValidateCallbackResult::Valid)
}
