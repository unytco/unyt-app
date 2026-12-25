//! Signs the requests the app sends to the HoloFuel voucher service.

use crate::consts::APP_ID_PREFIX;
use crate::joining::{check_current_timestamp, MOCK_AGENT_KEY, MOCK_DNA_HASH};
use chrono::{DateTime, TimeDelta, Utc};
use holochain::conductor::api::{AppInfo, CellInfo};
use holochain::prelude::{AppStatus, CellId};
use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;
use tauri_plugin_holochain::{HolochainExt, Runtime};

/// The voucher service refuses a timestamp more than 5 minutes from its own clock.
const VOUCHER_TIMESTAMP_TOLERANCE: TimeDelta = TimeDelta::seconds(300);

/// The fields of a voucher service request the UI supplies. The agent key and DNA hash
/// come from the network's own cell, so a request is signed only by the agent it names.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum VoucherRequest {
    List {
        email: String,
        timestamp: String,
    },
    Claim {
        email: String,
        timestamp: String,
        voucher_id: String,
        amount: String,
        request_id: String,
    },
}

impl VoucherRequest {
    fn timestamp(&self) -> &str {
        match self {
            Self::List { timestamp, .. } | Self::Claim { timestamp, .. } => timestamp,
        }
    }

    /// The text the service verifies: a version line, the agent key, the DNA hash, then
    /// this request's fields, one per line, with no line feed at the end.
    fn signed_text(&self, agent_key: &str, dna_hash: &str) -> String {
        let lines: Vec<&str> = match self {
            Self::List { email, timestamp } => {
                vec![
                    "unyt-voucher-list-v1",
                    agent_key,
                    dna_hash,
                    email,
                    timestamp,
                ]
            }
            Self::Claim {
                email,
                timestamp,
                voucher_id,
                amount,
                request_id,
            } => vec![
                "unyt-voucher-claim-v1",
                agent_key,
                dna_hash,
                email,
                timestamp,
                voucher_id,
                amount,
                request_id,
            ],
        };
        lines.join("\n")
    }

    /// Refuses a field the line format cannot carry, so the text signed always has exactly
    /// the lines its version names, and a timestamp that is not the current time.
    fn check(&self, now: DateTime<Utc>) -> Result<(), String> {
        let fields: Vec<&str> = match self {
            Self::List { email, timestamp } => vec![email, timestamp],
            Self::Claim {
                email,
                timestamp,
                voucher_id,
                amount,
                request_id,
            } => vec![email, timestamp, voucher_id, amount, request_id],
        };
        if fields
            .iter()
            .any(|field| field.is_empty() || field.contains(['\n', '\r']))
        {
            return Err("A voucher request field is empty or spans more than one line".to_string());
        }
        check_current_timestamp(self.timestamp(), now, VOUCHER_TIMESTAMP_TOLERANCE)
    }
}

/// [`sign_voucher_request`]'s result: the agent key and DNA hash the text was signed with,
/// which the request body must carry exactly, and the signature.
#[derive(Serialize)]
pub struct SignVoucherRequestResult {
    pub agent_key: String,
    pub dna_hash: String,
    /// The raw 64-byte Ed25519 signature, base64-encoded (standard alphabet, padded).
    pub signature: String,
}

fn alliance_cell_id(app: &AppInfo) -> Option<CellId> {
    match app.cell_info.get("alliance")?.first()? {
        CellInfo::Provisioned(cell) => Some(cell.cell_id.clone()),
        _ => None,
    }
}

/// The cell of `requested` a window may act as: a Unyt network, the one the calling window has
/// open, enabled, with a provisioned `alliance` cell. Each item of `apps` is
/// `(installed_app_id, is_enabled, alliance cell)`; `open` is the app the window is bound to.
fn open_network_cell<'a>(
    apps: impl IntoIterator<Item = (&'a str, bool, Option<CellId>)>,
    requested: &str,
    open: Option<&str>,
) -> Result<CellId, String> {
    if !requested.starts_with(APP_ID_PREFIX) {
        return Err(format!("{requested} is not a Unyt network"));
    }
    if open != Some(requested) {
        return Err(format!(
            "{requested} is not the network this window has open"
        ));
    }
    let (_, enabled, alliance) = apps
        .into_iter()
        .find(|(id, _, _)| *id == requested)
        .ok_or_else(|| format!("No network {requested} is installed"))?;
    if !enabled {
        return Err(format!("The network {requested} is not enabled"));
    }
    alliance.ok_or_else(|| format!("The network {requested} has no provisioned alliance cell"))
}

pub(crate) async fn window_network(
    webview: &WebviewWindow,
    installed_app_id: &str,
) -> Result<(Runtime, CellId), String> {
    let holochain = webview.holochain().map_err(|e| format!("{e:?}"))?;
    let open = holochain.bound_app(webview.label());
    let runtime = holochain.runtime();
    let apps = runtime.list_apps().await.map_err(|e| format!("{e:?}"))?;
    let cell_id = open_network_cell(
        apps.iter().map(|app| {
            (
                app.installed_app_id.as_str(),
                matches!(app.status, AppStatus::Enabled),
                alliance_cell_id(app),
            )
        }),
        installed_app_id,
        open.as_deref(),
    )?;
    Ok((runtime, cell_id))
}

/// Sign a voucher service request with the agent key of the network `installed_app_id`, which
/// must be the network the calling window has open.
#[tauri::command]
pub async fn sign_voucher_request(
    webview: WebviewWindow,
    installed_app_id: String,
    request: VoucherRequest,
) -> Result<SignVoucherRequestResult, String> {
    use base64::Engine;

    request.check(Utc::now())?;

    if crate::runtime::mock::is_mock_runtime() {
        return Ok(SignVoucherRequestResult {
            agent_key: MOCK_AGENT_KEY.to_string(),
            dna_hash: MOCK_DNA_HASH.to_string(),
            signature: base64::engine::general_purpose::STANDARD.encode([0u8; 64]),
        });
    }

    let (runtime, cell_id) = window_network(&webview, &installed_app_id).await?;
    let agent_key = format!("{}", cell_id.agent_pubkey());
    let dna_hash = format!("{}", cell_id.dna_hash());
    let signature = runtime
        .sign_payload(
            cell_id.agent_pubkey().clone(),
            request.signed_text(&agent_key, &dna_hash).into_bytes(),
        )
        .await
        .map_err(|e| format!("{e:?}"))?;

    Ok(SignVoucherRequestResult {
        agent_key,
        dna_hash,
        signature: base64::engine::general_purpose::STANDARD.encode(signature),
    })
}

#[cfg(test)]
mod tests {
    use super::{open_network_cell, VoucherRequest};
    use crate::consts::APP_ID_PREFIX;
    use chrono::{DateTime, TimeDelta, Utc};
    use holochain::prelude::{AgentPubKey, CellId, DnaHash};

    const AGENT_KEY: &str = "uhCAkexampleagentkey";
    const DNA_HASH: &str = "uhC0kexamplednahash";

    fn now() -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-10-13T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc)
    }

    fn list(email: &str, timestamp: &str) -> VoucherRequest {
        VoucherRequest::List {
            email: email.into(),
            timestamp: timestamp.into(),
        }
    }

    fn claim(amount: &str) -> VoucherRequest {
        VoucherRequest::Claim {
            email: "user@example.com".into(),
            timestamp: "2026-10-13T12:00:00.000Z".into(),
            voucher_id: "cert-000123".into(),
            amount: amount.into(),
            request_id: "6f1c2e0a-8d2b-4f5e-9a51-3c7d2b1e4f60".into(),
        }
    }

    #[test]
    fn a_list_request_signs_the_spec_lines() {
        assert_eq!(
            list("user@example.com", "2026-10-13T12:00:00.000Z").signed_text(AGENT_KEY, DNA_HASH),
            "unyt-voucher-list-v1\nuhCAkexampleagentkey\nuhC0kexamplednahash\n\
             user@example.com\n2026-10-13T12:00:00.000Z"
        );
    }

    #[test]
    fn a_claim_request_signs_the_spec_lines() {
        assert_eq!(
            claim("250").signed_text(AGENT_KEY, DNA_HASH),
            "unyt-voucher-claim-v1\nuhCAkexampleagentkey\nuhC0kexamplednahash\n\
             user@example.com\n2026-10-13T12:00:00.000Z\ncert-000123\n250\n\
             6f1c2e0a-8d2b-4f5e-9a51-3c7d2b1e4f60"
        );
    }

    #[test]
    fn a_current_request_is_signed() {
        assert_eq!(
            list("user@example.com", "2026-10-13T12:04:59Z").check(now()),
            Ok(())
        );
        assert_eq!(claim("250").check(now()), Ok(()));
    }

    #[test]
    fn a_field_that_would_add_or_drop_a_line_is_refused() {
        for request in [
            list("", "2026-10-13T12:00:00.000Z"),
            list(
                "user@example.com\nunyt-voucher-claim-v1",
                "2026-10-13T12:00:00.000Z",
            ),
            list("user@example.com\r", "2026-10-13T12:00:00.000Z"),
            claim(""),
            claim("250\n"),
        ] {
            assert!(request.check(now()).is_err());
        }
    }

    #[test]
    fn a_stale_or_future_timestamp_is_refused() {
        for timestamp in [
            (now() - TimeDelta::seconds(301)).to_rfc3339(),
            (now() + TimeDelta::seconds(301)).to_rfc3339(),
            "hello".into(),
        ] {
            assert!(list("user@example.com", &timestamp).check(now()).is_err());
        }
    }

    #[test]
    fn the_command_takes_a_list_or_a_claim_and_nothing_else() {
        let request = |value: serde_json::Value| serde_json::from_value::<VoucherRequest>(value);
        assert!(matches!(
            request(serde_json::json!({ "kind": "list", "email": "a@b", "timestamp": "t" })),
            Ok(VoucherRequest::List { .. })
        ));
        assert!(matches!(
            request(serde_json::json!({
                "kind": "claim", "email": "a@b", "timestamp": "t",
                "voucher_id": "v", "amount": "1", "request_id": "r"
            })),
            Ok(VoucherRequest::Claim { .. })
        ));
        assert!(
            request(serde_json::json!({ "kind": "claim", "email": "a@b", "timestamp": "t" }))
                .is_err()
        );
        assert!(
            request(serde_json::json!({ "kind": "sign", "email": "a@b", "timestamp": "t" }))
                .is_err()
        );
    }

    fn cell(seed: u8) -> CellId {
        CellId::new(
            DnaHash::from_raw_36(vec![seed; 36]),
            AgentPubKey::from_raw_36(vec![seed; 36]),
        )
    }

    /// A Unyt network, as `list_apps` would name it.
    fn ours(name: &str) -> String {
        format!("{APP_ID_PREFIX}-{name}-1.0.0")
    }

    #[test]
    fn signs_for_the_open_enabled_unyt_network_with_its_alliance_cell() {
        let open = ours("holofuel");
        let other = ours("other");
        let apps = [
            (other.as_str(), true, Some(cell(2))),
            (open.as_str(), true, Some(cell(1))),
        ];
        assert_eq!(open_network_cell(apps, &open, Some(&open)), Ok(cell(1)));
    }

    #[test]
    fn refuses_an_app_that_is_not_a_unyt_network() {
        let apps = [("some-other-app", true, Some(cell(1)))];
        assert_eq!(
            open_network_cell(apps, "some-other-app", Some("some-other-app")),
            Err("some-other-app is not a Unyt network".to_string())
        );
    }

    #[test]
    fn refuses_a_network_the_window_does_not_have_open() {
        let open = ours("holofuel");
        let other = ours("other");
        let apps = [
            (open.as_str(), true, Some(cell(1))),
            (other.as_str(), true, Some(cell(2))),
        ];
        assert_eq!(
            open_network_cell(apps.clone(), &other, Some(&open)),
            Err(format!("{other} is not the network this window has open"))
        );
        assert_eq!(
            open_network_cell(apps, &open, None),
            Err(format!("{open} is not the network this window has open"))
        );
    }

    #[test]
    fn refuses_a_network_that_is_not_installed() {
        let open = ours("holofuel");
        let other = ours("other");
        let apps = [(other.as_str(), true, Some(cell(2)))];
        assert_eq!(
            open_network_cell(apps, &open, Some(&open)),
            Err(format!("No network {open} is installed"))
        );
    }

    #[test]
    fn refuses_a_disabled_network() {
        let open = ours("holofuel");
        let apps = [(open.as_str(), false, Some(cell(1)))];
        assert_eq!(
            open_network_cell(apps, &open, Some(&open)),
            Err(format!("The network {open} is not enabled"))
        );
    }

    #[test]
    fn refuses_a_network_with_no_provisioned_alliance_cell() {
        let open = ours("holofuel");
        let apps = [(open.as_str(), true, None)];
        assert_eq!(
            open_network_cell(apps, &open, Some(&open)),
            Err(format!(
                "The network {open} has no provisioned alliance cell"
            ))
        );
    }
}
