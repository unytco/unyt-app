use anyhow::{anyhow, bail, Context, Result};
use base64::Engine;
use serde::Deserialize;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

pub type SignFuture = Pin<Box<dyn Future<Output = Result<[u8; 64]>> + Send>>;
pub type Signer = Arc<dyn Fn(Vec<u8>) -> SignFuture + Send + Sync>;

#[derive(Debug, Clone, Deserialize)]
pub struct Claim {
    pub claim_id: String,
    pub cert_id: String,
    pub agent_key: String,
    pub dna_hash: String,
    pub amount: String,
    pub status: String,
    pub accepted: Option<String>,
    pub expires_at: String,
    pub payload: String,
}

#[derive(Debug)]
pub enum WorkerReply {
    Claim(Claim),
    Ok,
    Error {
        code: String,
        message: String,
        status: u16,
    },
}

/// An error from signing a worker request through lair. `WorkerClient::call` adds the context.
pub fn is_lair_error(e: &anyhow::Error) -> bool {
    format!("{e:#}").contains("lair signing")
}

/// An error from the HTTP request to the worker itself, not from its answer.
pub fn is_worker_transport_error(e: &anyhow::Error) -> bool {
    format!("{e:#}").contains("worker request")
}

/// The worker is reached over TLS only, except on this machine for a local `wrangler dev`.
pub fn check_url(worker_url: &str) -> Result<()> {
    let url = url::Url::parse(worker_url).with_context(|| format!("--worker-url {worker_url}"))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        bail!("--worker-url must be https (http is allowed for localhost only): {worker_url}");
    }
    Ok(())
}

/// Follows no redirect: a signed request is for the configured origin alone.
fn http_client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}

/// `GET /v1/public-key`, as `public_key_hex`.
pub async fn served_public_key_hex(worker_url: &str) -> Result<String> {
    let url = format!("{}/v1/public-key", worker_url.trim_end_matches('/'));
    let value: serde_json::Value = http_client()?
        .get(&url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .with_context(|| format!("worker request GET {url}"))?
        .json()
        .await
        .with_context(|| format!("reading GET {url}"))?;
    value["public_key_hex"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| anyhow!("the worker's /v1/public-key answer has no public_key_hex: {value}"))
}

pub struct WorkerClient {
    pub url: String,
    pub agent_key: String,
    pub dna_hash: String,
    pub signer: Signer,
    http: reqwest::Client,
}

pub fn signed_lines(
    agent_key: &str,
    dna_hash: &str,
    timestamp: &str,
    action: &str,
    claim_id: &str,
    detail: &str,
) -> String {
    [
        "unyt-voucher-agent-v1",
        agent_key,
        dna_hash,
        timestamp,
        action,
        claim_id,
        detail,
    ]
    .join("\n")
}

impl WorkerClient {
    pub fn new(url: String, agent_key: String, dna_hash: String, signer: Signer) -> Result<Self> {
        check_url(&url)?;
        Ok(Self {
            url: url.trim_end_matches('/').to_string(),
            agent_key,
            dna_hash,
            signer,
            http: http_client()?,
        })
    }

    pub async fn public_key_hex(&self) -> Result<String> {
        served_public_key_hex(&self.url).await
    }

    pub async fn call(&self, action: &str, claim_id: &str, detail: &str) -> Result<WorkerReply> {
        let timestamp = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let text = signed_lines(
            &self.agent_key,
            &self.dna_hash,
            &timestamp,
            action,
            claim_id,
            detail,
        );
        let sig = (self.signer)(text.into_bytes())
            .await
            .context("lair signing")?;
        let body = serde_json::json!({
            "agent_key": self.agent_key, "dna_hash": self.dna_hash, "timestamp": timestamp,
            "action": action, "claim_id": claim_id, "detail": detail,
            "signature": base64::engine::general_purpose::STANDARD.encode(sig),
        });
        let res = self
            .http
            .post(format!("{}/v1/agent/claims/{action}", self.url))
            .json(&body)
            .send()
            .await
            .context("worker request")?;
        let status = res.status().as_u16();
        let value: serde_json::Value = res.json().await.unwrap_or(serde_json::Value::Null);
        if let Some(err) = value.get("error") {
            return Ok(WorkerReply::Error {
                code: err["code"].as_str().unwrap_or("unknown").to_string(),
                message: err["message"].as_str().unwrap_or("").to_string(),
                status,
            });
        }
        if status >= 400 {
            return Err(anyhow!("worker answered {status} without an error body"));
        }
        if let Some(claim) = value.get("claim") {
            return Ok(WorkerReply::Claim(
                serde_json::from_value(claim.clone()).context("claim shape")?,
            ));
        }
        Ok(WorkerReply::Ok)
    }
}

#[cfg(test)]
mod tests {
    use super::{check_url, is_lair_error, is_worker_transport_error, signed_lines};
    use anyhow::anyhow;

    #[test]
    fn signs_the_agent_lines_in_order() {
        assert_eq!(
            signed_lines("uhCAkA", "uhC0kB", "2026-10-15T00:00:00.000Z", "accept", "clm-1", "uhCkkP"),
            "unyt-voucher-agent-v1\nuhCAkA\nuhC0kB\n2026-10-15T00:00:00.000Z\naccept\nclm-1\nuhCkkP"
        );
    }

    #[test]
    fn requires_https_except_on_this_machine() {
        assert!(check_url("https://vouchers.holo.host").is_ok());
        assert!(check_url("https://vouchers.holo.host/").is_ok());
        assert!(check_url("http://localhost:8787").is_ok());
        assert!(check_url("http://127.0.0.1:8787").is_ok());
        assert!(check_url("http://vouchers.holo.host").is_err());
        assert!(check_url("ftp://vouchers.holo.host").is_err());
        assert!(check_url("vouchers.holo.host").is_err());
    }

    #[test]
    fn tells_lair_and_worker_transport_errors_apart() {
        // Lair's error is an io kind rendered as JSON, which ham reads as a lost conductor.
        let lair = anyhow::Error::msg(r#"lair signing: {"error":"ConnectionAborted"}"#)
            .context("lair signing");
        assert!(is_lair_error(&lair));
        assert!(!is_worker_transport_error(&lair));
        let worker = anyhow!("connection reset by peer").context("worker request");
        assert!(is_worker_transport_error(&worker));
        assert!(!is_lair_error(&worker));
        assert!(!is_lair_error(&anyhow!("Websocket closed")));
    }
}
