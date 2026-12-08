use crate::{
    entries::rave::get_all_parked_links_to_ea, externs::rave::get_raves_for_smart_agreement,
    state::agent_state::AgentState,
};
use hdk::prelude::*;
use rave_engine::trace;
use transactor_integrity::prelude::*;

pub type AgentStateWhenNeeded = Box<dyn FnOnce() -> ExternResult<AgentState>>;

/// Check if the agreement is fulfilled
/// What does it mean to be fulfilled?
/// that its a one time run agreement and the executor has executed it
pub fn is_fulfilled(
    smart_agreement_id: &ActionHash,
    smart_agreement: SmartAgreement,
) -> ExternResult<(bool, Vec<Transaction>)> {
    let rave = get_raves_for_smart_agreement(smart_agreement_id.clone())?;

    let (code_template, _) = smart_agreement.get_code_template()?;

    if code_template.one_time_run {
        // get chain of the executor
        // then check if any of the RAVE is this smart agreement
        if !rave.is_empty() {
            Ok((true, rave))
        } else {
            Ok((false, rave))
        }
    } else {
        Ok((false, rave)) // if its not a one time run agreement it is can be run N times
    }
}

pub fn get_status_of_smart_agreement(
    smart_agreement_id: &ActionHash,
    smart_agreement: SmartAgreement,
    parked_spend_id: Option<ActionHashB64>,
    initial_amount: Option<UnitMap>,
) -> ExternResult<State> {
    let (is_fulfilled, raves) = is_fulfilled(smart_agreement_id, smart_agreement)?;
    let (mut watch_status, action_message) = if is_fulfilled {
        (
            WatchStatus::Completed,
            "one time run agreement has been fulfilled".to_string(),
        )
    } else {
        (
            WatchStatus::ActiveAgreement,
            "agreement is still active".to_string(),
        )
    };
    let mut related_transaction = RelatedTransaction::new();
    // find the rave the hash this link consumed
    if let Some(parked_spend_id) = parked_spend_id {
        if let Some(rave) = raves.iter().find(|r| {
            if let TransactionDetails::RAVE { output, .. } = &r.details {
                output.is_consumed(&parked_spend_id.clone())
            } else {
                false
            }
        }) {
            related_transaction.add(rave.clone());
            watch_status = WatchStatus::RAVEExecuted(Box::new(rave.clone()));
        }
    } else {
        // if not parked_spend is passed we will return all the data
        raves
            .iter()
            .for_each(|r| related_transaction.add(r.clone()));
        // get all the parked links
        let parked_links = get_all_parked_links_to_ea(smart_agreement_id.clone())?;
        let transactions: Vec<Transaction> = parked_links
            .into_iter()
            .filter_map(|(pi, link)| Transaction::from_parked(&pi, None, Some(&link)).ok())
            .collect();
        transactions
            .iter()
            .for_each(|t| related_transaction.add(t.clone()));
    }

    Ok(State {
        status: watch_status,
        initial_amount,
        action_message,
        related_transaction,
    })
}

pub fn get_status_of_rave(rave_id: &ActionHash, rave: RAVE) -> ExternResult<State> {
    let mut state = State {
        status: WatchStatus::Completed,
        action_message: "All assigned funds have been collected".to_string(),
        initial_amount: None,
        related_transaction: RelatedTransaction::new(),
    };
    let receiver = rave.get_receivers();
    for receiver in receiver {
        let receipts = get_agents_receipts(receiver.clone().into())?;
        if let Some((r, rr)) = receipts
            .iter()
            .find(|(a, _)| a.source == PaymentSource::ExecutionInstance(rave_id.clone().into()))
        {
            state.related_transaction.add(Transaction::from_receipt(
                rr.action_hash().clone().into(),
                rr.action().author().clone().into(),
                r,
            )?);
        } else {
            state.status =
                if let WatchStatus::OutstandingActionBy(ref mut outstanding) = state.status {
                    outstanding.push(receiver.clone());
                    WatchStatus::OutstandingActionBy(outstanding.clone())
                } else {
                    WatchStatus::OutstandingActionBy(vec![receiver.clone()])
                };
            state.action_message = "collect from Executed Agreement".to_string();
        }
    }

    Ok(state)
}

fn get_agents_receipts(agent: AgentPubKey) -> ExternResult<Vec<(Receipt, Record)>> {
    let accept_chain = get_agent_activity(
        agent.clone(),
        ChainQueryFilter::new()
            .action_type(ActionType::Create)
            .entry_type(EntryTypesUnit::Accept.try_into()?),
        ActivityRequest::Full,
        GetOptions::default(),
    )?;
    let valid_activity = accept_chain.valid_activity;
    trace!("Valid activity retrieved {:?}", valid_activity);

    // Get RAVEs in a single batch
    let get_input: Vec<GetInput> = valid_activity
        .iter()
        .map(|(_, action_hash)| GetInput::new(action_hash.clone().into(), GetOptions::default()))
        .collect();

    let records = get_batched(get_input)?
        .into_iter()
        .flatten()
        .collect::<Vec<Record>>();

    Ok(Receipt::parse(&records))
}

pub fn get_status_of_accept(
    accept: AcceptWrapper,
    counterparty_activity: AgentStateWhenNeeded,
    mut tracked_transactions: RelatedTransaction,
) -> ExternResult<State> {
    if !accept.data.amount()?.is_negative() {
        return Ok(State {
            status: WatchStatus::Completed,
            initial_amount: Some(accept.amount()),
            action_message: "no more actions required".to_string(),
            related_transaction: tracked_transactions,
        });
    }

    let counterparty_activity = counterparty_activity()?;
    if let Some(r) = accept.is_interacted_with(&counterparty_activity.chain) {
        if let Ok(receipt) = ReceiptWrapper::try_from(r) {
            tracked_transactions.add(Transaction::from_receipt(
                r.action_hash().clone().into(),
                r.action().author().clone().into(),
                &receipt.data,
            )?);
        }
        return Ok(State {
            status: WatchStatus::Completed,
            initial_amount: Some(accept.amount()),
            action_message: "no more actions required".to_string(),
            related_transaction: tracked_transactions,
        });
    }
    Ok(State {
        status: WatchStatus::OutstandingActionBy(vec![accept.data.counterparty.clone().into()]),
        initial_amount: Some(accept.amount()),
        action_message: "collect from transaction".to_string(),
        related_transaction: tracked_transactions,
    })
}

/// we know that this transaction is an proposal
pub fn get_status_of_proposal(
    proposal: ProposalWrapper,
    my_activity: AgentStateWhenNeeded,
    counterparty_activity: AgentState,
    tracked_transactions: RelatedTransaction,
) -> ExternResult<State> {
    if !counterparty_activity.warrants.is_empty() {
        return Ok(State {
            status: WatchStatus::WarrantFound(counterparty_activity.warrants),
            initial_amount: Some(proposal.amount()),
            action_message: "counterparty was warranted".to_string(),
            related_transaction: RelatedTransaction::new(),
        });
    }

    if let Some(r) = proposal.is_interacted_with(&counterparty_activity.chain) {
        // the record can be a Proposal, Commitment or Reject
        if let Ok(proposal) = ProposalWrapper::try_from(r) {
            let mut tracked_transactions = tracked_transactions.clone();
            tracked_transactions.add(Transaction::from_proposal(
                r.action_hash().clone().into(),
                r.action().author().clone().into(),
                &proposal.data,
            )?);
            return get_status_of_proposal(
                proposal,
                Box::new(move || Ok(counterparty_activity)),
                my_activity()?,
                tracked_transactions,
            );
        } else if let Ok(commitment) = CommitmentWrapper::try_from(r) {
            let mut tracked_transactions = tracked_transactions.clone();
            tracked_transactions.add(Transaction::from_commitment(
                r.action_hash().clone().into(),
                r.action().author().clone().into(),
                &commitment.data,
            )?);
            return get_status_of_commitment(
                commitment,
                Box::new(move || Ok(counterparty_activity)),
                my_activity()?,
                tracked_transactions,
            );
        } else if let Ok(reject) = RejectWrapper::try_from(r) {
            let mut tracked_transactions = tracked_transactions.clone();
            tracked_transactions.add(Transaction::from_reject(
                r.action_hash().clone().into(),
                r.action().author().clone().into(),
                &reject.data,
            )?);
            return get_status_of_reject(reject, tracked_transactions);
        }
    }
    Ok(State {
        status: WatchStatus::OutstandingActionBy(vec![proposal.data.counterparty.clone().into()]),
        initial_amount: Some(proposal.amount()),
        action_message: "counter, commit or reject tx".to_string(),
        related_transaction: tracked_transactions,
    })
}

pub fn get_status_of_commitment(
    commitment: CommitmentWrapper,
    my_activity: AgentStateWhenNeeded,
    counterparty_activity: AgentState,
    tracked_transactions: RelatedTransaction,
) -> ExternResult<State> {
    if !counterparty_activity.warrants.is_empty() {
        return Ok(State {
            status: WatchStatus::WarrantFound(counterparty_activity.warrants),
            initial_amount: Some(commitment.amount()),
            action_message: "counterparty was warranted".to_string(),
            related_transaction: RelatedTransaction::new(),
        });
    }

    if let Some(r) = commitment.is_interacted_with(&counterparty_activity.chain) {
        // the record can be a Accept or Reject
        if let Ok(accept) = AcceptWrapper::try_from(r) {
            let mut tracked_transactions = tracked_transactions.clone();
            tracked_transactions.add(Transaction::from_accept(
                r.action_hash().clone().into(),
                r.action().author().clone().into(),
                &accept.data,
            )?);
            return get_status_of_accept(accept, my_activity, tracked_transactions);
        } else if let Ok(reject) = RejectWrapper::try_from(r) {
            let mut tracked_transactions = tracked_transactions.clone();
            tracked_transactions.add(Transaction::from_reject(
                r.action_hash().clone().into(),
                r.action().author().clone().into(),
                &reject.data,
            )?);
            return get_status_of_reject(reject, tracked_transactions);
        }
    }
    Ok(State {
        status: WatchStatus::OutstandingActionBy(vec![commitment.data.counterparty.clone().into()]),
        initial_amount: Some(commitment.amount()),
        action_message: "counter, commit or reject tx".to_string(),
        related_transaction: tracked_transactions,
    })
}

pub fn get_status_of_reject(
    _reject: RejectWrapper,
    tracked_transactions: RelatedTransaction,
) -> ExternResult<State> {
    Ok(State {
        status: WatchStatus::Completed,
        initial_amount: None,
        action_message: "rejected".to_string(),
        related_transaction: tracked_transactions,
    })
}
