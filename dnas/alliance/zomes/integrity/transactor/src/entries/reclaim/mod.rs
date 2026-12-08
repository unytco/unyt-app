use crate::states::tx_processor::TxProcessor;
use crate::utils::{answered_before_its_source, gives_back_twice};
use hdi::prelude::*;
use rave_engine::helper_fn::{read_source_activity, AuthorsChain};
use rave_engine::trace;
use rave_engine::types::{
    entries::{answer_on, Reclaim, TxSource},
    RejectWrapper,
};

/// Validation for `Reclaim`
pub fn validate_reclaim(
    reclaim: Reclaim,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    trace!("Validating a Reclaim created by {:?}", action.author());

    // Rule 1: rejection must reference a valid Reject entry
    let reject = RejectWrapper::must_get(&reclaim.rejection)?;

    // Rule 2: Author must be the creator of the original Proposal (not the rejector)
    let author = action.author();
    let proposal_history = reject.data.get_history()?;

    let (_, _, relaim_proposal_author, ..) = proposal_history.possible_reclaim();
    if author != &relaim_proposal_author {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "This rejection can only be reclaimed by the author of the rejected proposal {relaim_proposal_author:?}, but the author is {author:?}"
        )));
    }

    // Rule 3: timestamp must not be later than action timestamp
    if reclaim.timestamp > action.timestamp() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Reclaim created at {}, invalid attached time {}",
            action.timestamp(),
            reclaim.timestamp
        )));
    }

    if !matches!(action.data, EntryCreationData::Create(_)) {
        return Ok(ValidateCallbackResult::Invalid(
            "Reclaim update is not allowed".to_string(),
        ));
    }

    if let Some(refusal) = answered_before_its_source(action.timestamp(), reject.timestamp) {
        return Ok(refusal);
    }

    read_source_activity(reject.author.clone().into(), reject.id.clone().into())?;

    let action: Action = action.into();
    let mut chain = AuthorsChain::below(&action);

    // Rule 4: check that is was not previously reclaimed
    let source = TxSource::Reject(reject.id.clone().into());
    if answer_on(&mut chain, &source, reject.timestamp)?.is_some() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "The rejection {:?} is already reclaimed",
            reject.id
        )));
    }

    // Rule 5: it credits back what the reclaimer's own chain debited, once. A
    // forked counterparty can reject one item on two branches, and each Reject
    // is a source of its own.
    if let Some(refusal) = gives_back_twice(&mut chain, Some(reject.data.hash.hash()))? {
        return Ok(refusal);
    }

    // Rule 6: Balance validation.
    if let Err(e) =
        TxProcessor::try_from(reclaim.clone())?.validate_ledger(&mut chain, action, false)
    {
        return rave_engine::prelude::invalid_or_host_error(e);
    }

    Ok(ValidateCallbackResult::Valid)
}
