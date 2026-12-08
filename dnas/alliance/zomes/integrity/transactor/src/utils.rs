use crate::properties::AllianceDnaProps;
use hdi::prelude::*;
use rave_engine::helper_fn::AuthorsChain;
use rave_engine::prelude::invalid_or_host_error;
use rave_engine::types::entries::{reverted_before, DeclaredEntryType};

/// A network created without a progenitor lets every author through.
pub fn created_by_progenitor(author: &AgentPubKey) -> ExternResult<bool> {
    Ok(AllianceDnaProps::new()?
        .progenitor_pubkey
        .is_none_or(|progenitor| &progenitor == author))
}

/// The verdict on an entry only the progenitor may write, before anything else
/// about it is checked.
pub fn progenitor_gate(author: &AgentPubKey) -> ExternResult<ValidateCallbackResult> {
    verdict_from(
        created_by_progenitor(author),
        "Only the progenitor may write this entry",
    )
}

/// The verdict a yes-or-no check yields: `Invalid` with `refusal` on a no, and
/// an error the check could not settle passed through the host split.
pub fn verdict_from(
    check: ExternResult<bool>,
    refusal: impl Into<String>,
) -> ExternResult<ValidateCallbackResult> {
    match check {
        Ok(true) => Ok(ValidateCallbackResult::Valid),
        Ok(false) => Ok(ValidateCallbackResult::Invalid(refusal.into())),
        Err(e) => invalid_or_host_error(e),
    }
}

/// Lets `answer_on` and a unit recovery's answer walk stop at the source's time.
pub fn answered_before_its_source(
    answered: Timestamp,
    source: Timestamp,
) -> Option<ValidateCallbackResult> {
    (answered < source).then(|| {
        ValidateCallbackResult::Invalid(format!(
            "An answer at {answered} is older than the source it answers, at {source}"
        ))
    })
}

/// The refusal of an entry whose committed bytes are not the encoding of the
/// value they decode to. A struct also decodes from an array or from a map
/// keyed by field index, so without this a reader decoding part of an entry
/// could read another field than its validation did.
pub fn not_as_encoded<'a, T>(
    entry: &'a T,
    action: &Action,
) -> ExternResult<Option<ValidateCallbackResult>>
where
    Entry: TryFrom<&'a T, Error = WasmError>,
{
    let Some(committed) = action.entry_hash() else {
        return Ok(None);
    };
    Ok((hash_entry(entry)? != *committed).then(|| {
        ValidateCallbackResult::Invalid(
            "The entry is not committed as the encoding of what it decodes to".to_string(),
        )
    }))
}

/// The refusal [`reverted_before`] finds for `item`, if any.
pub fn gives_back_twice(
    chain: &mut AuthorsChain,
    item: Option<ActionHash>,
) -> ExternResult<Option<ValidateCallbackResult>> {
    let Some(item) = item else {
        return Ok(None);
    };
    Ok(reverted_before(chain, &item)?.map(ValidateCallbackResult::Invalid))
}

/// `None` when the hash a link carries cannot name an `R`: not an action hash,
/// an action committed under another entry type, or bytes that will not parse as
/// one. All three are reachable by whoever writes the link, so callers turn them
/// into a verdict; a fetch this node could not complete still propagates as `Err`
/// and retries.
///
/// `R` is a public entry type in every instantiation. A private one would resolve
/// `Present` only for its own author, so the same link would read valid to them
/// and invalid to everyone else.
pub fn get_attached_record<R: TryFrom<Entry> + DeclaredEntryType>(
    address: AnyLinkableHash,
) -> ExternResult<Option<(R, Record)>> {
    let Some(action_hash) = address.into_action_hash() else {
        return Ok(None);
    };
    let record = match R::must_get_record(&action_hash) {
        Ok(record) => record,
        Err(e) if rave_engine::prelude::is_deferrable_host_error(&e) => return Err(e),
        Err(_) => return Ok(None),
    };
    if let RecordEntry::Present(entry) = &record.entry {
        if let Ok(e) = R::try_from(entry.clone()) {
            return Ok(Some((e, record)));
        }
    }
    Ok(None)
}
