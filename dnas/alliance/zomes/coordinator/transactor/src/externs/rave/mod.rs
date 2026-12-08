use crate::entries::rave::*;
use hdk::prelude::*;
use rave_engine::info;
use transactor_integrity::prelude::{entries::*, *};
pub mod parked_general;
pub use parked_general::*;
pub mod parked_spend;
pub use parked_spend::*;

/// Execute a rave that you are assigned to
#[hdk_extern]
pub fn execute_rave(input: RAVEExecuteInputs) -> ExternResult<(RAVE, ActionHash)> {
    let t0 = sys_time()?;
    let result = handle_execute(input)?;
    let elapsed_ms = (sys_time()?.as_micros() - t0.as_micros()) / 1000;
    info!(
        "RAVE: RAVE execution completed | hash={:?} elapsed_ms={}",
        result.1, elapsed_ms
    );
    Ok(result)
}

/// Get all the raves that were executed and you are assigned to be the collector/recipient
#[hdk_extern]
pub fn get_incoming_raves(payload: ZomeFnInput<Vec<Link>>) -> ExternResult<Vec<Transaction>> {
    let t0 = sys_time()?;
    let result = handle_get_incoming_raves(payload.clone().into(), payload.input)?;
    let elapsed_ms = (sys_time()?.as_micros() - t0.as_micros()) / 1000;
    info!(
        "RAVE: Incoming RAVEs retrieved | count={} elapsed_ms={}",
        result.len(),
        elapsed_ms
    );
    Ok(result)
}

#[hdk_extern]
pub fn get_raves_for_smart_agreement(
    smart_agreement_hash: ActionHash,
) -> ExternResult<Vec<Transaction>> {
    let values = get_links_and_load_type::<RAVE>(
        LinkQuery::try_new(smart_agreement_hash, LinkTypes::SmartAgreementToRAVEs)?,
        GetStrategy::Network,
    )?;
    // Pre-allocate with capacity
    let mut transactions = Vec::with_capacity(values.len());

    // Process in a single pass
    for loaded_links in values {
        if let Ok(tx) = Transaction::from_rave(
            loaded_links.record.action_address().clone().into(),
            loaded_links.record.action().author().clone().into(),
            loaded_links.record.action().timestamp(),
            &loaded_links.entry,
            // &loaded_links.record,
            // TransactionStatus::Actionable,
            None,
            AgreementRequiredAction::None,
        ) {
            transactions.push(tx);
        }
    }
    Ok(transactions)
}

// Note: Use get_history instead, currently just used for testing
#[hdk_extern]
fn get_parked_spend(_: ()) -> ExternResult<Vec<Transaction>> {
    crate::state::completed::handle_get_parked_spend()
}

// #[deprecated(note = "Use get_history instead")]
// /// These are links excluding the spend links
// #[hdk_extern]
// fn get_parked_links(_: ()) -> ExternResult<Vec<Transaction>> {
//     let filter = QueryFilter::new()
//         .include_entries(true)
//         .action_type(ActionType::CreateLink)
//         .descending();

//     // Use iterator to process links more efficiently
//     let chain_links = query(filter)?;
//     Ok(chain_links
//         .into_iter()
//         .filter_map(|c| {
//             ParkedLink::try_from(&c).ok().and_then(|link| {
//                 if let ParkedLinkType::ParkedData(_) = link.tag {
//                     Transaction::from_parked(
//                         &link,
//                         Some(&c),
//                         None,
//                         // TransactionStatus::Completed,
//                     )
//                     .ok()
//                 } else {
//                     None
//                 }
//             })
//         })
//         .collect())
// }

// #[deprecated(note = "Use get_history instead")]
// #[hdk_extern]
// pub fn get_all_my_executed_raves() -> ExternResult<Vec<Transaction>> {
//     let filter = QueryFilter::new()
//         .include_entries(true)
//         .action_type(ActionType::Create)
//         .entry_type(EntryTypesUnit::RAVE.try_into()?)
//         .descending();

//     // Process chain entries more efficiently
//     let chain = query(filter)?;
//     Ok(chain
//         .into_iter()
//         .filter_map(|r| {
//             RAVE::try_from(&r).ok().and_then(|rave| {
//                 Transaction::from_rave(
//                     r.action_address().clone().into(),
//                     r.action().author().clone().into(),
//                     r.action().timestamp(),
//                     &rave,
//                     // TransactionStatus::Completed,
//                     None,
//                     AgreementRequiredAction::None,
//                 )
//                 .ok()
//             })
//         })
//         .collect())
// }
