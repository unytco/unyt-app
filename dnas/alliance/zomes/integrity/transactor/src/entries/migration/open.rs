use crate::properties::INIT_AGENT_MAX_ACTION_SEQ;
use hdi::prelude::*;
use rave_engine::helper_fn::walk_authors_chain;
use rave_engine::types::{
    entries::migration::open::OpeningStateSummary,
    migration::{v0_2::CloseAttestation, MigrationError},
    GlobalDefinition, LinkTypes,
};

pub fn validate_opening_state_summary(
    state: OpeningStateSummary,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    if !matches!(action.data, EntryCreationData::Create(_)) {
        return Err(wasm_error!(MigrationError::OpeningSummaryUpdateForbidden
            .message("Opening state summary update is not allowed")));
    }
    let action: Action = action.into();
    let author = action.author().clone();

    let Some(prev_action) = action.prev_action() else {
        return Ok(not_first());
    };
    // Only `init`'s writes may come before an opening, so one past them is
    // refused before the walk.
    if action.action_seq() > INIT_AGENT_MAX_ACTION_SEQ {
        return Ok(not_first());
    }
    // A `CloseChain` is a system action, so `only_init_precedes` below does not
    // refuse it: the walk's own refusal is what keeps an opening summary off a
    // closed chain.
    let before = walk_authors_chain(&author, ChainFilter::new(prev_action.clone()))?;
    if !only_init_precedes(&before)? {
        return Ok(not_first());
    }

    // Bind the attested close to the agent opening the chain. The payload names
    // the agent whose chain closed; that agent MUST be this author. Without
    // this, an attested close would be bearer-redeemable: any agent could
    // replay another agent's close onto a fresh chain and inherit its balance.
    if state.payload.agent_pubkey != author {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::KeyDoesNotMatchNotarizedAgent
                .message("Opening state summary author does not match the notarized agent"),
        ));
    }

    // Single-landing: a close binds to exactly one successor. The attested
    // payload names `target_dna_hash`; it must equal the DNA being opened, so the
    // same close cannot be replayed onto any other version.
    if state.payload.target_dna_hash != dna_info()?.hash {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::TargetDnaMismatch
                .message("Opening state summary names a different target DNA"),
        ));
    }

    // The opening summary references the *old* chain's RAVEs (absent here), so
    // the carry-forward section cannot be recomputed; it was already fully
    // validated at close and is covered by the notary signatures below. Enforce
    // only its structure (unique keys, within the cap).
    if let Err(e) = super::validate_carry_forward_structure(
        &state.payload.closing_state.agreement_carry_forward,
    ) {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::CarryForwardMalformed.message(e),
        ));
    }

    // The opening trust comes from the new DNA's GlobalDefinition (progenitor-
    // controlled), not from a list embedded in this entry — otherwise an author
    // could embed their own key and self-sign. The GD must also be in effect for
    // this action. The trusted notary set is the one mirrored in for this close's
    // `source_dna_hash`; a source with no `opening_predecessors` entry is
    // rejected (direct skip is still single-source — exactly one predecessor
    // entry authorises any one open).
    let gd = GlobalDefinition::must_get(&state.global_definition)?;
    // Out-of-window is a terminal `Invalid`, not a retryable guest `Err` (see
    // `close.rs`: pure window check, and the `must_get` above owns retry).
    if gd.is_valid_timestamp(&action).is_err() {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::GlobalDefinitionOutOfWindow.message(
                "the referenced GlobalDefinition is outside its validity window \
                 — not yet effective or expired — so the open is refused",
            ),
        ));
    }
    let Some(pred) = gd
        .migration
        .opening_predecessors
        .iter()
        .find(|p| p.dna_hash == state.payload.source_dna_hash)
    else {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::SourceNotAcceptedPredecessor.message(format!(
                "Source DNA {:?} is not an accepted predecessor",
                state.payload.source_dna_hash
            )),
        ));
    };
    // The signatures prove the predecessor chain closed: notaries sign only
    // once its `CloseChain` is at the head, and they sign that action's hash
    // with the payload.
    super::verify_notary_threshold(
        &CloseAttestation {
            payload: state.payload,
            close_action: state.close_action,
        },
        &state.notary_signatures,
        &pred.notaries,
        pred.threshold,
    )
}

fn not_first() -> ValidateCallbackResult {
    ValidateCallbackResult::Invalid(MigrationError::NonFreshChain.message(
        "An opening state summary must be the first entry on its chain, after only \
         the author's InitAgent link",
    ))
}

/// Whether `before` holds nothing the DNA declares but at most one `InitAgent`
/// link, which is all `init` commits ahead of an open.
fn only_init_precedes(before: &[AgentActivity]) -> ExternResult<bool> {
    let mut init_agent_link_seen = false;
    for activity in before {
        match &activity.action.action().data {
            ActionData::Create(CreateData { entry_type, .. })
            | ActionData::Update(UpdateData { entry_type, .. }) => {
                if matches!(entry_type, EntryType::App(_)) {
                    return Ok(false);
                }
            }
            ActionData::CreateLink(link) => {
                if init_agent_link_seen
                    || LinkTypes::from_type(link.zome_index, link.link_type)?
                        != Some(LinkTypes::InitAgent)
                {
                    return Ok(false);
                }
                init_agent_link_seen = true;
            }
            // A delete names what it removes only by hash, so without a fetch it
            // could be of an app entry or link; `init` commits none.
            ActionData::Delete(_) | ActionData::DeleteLink(_) => return Ok(false),
            _ => {}
        }
    }
    Ok(true)
}
