pub mod payload;
pub mod tick;
pub mod worker;

use crate::CommonOpts;
use anyhow::{anyhow, bail, Context, Result};
use ed25519_dalek::VerifyingKey;
use ham::{
    compute_delay_ms, connect_with_backoff, install_shutdown_handler, is_connection_error,
    BackoffConfig, Ham, HamConfig, LairSigning, ShutdownRx,
};
use holochain_types::dna::{AgentPubKeyB64, DnaHashB64};
use holochain_types::prelude::CellId;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;
use tracing::{error, info, warn};
use worker::{check_url, is_lair_error, is_worker_transport_error, served_public_key_hex};

/// Consecutive failed ticks after which the daemon exits non-zero, so its supervisor restarts it.
const MAX_FAILED_TICKS: u32 = 5;

pub struct Options {
    pub worker_url: String,
    pub worker_pubkey_hex: String,
    /// Checked against the cell's DNA hash at start, when given.
    pub dna_hash: Option<String>,
    pub unit_index: String,
    pub run_interval_sec: Option<u64>,
}

fn lair_settings(value: &CommonOpts) -> Result<LairSigning> {
    value.ham_config()?.lair.ok_or_else(|| {
        anyhow!("voucher_payer signs worker requests through lair, and --allow-cap-grant-signing does not cover them")
    })
}

/// Signs worker requests as the cell's own agent key through lair, the way ham signs zome calls.
async fn lair_signer(lair: LairSigning, agent: &Ham) -> Result<worker::Signer> {
    let url = lair.connection_url.clone();
    let client = lair_keystore_api::ipc_keystore_connect(lair.connection_url, lair.passphrase)
        .await
        .map_err(|e| anyhow!("connecting to lair at {url}: {e}"))?;
    let pub32: [u8; 32] = agent
        .cell_id()
        .agent_pubkey()
        .get_raw_32()
        .try_into()
        .map_err(|_| anyhow!("agent key is not 32 bytes"))?;
    Ok(Arc::new(move |data: Vec<u8>| -> worker::SignFuture {
        let client = client.clone();
        Box::pin(async move {
            let sig = client
                .sign_by_pub_key(pub32.into(), None, Arc::from(data))
                .await
                .map_err(|e| anyhow!("lair signing: {e}"))?;
            Ok::<_, anyhow::Error>(*sig)
        })
    }))
}

/// Runs `attempt` until it succeeds, with ham's backoff between failures. `None` on shutdown.
/// (ham's `connect_with_backoff` is the same loop, for a `Ham` alone.)
async fn retry<T, F, Fut>(
    what: &str,
    attempt: F,
    backoff: &BackoffConfig,
    shutdown: &mut ShutdownRx,
) -> Option<T>
where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<T>>,
{
    let mut n: u32 = 0;
    loop {
        if *shutdown.borrow() {
            return None;
        }
        match attempt().await {
            Ok(t) => return Some(t),
            Err(e) => {
                let delay_ms = compute_delay_ms(n, backoff);
                warn!(attempt = n, delay_ms, error = %e, "{what} failed, retrying");
                n = n.saturating_add(1);
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
                    _ = shutdown.changed() => return None,
                }
            }
        }
    }
}

fn payer_for(opts: &Options) -> Result<tick::Payer> {
    let bytes: [u8; 32] = hex::decode(&opts.worker_pubkey_hex)
        .context("worker pubkey is not hex")?
        .try_into()
        .map_err(|_| anyhow!("worker pubkey must be 32 bytes of hex"))?;
    Ok(tick::Payer {
        unit_index: opts.unit_index.clone(),
        worker_pub: VerifyingKey::from_bytes(&bytes)?,
    })
}

/// A wrong DNA hash makes the worker refuse every request, and the payer reject every proposal.
fn check_dna_hash(cell: &str, flag: Option<&str>) -> Result<()> {
    match flag {
        Some(flag) if flag != cell => bail!(
            "--dna-hash {flag} is not the DNA hash of the app's cell ({cell}); refusing to start"
        ),
        _ => Ok(()),
    }
}

/// A wrong pinned key makes the payer reject every proposal on the ledger as an invalid
/// payload, and the app never resends a rejected payload.
fn check_public_key(served: &str, pinned: &str) -> Result<()> {
    if !served.eq_ignore_ascii_case(pinned) {
        bail!("the worker serves public key {served}, not the pinned --worker-pubkey-hex {pinned}; refusing to start");
    }
    Ok(())
}

/// The worker client signs as the cell's agent for the cell's DNA. A different cell after a
/// reconnect needs the start-up checks again, so the daemon exits and its supervisor restarts it.
fn check_same_cell(old: &CellId, new: &CellId) -> Result<()> {
    if old != new {
        warn!(old = ?old, new = ?new, "the app's cell changed across a reconnect; exiting");
        bail!("the app's cell or agent key changed across a reconnect");
    }
    Ok(())
}

fn worker_for(agent: &Ham, opts: &Options, signer: worker::Signer) -> Result<worker::WorkerClient> {
    let key = AgentPubKeyB64::from(agent.cell_id().agent_pubkey().clone());
    let dna = DnaHashB64::from(agent.cell_id().dna_hash().clone()).to_string();
    check_dna_hash(&dna, opts.dna_hash.as_deref())?;
    worker::WorkerClient::new(opts.worker_url.clone(), key.to_string(), dna, signer)
}

/// What the daemon does about a failed tick.
#[derive(Debug, PartialEq, Eq)]
enum Recovery {
    /// Connect to lair again and rebuild the signer.
    Lair,
    /// Connect to the conductor again.
    Conductor,
    /// Nothing: the next tick tries again.
    Wait,
}

/// Lair's errors are io kinds (`ConnectionAborted`, `BrokenPipe`) that ham's classifier also
/// reads as a lost conductor, so the signer's own context is checked first. A worker that
/// cannot be reached is nobody's to reconnect.
fn recovery(e: &anyhow::Error) -> Recovery {
    if is_lair_error(e) {
        Recovery::Lair
    } else if is_worker_transport_error(e) {
        Recovery::Wait
    } else if is_connection_error(e) {
        Recovery::Conductor
    } else {
        Recovery::Wait
    }
}

pub async fn voucher_payer(value: CommonOpts, opts: Options) -> Result<()> {
    check_url(&opts.worker_url)?;
    let payer = payer_for(&opts)?;
    check_public_key(
        &served_public_key_hex(&opts.worker_url).await?,
        &opts.worker_pubkey_hex,
    )?;
    match opts.run_interval_sec {
        None => {
            let agent = Ham::connect(value.ham_config()?).await?;
            let signer = lair_signer(lair_settings(&value)?, &agent).await?;
            let worker = worker_for(&agent, &opts, signer)?;
            let report = tick::run_once(&payer, &agent, &worker, chrono::Utc::now()).await?;
            println!("{report:#?}");
            Ok(())
        }
        Some(secs) => run_daemon(value, opts, payer, Duration::from_secs(secs)).await,
    }
}

async fn run_daemon(
    value: CommonOpts,
    opts: Options,
    payer: tick::Payer,
    interval: Duration,
) -> Result<()> {
    let mut shutdown = install_shutdown_handler();
    let backoff = BackoffConfig::default();
    let ham_cfg = value.ham_config()?;
    let lair = lair_settings(&value)?;

    let connect =
        || -> std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<Ham>> + Send>> {
            let cfg: HamConfig = ham_cfg.clone();
            Box::pin(async move { Ham::connect(cfg).await })
        };

    let Some(mut agent) = connect_with_backoff(connect, &backoff, &mut shutdown).await else {
        println!("Shutdown received before initial connect; exiting.");
        return Ok(());
    };
    let Some(mut signer) = retry(
        "connecting to lair",
        || lair_signer(lair.clone(), &agent),
        &backoff,
        &mut shutdown,
    )
    .await
    else {
        println!("Shutdown received before lair connect; exiting.");
        return Ok(());
    };
    let mut worker = worker_for(&agent, &opts, signer.clone())?;
    println!(
        "Paying voucher claims every {}s for worker {}. Press Ctrl-C or send SIGTERM to exit.",
        interval.as_secs(),
        opts.worker_url
    );

    let mut failed: u32 = 0;
    loop {
        if *shutdown.borrow() {
            break;
        }
        let pass = match agent.ping().await {
            Ok(()) => tick::run_once(&payer, &agent, &worker, chrono::Utc::now())
                .await
                .map(|r| info!(report = ?r, "tick done")),
            Err(e) => Err(e),
        };
        match pass {
            Ok(()) => failed = 0,
            Err(e) => {
                failed += 1;
                if failed >= MAX_FAILED_TICKS {
                    error!(failed, error = %e, "voucher payer ticks keep failing; exiting");
                    return Err(e.context(format!("{failed} ticks in a row failed")));
                }
                match recovery(&e) {
                    Recovery::Conductor => {
                        warn!(event = "ham.disconnected", error = %e);
                        let Some(reconnected) =
                            connect_with_backoff(connect, &backoff, &mut shutdown).await
                        else {
                            break;
                        };
                        check_same_cell(agent.cell_id(), reconnected.cell_id())?;
                        agent = reconnected;
                        worker = worker_for(&agent, &opts, signer.clone())?;
                    }
                    Recovery::Lair => {
                        // A lair restart leaves the old connection dead: connect again.
                        warn!(error = %e, "lair signing failed; reconnecting to lair");
                        match retry(
                            "connecting to lair",
                            || lair_signer(lair.clone(), &agent),
                            &backoff,
                            &mut shutdown,
                        )
                        .await
                        {
                            Some(fresh) => {
                                signer = fresh;
                                worker = worker_for(&agent, &opts, signer.clone())?;
                            }
                            None => break,
                        }
                    }
                    Recovery::Wait => {
                        warn!(
                            failed,
                            error = format!("{e:#}"),
                            "tick failed; trying again next interval"
                        );
                    }
                }
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(interval) => {}
            _ = shutdown.changed() => break,
        }
    }
    println!("Shutdown signal received; exiting.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c";

    fn options(worker_pubkey_hex: &str) -> Options {
        Options {
            worker_url: "https://vouchers.test".into(),
            worker_pubkey_hex: worker_pubkey_hex.into(),
            dna_hash: None,
            unit_index: "0".into(),
            run_interval_sec: None,
        }
    }

    #[test]
    fn payer_for_refuses_a_bad_key() {
        let bad_hex = payer_for(&options("zz")).err().unwrap();
        assert!(format!("{bad_hex:#}").contains("hex"), "{bad_hex:#}");
        let short = payer_for(&options("00")).err().unwrap();
        assert!(format!("{short:#}").contains("32 bytes"), "{short:#}");
        assert!(payer_for(&options(KEY)).is_ok());
    }

    #[test]
    fn checks_the_dna_hash_flag_against_the_cell() {
        assert!(check_dna_hash("uhC0kA", None).is_ok());
        assert!(check_dna_hash("uhC0kA", Some("uhC0kA")).is_ok());
        let e = check_dna_hash("uhC0kA", Some("uhC0kB")).unwrap_err();
        assert!(format!("{e}").contains("uhC0kB"), "{e}");
    }

    #[test]
    fn checks_the_served_public_key_against_the_pinned_one() {
        assert!(check_public_key(KEY, KEY).is_ok());
        assert!(check_public_key(KEY, &KEY.to_uppercase()).is_ok());
        assert!(check_public_key(&"00".repeat(32), KEY).is_err());
    }

    #[test]
    fn refuses_a_different_cell_after_a_reconnect() {
        use holochain_types::prelude::{AgentPubKey, DnaHash};
        let cell = |dna: u8, agent: u8| {
            CellId::new(
                DnaHash::from_raw_32(vec![dna; 32]),
                AgentPubKey::from_raw_32(vec![agent; 32]),
            )
        };
        assert!(check_same_cell(&cell(1, 1), &cell(1, 1)).is_ok());
        assert!(check_same_cell(&cell(1, 1), &cell(2, 1)).is_err());
        assert!(check_same_cell(&cell(1, 1), &cell(1, 2)).is_err());
    }

    /// The texts as they reach the daemon: lair's io kinds rendered by `one_err` as JSON
    /// under the signer's context, ham's conductor errors, and the worker client's.
    #[test]
    fn picks_the_recovery_for_each_failure() {
        for lair_text in [
            r#"{"error":"ConnectionAborted"}"#,
            r#"{"error":"BrokenPipe"}"#,
            r#"{"error":"TimedOut"}"#,
        ] {
            let e = anyhow!("lair signing: {lair_text}").context("lair signing");
            if !lair_text.contains("TimedOut") {
                assert!(
                    is_connection_error(&e),
                    "ham reads {e:#} as a lost conductor"
                );
            }
            assert_eq!(recovery(&e), Recovery::Lair, "{e:#}");
        }
        for conductor_text in [
            "Websocket closed: No connection",
            "Connection reset without closing handshake",
            "ResponderDropped",
        ] {
            let e = anyhow!(conductor_text).context("Failed to call zome");
            assert_eq!(recovery(&e), Recovery::Conductor, "{e:#}");
        }
        let worker = anyhow!("connection reset by peer").context("worker request");
        assert_eq!(recovery(&worker), Recovery::Wait);
        let refused =
            anyhow!("Source chain error: InvalidCommit error").context("Failed to call zome");
        assert_eq!(recovery(&refused), Recovery::Wait);
        let timeout = anyhow!("Websocket error: Timeout").context("Failed to call zome");
        assert_eq!(recovery(&timeout), Recovery::Wait);
    }
}
