use crate::entries::{
    accept::get_actionable_accepts, commitment::get_actionable_commitments,
    proposal::get_actionable_proposals, reject::get_actionable_rejects,
};
use hdk::prelude::*;
use transactor_integrity::prelude::*;

/// Caller-scoped wrapper. This preserves the original signature for every
/// existing call site.
pub fn handle_get_actionable_transactions(
    strategy: GetStrategy,
    links: Vec<Link>,
) -> ExternResult<Actionable> {
    let agent = agent_info()?.agent_initial_pubkey;
    handle_get_actionable_transactions_for_agent(&agent, strategy, links)
}

/// When `links.is_empty()` each per-phase helper fetches its own
/// links via `LinkQuery::new(agent, …)`; when `links` is non-empty
/// the caller has pre-filtered them and we bucket by tag here. The
/// tag-bucketing logic is the same as before, only the link-anchor
/// agent changed.
pub fn handle_get_actionable_transactions_for_agent(
    agent: &AgentPubKey,
    strategy: GetStrategy,
    links: Vec<Link>,
) -> ExternResult<Actionable> {
    if !links.is_empty() {
        let proposal_links: Vec<Link> = links
            .clone()
            .into_iter()
            .filter(|link| link.tag == Proposal::link_tag())
            .collect();

        let commitment_links: Vec<Link> = links
            .clone()
            .into_iter()
            .filter(|link| link.tag == Commitment::link_tag())
            .collect();
        let accept_links: Vec<Link> = links
            .clone()
            .into_iter()
            .filter(|link| link.tag == Accept::link_tag())
            .collect();
        let reject_links: Vec<Link> = links
            .into_iter()
            .filter(|link| link.tag == Reject::link_tag())
            .collect();
        let proposal_actionable = if !proposal_links.is_empty() {
            get_actionable_proposals(agent, strategy, proposal_links)?
        } else {
            vec![]
        };
        let commitment_actionable = if !commitment_links.is_empty() {
            get_actionable_commitments(agent, strategy, commitment_links)?
        } else {
            vec![]
        };
        let accept_actionable = if !accept_links.is_empty() {
            get_actionable_accepts(agent, strategy, accept_links)?
        } else {
            vec![]
        };
        let reject_actionable = if !reject_links.is_empty() {
            get_actionable_rejects(agent, strategy, reject_links)?
        } else {
            vec![]
        };
        Ok(Actionable {
            proposal_actionable,
            commitment_actionable,
            accept_actionable,
            reject_actionable,
        })
    } else {
        let proposal_actionable = get_actionable_proposals(agent, strategy, vec![])?;
        let commitment_actionable = get_actionable_commitments(agent, strategy, vec![])?;
        let accept_actionable = get_actionable_accepts(agent, strategy, vec![])?;
        let reject_actionable = get_actionable_rejects(agent, strategy, vec![])?;

        Ok(Actionable {
            proposal_actionable,
            commitment_actionable,
            accept_actionable,
            reject_actionable,
        })
    }
}
