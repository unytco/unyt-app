use hdk::prelude::*;
use rave_engine::info;
use transactor_integrity::prelude::*;

#[hdk_extern]
fn get_all_notification_links(strategy: Option<GetStrategy>) -> ExternResult<NotificationLinks> {
    let links = get_links_retried(
        LinkQuery::new(
            agent_info()?.agent_initial_pubkey,
            LinkTypeFilter::single_dep(ZomeIndex(0)),
        ),
        strategy.unwrap_or(GetStrategy::Network),
    )?;

    // create a struct based on link type
    let mut notification_link = NotificationLinks::default();
    for link in links {
        if let Some(link_type) = LinkTypes::from_type(link.zome_index, link.link_type)? {
            match link_type {
                LinkTypes::ProposalNotification => {
                    notification_link.proposal.push(link);
                }
                LinkTypes::CommitmentNotification => {
                    notification_link.commitment.push(link);
                }
                LinkTypes::AcceptNotification => {
                    notification_link.accept.push(link);
                }
                LinkTypes::RejectNotification => {
                    notification_link.reject.push(link);
                }
                LinkTypes::SendSpenderParkedInvoiceNotification => {
                    notification_link.requests_to_commit.push(link);
                }
                LinkTypes::SendExecutorParkedLinkNotification => {
                    notification_link.requests_to_execute_agreements.push(link);
                }
                LinkTypes::SendReceiverDepositNotification => {
                    notification_link.incoming_collect_requests.push(link);
                }
                _ => {} // warn!("Notification link type not supported: {:?}", link_type),
            }
        }
    }
    Ok(notification_link)
}

/// Tx that a counterparty has initiated and to which he/she expects a response from the author of the original tx
/// This can be used in parallel with get_notification_links to implement pagination
#[hdk_extern]
pub fn get_actionable_transactions(payload: ZomeFnInput<Vec<Link>>) -> ExternResult<Actionable> {
    let t0 = sys_time()?;
    let result = crate::state::actionable::handle_get_actionable_transactions(
        payload.clone().into(),
        payload.input,
    )?;
    let elapsed_ms = (sys_time()?.as_micros() - t0.as_micros()) / 1000;
    info!("TX: Actionable transactions retrieved | proposals={} commitments={} accepts={} rejects={} elapsed_ms={}",
        result.proposal_actionable.len(), result.commitment_actionable.len(),
        result.accept_actionable.len(), result.reject_actionable.len(), elapsed_ms);
    Ok(result)
}

/// Actionable transactions for the supplied target agent rather than the caller.
/// View-scope variant of `get_actionable_transactions`; pass an empty `links` vec to have
/// the extern walk all four link types itself, or pre-fetched links to skip that.
#[hdk_extern]
pub fn get_actionable_transactions_for_agent(
    payload: ZomeFnInput<GetActionableForAgentInput>,
) -> ExternResult<Actionable> {
    let strategy: GetStrategy = payload.clone().into();
    let GetActionableForAgentInput { agent, links } = payload.input;
    crate::state::actionable::handle_get_actionable_transactions_for_agent(&agent, strategy, links)
}

// TX that gets action history
#[hdk_extern]
pub fn get_history(pagination: Pagination) -> ExternResult<History> {
    let t0 = sys_time()?;
    let result = crate::state::history::handle_get_history(pagination)?;
    let elapsed_ms = (sys_time()?.as_micros() - t0.as_micros()) / 1000;
    info!(
        "TX: History retrieved | items={} elapsed_ms={}",
        result.items.len(),
        elapsed_ms
    );
    Ok(result)
}

#[hdk_extern]
pub fn get_agent_summary(input: GetAgentSummaryInput) -> ExternResult<AgentSummary> {
    let _strategy = input.get_strategy.unwrap_or(GetStrategy::Network);
    crate::state::agent_state::agent_slice(input.agent)
}

#[hdk_extern]
pub fn get_chain_standing(agent: AgentPubKey) -> ExternResult<ChainStanding> {
    crate::state::agent_state::chain_standing(agent)
}

#[hdk_extern]
fn get_all_my_nameable_units(_: ()) -> ExternResult<Vec<Transaction>> {
    crate::entries::receipt::get_nameable_units_for_agent(agent_info()?.agent_initial_pubkey)
}

#[hdk_extern]
fn get_all_my_rated_units_links(_: ()) -> ExternResult<Vec<Transaction>> {
    crate::entries::receipt::get_rated_units_links_for_agent(agent_info()?.agent_initial_pubkey)
}
