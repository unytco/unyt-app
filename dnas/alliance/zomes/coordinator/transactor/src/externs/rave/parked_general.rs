use hdk::prelude::*;
use transactor_integrity::prelude::*;

#[hdk_extern]
pub fn create_parked_link(data: CreateParkedLinkInput) -> ExternResult<(ActionHash, AgentPubKey)> {
    crate::entries::rave::parked_link::handle_create_parked_link(data)
}

/// Get all the parked links that were initialized and a spend request was created
/// Here we sort based on the ability to spend on multiple parked links by creating one ParkedSpend
/// This helps with aggregating the spend requests and creating a single ParkedSpend
#[hdk_extern]
fn get_sorted_requests_to_spend(payload: ZomeFnInput<Vec<Link>>) -> ExternResult<Vec<Transaction>> {
    crate::entries::rave::parked_link::handle_get_sorted_requests_to_spend(
        payload.clone().into(),
        payload.input,
    )
}
