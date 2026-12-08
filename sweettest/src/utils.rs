use crate::definition_window::definition_in_force;
use crate::zome_call_trait::TransactorZomeCalls;
use anyhow::{Context, Result};
use holochain::prelude::*;
use rave_engine::types::{entries::*, *};
use serde_json::json;
use std::time::{Duration, Instant};

/// The one recipe for a successor (v2/v3/…) `DnaFile`: bundle + optional
/// properties + network seed. `UnytAgent::install_v2_on_same_conductor`
/// installs exactly this, and tests that need the successor's `DnaHash`
/// *before* any cell exists (a close binds `target_dna_hash ∈
/// upgrade_targets`) derive it from the same call — if the recipes could
/// drift (an extra modifier, an encoding tweak), the close would bind to a
/// hash that is not the installed cell and fail far from the cause.
pub async fn successor_dna_file(
    dna_path: &std::path::Path,
    dna_properties: Option<&serde_json::Value>,
    network_seed: &str,
) -> Result<DnaFile> {
    let mut dna = holochain::sweettest::SweetDnaFile::from_bundle(dna_path)
        .await
        .context("Failed to load successor DNA bundle")?;
    if let Some(props) = dna_properties {
        let props_bytes =
            UnsafeBytes::from(rmp_serde::to_vec(props).context("Failed to encode DNA properties")?)
                .into();
        dna = dna.with_properties(props_bytes).await;
    }
    Ok(dna.with_network_seed(network_seed.to_string()).await)
}

pub fn setup_logger() {
    let _ = env_logger::builder()
        .is_test(true)
        .filter_module("sweettest", log::LevelFilter::Debug)
        .filter_module("rave_updater", log::LevelFilter::Debug)
        .filter_level(log::LevelFilter::Error) // Show only warnings from other modules
        .try_init();
}

/// Bounded budget for any single `holochain::sweettest::await_consistency`
/// call wrapped by the sweettest harness. Past this, the wrapper returns a
/// descriptive `anyhow::Error` instead of letting the underlying future
/// hang indefinitely. An upper bound, not a sleep — sized for the largest
/// fixture (migration_full_flow's 7 conductors: backbone + 3 notaries + 2
/// clients), where 30s proved too tight for initial convergence.
pub const AWAIT_CONSISTENCY_TIMEOUT: Duration = Duration::from_secs(60);

/// Default per-probe overall budget for `await_value_visible` retries.
/// Used by zero-arc visibility verification at end of `setup_test_env`.
pub const AWAIT_VISIBLE_DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

/// Initial backoff between probes in `await_value_visible`; doubles up to
/// a 2s cap on each successive miss.
pub const AWAIT_VISIBLE_INITIAL_BACKOFF: Duration = Duration::from_millis(250);

/// Maximum backoff between probes in `await_value_visible`.
pub const AWAIT_VISIBLE_MAX_BACKOFF: Duration = Duration::from_secs(2);

/// Poll `probe` until it returns `Ok(value)`, retrying on `Err` with
/// exponential backoff (capped at [`AWAIT_VISIBLE_MAX_BACKOFF`]). Fails
/// with a descriptive error naming `label`, the elapsed window, and the
/// most recent inner error when the budget is exhausted.
///
/// Use for "wait until this agent can see X" assertions in zero-arc
/// tests and in the harness's own visibility-verification step. The
/// probe MUST be idempotent — it will be re-run on every retry.
pub async fn await_value_visible<T, F, Fut>(
    label: &str,
    timeout: Duration,
    mut probe: F,
) -> Result<T>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T>>,
{
    let start = Instant::now();
    let mut backoff = AWAIT_VISIBLE_INITIAL_BACKOFF;
    let mut attempt: u32 = 0;

    loop {
        attempt += 1;
        match probe().await {
            Ok(value) => {
                log::debug!(
                    "await_value_visible: {label} resolved on attempt {attempt} after {:?}",
                    start.elapsed()
                );
                return Ok(value);
            }
            Err(e) => {
                let elapsed = start.elapsed();
                log::debug!(
                    "await_value_visible: {label} attempt {attempt} failed at {elapsed:?} \
                     (will retry in {backoff:?}): {e}"
                );
                if elapsed + backoff >= timeout {
                    return Err(anyhow::anyhow!(
                        "await_value_visible: {label} never resolved within {timeout:?} \
                         ({attempt} attempts, last error: {e})"
                    ));
                }
                tokio::time::sleep(backoff).await;
                backoff = (backoff * 2).min(AWAIT_VISIBLE_MAX_BACKOFF);
            }
        }
    }
}
/// Get the current timestamp in microseconds
pub fn get_timestamp() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("Time went backwards");
    (duration.as_secs() * 1_000_000 + duration.subsec_micros() as u64) as i64
}

/// Calculate expiration date (current time + minutes in microseconds)
pub fn expiration_date(minutes: i64) -> i64 {
    let now = get_timestamp();
    let microseconds_to_add = minutes * 60 * 1_000_000;
    now + microseconds_to_add
}

/// Helper function to perform a complete transaction flow (parked spend -> execute -> collect)
pub async fn transact(
    smart_agreement: ActionHash,
    spender: &crate::unyt_agent::UnytAgent,
    executor: &crate::unyt_agent::UnytAgent,
    receiver: &crate::unyt_agent::UnytAgent,
    amount: UnitMap,
    lane_definitions: Vec<ActionHash>,
) -> Result<()> {
    // Spender creates parked spend
    let spender_payload = json!({});

    let parked_spend_input = CreateParkedSpendInput {
        ea_id: smart_agreement.clone(),
        executor: Some(executor.pubkey.clone()),
        ct_role_id: None,
        amount,
        spender_payload,
        lane_definitions: lane_definitions.clone(),
    };

    spender.create_parked_spend(parked_spend_input).await?;
    // Executor gets requests to execute
    let requests = executor.get_requests_to_execute_agreements().await?.result;
    // Execute RAVE
    let executor_inputs = json!({
        "receiver": receiver.pubkey.to_string(),
    });

    let rave_execute_input = RAVEExecuteInputs {
        executor_inputs,
        ea_id: requests[0].id.clone().into(),
        links: vec![],
        global_definition: definition_in_force(executor).await?,
        lane_definitions,
        strategy: Default::default(),
    };

    executor.execute_rave(rave_execute_input).await?.expect();

    // Receiver gets incoming raves
    let incoming_raves = receiver.get_incoming_raves().await?.expect();

    // Receiver collects from rave
    receiver
        .create_receipt_from_rave(&incoming_raves[0].clone().id)
        .await?
        .expect();

    Ok(())
}

/// Unwrap the `GroupedParked` envelope that the parked-request listing externs
/// (`get_requests_to_execute_agreements`, `get_sorted_requests_to_spend`, ...)
/// wrap each agreement's transactions in. Panics with a readable message when
/// the transaction is any other shape — test-only convenience.
pub fn expect_grouped_parked(tx: &Transaction) -> &[Transaction] {
    match &tx.details {
        TransactionDetails::GroupedParked {
            attached_transactions,
            ..
        } => attached_transactions,
        other => panic!("expected a GroupedParked envelope, got {other:?}"),
    }
}

/// Assert `result` is an `Err` whose debug rendering contains `fragment` —
/// pinning that the refusal came from the NAMED guard, not from an unrelated
/// failure (transport, missing definitions, ...) on the same call path. Use a
/// fragment unique to the guard's message; fall back to a plain `is_err()`
/// where the refusal text is `GetStrategy`-dependent and not deterministic.
pub fn assert_refused<T>(result: Result<T>, fragment: &str, context: &str) {
    match result {
        Ok(_) => panic!("{context}: expected a refusal, got Ok"),
        Err(e) => {
            let rendered = format!("{e:?}");
            assert!(
                rendered.contains(fragment),
                "{context}: refused for the wrong reason — expected message \
                 containing {fragment:?}, got: {rendered}"
            );
        }
    }
}

/// Wait until one bridged network has settled, including the env's own cells plus the
/// bridge server's cell on that network.
pub async fn sync_network(
    agent: &crate::unyt_agent::UnytAgent,
    bridge: &crate::zome_call_manager::ZomeCallManager<'_>,
) {
    let mut cells: Vec<holochain::sweettest::SweetCell> = agent
        .topology
        .full_arc_nodes
        .iter()
        .map(|c| c.as_ref().clone())
        .collect();
    cells.push(bridge.cell.clone());
    holochain::sweettest::await_consistency(&cells)
        .await
        .unwrap_or_else(|e| {
            panic!(
                "sync_network: {} cells on this network never synced \
                 (agent {}, bridge {}): {e:?}",
                cells.len(),
                agent.pubkey,
                bridge.pubkey,
            )
        });
}
