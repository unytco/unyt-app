//! Typed migration validation errors.
//!
//! The alliance DNA's migration validators reject with a free-text message that
//! crosses the WASM boundary as a string (`ValidateCallbackResult::Invalid` /
//! `wasm_error!`), wrapped further by the conductor before a downstream consumer
//! ever sees it. To let that consumer classify a failure by a stable code
//! instead of matching English prose, every rejection is tagged with a
//! machine-extractable `[MIGERR:<CODE>]` token at the START of the message,
//! followed by the existing human detail. `from_rendered` recovers the variant
//! from anywhere inside the conductor-wrapped string.

use serde::{Deserialize, Serialize};

/// A migration-validation failure, carrying a stable, language-independent code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MigrationError {
    OpeningSummaryUpdateForbidden,
    KeyDoesNotMatchNotarizedAgent,
    TargetDnaMismatch,
    CarryForwardMalformed,
    SourceNotAcceptedPredecessor,
    MigrationDisabled,
    DuplicateNotarySigner,
    SelfNotarizedClose,
    NotaryNotConfigured,
    SignatureDoesNotVerify,
    NotaryThresholdNotMet,
    NonFreshChain,
    AlreadyMigrated,
    ClosingSummaryUpdateForbidden,
    CloseAuthorMismatch,
    CloseSourceDnaMismatch,
    StaleClose,
    CloseTargetNotUpgradeTarget,
    CloseSummaryMismatch,
    NoClosingSummary,
    NoCloseChainAction,
    /// The referenced GlobalDefinition is outside its validity window (not yet
    /// effective, or expired) for the close/open action. A lapsed window can
    /// never become valid, so this is a terminal `Invalid`, never a retry.
    GlobalDefinitionOutOfWindow,
    SecondClosingSummary,
}

impl MigrationError {
    /// The stable, machine-extractable code for this variant. Never change an
    /// existing code: downstream consumers match on it.
    pub const fn code(&self) -> &'static str {
        match self {
            Self::OpeningSummaryUpdateForbidden => "MIG_OPENING_SUMMARY_UPDATE_FORBIDDEN",
            Self::KeyDoesNotMatchNotarizedAgent => "MIG_KEY_MISMATCH",
            Self::TargetDnaMismatch => "MIG_TARGET_DNA_MISMATCH",
            Self::CarryForwardMalformed => "MIG_CARRY_FORWARD_MALFORMED",
            Self::SourceNotAcceptedPredecessor => "MIG_SOURCE_NOT_PREDECESSOR",
            Self::MigrationDisabled => "MIG_DISABLED_DIRECTION",
            Self::DuplicateNotarySigner => "MIG_DUPLICATE_NOTARY",
            Self::SelfNotarizedClose => "MIG_SELF_NOTARIZED",
            Self::NotaryNotConfigured => "MIG_NOTARY_NOT_CONFIGURED",
            Self::SignatureDoesNotVerify => "MIG_SIGNATURE_INVALID",
            Self::NotaryThresholdNotMet => "MIG_THRESHOLD_NOT_MET",
            Self::NonFreshChain => "MIG_NON_FRESH_CHAIN",
            Self::AlreadyMigrated => "MIG_ALREADY_MIGRATED",
            Self::ClosingSummaryUpdateForbidden => "MIG_CLOSING_SUMMARY_UPDATE_FORBIDDEN",
            Self::CloseAuthorMismatch => "MIG_CLOSE_AUTHOR_MISMATCH",
            Self::CloseSourceDnaMismatch => "MIG_CLOSE_SOURCE_DNA_MISMATCH",
            Self::StaleClose => "MIG_STALE_CLOSE",
            Self::CloseTargetNotUpgradeTarget => "MIG_CLOSE_TARGET_NOT_UPGRADE_TARGET",
            Self::CloseSummaryMismatch => "MIG_CLOSE_SUMMARY_MISMATCH",
            Self::NoClosingSummary => "MIG_NO_CLOSING_SUMMARY",
            Self::NoCloseChainAction => "MIG_NO_CLOSE_CHAIN_ACTION",
            Self::GlobalDefinitionOutOfWindow => "MIG_GD_OUT_OF_WINDOW",
            Self::SecondClosingSummary => "MIG_SECOND_CLOSING_SUMMARY",
        }
    }

    /// The reverse of [`code`](Self::code): map a stable code back to its
    /// variant, or `None` for an unrecognised code.
    pub fn from_code(code: &str) -> Option<Self> {
        let variant = match code {
            "MIG_OPENING_SUMMARY_UPDATE_FORBIDDEN" => Self::OpeningSummaryUpdateForbidden,
            "MIG_KEY_MISMATCH" => Self::KeyDoesNotMatchNotarizedAgent,
            "MIG_TARGET_DNA_MISMATCH" => Self::TargetDnaMismatch,
            "MIG_CARRY_FORWARD_MALFORMED" => Self::CarryForwardMalformed,
            "MIG_SOURCE_NOT_PREDECESSOR" => Self::SourceNotAcceptedPredecessor,
            "MIG_DISABLED_DIRECTION" => Self::MigrationDisabled,
            "MIG_DUPLICATE_NOTARY" => Self::DuplicateNotarySigner,
            "MIG_SELF_NOTARIZED" => Self::SelfNotarizedClose,
            "MIG_NOTARY_NOT_CONFIGURED" => Self::NotaryNotConfigured,
            "MIG_SIGNATURE_INVALID" => Self::SignatureDoesNotVerify,
            "MIG_THRESHOLD_NOT_MET" => Self::NotaryThresholdNotMet,
            "MIG_NON_FRESH_CHAIN" => Self::NonFreshChain,
            "MIG_ALREADY_MIGRATED" => Self::AlreadyMigrated,
            "MIG_CLOSING_SUMMARY_UPDATE_FORBIDDEN" => Self::ClosingSummaryUpdateForbidden,
            "MIG_CLOSE_AUTHOR_MISMATCH" => Self::CloseAuthorMismatch,
            "MIG_CLOSE_SOURCE_DNA_MISMATCH" => Self::CloseSourceDnaMismatch,
            "MIG_STALE_CLOSE" => Self::StaleClose,
            "MIG_CLOSE_TARGET_NOT_UPGRADE_TARGET" => Self::CloseTargetNotUpgradeTarget,
            "MIG_CLOSE_SUMMARY_MISMATCH" => Self::CloseSummaryMismatch,
            "MIG_NO_CLOSING_SUMMARY" => Self::NoClosingSummary,
            "MIG_NO_CLOSE_CHAIN_ACTION" => Self::NoCloseChainAction,
            "MIG_GD_OUT_OF_WINDOW" => Self::GlobalDefinitionOutOfWindow,
            "MIG_SECOND_CLOSING_SUMMARY" => Self::SecondClosingSummary,
            _ => return None,
        };
        Some(variant)
    }

    /// Render a rejection message: the `[MIGERR:<CODE>]` tag at the start,
    /// followed by the human-readable detail. The tag is what
    /// [`from_rendered`](Self::from_rendered) recovers.
    pub fn message(&self, detail: impl core::fmt::Display) -> String {
        format!("[MIGERR:{}] {}", self.code(), detail)
    }

    /// Recover the variant from a rendered (and possibly conductor-wrapped)
    /// string: scan for the first `[MIGERR:` token, take the code up to the next
    /// `]`, and map it via [`from_code`](Self::from_code). Tolerates the tag
    /// appearing anywhere inside a larger string. `None` if there is no tag or
    /// the embedded code is unrecognised.
    pub fn from_rendered(rendered: &str) -> Option<Self> {
        const PREFIX: &str = "[MIGERR:";
        let start = rendered.find(PREFIX)? + PREFIX.len();
        let rest = &rendered[start..];
        let end = rest.find(']')?;
        Self::from_code(&rest[..end])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// Every variant — kept exhaustive so the round-trip and uniqueness tests
    /// cover the whole enum. A new variant that is not added here will not be
    /// exercised, so treat additions as test-required.
    const ALL: &[MigrationError] = &[
        MigrationError::OpeningSummaryUpdateForbidden,
        MigrationError::KeyDoesNotMatchNotarizedAgent,
        MigrationError::TargetDnaMismatch,
        MigrationError::CarryForwardMalformed,
        MigrationError::SourceNotAcceptedPredecessor,
        MigrationError::MigrationDisabled,
        MigrationError::DuplicateNotarySigner,
        MigrationError::SelfNotarizedClose,
        MigrationError::NotaryNotConfigured,
        MigrationError::SignatureDoesNotVerify,
        MigrationError::NotaryThresholdNotMet,
        MigrationError::NonFreshChain,
        MigrationError::AlreadyMigrated,
        MigrationError::ClosingSummaryUpdateForbidden,
        MigrationError::CloseAuthorMismatch,
        MigrationError::CloseSourceDnaMismatch,
        MigrationError::StaleClose,
        MigrationError::CloseTargetNotUpgradeTarget,
        MigrationError::CloseSummaryMismatch,
        MigrationError::NoClosingSummary,
        MigrationError::NoCloseChainAction,
        MigrationError::GlobalDefinitionOutOfWindow,
        MigrationError::SecondClosingSummary,
    ];

    #[test]
    fn code_round_trips_for_every_variant() {
        for variant in ALL {
            assert_eq!(
                MigrationError::from_code(variant.code()),
                Some(*variant),
                "code() / from_code() must round-trip for {variant:?}"
            );
        }
    }

    #[test]
    fn codes_are_unique() {
        let mut seen: HashSet<&'static str> = HashSet::new();
        for variant in ALL {
            assert!(
                seen.insert(variant.code()),
                "duplicate code {:?} for {variant:?}",
                variant.code()
            );
        }
        assert_eq!(
            seen.len(),
            ALL.len(),
            "every variant must have a unique code"
        );
    }

    #[test]
    fn message_tags_at_start_with_detail() {
        let rendered = MigrationError::NonFreshChain.message("balance is non-zero");
        assert_eq!(rendered, "[MIGERR:MIG_NON_FRESH_CHAIN] balance is non-zero");
    }

    #[test]
    fn from_rendered_extracts_from_conductor_wrapped_string() {
        let wrapped =
            "Wasm error while working with Ribosome: Guest(\"[MIGERR:MIG_NON_FRESH_CHAIN] \
             balance is non-zero\")";
        assert_eq!(
            MigrationError::from_rendered(wrapped),
            Some(MigrationError::NonFreshChain)
        );
    }

    #[test]
    fn from_rendered_finds_the_first_tag() {
        let rendered = MigrationError::StaleClose.message("the chain moved");
        assert_eq!(
            MigrationError::from_rendered(&rendered),
            Some(MigrationError::StaleClose)
        );
    }

    #[test]
    fn from_rendered_without_tag_is_none() {
        assert_eq!(
            MigrationError::from_rendered("some unrelated conductor error with no tag"),
            None
        );
    }

    #[test]
    fn from_rendered_with_unknown_code_is_none() {
        assert_eq!(
            MigrationError::from_rendered("prefix [MIGERR:MIG_NOT_A_REAL_CODE] detail"),
            None
        );
    }

    #[test]
    fn from_code_unknown_is_none() {
        assert_eq!(MigrationError::from_code("MIG_NOT_A_REAL_CODE"), None);
    }
}
