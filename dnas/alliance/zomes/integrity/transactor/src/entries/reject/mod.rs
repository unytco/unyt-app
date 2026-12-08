use crate::states::tx_processor::TxProcessor;
use crate::utils::{answered_before_its_source, gives_back_twice};
use hdi::prelude::*;
use rave_engine::helper_fn::{read_source_activity, AuthorsChain};
use rave_engine::trace;
use rave_engine::types::{
    entries::{answer_on, Reject, TxSource},
    CommitmentWrapper, ProposalWrapper, RejectHash,
};

/// Validation for `Reject`
pub fn validate_reject(
    reject: Reject,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    trace!("Validating a Reject created by {:?}", action.author());

    // Rule 1: proposal must reference a valid Proposal entry
    let (source_author, source_hash, source_time, reverted) = match &reject.hash {
        RejectHash::Proposal(ph) => {
            let proposal = ProposalWrapper::must_get(ph)?;
            if &proposal.data.counterparty != action.author() {
                return Ok(ValidateCallbackResult::Invalid(format!(
                    "Reject must be created by the counterparty {:?}, but created by {:?}",
                    proposal.data.counterparty,
                    action.author()
                )));
            }
            (
                proposal.author.into(),
                ph.clone(),
                proposal.timestamp,
                proposal.data.previous_proposal_hash,
            )
        }
        RejectHash::Commitment(commitment) => {
            let commitment = CommitmentWrapper::must_get(commitment)?;
            if let Some(proposal) = &commitment.data.proposal {
                let proposal = ProposalWrapper::must_get(proposal)?;
                if proposal.author != action.author().clone().into() {
                    return Ok(ValidateCallbackResult::Invalid(format!(
                        "Rejecting the Commitment must be created by the proposal author {:?}",
                        proposal.author
                    )));
                }
            }
            if &commitment.data.counterparty != action.author() {
                return Ok(ValidateCallbackResult::Invalid(format!(
                    "Reject must be created by the counterparty {:?}of the commitment",
                    commitment.data.counterparty
                )));
            }
            (
                commitment.author.into(),
                commitment.id.into(),
                commitment.timestamp,
                commitment.data.proposal,
            )
        }
    };

    // Rule 2: timestamp must not be later than action timestamp
    if reject.timestamp > action.timestamp() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Reject created at {}, invalid attached time {}",
            action.timestamp(),
            reject.timestamp
        )));
    }

    if !matches!(action.data, EntryCreationData::Create(_)) {
        return Ok(ValidateCallbackResult::Invalid(
            "Reject update is not allowed".to_string(),
        ));
    }

    if let Some(refusal) = answered_before_its_source(action.timestamp(), source_time) {
        return Ok(refusal);
    }

    read_source_activity(source_author, source_hash.clone())?;

    let action: Action = action.into();
    let mut chain = AuthorsChain::below(&action);

    // Rule 3: the source must not already be spent, by this reject's author, on
    // any leg: an accept of it spends it as finally as a reject of it does.
    if answer_on(&mut chain, &TxSource::from(&reject.hash), source_time)?.is_some() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "The source {source_hash:?} is already used"
        )));
    }

    // Rule 4: it gives back a proposal of the rejecter's own chain, once.
    if let Some(refusal) = gives_back_twice(&mut chain, reverted)? {
        return Ok(refusal);
    }

    // Rule 5: Balance validation.
    if let Err(e) =
        TxProcessor::try_from(reject.clone())?.validate_ledger(&mut chain, action, false)
    {
        return rave_engine::prelude::invalid_or_host_error(e);
    }

    Ok(ValidateCallbackResult::Valid)
}
