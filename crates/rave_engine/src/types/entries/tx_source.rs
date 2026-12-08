use super::{
    Accept, Commitment, CommitmentWrapper, DeclaredEntryType, PaymentSource, Proposal,
    ProposalWrapper, Receipt, Reclaim, Reject, RejectHash, RejectWrapper,
};
use crate::helper_fn::{ChainSource, ChainWalk};
use hdi::prelude::*;

/// The transaction a record answers, named by its hash and by the entry type
/// that hash was committed under. One hash carries one entry type, so a record
/// naming it under a different type answers nothing at all, where matching on
/// the hash alone would have it answer this transaction.
///
/// Every creation callback resolves the source it names through that type's own
/// wrapper, so no valid record names one under the wrong type. Drop that check
/// and a genuine answer reads here as none.
#[derive(Debug, PartialEq, Eq)]
pub enum TxSource {
    Proposal(ActionHash),
    Commitment(ActionHash),
    Accept(ActionHash),
    ExecutionInstance(ActionHash),
    Reject(ActionHash),
}

impl From<&RejectHash> for TxSource {
    fn from(rejected: &RejectHash) -> Self {
        match rejected {
            RejectHash::Proposal(hash) => Self::Proposal(hash.clone()),
            RejectHash::Commitment(hash) => Self::Commitment(hash.clone()),
        }
    }
}

impl From<&PaymentSource> for TxSource {
    fn from(paid: &PaymentSource) -> Self {
        match paid {
            PaymentSource::Accept(hash) => Self::Accept(hash.clone().into()),
            PaymentSource::ExecutionInstance(hash) => Self::ExecutionInstance(hash.clone().into()),
        }
    }
}

impl TxSource {
    pub(crate) fn answerable_by(&self, action: &Action) -> bool {
        match self {
            Self::Proposal(_) => {
                Commitment::is_declared_by(action)
                    || Proposal::is_declared_by(action)
                    || Reject::is_declared_by(action)
            }
            Self::Commitment(_) => Accept::is_declared_by(action) || Reject::is_declared_by(action),
            Self::Accept(_) | Self::ExecutionInstance(_) => Receipt::is_declared_by(action),
            Self::Reject(_) => Reclaim::is_declared_by(action),
        }
    }

    /// The answerer's own earlier item that answering this source gives back: the
    /// proposal a counter, a commitment, an accept or a reject releases, or the
    /// item a reclaim credits back. A receipt gives back nothing.
    pub fn reverted_item(&self) -> ExternResult<Option<ActionHash>> {
        Ok(match self {
            Self::Proposal(proposal) => {
                ProposalWrapper::must_get(proposal)?
                    .data
                    .previous_proposal_hash
            }
            Self::Commitment(commitment) => CommitmentWrapper::must_get(commitment)?.data.proposal,
            Self::Reject(reject) => Some(RejectWrapper::must_get(reject)?.data.hash.hash()),
            Self::Accept(_) | Self::ExecutionInstance(_) => None,
        })
    }
}

/// Sound only when the caller then runs `validate_ledger` on the same walk of the
/// author's own chain.
pub fn answer_on<S: ChainSource>(
    walk: &mut ChainWalk<S>,
    source: &TxSource,
    since: Timestamp,
) -> ExternResult<Option<Record>> {
    let mut at = 0;
    while let Some(action) = walk.action(at)? {
        if action.action().timestamp() < since {
            return Ok(None);
        }
        if source.answerable_by(action.action()) {
            let record = walk.record(at)?;
            if tx_source(&record).as_ref() == Some(source) {
                return Ok(Some(record));
            }
        }
        at += 1;
    }
    Ok(None)
}

/// Why `item`, the walker's own item an answer gives back, cannot be given back
/// on `walk`'s chain: it is not on that chain, or an action since it gave it
/// back already. Each answer that gives an item back credits its amount, so a
/// forked counterparty's two answers to one item would credit it twice. The
/// walk reads down to the item in one read the host bounds by it; an item on
/// another branch of the walker's own forked chain leaves that read
/// unresolved, so the answer is never accepted.
pub fn reverted_before<S: ChainSource>(
    walk: &mut ChainWalk<S>,
    item: &ActionHash,
) -> ExternResult<Option<String>> {
    let not_on_chain =
        || format!("{item:?} is not on the chain this action extends, so it cannot credit it back");
    let reverted_item = must_get_action(item.clone())?;
    if reverted_item.action().author() != walk.author() {
        return Ok(Some(not_on_chain()));
    }
    let item_seq = reverted_item.action().action_seq();
    let commitment = Commitment::is_declared_by(reverted_item.action());
    walk.read_down_to(item, item_seq)?;
    let mut at = 0;
    while let Some(action) = walk.action(at)? {
        let seq = action.action().action_seq();
        if seq <= item_seq {
            return Ok((action.action_address() != item).then(not_on_chain));
        }
        if gives_back(action.action(), commitment) {
            let record = walk.record(at)?;
            if let Some(source) = tx_source(&record) {
                if source.reverted_item()?.as_ref() == Some(item) {
                    return Ok(Some(format!(
                        "{item:?} is already reverted by {:?}, so it cannot be credited back again",
                        record.action_address()
                    )));
                }
            }
        }
        at += 1;
    }
    Ok(Some(not_on_chain()))
}

/// Whether `action` commits a type that can give back its author's own item, a
/// commitment when `commitment`. Only a reject names a commitment to give back,
/// and only a reclaim answers a reject.
fn gives_back(action: &Action, commitment: bool) -> bool {
    Reclaim::is_declared_by(action)
        || !commitment
            && (Proposal::is_declared_by(action)
                || Commitment::is_declared_by(action)
                || Accept::is_declared_by(action)
                || Reject::is_declared_by(action))
}

/// The first record on `agent_activity` that answers `source`, whatever leg
/// answered it. For a reader of another agent's records, which validation is
/// not: it reads its author's chain through [`answer_on`].
pub fn find_interaction<'a>(agent_activity: &'a [Record], source: &TxSource) -> Option<&'a Record> {
    agent_activity
        .iter()
        .find(|record| tx_source(record).as_ref() == Some(source))
}

/// By declared type, since one record's bytes decode as several of these.
pub(crate) fn source_of(record: &Record) -> ExternResult<Option<TxSource>> {
    let action = record.action();
    Ok(if Accept::is_declared_by(action) {
        Some(TxSource::Commitment(Accept::try_from(record)?.commitment))
    } else if Commitment::is_declared_by(action) {
        Commitment::try_from(record)?
            .proposal
            .map(TxSource::Proposal)
    } else if Proposal::is_declared_by(action) {
        Proposal::try_from(record)?
            .previous_proposal_hash
            .map(TxSource::Proposal)
    } else if Reject::is_declared_by(action) {
        Some(TxSource::from(&Reject::try_from(record)?.hash))
    } else if Receipt::is_declared_by(action) {
        Some(TxSource::from(&Receipt::try_from(record)?.source))
    } else if Reclaim::is_declared_by(action) {
        Some(TxSource::Reject(Reclaim::try_from(record)?.rejection))
    } else {
        None
    })
}

/// Nothing for a record that will not decode as its declared type: validation
/// never meets one, and a coordinator caller loses only a displayed status.
fn tx_source(record: &Record) -> Option<TxSource> {
    source_of(record).ok().flatten()
}
