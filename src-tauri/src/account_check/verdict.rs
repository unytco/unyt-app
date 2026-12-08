use holochain::prelude::{ActionHash, AgentPubKey, ChainStatus, Details};

/// What one network says about the copy of the account on this device, from best to worst.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Verdict {
    InStep,
    NotSettled,
    Unreachable,
    Behind,
    Conflict,
}

/// The read of the network head that rows 5 to 8 of the verdict table need.
#[derive(Debug, PartialEq)]
pub enum HeadRead<'a> {
    FromNetwork {
        head: &'a ActionHash,
        first_seq: u32,
    },
    HeldHere(&'a ActionHash),
}

/// Rows 3 and 4, or the read of the network head that the later rows need.
pub fn verdict(first_seq: Option<u32>, network: &ChainStatus) -> Result<Verdict, HeadRead<'_>> {
    let head = match network {
        ChainStatus::Empty => return Ok(Verdict::Unreachable),
        ChainStatus::Forked(_) | ChainStatus::Invalid(_) => return Ok(Verdict::Conflict),
        ChainStatus::Valid(head) | ChainStatus::Closed(head) => head,
    };
    match first_seq {
        Some(first_seq) if head.action_seq > first_seq => Err(HeadRead::FromNetwork {
            head: &head.hash,
            first_seq,
        }),
        _ => Err(HeadRead::HeldHere(&head.hash)),
    }
}

/// Rows 5 and 6. No signature covers the network status, but Holochain keeps only records
/// whose action signature it checked.
pub fn from_network(details: Option<&Details>, agent: &AgentPubKey, first_seq: u32) -> Verdict {
    match details {
        Some(Details::Record(details))
            if details.record.action().author() == agent
                && details.record.action().action_seq() > first_seq =>
        {
            Verdict::Behind
        }
        _ => Verdict::NotSettled,
    }
}

/// Rows 7 and 8: whether this device holds the network head.
pub fn held_here(held: bool) -> Verdict {
    if held {
        Verdict::InStep
    } else {
        Verdict::NotSettled
    }
}

pub fn worst(verdicts: impl IntoIterator<Item = Verdict>) -> Verdict {
    verdicts.into_iter().max().unwrap_or(Verdict::InStep)
}
