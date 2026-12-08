use super::batched_get::{get_batched, get_links_retried};
use hdk::prelude::*;

pub fn remove_link(
    query: LinkQuery,
    strategy: GetStrategy,
    target: AnyLinkableHash,
) -> ExternResult<ActionHash> {
    remove_link_matching(query, strategy, |link| link.target == target)
}

pub fn remove_link_matching(
    query: LinkQuery,
    strategy: GetStrategy,
    is_match: impl Fn(&Link) -> bool,
) -> ExternResult<ActionHash> {
    // Which links currently hang off this base is state the counterparty
    // authors, and a node only holds it if it is an authority for that base: a
    // zero-arc node never is, and `GetStrategy::Local` does not fall back, so a
    // local lookup there reports "no such link" for a link that plainly exists.
    // Read it from the authority; the fetched ops land in the DHT store, so the
    // `get` and `delete_link` below still resolve locally.
    match get_links_retried(query, GetStrategy::Network)?
        .into_iter()
        .find(is_match)
    {
        Some(link) => {
            // this helps with zero-arc to prefetch the hash. Retried like the
            // link read above: one dropped request here would fail the delete
            // 60s later, having already found the link it was told to remove.
            let _ = get_batched(vec![GetInput::new(
                link.create_link_hash.clone().into(),
                GetOptions::network(),
            )])?;
            delete_link(
                link.create_link_hash,
                GetOptions::default().with_strategy(strategy),
            )
        }
        None => Err(wasm_error!(WasmErrorInner::Guest(
            "Link does not exist".to_string()
        ))),
    }
}
