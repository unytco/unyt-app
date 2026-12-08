use crate::states::tx_processor::TxProcessor;
use crate::utils::gives_back_twice;
use hdi::prelude::*;
use rave_engine::helper_fn::{read_source_activity, AuthorsChain};
use rave_engine::trace;
use rave_engine::types::{
    entries::{answer_on, Accept, CommitmentWrapper, TxSource, TxTrait},
    GlobalDefinitionExt,
};

/// Validation for `Accept`
pub fn validate_accept(
    accept: Accept,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    trace!("Validating a Accept created by {:?}", action.author());

    // Rule 1: commitment must reference a valid Commitment entry
    let commitment = CommitmentWrapper::must_get(&accept.commitment)?;
    let commitment_author = commitment.author.clone();

    // Rule 2: Author must be the counterparty of the referenced Commitment
    let author = action.author();
    if &commitment.data.counterparty != author {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Accept must be created by the counterparty {:?}, but created by {:?}",
            commitment.data.counterparty, author
        )));
    }
    // the commitment author should be the counterparty of the accept
    if accept.counterparty != commitment_author.clone().into() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "The commitment author {:?} must be the counterparty of the accept {:?}",
            commitment_author, accept.counterparty
        )));
    }
    // check that the amount matches the inverted commitment amount
    let accept_amount = accept.amount()?;
    let inverted_commitment_amount = commitment.amount().invert_signs(
        &GlobalDefinitionExt::must_get(&commitment.data.global_definition)?,
        &commitment.data.lane_definitions,
    )?;
    if accept_amount != inverted_commitment_amount {
        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
            "The amount must match the inverted commitment amount: {accept_amount:?} against {inverted_commitment_amount:?}"
        )));
    }
    // check timestamp of the commitment
    if action.timestamp() < commitment.timestamp {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Accept created at {}, while timestamp of the commitment is {}",
            action.timestamp(),
            commitment.timestamp
        )));
    }

    // Rule 3: timestamp must not be later than action timestamp
    if accept.timestamp >= action.timestamp() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Accept created at {}, invalid attached time {}",
            action.timestamp(),
            accept.timestamp
        )));
    }

    if !matches!(action.data, EntryCreationData::Create(_)) {
        return Ok(ValidateCallbackResult::Invalid(
            "Accept update is not allowed".to_string(),
        ));
    }

    read_source_activity(commitment_author.into(), commitment.id.clone().into())?;

    let action: Action = action.into();
    let mut chain = AuthorsChain::below(&action);

    // Rule 4: Commitment must not already be rejected or accepted
    let source = TxSource::Commitment(commitment.id.clone().into());
    if answer_on(&mut chain, &source, commitment.timestamp)?.is_some() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "The commitment {:?} is already used",
            commitment.id
        )));
    }

    // Rule 5: it gives back a proposal of the accepter's own chain, once.
    if let Some(refusal) = gives_back_twice(&mut chain, commitment.data.proposal)? {
        return Ok(refusal);
    }

    // Rule 6: Balance validation.
    if let Err(e) =
        TxProcessor::try_from(accept.clone())?.validate_ledger(&mut chain, action, false)
    {
        return rave_engine::prelude::invalid_or_host_error(e);
    }

    // Validate ledger calculations
    Ok(ValidateCallbackResult::Valid)
}
