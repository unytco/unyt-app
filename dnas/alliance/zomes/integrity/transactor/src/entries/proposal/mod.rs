use crate::states::tx_processor::TxProcessor;
use crate::utils::{answered_before_its_source, gives_back_twice};
use hdi::prelude::*;
use rave_engine::helper_fn::{read_source_activity, AuthorsChain};
use rave_engine::trace;
use rave_engine::types::entries::{answer_on, Proposal, TxSource};
use rave_engine::types::ProposalWrapper;

/// Validation for `Proposal`
pub fn validate_proposal(
    proposal: Proposal,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    trace!("Validating a Proposal created by {:?}", action.author());

    // Rule 2 & 3: Author must be one of the two agents, and counterparty must not equal author
    let author = action.author().clone();
    if &proposal.counterparty == action.author() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Proposal counterparty {:?} must not equal author {:?}",
            proposal.counterparty,
            action.author()
        )));
    }

    // Rule 4: timestamp must not be later than action timestamp
    if proposal.timestamp > action.timestamp() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Proposal created at {}, invalid attached time {}",
            action.timestamp(),
            proposal.timestamp
        )));
    }

    if !matches!(action.data, EntryCreationData::Create(_)) {
        return Ok(ValidateCallbackResult::Invalid(
            "Proposal update is not allowed".to_string(),
        ));
    }

    // Rule 5: If previous_proposal exists, validate chain
    let prev_proposal = if let Some(prev_proposal_hash) = &proposal.previous_proposal_hash {
        let prev_proposal = ProposalWrapper::must_get(prev_proposal_hash)?;
        if prev_proposal.data.counterparty != author {
            return Ok(ValidateCallbackResult::Invalid(
                "The Counterparty of the previous proposal can only author a counter-proposal"
                    .to_string(),
            ));
        }
        if proposal.counterparty != prev_proposal.author.clone().into() {
            return Ok(ValidateCallbackResult::Invalid(
                "The Counterparty can only be the author of the previous proposal".to_string(),
            ));
        }
        if let Some(refusal) =
            answered_before_its_source(action.timestamp(), prev_proposal.timestamp)
        {
            return Ok(refusal);
        }
        read_source_activity(
            prev_proposal.author.clone().into(),
            prev_proposal.id.clone().into(),
        )?;
        Some(prev_proposal)
    } else {
        None
    };

    let action: Action = action.into();
    let mut chain = AuthorsChain::below(&action);

    if let Some(prev_proposal) = prev_proposal {
        // Previous proposal must not be rejected, countered or committed to
        let source = TxSource::Proposal(prev_proposal.id.clone().into());
        if answer_on(&mut chain, &source, prev_proposal.timestamp)?.is_some() {
            return Ok(ValidateCallbackResult::Invalid(format!(
                "The previous proposal {:?} is already used elsewhere",
                prev_proposal.id
            )));
        }
        // A counter gives back a proposal of its author's own chain, once.
        if let Some(refusal) =
            gives_back_twice(&mut chain, prev_proposal.data.previous_proposal_hash)?
        {
            return Ok(refusal);
        }
    }

    // Rule 6: Validate ledger.
    if let Err(e) =
        TxProcessor::try_from(proposal.clone())?.validate_ledger(&mut chain, action, false)
    {
        return rave_engine::prelude::invalid_or_host_error(e);
    }

    Ok(ValidateCallbackResult::Valid)
}
