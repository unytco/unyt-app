/// This file contains the externs for the post zome functions.
use crate::entries::{accept, commitment, proposal, receipt, reclaim, reject};
use hdk::prelude::*;
use rave_engine::debug;
use transactor_integrity::prelude::*;

/// This function is used to ignore the notification link for the transaction
/// WARNING: Once you delete this link we dont have a way for you to revert it which means that you cannot interact
/// with the transaction without making changes to the co-ordinator or UI
/// CAUTION: Deleting a link when requested to accept a transaction will not revert the transaction
/// so the amount is deducted from the spender but is not transafered to you either
/// i.e. no one is going to get the amount
#[hdk_extern]
fn ignore_notification(tx: Transaction) -> ExternResult<()> {
    // get the transaction details
    let details = tx.details;
    match details {
        TransactionDetails::RAVE { .. } => {
            // incoming rave request
            // insted of accepting from rave i.e.  spendLink
            remove_link(
                LinkQuery::try_new(
                    agent_info()?.agent_initial_pubkey,
                    LinkTypes::SendReceiverDepositNotification,
                )?,
                GetStrategy::Local,
                tx.id.into(),
            )?;
            Ok(())
        }
        TransactionDetails::ParkedSpend { .. } => {
            // incoming execution requests
            remove_link(
                LinkQuery::try_new(
                    agent_info()?.agent_initial_pubkey,
                    LinkTypes::SendExecutorParkedLinkNotification,
                )?,
                GetStrategy::Local,
                tx.id.into(),
            )?;
            Ok(())
        }
        _ => Err(wasm_error!(
            "This transaction is not expected to have a notification link. Ask for assistance."
                .to_string()
        )),
    }
}

// ===== Negotiation Phase Extern Functions =====

#[hdk_extern]
fn create_proposal(i: ProposalInput) -> ExternResult<ActionHashB64> {
    debug!("TX: Start creating a proposal...");
    let payload = i.note.map_or(Payload::None, Payload::SimpleNote);
    Ok(proposal::handle_create_proposal(
        i.amount,
        i.counterparty.into(),
        payload,
        i.lane_definitions,
        GetStrategy::Local,
    )?
    .into())
}

#[hdk_extern]
fn create_counter_proposal(i: CounterProposalInput) -> ExternResult<ActionHashB64> {
    debug!("TX: Start creating a counter-proposal...");
    let payload = i.note.map_or(Payload::None, Payload::SimpleNote);
    Ok(proposal::handle_counter_proposal(
        i.previous_proposal.into(),
        i.amount,
        payload,
        GetStrategy::Local,
    )?
    .into())
}

#[hdk_extern]
fn create_reject_proposal(i: RejectInput) -> ExternResult<ActionHashB64> {
    debug!("TX: Start rejecting a proposal...");
    let payload = i.note.map_or(Payload::None, Payload::SimpleNote);
    Ok(reject::handle_create_reject_proposal(i.proposal.into(), payload)?.into())
}

/// Transaction Phase
///

#[hdk_extern]
fn create_commitment(c: CommitmentInput) -> ExternResult<ActionHashB64> {
    let payload = c.note.map_or(Payload::None, Payload::SimpleNote);

    debug!("TX: Start creating a commitment...");
    Ok(commitment::handle_new_commit(
        c.counterparty.into(),
        c.amount,
        payload,
        c.lane_definitions.into_iter().collect(),
    )?
    .into())
}

#[hdk_extern]
fn create_commit_to_proposal(i: CommitmentToProposalInput) -> ExternResult<ActionHashB64> {
    debug!("TX: Start committing to a proposal...");
    let payload = i.note.map_or(Payload::None, Payload::SimpleNote);
    Ok(commitment::handle_create_commit_to_proposal(i.proposal.into(), payload)?.into())
}

#[hdk_extern]
pub fn create_accept(i: AcceptInput) -> ExternResult<ActionHashB64> {
    debug!("TX: Start creating accept for commitment...");
    let payload = i.note.map_or(Payload::None, Payload::SimpleNote);
    Ok(accept::handle_accept(i.commitment.into(), payload)?.into())
}

#[hdk_extern]
fn create_receipt_for_accept(i: ReceiptInput) -> ExternResult<ActionHashB64> {
    debug!("TX: Start creating receipt for accept...");
    let payload = i.note.map_or(Payload::None, Payload::SimpleNote);
    Ok(receipt::handle_create_receipt_for_accept(i.hash.into(), payload)?.into())
}

#[hdk_extern]
pub fn create_receipt_from_rave(i: ReceiptInput) -> ExternResult<ActionHashB64> {
    debug!("TX: Start creating receipt for rave...");
    let payload = i.note.map_or(Payload::None, Payload::SimpleNote);
    Ok(receipt::handle_create_receipt_from_rave(i.hash.into(), payload)?.into())
}

#[hdk_extern]
fn create_collect_from_rave(tx: Transaction) -> ExternResult<ActionHashB64> {
    create_receipt_from_rave(ReceiptInput {
        hash: tx.id.clone(),
        note: None,
    })
}

#[hdk_extern]
fn create_reclaim_balance(i: ReclaimInput) -> ExternResult<ActionHashB64> {
    debug!("TX: Start reclaiming committed balance...");
    let payload = i.note.map_or(Payload::None, Payload::SimpleNote);
    Ok(reclaim::handle_create_reclaim_balance(i.rejection.into(), payload)?.into())
}
