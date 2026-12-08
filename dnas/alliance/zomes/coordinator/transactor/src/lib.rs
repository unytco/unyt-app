use hdk::prelude::*;
use rave_engine::info;
use transactor_integrity::prelude::*;

// Named by no call: beside hdk's prelude it makes a bare `debug!` ambiguous
// until the file imports rave_engine's capped one.
#[allow(unused_imports)]
#[macro_use]
extern crate rave_engine;

pub mod custom_calls;
pub mod entries;
pub mod errors;
pub mod migration;
pub mod post_commit;
pub mod state;
#[cfg(test)]
mod test_support;
mod utils;

/**
 * externs defined
 * All the external API calls are defined in this module
 */
pub mod externs;

/**
 * Init
 * https://developer.holochain.org/concepts/11_lifecycle_events/#init-callback
 */
#[hdk_extern]
fn init(_: ()) -> ExternResult<InitCallbackResult> {
    let t0 = sys_time()?;
    let me = agent_info()?.agent_initial_pubkey;
    let dna = dna_info()?;
    info!(
        "INIT: Agent init started | agent={:?} dna_hash={:?} dna_name={}",
        me, dna.hash, dna.name
    );
    let global_access_fn: Vec<String> = vec![
        "recv_remote_signal".to_string(),
        // The Unyt-to-Unyt bridge's externs, disabled because that bridge is out
        // of scope for this release. They check no caller, so restoring them
        // needs caller checks first.
        // "__unyt_bridging_n2_oracle_deposit".to_string(),
        // "__forward_transfer_in_request".to_string(),
        // "__listening_for_transfer_in_request".to_string(),
        // "__notify_user_of_transfer_in_request".to_string(),
        // The ONE remote-callable migration extern: closing agents ask notaries
        // to check their payload via call_remote; everything else in the
        // migration surface stays local-only. The extern itself gates on the
        // notary list, provenance and chain checks. Rides in this grant so init
        // commits a single record.
        "notary_check_closing_summary".to_string(),
    ];
    set_global_access("by_participant", global_access_fn)?;
    create_init_agent_link()?;
    // If the install carried an opening summary in the per-role init_properties,
    // apply it now (commit OpeningStateSummary + open_chain) so `init` itself
    // opens the migrated chain. A fresh, non-migrating install carries no
    // init-properties and this is a no-op.
    crate::migration::open::apply_migration_init_properties()?;
    let elapsed_ms = (sys_time()?.as_micros() - t0.as_micros()) / 1000;
    info!(
        "INIT: Agent init completed successfully | agent={:?} elapsed_ms={}",
        me, elapsed_ms
    );
    Ok(InitCallbackResult::Pass)
}

/*
* Helper functions
*/
fn set_global_access(tag: &str, fn_names: Vec<String>) -> ExternResult<()> {
    let mut functions = HashSet::new();
    for function in fn_names {
        functions.insert((zome_info()?.name, function.into()));
    }
    create_cap_grant(CapGrantEntry::new_zome_call_grant(
        tag.into(),
        GrantConstraint::Unrestricted,
        GrantedFunctions::Listed(functions),
    ))?;
    Ok(())
}

/*
* Helper functions to track all the agents that join the network
*/

fn create_init_agent_link() -> ExternResult<()> {
    let me = agent_info()?.agent_initial_pubkey;
    create_link(
        INIT_AGENT_PATH.path_entry_hash()?,
        me,
        LinkTypes::InitAgent,
        "",
    )?;
    Ok(())
}

pub fn init_agent_pubkeys(strategy: GetStrategy) -> ExternResult<BTreeSet<AgentPubKey>> {
    let links = get_links_retried(
        LinkQuery::try_new(INIT_AGENT_PATH.path_entry_hash()?, LinkTypes::InitAgent)?,
        strategy,
    )?;
    Ok(unique_authors(links))
}

/// Integrity bounds `InitAgent` to its author's own setup but puts no uniqueness
/// rule on it, and the type is undeletable, so one agent can hold one link per
/// chain position inside that bound. Coordinator wasm is outside the DNA hash, so
/// authoring them takes only a swapped coordinator on the same network.
fn unique_authors(links: Vec<Link>) -> BTreeSet<AgentPubKey> {
    links.into_iter().map(|link| link.author).collect()
}

#[hdk_extern]
pub fn get_all_agents(strategy: Option<GetStrategy>) -> ExternResult<Vec<AgentPubKeyB64>> {
    Ok(
        init_agent_pubkeys(strategy.unwrap_or(GetStrategy::Network))?
            .into_iter()
            .map(Into::into)
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use rave_engine::bounded::test_utils::{stops_at_the_cut, Pieces};

    #[test]
    fn a_log_line_stops_formatting_at_the_cut() {
        stops_at_the_cut("info!", |asked| info!("{}", Pieces(asked)));
    }

    /// One `InitAgent` link as `get_links` returns it.
    fn init_agent_link(author: u8, create_link_seed: u8) -> Link {
        let agent = AgentPubKey::from_raw_36(vec![author; 36]);
        Link {
            author: agent.clone(),
            base: EntryHash::from_raw_36(vec![0; 36]).into(),
            target: agent.into(),
            timestamp: Timestamp::from_micros(0),
            zome_index: ZomeIndex(0),
            link_type: LinkType(0),
            tag: LinkTag::new([]),
            create_link_hash: ActionHash::from_raw_36(vec![create_link_seed; 36]),
        }
    }

    #[test]
    fn an_agents_extra_init_links_fold_into_one_agent() {
        const SPAMMER: u8 = 1;
        const HONEST: u8 = 2;

        // Distinct seeds: separate actions, not one link read twice.
        let agents = unique_authors(vec![
            init_agent_link(SPAMMER, 10),
            init_agent_link(HONEST, 11),
            init_agent_link(SPAMMER, 12),
            init_agent_link(SPAMMER, 13),
        ]);

        assert_eq!(
            agents,
            BTreeSet::from([
                AgentPubKey::from_raw_36(vec![SPAMMER; 36]),
                AgentPubKey::from_raw_36(vec![HONEST; 36]),
            ]),
            "each author must appear once however many links it holds",
        );
    }
}
