use base64::Engine;
use chrono::{DateTime, TimeDelta, Utc};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use rave_engine::types::UnitMap;
use serde::Deserialize;
use zfuel::fuel::ZFuel;

/// How long before its `expires_at` a claim stops being paid. The worker refuses to accept a
/// claim past `expires_at` by its own clock, so this covers clock skew and a slow tick.
pub const EXPIRY_MARGIN: TimeDelta = TimeDelta::minutes(5);

#[derive(Debug, Clone, Deserialize)]
pub struct Payload {
    pub claim_id: String,
    pub cert_id: String,
    pub agent_key: String,
    pub amount: String,
    pub unit_index: String,
    pub created_at: String,
    pub expires_at: String,
    pub sig: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PayloadError {
    NotBase64,
    NotJson,
    MissingField,
    BadSignature,
}

/// Why a payment request does not match the claim its payload names.
#[derive(Debug, PartialEq, Eq)]
pub enum Mismatch {
    /// Another agent sent the claim's payload.
    NotTheClaimant(String),
    /// The claim is past, or within `EXPIRY_MARGIN` of, its `expires_at`.
    Expired(String),
    /// The claimant asked for another unit or amount than the claim's.
    Terms(String),
}

impl Mismatch {
    pub fn reason(&self) -> &str {
        match self {
            Self::NotTheClaimant(r) | Self::Expired(r) | Self::Terms(r) => r,
        }
    }
}

pub fn decode_payload(note: &str, worker_pub: &VerifyingKey) -> Result<Payload, PayloadError> {
    let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let bytes = b64.decode(note).map_err(|_| PayloadError::NotBase64)?;
    let p: Payload = serde_json::from_slice(&bytes).map_err(|_| PayloadError::NotJson)?;
    let text = [
        &p.claim_id,
        &p.cert_id,
        &p.agent_key,
        &p.amount,
        &p.unit_index,
        &p.created_at,
        &p.expires_at,
    ]
    .iter()
    .map(|s| s.as_str())
    .collect::<Vec<_>>()
    .join("\n");
    let sig_bytes = b64.decode(&p.sig).map_err(|_| PayloadError::BadSignature)?;
    let sig = Signature::from_slice(&sig_bytes).map_err(|_| PayloadError::BadSignature)?;
    worker_pub
        .verify(text.as_bytes(), &sig)
        .map_err(|_| PayloadError::BadSignature)?;
    Ok(p)
}

/// Whether the request matches the claim its payload names: sent by the claimant, in time,
/// and for the payload's unit and amount. Whether the payload's unit is the one this payer
/// pays is the caller's check: that is the payer's configuration, not the request.
pub fn check_proposal(
    p: &Payload,
    creator: &str,
    amount: &UnitMap,
    now: DateTime<Utc>,
) -> Result<(), Mismatch> {
    if p.agent_key != creator {
        return Err(Mismatch::NotTheClaimant(format!(
            "payload names {} but the request came from {creator}",
            p.agent_key
        )));
    }
    let expires = DateTime::parse_from_rfc3339(&p.expires_at)
        .map_err(|e| Mismatch::Terms(format!("expires_at: {e}")))?;
    if expires <= now + EXPIRY_MARGIN {
        return Err(Mismatch::Expired(format!(
            "the claim expires at {}",
            p.expires_at
        )));
    }
    let mut entries: Vec<(&String, &ZFuel)> = amount.iter().collect();
    if entries.len() != 1 {
        return Err(Mismatch::Terms(
            "the request must carry exactly one unit".into(),
        ));
    }
    let (unit, value) = entries.remove(0);
    if *unit != p.unit_index {
        return Err(Mismatch::Terms(format!(
            "the request is in unit {unit}, not the claim's unit {}",
            p.unit_index
        )));
    }
    let expected: ZFuel = p
        .amount
        .parse()
        .map_err(|e| Mismatch::Terms(format!("payload amount: {e:?}")))?;
    if *value != expected {
        return Err(Mismatch::Terms(format!(
            "the request asks {value} but the claim is for {expected}"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use ed25519_dalek::{Signer, SigningKey};
    use rave_engine::types::UnitMap;

    fn signed_note(sk: &SigningKey, fields: &[(&str, &str)]) -> String {
        let text = fields
            .iter()
            .map(|(_, v)| *v)
            .collect::<Vec<_>>()
            .join("\n");
        let sig = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(sk.sign(text.as_bytes()).to_bytes());
        let mut obj = serde_json::Map::new();
        for (k, v) in fields {
            obj.insert(k.to_string(), serde_json::Value::String(v.to_string()));
        }
        obj.insert("sig".into(), serde_json::Value::String(sig));
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::Value::Object(obj).to_string())
    }

    const FIELDS: [(&str, &str); 7] = [
        ("claim_id", "clm-1"),
        ("cert_id", "cert-1"),
        (
            "agent_key",
            "uhCAkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        ),
        ("amount", "250"),
        ("unit_index", "0"),
        ("created_at", "2026-10-15T00:00:00.000Z"),
        ("expires_at", "2099-01-01T00:00:00.000Z"),
    ];

    fn at(text: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(text)
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn decodes_a_payload_the_worker_signed() {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let p = decode_payload(&signed_note(&sk, &FIELDS), &sk.verifying_key()).unwrap();
        assert_eq!(p.claim_id, "clm-1");
        assert_eq!(p.amount, "250");
    }

    #[test]
    fn refuses_another_signer_and_garbage() {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let other = SigningKey::from_bytes(&[8u8; 32]);
        assert!(matches!(
            decode_payload(&signed_note(&sk, &FIELDS), &other.verifying_key()),
            Err(PayloadError::BadSignature)
        ));
        assert!(matches!(
            decode_payload("hello world", &sk.verifying_key()),
            Err(PayloadError::NotBase64 | PayloadError::NotJson)
        ));
    }

    #[test]
    fn checks_the_proposal_against_the_payload() {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let p = decode_payload(&signed_note(&sk, &FIELDS), &sk.verifying_key()).unwrap();
        let now = Utc::now();
        let amount: UnitMap = serde_json::from_str(r#"{"0":"250"}"#).unwrap();
        assert!(check_proposal(&p, FIELDS[2].1, &amount, now).is_ok());
        assert!(matches!(
            check_proposal(&p, "uhCAkother", &amount, now),
            Err(Mismatch::NotTheClaimant(_))
        ));
        let wrong: UnitMap = serde_json::from_str(r#"{"0":"251"}"#).unwrap();
        assert!(matches!(
            check_proposal(&p, FIELDS[2].1, &wrong, now),
            Err(Mismatch::Terms(_))
        ));
        let two: UnitMap = serde_json::from_str(r#"{"0":"250","1":"1"}"#).unwrap();
        assert!(matches!(
            check_proposal(&p, FIELDS[2].1, &two, now),
            Err(Mismatch::Terms(_))
        ));
        let other_unit: UnitMap = serde_json::from_str(r#"{"1":"250"}"#).unwrap();
        assert!(matches!(
            check_proposal(&p, FIELDS[2].1, &other_unit, now),
            Err(Mismatch::Terms(_))
        ));
        assert!(matches!(
            check_proposal(&p, FIELDS[2].1, &amount, at("2100-01-01T00:00:00Z")),
            Err(Mismatch::Expired(_))
        ));
        // Inside the margin the worker could already call it expired.
        assert!(matches!(
            check_proposal(&p, FIELDS[2].1, &amount, at("2098-12-31T23:58:00Z")),
            Err(Mismatch::Expired(_))
        ));
    }
}
