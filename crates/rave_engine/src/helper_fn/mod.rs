use hdi::prelude::*;
mod chain_walk;
pub use chain_walk::*;
mod hdk_utils;
pub use hdk_utils::*;

/// Refused when the walk holds a `CloseChain`, which Holochain refuses only where
/// agent activity is held. Neither this nor [`read_chain`] checks sequence or
/// time order, so a stop at a time can miss a newer action.
#[allow(clippy::disallowed_methods, reason = "the walk that judges")]
pub fn walk_authors_chain(
    author: &AgentPubKey,
    filter: ChainFilter,
) -> ExternResult<Vec<AgentActivity>> {
    let chain = must_get_agent_activity(author.clone(), filter)?;
    refuse_after_close(&chain)?;
    Ok(chain)
}

fn refuse_after_close(chain: &[AgentActivity]) -> ExternResult<()> {
    if chain
        .iter()
        .any(|activity| matches!(activity.action.action().data, ActionData::CloseChain(_)))
    {
        return Err(closed_chain());
    }
    Ok(())
}

fn closed_chain() -> WasmError {
    crate::utils::deterministic_error!(
        "The author's chain is closed: nothing may follow its CloseChain"
    )
}

/// [`walk_authors_chain`] without the `CloseChain` refusal, for code that only
/// reads.
#[allow(clippy::disallowed_methods, reason = "the walk that only reads")]
pub fn read_chain(author: AgentPubKey, filter: ChainFilter) -> ExternResult<Vec<AgentActivity>> {
    must_get_agent_activity(author, filter)
}

/// Defers a validation consuming `source`, by `author`, until `source`'s
/// activity op is in the validator's store. An activity authority waits for
/// that op rather than fetching it, so a branch withheld from authorities
/// cannot be consumed there.
pub fn read_source_activity(author: AgentPubKey, source: ActionHash) -> ExternResult<()> {
    read_chain(author, ChainFilter::until_hash(source.clone(), source)).map(drop)
}

pub fn is_app_entry_or_link(action: &Action) -> bool {
    match action.data {
        ActionData::CreateLink(_) => true,
        ActionData::Create(_) | ActionData::Update(_) => {
            matches!(action.entry_type(), Some(EntryType::App(_)))
        }
        _ => false,
    }
}

/// The record of each action among `agent_activity` that `wanted` accepts,
/// fetched lazily in the activity's order, so a reader that stops at an error
/// fetches nothing after it.
pub(crate) fn records_where<'a>(
    agent_activity: &'a [AgentActivity],
    wanted: impl Fn(&Action) -> bool + 'a,
) -> impl Iterator<Item = ExternResult<Record>> + 'a {
    agent_activity
        .iter()
        .filter(move |activity| wanted(activity.action.action()))
        .map(|activity| must_get_valid_record(activity.action.action_address().clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;

    /// Every chain walk answers with `author`'s `CloseChain`.
    fn every_walk_holds_a_close(author: &AgentPubKey) -> Vec<AgentActivity> {
        let walk = vec![AgentActivity {
            action: SignedActionHashed::new_unchecked(
                Action {
                    header: ActionHeader {
                        author: author.clone(),
                        timestamp: Timestamp::from_micros(1),
                        action_seq: 1,
                        prev_action: Some(ActionHash::from_raw_36(vec![0; 36])),
                    },
                    data: ActionData::CloseChain(CloseChainData { new_target: None }),
                },
                Signature([0u8; 64]),
            ),
            cached_entry: None,
        }];
        let answer = walk.clone();
        let mut mock = MockHdkT::new();
        mock.expect_must_get_agent_activity()
            .returning(move |_| Ok(answer.clone()));
        set_hdk(mock);
        walk
    }

    #[test]
    fn the_walk_that_judges_refuses_a_close_and_the_reads_return_it() {
        let author = AgentPubKey::from_raw_36(vec![1; 36]);
        let walk = every_walk_holds_a_close(&author);
        let top = ActionHash::from_raw_36(vec![2; 36]);
        let filter = || ChainFilter::new(top.clone());

        let refused = walk_authors_chain(&author, filter()).expect_err("a close is refused");
        let WasmErrorInner::Guest(reason) = &refused.error else {
            panic!("{refused:?}")
        };
        assert!(
            reason.contains("nothing may follow its CloseChain"),
            "{reason}"
        );
        assert_eq!(read_chain(author, filter()).expect("a close is read"), walk);
    }
}
