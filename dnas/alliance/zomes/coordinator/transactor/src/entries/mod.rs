pub mod accept;
pub mod code_template;
pub mod commitment;
pub mod proposal;
pub mod receipt;
pub mod reclaim;
pub mod reject;
use crate::entries::accept::accept_notification;
use crate::entries::commitment::commitment_notification;
use crate::entries::fees::check_and_drop_off_fees;
use crate::entries::proposal::{counter_proposal_notification, proposal_notification};
use crate::entries::receipt::{accept_receipt_notification, rave_receipt_notification};
use crate::entries::reclaim::create_reclaim_balance_notification;
use crate::entries::reject::reject_notification;
use crate::externs::credit_limit::auto_credit_runner;
use crate::externs::progenitor_calls::global_definition::get_current_global_definition;
use crate::state::ledger::LedgerCoordinatorFn;
use hdk::prelude::*;
use rave_engine::{debug, info, trace};
use transactor_integrity::prelude::{
    Accept, Commitment, EntryTypes, GlobalDefinitionExt, Ledger, LedgerUpdateInput, NegHistory,
    Payload, PaymentSource, Proposal, Receipt, Reclaim, Reject, RejectHash, TxProcessor,
    TxStateManager, CH,
};
pub mod fees;
pub mod rave;
pub mod smart_agreement;

pub trait TxExt: Sized {
    fn entry(&self) -> EntryTypes;

    /// Validation refuses a second answer to one source, so a repeated answer
    /// errors rather than reading the chain for the first.
    fn commit(&self) -> ExternResult<ActionHash> {
        create_entry(self.entry())
    }
}

/// Is this agent still active? Active unless it closed its chain or a warrant
/// proves it forked one.
///
/// A close or a proven fork seen locally is decisive. Local silence is not: a
/// zero-arc node's local copy can be stale, so a "no close" is confirmed over
/// the network. Best-effort: an unreadable or unreachable agent is treated as
/// active, so a lookup failure never blocks (e.g. the parking gate).
pub fn assert_agent_active(agent: &AgentPubKey) -> ExternResult<()> {
    judge_agent_activity(agent, |activity| {
        refuse_warranted(agent, activity)?;
        let closed = activity.valid_activity.iter().any(|(_, hash)| {
            must_get_action(hash.clone()).is_ok_and(|close| is_signed_close(agent, hash, &close))
        });
        if closed {
            return Err(wasm_error!(
                "Agent {:?} has closed their chain; this agreement can no longer be executed",
                agent
            ));
        }
        Ok(())
    })
}

/// Refuses to transact with an agent shown to have forked its chain, found as
/// [`assert_agent_active`] finds one. Validation cannot refuse it, since
/// warrants are not deterministic.
pub fn assert_not_warranted(agent: &AgentPubKey) -> ExternResult<()> {
    judge_agent_activity(agent, |activity| refuse_warranted(agent, activity))
}

fn refuse_warranted(agent: &AgentPubKey, activity: &AgentActivityStatus) -> ExternResult<()> {
    if proven_forks(agent, &activity.warrants).next().is_some() {
        return Err(wasm_error!(
            "Agent {:?} carries a ChainFork warrant; nothing is transacted with it",
            agent
        ));
    }
    Ok(())
}

/// The warrants that prove `agent` forked its chain. Holochain serves a warrant
/// its validation rejected, and a peer can answer with one it made up, so only a
/// proof checked here counts. An `InvalidChainOp` proof cannot be checked here.
pub fn proven_forks<'a>(
    agent: &'a AgentPubKey,
    warrants: &'a [SignedWarrant],
) -> impl Iterator<Item = &'a SignedWarrant> {
    warrants
        .iter()
        .filter(|warrant| proves_fork(agent, warrant))
}

/// Holochain's checks of a `ChainFork` proof, plus that the two actions
/// differ, which Holochain 0.7 does not check.
fn proves_fork(agent: &AgentPubKey, warrant: &SignedWarrant) -> bool {
    let WarrantProof::ChainIntegrity(ChainIntegrityWarrant::ChainFork {
        chain_author,
        action_pair: (first, second),
        seq,
    }) = &warrant.proof
    else {
        return false;
    };
    if warrant.warrantee != *agent || chain_author != agent || first.0 == second.0 {
        return false;
    }
    let Some(first) = signed_by(agent, first) else {
        return false;
    };
    let Some(second) = signed_by(agent, second) else {
        return false;
    };
    first.action_seq() == *seq
        && second.action_seq() == *seq
        && first.prev_action().is_some()
        && first.prev_action() == second.prev_action()
}

/// The action at `hash`, when `agent` authored it and `signature` is its own.
/// One that cannot be fetched proves nothing.
fn signed_by(agent: &AgentPubKey, (hash, signature): &ActionHashAndSig) -> Option<Action> {
    let action = must_get_action(hash.clone()).ok()?.hashed.content;
    is_signed_by(agent, hash, signature, &action).then_some(action)
}

/// Whether `close`, fetched as `hash`, is `agent`'s `CloseChain` under `agent`'s
/// own signature.
pub fn is_signed_close(agent: &AgentPubKey, hash: &ActionHash, close: &SignedActionHashed) -> bool {
    matches!(close.action().data, ActionData::CloseChain(_))
        && is_signed_by(agent, hash, close.signature(), close.action())
}

fn is_signed_by(
    agent: &AgentPubKey,
    hash: &ActionHash,
    signature: &Signature,
    action: &Action,
) -> bool {
    action.author() == agent
        && ActionHash::with_data_sync(action) == *hash
        && verify_signature(agent.clone(), signature.clone(), action).unwrap_or(false)
}

fn judge_agent_activity(
    agent: &AgentPubKey,
    judge: impl Fn(&AgentActivityStatus) -> ExternResult<()>,
) -> ExternResult<()> {
    let close_filter = || ChainQueryFilter::new().action_type(ActionType::CloseChain);

    if let Ok(local) = get_agent_activity(
        agent.clone(),
        close_filter(),
        ActivityRequest::Full,
        GetOptions::local(),
    ) {
        judge(&local)?;
    }

    let Ok(remote) = get_agent_activity(
        agent.clone(),
        close_filter(),
        ActivityRequest::Full,
        GetOptions::network(),
    ) else {
        return Ok(());
    };
    judge(&remote)
}

/// The agents `handle` takes value from or returns value against, so a forked
/// one may have spent that value on another branch of its chain. A RAVE's
/// executor allocates its spends, so a forked one can allocate a spend twice.
fn parties_moving_value<'a>(
    handle: &'a TxStateManager,
    counterparty: &'a [AgentPubKey],
) -> Vec<&'a AgentPubKey> {
    match handle {
        TxStateManager::RAVEReceipt(history) => {
            counterparty.iter().chain([&history.rave.author]).collect()
        }
        TxStateManager::Commitment(_)
        | TxStateManager::Accept(_)
        | TxStateManager::AcceptReceipt(_)
        | TxStateManager::Reclaim(_) => counterparty.iter().collect(),
        TxStateManager::InitialProposal(_)
        | TxStateManager::CounterProposal(..)
        | TxStateManager::Reject(_)
        | TxStateManager::ParkedLink { .. } => vec![],
    }
}

pub fn handle_common_transaction_processor(
    counterparty: Vec<AgentPubKey>,
    payload: Payload,
    lane_definitions: Vec<ActionHash>,
    strategy: GetStrategy,
    handle: TxStateManager,
) -> ExternResult<ActionHash> {
    for agent in parties_moving_value(&handle, &counterparty) {
        assert_not_warranted(agent)?;
    }
    let t0 = sys_time()?;
    info!("TX: Creating transaction action | type={:?}", handle);
    // get the global definition
    let global_definition = match &handle {
        TxStateManager::AcceptReceipt(history) => {
            GlobalDefinitionExt::must_get(&history.accept.data.global_definition)?
        }
        TxStateManager::RAVEReceipt(history) => {
            GlobalDefinitionExt::must_get(&history.rave.data.global_definition)?
        }
        TxStateManager::Reclaim((_, history)) => {
            GlobalDefinitionExt::must_get(&history.global_definition())?
        }
        _ => get_current_global_definition(Some(strategy))?,
    };
    trace!("global_definition: {global_definition:?}");
    let (ledger, mut update) =
        Ledger::coordinate_update_ledger(&handle, &lane_definitions, &global_definition)?;
    trace!("updated ledger: {:?}", update.ledger);
    // Only value-moving spends drop off fees and run credit checks. The integrity
    // `validate_ledger` trigger check is gated by the same `requires_fee_drop_off`
    // predicate, so the two never drift: an action skipped here must never be
    // rejected by the trigger (rejects/reclaims/receipts neither spend nor collect).
    if handle.requires_fee_drop_off() {
        // Fee-collection
        debug!("Checking and dropping off fees if necessary");
        if check_and_drop_off_fees(&ledger.fees_owed, strategy)? {
            // get new ledger since the ledger state is possibly changed
            (_, update) =
                Ledger::coordinate_update_ledger(&handle, &lane_definitions, &global_definition)?;
        }

        debug!("Starting credit requirement check");
        auto_credit_runner(
            &handle,
            &update.amount,
            lane_definitions.clone(),
            &global_definition,
        )?;
        debug!("Credit requirement check passed");
    }
    let LedgerUpdateInput {
        amount,
        ledger: new_ledger,
        unit_definitions: unit_def_map,
        fee,
    } = update;
    let action_hash = match &handle {
        TxStateManager::InitialProposal(_) => {
            let proposal = Proposal {
                proposed_amount: amount.clone(),
                counterparty: counterparty[0].clone(),
                payload,
                timestamp: sys_time()?,
                previous_proposal_hash: None, // Initial proposal
                ledger: new_ledger,
                fee,
                global_definition: global_definition.id.clone().into(),
                lane_definitions,
            };
            debug!("Creating an initial Proposal {:?}", proposal);
            // caching for zero arc nodes
            let _ = TxProcessor::try_from(proposal.clone());
            proposal.commit()?
        }
        TxStateManager::CounterProposal(_, history) => {
            let proposal = Proposal {
                proposed_amount: amount.clone(),
                counterparty: counterparty[0].clone(),
                payload,
                timestamp: sys_time()?,
                previous_proposal_hash: Some(history.current_proposal.id.clone().into()),
                ledger: new_ledger,
                fee,
                global_definition: global_definition.id.clone().into(),
                lane_definitions,
            };
            debug!("Creating a counter Proposal {:?}", proposal);
            // caching for zero arc nodes
            let _ = TxProcessor::try_from(proposal.clone());
            proposal.commit()?
        }
        TxStateManager::Reject(history) => {
            let hash = match history {
                NegHistory::Proposal(ph) => {
                    RejectHash::Proposal(ph.current_proposal.id.clone().into())
                }
                NegHistory::Commitment(ch) => {
                    RejectHash::Commitment(ch.commitment.id.clone().into())
                }
            };
            let reject = Reject {
                hash,
                payload,
                timestamp: sys_time()?,
                ledger: new_ledger,
            };

            debug!("Creating a Reject for Proposal");
            // caching for zero arc nodes
            let _ = TxProcessor::try_from(reject.clone());
            reject.commit()?
        }
        TxStateManager::Reclaim((reject_hash, _)) => {
            let reclaim = Reclaim {
                rejection: reject_hash.clone(),
                payload,
                timestamp: sys_time()?,
                ledger: new_ledger,
            };
            debug!("Creating a Reclaim");
            // caching for zero arc nodes
            let _ = TxProcessor::try_from(reclaim.clone());
            reclaim.commit()?
        }
        TxStateManager::Commitment(proposal) => {
            let commitment = Commitment {
                proposal: if let CH::CommitmentToProposal(proposal) = proposal {
                    Some(proposal.current_proposal.id.clone().into())
                } else {
                    None
                },
                committed_amount: amount.clone(),
                fee,
                counterparty: counterparty[0].clone(),
                payload,
                ledger: new_ledger,
                timestamp: sys_time()?,
                global_definition: global_definition.id.clone().into(),
                lane_definitions,
            };
            debug!("Creating a Commitment");
            // caching for zero arc nodes
            let _ = TxProcessor::try_from(commitment.clone());
            commitment.commit()?
        }
        TxStateManager::Accept(history) => {
            let accept = Accept {
                commitment: history.commitment.id.clone().into(),
                accepted_amount: amount.clone(),
                fee,
                counterparty: counterparty[0].clone(),
                payload,
                ledger: new_ledger,
                timestamp: sys_time()?,
                global_definition: global_definition.id.clone().into(),
                lane_definitions,
            };
            debug!("Creating a Accept");
            // caching for zero arc nodes
            let _ = TxProcessor::try_from(accept.clone());
            accept.commit()?
        }
        TxStateManager::AcceptReceipt(history) => {
            let receipt = Receipt {
                source: PaymentSource::Accept(history.accept.id.clone()),
                receipt_amount: amount.clone(),
                counterparty: counterparty.clone(),
                payload,
                ledger: new_ledger,
                timestamp: sys_time()?,
                // global_definition: global_definition.id.clone().into(),
                // lane_definitions,
            };
            debug!("Creating a AcceptReceipt");
            // caching for zero arc nodes
            let _ = TxProcessor::try_from(receipt.clone());
            receipt.commit()?
        }
        TxStateManager::RAVEReceipt(history) => {
            let receipt = Receipt {
                source: PaymentSource::ExecutionInstance(history.rave.id.clone().into()),
                receipt_amount: amount.clone(),
                // todo: add other counterparties like executor
                counterparty: counterparty.clone(),
                payload,
                ledger: new_ledger,
                timestamp: sys_time()?,
            };
            debug!("Creating a RAVEReceipt");
            // caching for zero arc nodes
            let _ = TxProcessor::try_from(receipt.clone());
            receipt.commit()?
        }
        TxStateManager::ParkedLink { .. } => {
            return Err(wasm_error!("This function does not support {:?}", handle));
        }
    };

    let elapsed_ms = (sys_time()?.as_micros() - t0.as_micros()) / 1000;
    info!(
        "TX: Transaction action committed | type={:?} hash={:?} elapsed_ms={}",
        handle, action_hash, elapsed_ms
    );

    match &handle {
        TxStateManager::InitialProposal(_) => {
            proposal_notification(&counterparty[0], &action_hash)?
        }
        TxStateManager::CounterProposal(_, history) => counter_proposal_notification(
            &counterparty[0],
            &action_hash,
            &history.current_proposal.id.clone().into(),
        )?,
        TxStateManager::Reject(history) => {
            let (hash, is_proposal) = match history {
                NegHistory::Proposal(ph) => (&ph.current_proposal.id, true),
                NegHistory::Commitment(ch) => (&ch.commitment.id, false),
            };
            reject_notification(
                &counterparty[0],
                &action_hash,
                &hash.clone().into(),
                is_proposal,
            )?;
        }
        TxStateManager::Reclaim((reject_hash, _)) => {
            // no notification needed
            create_reclaim_balance_notification(reject_hash)?;
        }
        TxStateManager::Commitment(history) => commitment_notification(
            &counterparty[0],
            &action_hash,
            &if let CH::CommitmentToProposal(history) = history {
                Some(history.current_proposal.id.clone().into())
            } else {
                None
            },
        )?,
        TxStateManager::Accept(history) => accept_notification(
            amount.clone(),
            &counterparty[0],
            &action_hash,
            &history.commitment.id.clone().into(), // Previous commitment hash for notification cleanup
        )?,
        TxStateManager::AcceptReceipt(history) => accept_receipt_notification(
            &history.accept.id.clone().into(), // Previous accept hash for notification cleanup
        )?,
        TxStateManager::RAVEReceipt(history) => rave_receipt_notification(
            &action_hash,
            &history.rave.id, // Previous rave hash for notification cleanup
            &unit_def_map,
        )?,
        TxStateManager::ParkedLink { .. } => {
            return Err(wasm_error!(
                "This function does not support {:?} transactions",
                handle
            ));
        }
    };
    Ok(action_hash)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        agent, fork_warrant, fork_warrant_naming, host_holding_actions, host_with_forker,
        host_with_warrants, proven_fork, signed, signed_action, signed_action_at, warrant,
    };
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use transactor_integrity::prelude::*;

    fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![seed; 36])
    }

    #[test]
    fn a_write_commits_without_reading_its_chain() {
        let mut mock = MockHdkT::new();
        mock.expect_zome_info()
            .returning(|_| Ok(crate::test_support::transactor_zome_info()));
        mock.expect_create().returning(|_| Ok(hash(1)));
        mock.expect_query().never();
        set_hdk(mock);
        let proposal = Proposal {
            proposed_amount: UnitMap::new(),
            counterparty: agent(2),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(1),
            previous_proposal_hash: None,
            ledger: Ledger::empty(),
            fee: UnitMap::new(),
            global_definition: hash(3),
            lane_definitions: vec![],
        };
        assert_eq!(proposal.commit().expect("the proposal commits"), hash(1));
    }

    /// `agent(1)`'s activity holds `warrant`, and the node holds `actions`.
    fn holding(warrant: SignedWarrant, actions: Vec<SignedActionHashed>, network: bool) {
        let mut mock = MockHdkT::new();
        host_with_warrants(&mut mock, vec![(agent(1), warrant)], actions, network);
        set_hdk(mock);
    }

    fn host_where_forked(forker: &AgentPubKey) {
        let mut mock = MockHdkT::new();
        host_with_forker(&mut mock, forker);
        set_hdk(mock);
    }

    fn refusal<T: std::fmt::Debug>(result: ExternResult<T>) -> String {
        format!("{:?}", result.expect_err("refused"))
    }

    #[test]
    fn an_agent_with_a_proven_fork_is_refused() {
        host_where_forked(&agent(1));
        assert!(refusal(assert_not_warranted(&agent(1))).contains("carries a ChainFork warrant"));
        assert_eq!(assert_not_warranted(&agent(2)), Ok(()));
    }

    #[test]
    fn a_fork_held_locally_is_found_when_the_network_cannot_be_reached() {
        let (warrant, pair) = proven_fork(&agent(1));
        holding(warrant, pair.to_vec(), false);
        assert!(refusal(assert_not_warranted(&agent(1))).contains("ChainFork"));
    }

    /// Each pair is one an attacker can name without `agent(1)`'s key.
    #[test]
    fn a_fork_warrant_whose_proof_fails_is_ignored() {
        let (forker, mallory) = (&agent(1), &agent(3));
        let [first, second] = proven_fork(forker).1;
        let mut unsigned = second.clone();
        unsigned.signature = Signature([7; 64]);
        let relabelled = SignedActionHashed::with_presigned(
            ActionHashed::with_pre_hashed(first.hashed.content.clone(), hash(8)),
            first.signature.clone(),
        );
        let forgeries = [
            (
                "a signature that is not the agent's",
                [first.clone(), unsigned],
            ),
            (
                "actions another key signed",
                [
                    signed_action(forker, mallory, Some(3), 1),
                    signed_action(forker, mallory, Some(3), 2),
                ],
            ),
            (
                "another agent's fork",
                [
                    signed_action(mallory, mallory, Some(3), 1),
                    signed_action(mallory, mallory, Some(3), 2),
                ],
            ),
            (
                "another chain's actions the agent signed",
                [
                    signed_action(mallory, forker, Some(3), 1),
                    signed_action(mallory, forker, Some(3), 2),
                ],
            ),
            ("one action named twice", [first.clone(), first.clone()]),
            (
                "an answer that is not the action named",
                [first.clone(), relabelled],
            ),
            (
                "actions on different previous actions",
                [first.clone(), signed_action(forker, forker, Some(5), 2)],
            ),
            (
                "two first actions",
                [
                    signed_action(forker, forker, None, 1),
                    signed_action(forker, forker, None, 2),
                ],
            ),
        ];
        for (forgery, pair) in forgeries {
            holding(fork_warrant(forker, &pair), pair.to_vec(), true);
            assert_eq!(assert_not_warranted(forker), Ok(()), "{forgery}");
        }
    }

    /// The fork's own actions, named by a warrant whose other fields do not fit
    /// them, or actions at two places on the chain.
    #[test]
    fn a_fork_warrant_that_does_not_fit_its_actions_is_ignored() {
        let (forker, mallory) = (&agent(1), &agent(3));
        let pair = proven_fork(forker).1;
        let apart = [
            signed_action_at(forker, forker, Some(3), 4, 1),
            signed_action_at(forker, forker, Some(3), 5, 2),
        ];
        let misfits = [
            (
                "a chain author that is not the warrantee",
                fork_warrant_naming(forker, mallory, 4, &pair),
                pair.clone(),
            ),
            (
                "a warrant against another agent",
                fork_warrant_naming(mallory, forker, 4, &pair),
                pair.clone(),
            ),
            (
                "a seq the actions are not at",
                fork_warrant_naming(forker, forker, 5, &pair),
                pair.clone(),
            ),
            (
                "actions at two seqs, named at the first's",
                fork_warrant_naming(forker, forker, 4, &apart),
                apart.clone(),
            ),
            (
                "actions at two seqs, named at the second's",
                fork_warrant_naming(forker, forker, 5, &apart),
                apart,
            ),
        ];
        for (misfit, warrant, actions) in misfits {
            holding(warrant, actions.to_vec(), true);
            assert_eq!(assert_not_warranted(forker), Ok(()), "{misfit}");
        }
    }

    #[test]
    fn a_fork_whose_actions_cannot_be_fetched_is_ignored() {
        holding(proven_fork(&agent(1)).0, vec![], true);
        assert_eq!(assert_not_warranted(&agent(1)), Ok(()));
    }

    #[test]
    fn an_invalid_chain_op_warrant_is_ignored() {
        let action = signed_action(&agent(1), &agent(1), Some(3), 1);
        let invalid_op = warrant(
            &agent(1),
            ChainIntegrityWarrant::InvalidChainOp {
                action_author: agent(1),
                action: (action.as_hash().clone(), action.signature.clone()),
                chain_op_type: ChainOpType::CreateRecord,
                reason: "invalid".into(),
            },
        );
        holding(invalid_op, vec![action], true);
        assert_eq!(assert_not_warranted(&agent(1)), Ok(()));
    }

    fn close_by(
        author: &AgentPubKey,
        target: Option<AgentPubKey>,
        signer: &AgentPubKey,
    ) -> SignedActionHashed {
        let close = Action {
            header: ActionHeader {
                author: author.clone(),
                timestamp: Timestamp::from_micros(0),
                action_seq: 4,
                prev_action: Some(hash(3)),
            },
            data: ActionData::CloseChain(CloseChainData {
                new_target: target.map(MigrationTarget::Agent),
            }),
        };
        signed(signer, close)
    }

    /// Every agent's activity lists `close`, which the node holds when `held`.
    fn listing(close: SignedActionHashed, held: bool) {
        let listed = vec![(close.action().action_seq(), close.as_hash().clone())];
        let mut mock = MockHdkT::new();
        mock.expect_get_agent_activity().returning(move |_| {
            Ok(AgentActivityStatus {
                valid_activity: listed.clone(),
                rejected_activity: vec![],
                status: ChainStatus::Empty,
                highest_observed: None,
                warrants: vec![],
            })
        });
        host_holding_actions(&mut mock, if held { vec![close] } else { vec![] });
        set_hdk(mock);
    }

    #[test]
    fn an_agent_is_closed_only_by_a_close_it_signed() {
        let own = close_by(&agent(1), None, &agent(1));
        listing(own.clone(), true);
        assert!(refusal(assert_agent_active(&agent(1))).contains("has closed their chain"));

        let not_its_close = [
            (
                "signed by its target",
                close_by(&agent(1), Some(agent(2)), &agent(2)),
                true,
            ),
            (
                "signed by another agent",
                close_by(&agent(1), Some(agent(2)), &agent(3)),
                true,
            ),
            (
                "another agent's close under its key",
                close_by(&agent(2), Some(agent(1)), &agent(1)),
                true,
            ),
            (
                "an action that is not a close",
                signed_action(&agent(1), &agent(1), Some(3), 1),
                true,
            ),
            ("a close that cannot be fetched", own, false),
        ];
        for (case, close, held) in not_its_close {
            listing(close, held);
            assert_eq!(assert_agent_active(&agent(1)), Ok(()), "{case}");
        }
    }

    fn proposal() -> ProposalWrapper {
        ProposalWrapper {
            id: hash(1).into(),
            author: agent(1).into(),
            timestamp: Timestamp::from_micros(0),
            data: Proposal {
                proposed_amount: UnitMap::new(),
                counterparty: agent(2),
                payload: Payload::None,
                timestamp: Timestamp::from_micros(0),
                previous_proposal_hash: None,
                ledger: Ledger::empty(),
                fee: UnitMap::new(),
                global_definition: hash(3),
                lane_definitions: vec![],
            },
        }
    }

    fn commitment() -> CommitmentWrapper {
        CommitmentWrapper {
            id: hash(4).into(),
            author: agent(1).into(),
            timestamp: Timestamp::from_micros(0),
            data: Commitment {
                proposal: None,
                committed_amount: UnitMap::new(),
                fee: UnitMap::new(),
                counterparty: agent(2),
                payload: Payload::None,
                ledger: Ledger::empty(),
                timestamp: Timestamp::from_micros(0),
                global_definition: hash(3),
                lane_definitions: vec![],
            },
        }
    }

    fn commitment_history() -> CommitmentHistory {
        CommitmentHistory {
            commitment: commitment(),
            proposal: None,
            previous_proposal: None,
        }
    }

    fn accept() -> AcceptWrapper {
        AcceptWrapper {
            id: hash(5).into(),
            author: agent(1).into(),
            timestamp: Timestamp::from_micros(0),
            data: Accept {
                commitment: hash(4),
                accepted_amount: UnitMap::new(),
                fee: UnitMap::new(),
                counterparty: agent(2),
                payload: Payload::None,
                ledger: Ledger::empty(),
                timestamp: Timestamp::from_micros(0),
                global_definition: hash(3),
                lane_definitions: vec![],
            },
        }
    }

    fn rave() -> RAVEWrapper {
        RAVEWrapper {
            id: hash(6),
            author: agent(1),
            timestamp: Timestamp::from_micros(0),
            data: RAVE {
                code_template: hash(7),
                smart_agreement: hash(8),
                required_inputs: Box::new(RAVEInput::new(
                    RAVEInputHandler::new(),
                    RAVEInputHandler::new(),
                )),
                output: Box::default(),
                global_definition: hash(3),
                lane_definitions: vec![],
                executed_timestamp: Timestamp::from_micros(0),
            },
        }
    }

    /// The mock answers nothing but activity and the fork's proof, so a refusal
    /// also shows the warrant is read before anything else.
    #[test]
    fn each_transaction_that_moves_value_refuses_a_warranted_counterparty() {
        let paths = [
            (
                "a direct commitment",
                TxStateManager::Commitment(CH::DirectCommitment(UnitMap::new())),
            ),
            (
                "a commitment to a proposal",
                TxStateManager::Commitment(CH::CommitmentToProposal(ProposalHistory {
                    current_proposal: proposal(),
                    previous_proposal: None,
                })),
            ),
            (
                "an accept",
                TxStateManager::Accept(Box::new(commitment_history())),
            ),
            (
                "a receipt for an accept",
                TxStateManager::AcceptReceipt(AcceptHistory {
                    accept: accept(),
                    commitment: commitment(),
                    proposal: None,
                }),
            ),
            (
                "a receipt for a RAVE",
                TxStateManager::RAVEReceipt(ExecutionInstanceHistory { rave: rave() }),
            ),
            (
                "a reclaim",
                TxStateManager::Reclaim((
                    hash(9),
                    NegHistory::Commitment(Box::new(commitment_history())),
                )),
            ),
        ];
        for (path, handle) in paths {
            host_where_forked(&agent(1));
            let refused = handle_common_transaction_processor(
                vec![agent(2), agent(1)],
                Payload::None,
                vec![],
                GetStrategy::Local,
                handle,
            );
            assert!(refusal(refused).contains("ChainFork"), "{path}");
        }
    }

    #[test]
    fn a_receipt_for_a_rave_refuses_a_forked_executor() {
        host_where_forked(&agent(1));
        let refused = handle_common_transaction_processor(
            vec![agent(2)],
            Payload::None,
            vec![],
            GetStrategy::Local,
            TxStateManager::RAVEReceipt(ExecutionInstanceHistory { rave: rave() }),
        );
        assert!(refusal(refused).contains("ChainFork"));
    }

    #[test]
    fn proposing_rejecting_and_parking_do_not_ask_for_warrants() {
        let unasked = [
            TxStateManager::InitialProposal(UnitMap::new()),
            TxStateManager::CounterProposal(
                UnitMap::new(),
                ProposalHistory {
                    current_proposal: proposal(),
                    previous_proposal: None,
                },
            ),
            TxStateManager::Reject(NegHistory::Commitment(Box::new(commitment_history()))),
            TxStateManager::ParkedLink {
                amount: UnitMap::new(),
                agreement: hash(8),
            },
        ];
        for handle in unasked {
            assert!(
                parties_moving_value(&handle, &[agent(1)]).is_empty(),
                "{handle:?}"
            );
        }
    }
}
