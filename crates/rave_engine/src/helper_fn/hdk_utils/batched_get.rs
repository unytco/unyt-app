//! Batched DHT reads, in bounded chunks, retrying a chunk that fails.
//!
//! An empty answer (`Ok(None)` or `Ok(vec![])`) is not proof of absence: Holochain also
//! returns one when no reachable peer holds the data yet. Treat it as "not seen", and
//! confirm an absence another way before acting on it.

use hdk::prelude::*;

/// Most requests one batched DHT read may have in flight at once.
///
/// `hdk::get` / `get_details` / `get_links` fan their whole input vector out as
/// concurrent authority requests, and a node that stores nothing reads it all over
/// the network. The serving conductor drops anything past its
/// `incoming_request_concurrency_limit` (default 4) without replying, so an over-wide
/// batch times out. The true bound is `MAX_BATCH * remote_agent_count` (default 3)
/// against that limit, so 4 is necessary but not sufficient — hence the retries too.
const MAX_BATCH: usize = 4;

/// Attempts before giving up.
///
/// Zero-arc agents read everything over the network, so they lean hardest on the
/// authority nodes serving those reads — and an authority at its request-concurrency
/// limit drops the surplus without replying, so the caller just times out. That
/// backlog drains fast, so a quick retry lands after it clears and succeeds: it
/// stabilizes the zero-arc experience and keeps a momentary overload from failing a
/// whole zome call. Only sustained overload keeps failing.
///
/// Retrying adds no ambiguity of its own: only an `Err` is retried, and an `Ok` is
/// returned untouched. The ambiguity is already in `Ok`, and this module's own docs say
/// what a caller may conclude from one.
const MAX_ATTEMPTS: usize = 3;

/// `hdk::get` for many hashes, in bounded chunks, retrying a chunk that fails.
///
/// Returns one entry per input, in input order — same contract as passing the
/// whole vector to `HDK.get` directly.
pub fn get_batched(inputs: Vec<GetInput>) -> ExternResult<Vec<Option<Record>>> {
    run_batched(inputs, |chunk| HDK.with(|hdk| hdk.borrow().get(chunk)))
}

/// `hdk::get_details` for many hashes, in bounded chunks, retrying a chunk that
/// fails. Returns one entry per input, in input order.
pub fn get_details_batched(inputs: Vec<GetInput>) -> ExternResult<Vec<Option<Details>>> {
    run_batched(inputs, |chunk| {
        HDK.with(|hdk| hdk.borrow().get_details(chunk))
    })
}

/// `hdk::get_links` for many queries, in bounded chunks, retrying a chunk that
/// fails. Returns one link set per input, in input order.
pub fn get_links_batched(inputs: Vec<GetLinksInput>) -> ExternResult<Vec<Vec<Link>>> {
    run_batched(inputs, |chunk| HDK.with(|h| h.borrow().get_links(chunk)))
}

/// One get_links with a retry — hdk::get_links has none of its own.
pub fn get_links_retried(query: LinkQuery, strategy: GetStrategy) -> ExternResult<Vec<Link>> {
    let mut attempt = 1;
    loop {
        match get_links(query.clone(), strategy) {
            Ok(found) => return Ok(found),
            Err(e) if attempt < MAX_ATTEMPTS => {
                crate::warn!(
                    "get_links: {query:?} failed on attempt {attempt}/{MAX_ATTEMPTS}, \
                     retrying: {e:?}"
                );
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

/// One get_details with a retry, for single-hash reads (e.g. walking an update chain).
pub fn get_details_one(
    hash: impl Into<AnyDhtHash>,
    options: GetOptions,
) -> ExternResult<Option<Details>> {
    let hash = hash.into();
    let mut attempt = 1;
    loop {
        match hdk::prelude::get_details(hash.clone(), options.clone()) {
            Ok(found) => return Ok(found),
            Err(e) if attempt < MAX_ATTEMPTS => {
                crate::warn!(
                    "get_details: {hash:?} failed on attempt {attempt}/{MAX_ATTEMPTS}, \
                     retrying: {e:?}"
                );
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

fn run_batched<I: Clone, T>(
    inputs: Vec<I>,
    call: impl Fn(Vec<I>) -> ExternResult<Vec<T>>,
) -> ExternResult<Vec<T>> {
    let mut out = Vec::with_capacity(inputs.len());
    for chunk in inputs.chunks(MAX_BATCH) {
        let mut attempt = 1;
        loop {
            match call(chunk.to_vec()) {
                Ok(results) => {
                    out.extend(results);
                    break;
                }
                Err(e) if attempt < MAX_ATTEMPTS => {
                    crate::warn!(
                        "batched get: chunk of {} failed on attempt {attempt}/{MAX_ATTEMPTS}, \
                         retrying: {e:?}",
                        chunk.len()
                    );
                    attempt += 1;
                }
                Err(e) => return Err(e),
            }
        }
    }
    Ok(out)
}
