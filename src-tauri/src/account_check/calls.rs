use std::collections::HashMap;
use std::future::Future;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use holochain::prelude::*;
use rave_engine::types::ext_types::{AgentSlice, ChainStanding, GetAgentSummaryInput};
use serde::de::DeserializeOwned;

use super::verdict::{from_network, held_here, verdict, HeadRead, Verdict};

pub const CALL_TIMEOUT: Duration = Duration::from_secs(20);
const ZOME: &str = "transactor";

pub trait ZomeCaller: Sync {
    fn call(&self, params: ZomeCallParams)
        -> impl Future<Output = Result<ExternIO, String>> + Send;
}

#[derive(Default)]
pub struct FirstSeqs(Mutex<HashMap<CellId, u32>>);

impl FirstSeqs {
    fn get(&self, cell_id: &CellId) -> Option<u32> {
        let seqs = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        seqs.get(cell_id).copied()
    }

    pub(super) fn keep(&self, cell_id: &CellId, first_seq: Option<u32>) {
        if let Some(first_seq) = first_seq {
            let mut seqs = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            seqs.entry(cell_id.clone()).or_insert(first_seq);
        }
    }
}

/// The input of the extern `hdk_get_details`. The type lives in the coordinator crate.
#[derive(Debug, serde::Serialize)]
struct GetInput {
    hash: AnyDhtHash,
    option: GetOptions,
}

/// The agent of the cell calls its own cell, so the call needs no capability grant.
pub fn call_params(
    cell_id: &CellId,
    fn_name: &str,
    payload: ExternIO,
) -> Result<ZomeCallParams, String> {
    let (nonce, expires_at) =
        holochain_nonce::fresh_nonce(Timestamp::now()).map_err(|e| e.to_string())?;
    Ok(ZomeCallParams {
        provenance: cell_id.agent_pubkey().clone(),
        cell_id: cell_id.clone(),
        zome_name: ZOME.into(),
        fn_name: fn_name.into(),
        cap_secret: None,
        payload,
        nonce,
        expires_at,
    })
}

pub(crate) async fn call<O: DeserializeOwned + std::fmt::Debug>(
    caller: &impl ZomeCaller,
    cell_id: &CellId,
    fn_name: &str,
    input: impl serde::Serialize + std::fmt::Debug,
) -> Result<O, String> {
    let payload = ExternIO::encode(input).map_err(|e| format!("{fn_name}: {e}"))?;
    let params = call_params(cell_id, fn_name, payload)?;
    let output = tokio::time::timeout(CALL_TIMEOUT, caller.call(params))
        .await
        .map_err(|_| format!("{fn_name}: no answer in {} s", CALL_TIMEOUT.as_secs()))?
        .map_err(|e| format!("{fn_name}: {e}"))?;
    output.decode().map_err(|e| format!("{fn_name}: {e}"))
}

/// The old-copy check of one network. Rows 5 and 6 compare with the first local sequence
/// number that `first_seqs` keeps for the cell. `Err` is row 2: a call failed.
pub async fn network_verdict(
    caller: &impl ZomeCaller,
    cell_id: &CellId,
    first_seqs: &FirstSeqs,
) -> Result<Verdict, String> {
    let agent = cell_id.agent_pubkey();
    let summary_input = GetAgentSummaryInput {
        agent: agent.clone(),
        get_strategy: None,
    };
    // The read is kept as it answers, so an attempt that fails or is cut later still sets it.
    // Only the summary ends the join early, so row 1 never waits for the network, and a
    // failed standing call waits for row 1.
    let summary = async {
        let summary = call::<AgentSlice>(caller, cell_id, "get_agent_summary", summary_input);
        let summary = summary.await.map_err(Err)?;
        first_seqs.keep(cell_id, summary.action_seq);
        summary.action_seq.ok_or(Ok(Verdict::Conflict))
    };
    let standing = async {
        let standing = call::<ChainStanding>(caller, cell_id, "get_chain_standing", agent.clone());
        Ok(standing.await)
    };
    let standing = match tokio::try_join!(summary, standing) {
        Ok((_, standing)) => standing?,
        Err(answer) => return answer,
    };
    match verdict(first_seqs.get(cell_id), &standing.status) {
        Ok(verdict) => Ok(verdict),
        Err(HeadRead::FromNetwork { head, first_seq }) => {
            let details = head_details(caller, cell_id, head, GetOptions::network()).await?;
            Ok(from_network(details.as_ref(), agent, first_seq))
        }
        Err(HeadRead::HeldHere(head)) => {
            let details = head_details(caller, cell_id, head, GetOptions::local()).await?;
            Ok(held_here(details.is_some()))
        }
    }
}

async fn head_details(
    caller: &impl ZomeCaller,
    cell_id: &CellId,
    head: &ActionHash,
    option: GetOptions,
) -> Result<Option<Details>, String> {
    let input = GetInput {
        hash: head.clone().into(),
        option,
    };
    call(caller, cell_id, "hdk_get_details", input).await
}
