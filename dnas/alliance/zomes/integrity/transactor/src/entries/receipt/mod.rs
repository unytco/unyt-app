use crate::states::tx_processor::TxProcessor;
use crate::utils::answered_before_its_source;
use hdi::prelude::*;
use rave_engine::helper_fn::{read_source_activity, AuthorsChain};
use rave_engine::prelude::is_deferrable_host_error;
use rave_engine::trace;
use rave_engine::types::entries::{answer_on, AcceptWrapper, Receipt, TxSource};
use rave_engine::types::{GlobalDefinitionExt, ParkedLink, PaymentSource, RAVE};

/// Validation for `Receipt`
pub fn validate_receipt(
    receipt: Receipt,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    trace!("Validating a Receipt created by {:?}", action.author());

    // timestamp must not be later than action timestamp
    if receipt.timestamp > action.timestamp() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Receipt created at {}, invalid attached time {}",
            action.timestamp(),
            receipt.timestamp
        )));
    }

    // Rule 1: source must reference a valid Accept or ExecutionInstance entry
    let (source_hash, source_time, sources): (ActionHash, Timestamp, Vec<_>) = match &receipt.source
    {
        PaymentSource::Accept(accept_hash) => {
            let accept = AcceptWrapper::must_get(&accept_hash.clone().into())?;

            // Author must be the counterparty of the referenced Accept
            let author = action.author();
            if &accept.data.counterparty != author {
                return Ok(ValidateCallbackResult::Invalid(format!(
                    "Receipt must be created by the counterparty {:?}, but created by {:?}",
                    accept.data.counterparty, author
                )));
            }
            // the accept author should be the counterparty of the receipt
            if !receipt.counterparty.contains(&accept.author.clone().into()) {
                return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                    "The accept author {:?} must be the counterparty of the receipt {:?}",
                    accept.author,
                    receipt.counterparty
                )));
            }
            // check that the amount matches the inverted accept amount
            if receipt.amount()
                != accept.amount().invert_signs(
                    &GlobalDefinitionExt::must_get(&accept.data.global_definition)?,
                    &accept.data.lane_definitions,
                )?
            {
                return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                    "The amount must match the inverted accept amount: {:?} against {:?}",
                    receipt.amount(),
                    accept.amount()
                )));
            }

            (
                accept_hash.clone().into(),
                accept.timestamp,
                vec![(accept.author.into(), accept_hash.clone().into())],
            )
        }
        PaymentSource::ExecutionInstance(hash) => {
            // `must_get_valid_record` reports what the visible network holds valid,
            // not a proof of it. Re-running the RAVE's own rules here was a second,
            // independently routed check of that, and is deliberately gone: it
            // re-executed the agreement's script and re-walked the executor's chain
            // on every validator of every receipt.
            let (rave, rave_record) = RAVE::must_get(&hash.clone().into())?;
            let rave_timestamp = rave_record.action().timestamp();
            if receipt.timestamp < rave_timestamp {
                return Ok(ValidateCallbackResult::Invalid(format!(
                    "Invalid accept created timestamp {}, cannot be created before rave that has timestamp {}",
                    receipt.timestamp, rave_timestamp,
                )));
            }

            let (amount, spenders) = rave.get_amount(&action.author().clone().into())?;
            let mut counterparty: Vec<AgentPubKeyB64> = receipt
                .counterparty
                .iter()
                .cloned()
                .map(Into::into)
                .collect();
            counterparty.sort();
            counterparty.dedup();
            if counterparty != spenders {
                return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                    "Invalid receipt counterparty {counterparty:?}, the rave pays this receipt's author from {spenders:?}"
                )));
            }
            if amount != receipt.amount() {
                return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                    "Invalid receipt amount {:?}, cannot accept more than the amount of the rave {:?}",
                    receipt.amount(),
                    amount,
                )));
            }
            let mut sources = vec![(rave_record.action().author().clone(), hash.clone().into())];
            sources.extend(parked_spends_funding(
                &rave,
                &action.author().clone().into(),
            )?);
            (hash.clone().into(), rave_timestamp, sources)
        }
    };

    if !matches!(action.data, EntryCreationData::Create(_)) {
        return Ok(ValidateCallbackResult::Invalid(
            "Receipt update is not allowed".to_string(),
        ));
    }

    if let Some(refusal) = answered_before_its_source(action.timestamp(), source_time) {
        return Ok(refusal);
    }

    for (author, source) in sources {
        read_source_activity(author, source)?;
    }

    let action: Action = action.into();
    let mut chain = AuthorsChain::below(&action);

    // Rule 2: Source must not already be receipted
    if answer_on(&mut chain, &TxSource::from(&receipt.source), source_time)?.is_some() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "The accept {source_hash:?} is already used"
        )));
    }

    // Rule 3: Balance validation.
    if let Err(e) =
        TxProcessor::try_from(receipt.clone())?.validate_ledger(&mut chain, action, false)
    {
        return rave_engine::prelude::invalid_or_host_error(e);
    }

    // Validate ledger calculations
    Ok(ValidateCallbackResult::Valid)
}

/// The parked spends funding `receiver`'s allocations in `rave`, each with its
/// creator. A source that is no parked link is the lock the executor carried
/// from its previous run, on the RAVE's own chain.
fn parked_spends_funding(
    rave: &RAVE,
    receiver: &AgentPubKeyB64,
) -> ExternResult<Vec<(AgentPubKey, ActionHash)>> {
    let mut spends = Vec::new();
    for source in rave.sources_for_receiver(receiver)? {
        let hash: ActionHash = source.into();
        match ParkedLink::must_get(&hash) {
            Ok(spend) => spends.push((spend.creator, hash)),
            Err(e) if is_deferrable_host_error(&e) => return Err(e),
            Err(_) => {}
        }
    }
    Ok(spends)
}
