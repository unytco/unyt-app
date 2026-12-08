use crate::entries::proven_forks;
use crate::utils::get_filters_for_history;
use hdk::prelude::*;
use std::cmp::Reverse;
use transactor_integrity::prelude::*;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AgentState {
    pub(crate) ledger: Ledger,
    pub(crate) warrants: Vec<Signed<Warrant>>,
    pub(crate) status: ChainStatus,
    pub(crate) transactions: Vec<Transaction>,
    pub(crate) chain: Vec<Record>,
}

impl AgentState {
    pub fn get(agent_key: AgentPubKey) -> ExternResult<AgentState> {
        let options = chain_read_options(&agent_key)?;

        let (filter_entries, filter_links) = get_filters_for_history(false)?;

        let agent_activity = get_agent_activity(
            agent_key.clone(),
            filter_entries,
            ActivityRequest::Full,
            options.clone(),
        )?;
        let input: Vec<GetInput> = agent_activity
            .valid_activity
            .into_iter()
            .map(|(_, h)| GetInput::new(h.into(), options.clone()))
            .collect();

        // A record the network has not returned yet is left out, of the ledger too.
        let mut record_of_entries: Vec<Record> =
            get_batched(input)?.into_iter().flatten().collect();

        let agent_activity = get_agent_activity(
            agent_key.clone(),
            filter_links,
            ActivityRequest::Full,
            options.clone(),
        )?;

        let input: Vec<GetInput> = agent_activity
            .valid_activity
            .into_iter()
            .map(|(_, h)| GetInput::new(h.into(), options.clone()))
            .collect();
        let warrants = proven_forks(&agent_key, &agent_activity.warrants)
            .cloned()
            .collect();
        let status = agent_activity.status;

        let mut record_of_links: Vec<Record> = get_batched(input)?.into_iter().flatten().collect();
        record_of_entries.append(&mut record_of_links);
        let ledger = Ledger::calculate_from(&record_of_entries)?;

        let transactions = record_of_entries
            .iter()
            .filter_map(|record| Transaction::try_from(record).ok())
            .collect();
        Ok(AgentState {
            ledger,
            transactions,
            warrants,
            status,
            chain: record_of_entries,
        })
    }
}

/// An agent's own chain is on disk whatever its storage arc, so only another
/// agent's is read from the network. A zero-arc node that asks the network for
/// its own records pays a round trip per record.
fn chain_read_options(agent_key: &AgentPubKey) -> ExternResult<GetOptions> {
    Ok(if *agent_key == agent_info()?.agent_initial_pubkey {
        GetOptions::local()
    } else {
        GetOptions::network()
    })
}

/// The balance comes from `agent_key`'s newest record that carries a ledger,
/// and no older record is fetched for it.
pub fn agent_slice(agent_key: AgentPubKey) -> ExternResult<AgentSlice> {
    let options = chain_read_options(&agent_key)?;
    let (filter_entries, filter_links) = get_filters_for_history(true)?;
    let entries = get_agent_activity(
        agent_key.clone(),
        filter_entries,
        ActivityRequest::Full,
        options.clone(),
    )?;
    let is_warranted = proven_forks(&agent_key, &entries.warrants).next().is_some();
    let links = get_agent_activity(
        agent_key,
        filter_links,
        ActivityRequest::Full,
        options.clone(),
    )?;
    let (action_seq, is_chain_closed) = match &entries.status {
        ChainStatus::Valid(head) => (Some(head.action_seq), false),
        ChainStatus::Closed(head) => (Some(head.action_seq), true),
        _ => (None, false),
    };
    let mut newest_first: Vec<(u32, ActionHash)> = entries
        .valid_activity
        .into_iter()
        .chain(links.valid_activity)
        .collect();
    newest_first.sort_by_key(|(seq, _)| Reverse(*seq));
    Ok(AgentSlice {
        action_seq,
        is_warranted,
        is_chain_closed,
        balance: newest_balance(newest_first, options)?,
    })
}

/// Every warrant, not only those [`proven_forks`] keeps.
pub fn chain_standing(agent: AgentPubKey) -> ExternResult<ChainStanding> {
    let activity = get_agent_activity(
        agent,
        ChainQueryFilter::new(),
        ActivityRequest::Full,
        GetOptions::network(),
    )?;
    Ok(ChainStanding {
        status: activity.status,
        warrants: activity.warrants,
        rejected: activity.rejected_activity,
    })
}

fn newest_balance(
    newest_first: Vec<(u32, ActionHash)>,
    options: GetOptions,
) -> ExternResult<UnitMap> {
    for (_, hash) in newest_first {
        let read = GetInput::new(hash.into(), options.clone());
        // A record the network has not returned yet is passed over.
        let Some(Some(record)) = get_batched(vec![read])?.pop() else {
            continue;
        };
        if let Some(ledger) = Ledger::on_record(&record)? {
            return Ok(ledger.balance);
        }
    }
    Ok(UnitMap::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{agent, proven_fork, record_of, transactor_zome_info, warrant};
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[test]
    fn a_record_the_network_has_not_returned_is_left_out_and_the_rest_shown() {
        let agent = AgentPubKey::from_raw_36(vec![7; 36]);
        let returned = record_of(
            &agent,
            ActionData::InitZomesComplete(InitZomesCompleteData {}),
        );
        let activity = vec![
            (2, ActionHash::from_raw_36(vec![8; 36])),
            (3, returned.action_address().clone()),
        ];
        let mut mock = MockHdkT::new();
        mock.expect_agent_info().returning(|_| {
            Ok(AgentInfo::new(
                AgentPubKey::from_raw_36(vec![1; 36]),
                (
                    ActionHash::from_raw_36(vec![9; 36]),
                    3,
                    Timestamp::from_micros(0),
                ),
            ))
        });
        mock.expect_zome_info()
            .returning(|_| Ok(transactor_zome_info()));
        let entries_read = AtomicBool::new(false);
        mock.expect_get_agent_activity().returning(move |_| {
            let reading_links = entries_read.swap(true, Ordering::SeqCst);
            Ok(AgentActivityStatus {
                valid_activity: if reading_links {
                    vec![]
                } else {
                    activity.clone()
                },
                rejected_activity: vec![],
                status: ChainStatus::Empty,
                highest_observed: None,
                warrants: vec![],
            })
        });
        let record = returned.clone();
        mock.expect_get().returning(move |inputs| {
            Ok(inputs
                .iter()
                .map(|input| {
                    (input.any_dht_hash == record.action_address().clone().into())
                        .then(|| record.clone())
                })
                .collect())
        });
        set_hdk(mock);

        let state = AgentState::get(agent).expect("the state shows what the network returned");

        assert_eq!(state.chain, vec![returned]);
    }

    #[test]
    fn a_chain_standing_is_one_network_read_with_every_warrant() {
        let forker = agent(7);
        let (fork, pair) = proven_fork(&forker);
        let invalid_op = warrant(
            &forker,
            ChainIntegrityWarrant::InvalidChainOp {
                action_author: forker.clone(),
                action: (pair[0].as_hash().clone(), pair[0].signature.clone()),
                chain_op_type: ChainOpType::CreateRecord,
                reason: "invalid".into(),
            },
        );
        let served = AgentActivityStatus {
            valid_activity: vec![(2, ActionHash::from_raw_36(vec![2; 36]))],
            rejected_activity: vec![(3, pair[1].as_hash().clone())],
            status: ChainStatus::Forked(ChainFork {
                fork_seq: 3,
                first_action: pair[0].as_hash().clone(),
                second_action: pair[1].as_hash().clone(),
            }),
            highest_observed: None,
            warrants: vec![fork, invalid_op],
        };
        let mut mock = MockHdkT::new();
        let answer = served.clone();
        let asked = forker.clone();
        mock.expect_get_agent_activity()
            .times(1)
            .returning(move |input| {
                assert_eq!(
                    input,
                    GetAgentActivityInput::new(
                        asked.clone(),
                        ChainQueryFilter::new(),
                        ActivityRequest::Full,
                        GetOptions::network(),
                    )
                );
                Ok(answer.clone())
            });
        set_hdk(mock);

        let standing = chain_standing(forker).expect("the network answers");

        assert_eq!(standing.status, served.status);
        assert_eq!(standing.warrants, served.warrants);
        assert_eq!(standing.rejected, served.rejected_activity);
    }
}
