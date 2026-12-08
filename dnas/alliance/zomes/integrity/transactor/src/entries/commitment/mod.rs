use hdi::prelude::*;
use rave_engine::helper_fn::{read_source_activity, AuthorsChain};
use rave_engine::trace;
use rave_engine::types::{
    entries::{answer_on, Commitment, TxSource, TxTrait},
    GlobalDefinitionExt, ProposalWrapper,
};

use crate::states::tx_processor::TxProcessor;
use crate::utils::{answered_before_its_source, gives_back_twice};

/// Validation for `Commitment`
pub fn validate_commitment(
    commitment: Commitment,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    trace!("Validating a Commitment created by {:?}", action.author());
    // timestamp must not be later than action timestamp
    if commitment.timestamp > action.timestamp() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Commitment created at {}, invalid attached time {}",
            action.timestamp(),
            commitment.timestamp
        )));
    }
    // check that the commitment author is not the same as the counterparty
    if commitment.counterparty == action.author().clone() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "The commitment author {:?} must not be the same as the counterparty {:?}",
            commitment.counterparty,
            action.author()
        )));
    }

    // Rule 1: proposal must reference a valid Proposal entry
    let proposal = if let Some(proposal) = &commitment.proposal {
        let proposal = ProposalWrapper::must_get(proposal)?;

        // Rule 2: Author must be the counterparty of the referenced Proposal
        let author = action.author();
        if &proposal.data.counterparty != author {
            return Ok(ValidateCallbackResult::Invalid(format!(
                "Commitment must be created by the counterparty {:?}, but created by {:?}",
                proposal.data.counterparty, author
            )));
        }
        // the proposal author should be the counterparty of the commitment
        if commitment.counterparty != proposal.author.clone().into() {
            return Ok(ValidateCallbackResult::Invalid(format!(
                "The proposal author {:?} must be the counterparty of the commitment {:?}",
                proposal.author, commitment.counterparty
            )));
        }
        // check that the amount is the inverse of the proposal amount since the transaction could be bi-directional
        let commitment_amount = commitment.amount()?;
        let inverted_proposal_amount = proposal.amount().invert_signs(
            &GlobalDefinitionExt::must_get(&proposal.data.global_definition)?,
            &proposal.data.lane_definitions,
        )?;
        if commitment_amount != inverted_proposal_amount {
            return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                "The amount must be the inverse of the proposal amount: {commitment_amount:?} against {inverted_proposal_amount:?}"
            )));
        }
        Some(proposal)
    } else {
        None
    };

    if !matches!(action.data, EntryCreationData::Create(_)) {
        return Ok(ValidateCallbackResult::Invalid(
            "Commitment update is not allowed".to_string(),
        ));
    }

    if let Some(proposal) = &proposal {
        if let Some(refusal) = answered_before_its_source(action.timestamp(), proposal.timestamp) {
            return Ok(refusal);
        }
        read_source_activity(proposal.author.clone().into(), proposal.id.clone().into())?;
    }

    let action: Action = action.into();
    let mut chain = AuthorsChain::below(&action);

    // Rule 4: Proposal must not already be rejected or committed to
    if let Some(proposal) = proposal {
        let source = TxSource::Proposal(proposal.id.clone().into());
        if answer_on(&mut chain, &source, proposal.timestamp)?.is_some() {
            return Ok(ValidateCallbackResult::Invalid(format!(
                "The proposal {:?} is already used elsewhere",
                proposal.id
            )));
        }
        // A commitment to a counter gives back a proposal of its author's own
        // chain, once.
        if let Some(refusal) = gives_back_twice(&mut chain, proposal.data.previous_proposal_hash)? {
            return Ok(refusal);
        }
    }

    // Rule 5: Balance validation.
    if let Err(e) =
        TxProcessor::try_from(commitment.clone())?.validate_ledger(&mut chain, action, false)
    {
        return rave_engine::prelude::invalid_or_host_error(e);
    }

    // Validate ledger calculations similar to Spend
    // This is a simplified version - will be enhanced
    Ok(ValidateCallbackResult::Valid)
}
