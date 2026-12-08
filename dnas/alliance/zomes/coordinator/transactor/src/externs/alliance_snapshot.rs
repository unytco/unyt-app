use crate::state::agent_state::agent_slice;
use hdk::prelude::*;
use rave_engine::warn;
use std::collections::BTreeMap;
use transactor_integrity::prelude::*;

/// Walk every agent on the alliance and roll their state into a single `AllianceSnapshot`
/// (per-agent `AgentSlice` plus per-unit total supplies). `get_strategy` applies to reading
/// the agent list.
#[hdk_extern]
pub fn get_alliance_snapshot(get_strategy: Option<GetStrategy>) -> ExternResult<AllianceSnapshot> {
    let strategy = get_strategy.unwrap_or(GetStrategy::Network);

    let slices = crate::init_agent_pubkeys(strategy)?
        .into_iter()
        .map(|agent_pubkey| {
            // An agent this node cannot read shows as not validated, so one chain
            // cannot fail everyone's snapshot.
            let slice = agent_slice(agent_pubkey.clone()).unwrap_or_else(|e| {
                warn!("SNAPSHOT: agent {agent_pubkey} not read: {e:?}");
                AgentSlice {
                    action_seq: None,
                    is_warranted: false,
                    is_chain_closed: false,
                    balance: UnitMap::new(),
                }
            });
            (agent_pubkey.into(), slice)
        });

    snapshot_from_slices(slices)
}

/// Folding the aggregates from the per-agent map rather than from the slices as they
/// arrive is what makes an agent that appears more than once contribute once.
fn snapshot_from_slices(
    slices: impl IntoIterator<Item = (AgentPubKeyB64, AgentSlice)>,
) -> ExternResult<AllianceSnapshot> {
    let agents: BTreeMap<AgentPubKeyB64, AgentSlice> = slices.into_iter().collect();

    let mut unit_totals = UnitMap::new();
    let mut warrants_count: u32 = 0;
    let mut chains_closed_count: u32 = 0;
    let mut validated_agents_count: u32 = 0;

    for slice in agents.values() {
        let mut positive = slice.balance.clone();
        positive.retain_positive_only();
        unit_totals.add(positive)?;

        if slice.action_seq.is_some() {
            validated_agents_count = validated_agents_count.saturating_add(1);
        }
        if slice.is_warranted {
            warrants_count = warrants_count.saturating_add(1);
        }
        if slice.is_chain_closed {
            chains_closed_count = chains_closed_count.saturating_add(1);
        }
    }

    Ok(AllianceSnapshot {
        agents,
        unit_totals,
        warrants_count,
        chains_closed_count,
        validated_agents_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        entry_record, fork_warrant, host_holding_actions, parked_link_record, proven_fork,
        signed_action, transactor_zome_info,
    };
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use serde_json::Value;
    use std::sync::{Arc, Mutex};
    use zfuel::fuel::ZFuel;

    fn agent(seed: u8) -> AgentPubKeyB64 {
        AgentPubKey::from_raw_36(vec![seed; 36]).into()
    }

    /// A valid, unwarranted, still-open chain. Tests override only the field they are about.
    fn slice(balance: Vec<(u32, &str)>) -> AgentSlice {
        AgentSlice {
            action_seq: Some(7),
            is_warranted: false,
            is_chain_closed: false,
            balance: UnitMap::from(balance),
        }
    }

    fn zfuel(amount: &str) -> Option<ZFuel> {
        Some(amount.parse().expect("ZFuel parse"))
    }

    #[test]
    fn an_agent_listed_more_than_once_contributes_once() {
        let spammer = agent(1);
        let warranted = AgentSlice {
            is_warranted: true,
            ..slice(vec![(0, "10")])
        };

        let snapshot = snapshot_from_slices(vec![
            (spammer.clone(), warranted.clone()),
            (
                agent(2),
                AgentSlice {
                    is_chain_closed: true,
                    ..slice(vec![(0, "5")])
                },
            ),
            (spammer.clone(), warranted.clone()),
            (
                agent(3),
                AgentSlice {
                    is_chain_closed: true,
                    ..slice(vec![(0, "3")])
                },
            ),
            (
                agent(4),
                AgentSlice {
                    action_seq: None,
                    ..slice(vec![(0, "2")])
                },
            ),
            (spammer, warranted),
        ])
        .expect("unit totals stay within range");

        assert_eq!(snapshot.agents.len(), 4, "one slice per agent");
        assert_eq!(
            snapshot.unit_totals.get("0"),
            zfuel("20"),
            "the spammer's balance must reach the supply total once",
        );
        // All three differ from each other and from the agent count, so none can pass on the wrong predicate.
        assert_eq!(snapshot.validated_agents_count, 3);
        assert_eq!(snapshot.warrants_count, 1);
        assert_eq!(snapshot.chains_closed_count, 2);
    }

    #[test]
    fn only_positive_balances_reach_the_supply_total() {
        let snapshot = snapshot_from_slices(vec![
            (agent(1), slice(vec![(0, "10"), (1, "-3")])),
            (agent(2), slice(vec![(0, "-4")])),
        ])
        .expect("unit totals stay within range");

        assert_eq!(
            snapshot.unit_totals.get("0"),
            zfuel("10"),
            "debt must not net off the supply total",
        );
        assert_eq!(
            snapshot.unit_totals.get_unit_indexes(),
            vec!["0".to_string()],
            "a unit nobody is in credit on carries no total, and debt on one unit \
             must not drop that agent's credit on another",
        );
    }

    /// One agent's chain as the network serves it: its status, its warrants and
    /// the actions they name, and each record the ledger read can ask for, with
    /// its sequence number, oldest first. The network does not return a record in
    /// `unserved`.
    #[derive(Default)]
    struct Chain {
        status: ChainStatus,
        warrants: Vec<SignedWarrant>,
        actions: Vec<SignedActionHashed>,
        held: Vec<(u32, Record)>,
        unserved: Vec<ActionHash>,
    }

    fn head(action_seq: u32) -> ChainHead {
        ChainHead {
            action_seq,
            hash: ActionHash::from_raw_36(vec![action_seq as u8; 36]),
        }
    }

    fn spend_leaving(author: &AgentPubKey, balance: &str) -> Record {
        parked_link_record(
            author,
            &ParkedLinkType::ParkedSpendBalance(ParkedSpendData {
                ct_role_id: "spender".to_string(),
                amount: UnitMap::from(vec![(0, "-1")]),
                fee: UnitMap::new(),
                payload: Value::Null,
                global_definition: ActionHash::from_raw_36(vec![4; 36]),
                lane_definitions: vec![],
                new_balance: UnitMap::from(vec![(0, balance)]),
                carry_forward_units: CarryForwardUnits::new(),
                fees_owed: UnitMap::new(),
                proposed_balance: UnitMap::new(),
            }),
        )
    }

    fn reclaim_leaving(author: &AgentPubKey, balance: &str) -> Record {
        entry_record(
            author,
            Reclaim {
                rejection: ActionHash::from_raw_36(vec![5; 36]),
                payload: Payload::None,
                timestamp: Timestamp::from_micros(0),
                ledger: Ledger::new(vec![(0, balance)], vec![], vec![], vec![]),
            },
        )
    }

    /// Serves every agent in `chains` to a snapshot, `None` being a chain no
    /// authority answers for, and returns the hash of each record the snapshot reads.
    fn serve(chains: Vec<(AgentPubKey, Option<Chain>)>) -> Arc<Mutex<Vec<AnyDhtHash>>> {
        let mut mock = MockHdkT::new();
        mock.expect_zome_info()
            .returning(|_| Ok(transactor_zome_info()));
        mock.expect_agent_info().returning(|_| {
            Ok(AgentInfo::new(
                AgentPubKey::from_raw_36(vec![99; 36]),
                (head(3).hash, 3, Timestamp::from_micros(0)),
            ))
        });
        let members: Vec<Link> = chains
            .iter()
            .map(|(agent, _)| Link {
                author: agent.clone(),
                base: EntryHash::from_raw_36(vec![0; 36]).into(),
                target: agent.clone().into(),
                timestamp: Timestamp::from_micros(0),
                zome_index: ZomeIndex(0),
                link_type: LinkType(0),
                tag: LinkTag::new([]),
                create_link_hash: ActionHash::from_raw_36(vec![0; 36]),
            })
            .collect();
        mock.expect_get_links()
            .returning(move |queries| Ok(queries.iter().map(|_| members.clone()).collect()));
        let served: Vec<Record> = chains
            .iter()
            .flat_map(|(_, chain)| chain)
            .flat_map(|chain| {
                chain
                    .held
                    .iter()
                    .map(|(_, record)| record)
                    .filter(|record| !chain.unserved.contains(record.action_address()))
            })
            .cloned()
            .collect();
        host_holding_actions(
            &mut mock,
            chains
                .iter()
                .flat_map(|(_, chain)| chain)
                .flat_map(|chain| chain.actions.clone())
                .collect(),
        );
        mock.expect_get_agent_activity().returning(move |input| {
            let Some((_, Some(chain))) = chains
                .iter()
                .find(|(agent, _)| *agent == input.agent_pubkey)
            else {
                return Err(wasm_error!(WasmErrorInner::Host(
                    "no authority answered".to_string()
                )));
            };
            let links = input.chain_query_filter.action_type == Some(vec![ActionType::CreateLink]);
            Ok(AgentActivityStatus {
                valid_activity: chain
                    .held
                    .iter()
                    .filter(|(_, record)| {
                        matches!(record.action().data, ActionData::CreateLink(_)) == links
                    })
                    .map(|(seq, record)| (*seq, record.action_address().clone()))
                    .collect(),
                rejected_activity: vec![],
                status: chain.status.clone(),
                highest_observed: None,
                warrants: chain.warrants.clone(),
            })
        });
        let reads = Arc::new(Mutex::new(Vec::new()));
        let log = reads.clone();
        mock.expect_get().returning(move |inputs| {
            Ok(inputs
                .into_iter()
                .map(|input| {
                    let found = served
                        .iter()
                        .find(|record| {
                            AnyDhtHash::from(record.action_address().clone()) == input.any_dht_hash
                        })
                        .cloned();
                    log.lock().unwrap().push(input.any_dht_hash);
                    found
                })
                .collect())
        });
        set_hdk(mock);
        reads
    }

    #[test]
    fn an_agents_balance_is_its_newest_ledger_and_no_older_record_is_read() {
        let alice = AgentPubKey::from(agent(1));
        let (newest, not_returned) = (reclaim_leaving(&alice, "12"), spend_leaving(&alice, "50"));
        let invoice = parked_link_record(
            &alice,
            &ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: "invoicer".to_string(),
                    amount: None,
                    payload: Value::Null,
                },
                false,
            )),
        );
        let reads = serve(vec![(
            alice.clone(),
            Some(Chain {
                status: ChainStatus::Valid(head(10)),
                held: vec![
                    (3, reclaim_leaving(&alice, "99")),
                    (5, spend_leaving(&alice, "7")),
                    (8, newest.clone()),
                    (9, invoice.clone()),
                    (10, not_returned.clone()),
                ],
                unserved: vec![not_returned.action_address().clone()],
                ..Default::default()
            }),
        )]);

        let snapshot = get_alliance_snapshot(None).expect("the snapshot reads");

        assert_eq!(
            snapshot.agents[&agent(1)].balance,
            UnitMap::from(vec![(0, "12")])
        );
        assert_eq!(
            *reads.lock().unwrap(),
            [not_returned, invoice, newest]
                .iter()
                .map(|record| AnyDhtHash::from(record.action_address().clone()))
                .collect::<Vec<_>>(),
            "records are read newest first, and none past the newest ledger",
        );
    }

    #[test]
    fn a_closed_chain_counts_as_closed() {
        serve(vec![(
            agent(2).into(),
            Some(Chain {
                status: ChainStatus::Closed(head(8)),
                ..Default::default()
            }),
        )]);

        let snapshot = get_alliance_snapshot(None).expect("the snapshot reads");

        let closed = &snapshot.agents[&agent(2)];
        assert!(closed.is_chain_closed);
        assert_eq!(closed.action_seq, Some(8), "a closed chain is still valid");
        assert_eq!(snapshot.chains_closed_count, 1);
    }

    #[test]
    fn an_agent_it_cannot_read_shows_as_not_validated_and_the_rest_still_appear() {
        let alice = AgentPubKey::from(agent(1));
        let (proof, pair) = proven_fork(&alice);
        serve(vec![
            (
                alice.clone(),
                Some(Chain {
                    status: ChainStatus::Valid(head(6)),
                    warrants: vec![proof],
                    actions: pair.to_vec(),
                    held: vec![(5, spend_leaving(&alice, "12"))],
                    ..Default::default()
                }),
            ),
            (agent(3).into(), None),
        ]);

        let snapshot = get_alliance_snapshot(None).expect("one unreadable agent fails nobody");

        let unread = &snapshot.agents[&agent(3)];
        assert_eq!(unread.action_seq, None);
        assert_eq!(unread.balance, UnitMap::new());
        let read = &snapshot.agents[&agent(1)];
        assert_eq!(read.action_seq, Some(6));
        assert!(read.is_warranted && !read.is_chain_closed);
        assert_eq!(snapshot.validated_agents_count, 1);
        assert_eq!(snapshot.warrants_count, 1);
        assert_eq!(snapshot.chains_closed_count, 0);
        assert_eq!(snapshot.unit_totals.get("0"), zfuel("12"));
    }

    #[test]
    fn only_a_warrant_that_proves_a_fork_marks_an_agent_warranted() {
        let (forker, victim) = (AgentPubKey::from(agent(1)), AgentPubKey::from(agent(2)));
        let (proof, pair) = proven_fork(&forker);
        let forged = [
            signed_action(&victim, &forker, Some(3), 1),
            signed_action(&victim, &forker, Some(3), 2),
        ];
        serve(vec![
            (
                forker,
                Some(Chain {
                    warrants: vec![proof],
                    actions: pair.to_vec(),
                    ..Default::default()
                }),
            ),
            (
                victim.clone(),
                Some(Chain {
                    warrants: vec![fork_warrant(&victim, &forged)],
                    actions: forged.to_vec(),
                    ..Default::default()
                }),
            ),
        ]);

        let snapshot = get_alliance_snapshot(None).expect("the snapshot reads");

        assert!(snapshot.agents[&agent(1)].is_warranted);
        assert!(!snapshot.agents[&agent(2)].is_warranted);
        assert_eq!(snapshot.warrants_count, 1);
    }
}
