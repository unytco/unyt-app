//! Sweettest coverage for the alliance DNA's membrane-proof enforcement.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/mem_proof.rs`,
//! `dnas/alliance/zomes/integrity/transactor/src/validation.rs`,
//! `crates/rave_engine/src/types/membrane_proof.rs`.

use holochain::sweettest::{
    app_bundle_from_dnas, SweetAgents, SweetCell, SweetConductor, SweetDnaFile,
    SweetLocalRendezvous,
};
use rave_engine::types::{MembraneProofData, MembraneProofEnvelope};
use std::collections::HashMap;
use sweettest::prelude::*;

fn micros_to_rfc3339(timestamp: Timestamp) -> String {
    chrono::DateTime::<chrono::Utc>::from_timestamp_micros(timestamp.as_micros())
        .expect("valid microsecond timestamp")
        .to_rfc3339()
}

fn now_timestamp() -> Timestamp {
    Timestamp::from_micros(chrono::Utc::now().timestamp_micros())
}

fn dna_path() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("dnas/alliance/workdir/alliance.dna")
}

/// Sign a membrane proof with `signer`'s real lair-backed ed25519 key, the same
/// mechanism a live conductor's own `verify_signature` host function checks
/// against, no mock, no separate crypto crate. `timestamp` is the caller's to
/// pick: peer validation checks it against the eventual action's own timestamp,
/// so a caller building both must pass the same instant to each.
async fn sign_membrane_proof(
    conductor: &SweetConductor,
    signer: AgentPubKey,
    for_agent: AgentPubKey,
    dna_hash: DnaHash,
    timestamp: Timestamp,
) -> Result<MembraneProof> {
    let data = MembraneProofData {
        for_agent,
        dna_hash,
        timestamp: micros_to_rfc3339(timestamp),
        nonce: "sweettest-nonce".to_string(),
        email_hash: None,
    };
    let data_bytes = rmp_serde::to_vec_named(&data)?;
    let signature = conductor
        .keystore()
        .sign(signer.clone(), data_bytes.into())
        .await
        .map_err(|e| anyhow::anyhow!("lair sign: {e}"))?;

    let envelope = MembraneProofEnvelope {
        signature,
        data,
        signer,
    };
    let envelope_bytes = rmp_serde::to_vec_named(&envelope)?;
    Ok(std::sync::Arc::new(SerializedBytes::from(
        UnsafeBytes::from(envelope_bytes),
    )))
}

/// Install the alliance DNA with `joining_server_signer` configured, carrying
/// `membrane_proof` at genesis: the path `sweettest/src/unyt_agent.rs`'s
/// `install_app` never exercises (it always installs with `membrane_proof:
/// None`). Returns the installed cell and the DNA hash this install baked in
/// (properties affect the hash, so it can only be read back after building
/// the DNA file).
async fn install_with_membrane_proof(
    conductor: &SweetConductor,
    agent_pubkey: AgentPubKey,
    app_id: &str,
    joining_server_signer: AgentPubKey,
    membrane_proof: Option<MembraneProof>,
) -> Result<(SweetCell, DnaHash)> {
    let properties = json!({
        "joining_server_signer": joining_server_signer.to_string(),
    });
    let props_bytes: SerializedBytes = UnsafeBytes::from(rmp_serde::to_vec(&properties)?).into();
    let dna = SweetDnaFile::from_bundle(&dna_path())
        .await?
        .with_properties(props_bytes)
        .await;
    let dna_hash = dna.dna_hash().clone();

    let role_name: RoleName = "alliance".to_string();
    let bundle = app_bundle_from_dnas(&[(role_name.clone(), dna)], false, None)
        .await
        .pack()
        .map_err(|e| anyhow::anyhow!("pack membrane-proof app bundle: {e:?}"))?;

    let roles_settings = HashMap::from([(
        role_name,
        RoleSettings::Provisioned {
            membrane_proof,
            modifiers: None,
            init_properties: None,
        },
    )]);

    conductor
        .raw_handle()
        .install_app_bundle(InstallAppPayload {
            source: AppBundleSource::Bytes(bundle),
            agent_key: Some(agent_pubkey.clone()),
            installed_app_id: Some(app_id.to_string()),
            network_seed: None,
            roles_settings: Some(roles_settings),
            ignore_genesis_failure: false,
            restore_from_dht: false,
        })
        .await
        .map_err(|e| anyhow::anyhow!("install app bundle with membrane proof: {e:?}"))?;
    conductor.enable_app(app_id.to_string()).await?;

    let cell = conductor.get_sweet_cell(CellId::new(dna_hash.clone(), agent_pubkey))?;
    Ok((cell, dna_hash))
}

#[tokio::test(flavor = "multi_thread")]
async fn installs_with_a_real_signed_membrane_proof() -> Result<()> {
    let rendezvous = SweetLocalRendezvous::new().await;
    let mut conductor =
        SweetConductor::from_config_rendezvous(ArcMode::Full.conductor_config(), rendezvous).await;
    let agent = SweetAgents::one(conductor.keystore()).await;
    let signer = conductor.keystore().new_sign_keypair_random().await?;

    // The DNA hash a good proof must carry is only known once the properties
    // (which include the signer) are baked into the DNA file, so probe it with
    // a throwaway DNA file the same way `install_with_membrane_proof` builds
    // its own: properties are content-addressed into the hash.
    let properties = json!({ "joining_server_signer": signer.to_string() });
    let props_bytes: SerializedBytes = UnsafeBytes::from(rmp_serde::to_vec(&properties)?).into();
    let probe_dna = SweetDnaFile::from_bundle(&dna_path())
        .await?
        .with_properties(props_bytes)
        .await;
    let dna_hash = probe_dna.dna_hash().clone();

    let proof = sign_membrane_proof(
        &conductor,
        signer.clone(),
        agent.clone(),
        dna_hash,
        now_timestamp(),
    )
    .await?;

    let (cell, _dna_hash) = install_with_membrane_proof(
        &conductor,
        agent,
        "joining-agent-real-proof",
        signer,
        Some(proof),
    )
    .await?;

    // Genesis (including `genesis_self_check` against the real proof) already ran
    // during install; a normal `init` zome call proves the chain it produced is a
    // genuinely usable one, not just an installed-but-inert cell.
    let result: InitCallbackResult = conductor
        .call_fallible(&cell.zome("transactor"), "init", ())
        .await?;
    assert!(
        matches!(result, InitCallbackResult::Pass),
        "expected init to pass on a chain whose genesis carried a real signed \
         membrane proof, got {result:?}"
    );

    conductor.shutdown().await;
    Ok(())
}

#[tokio::test(flavor = "multi_thread")]
async fn peer_validation_independently_rejects_a_bad_membrane_proof() -> Result<()> {
    let rendezvous = SweetLocalRendezvous::new().await;
    let mut conductor =
        SweetConductor::from_config_rendezvous(ArcMode::Full.conductor_config(), rendezvous).await;

    // The already-joined peer: a real agent, joined with its own real signed
    // proof, exactly like `installs_with_a_real_signed_membrane_proof` above.
    let peer_agent = SweetAgents::one(conductor.keystore()).await;
    let signer = conductor.keystore().new_sign_keypair_random().await?;
    let properties = json!({ "joining_server_signer": signer.to_string() });
    let props_bytes: SerializedBytes = UnsafeBytes::from(rmp_serde::to_vec(&properties)?).into();
    let probe_dna = SweetDnaFile::from_bundle(&dna_path())
        .await?
        .with_properties(props_bytes)
        .await;
    let peer_dna_hash = probe_dna.dna_hash().clone();
    let peer_proof = sign_membrane_proof(
        &conductor,
        signer.clone(),
        peer_agent.clone(),
        peer_dna_hash.clone(),
        now_timestamp(),
    )
    .await?;
    let (peer_cell, dna_hash) = install_with_membrane_proof(
        &conductor,
        peer_agent,
        "already-joined-peer",
        signer.clone(),
        Some(peer_proof),
    )
    .await?;
    assert_eq!(dna_hash, peer_dna_hash);

    // A joining agent that never went through this conductor's genesis at all,
    // standing in for a non-standard client whose own `genesis_self_check` this
    // test does not run. Its `AgentValidationPkg` record is hand-built and fed
    // straight to the peer's own `validate()`, which is exactly the call a real
    // DHT authority makes when it receives this op from the network: `validate`
    // is exposed on the integrity zome the same way any other `#[hdk_extern]` is,
    // and Holochain's own zome-call dispatch resolves an unmatched coordinator
    // zome name against the integrity zomes as a fallback. The crafted action's
    // own timestamp must sit within the freshness window of whatever timestamp
    // the proof is signed with, or that check (not the one under test) rejects it.
    let joining_agent = AgentPubKey::from_raw_32(vec![77u8; 32]);
    let wrong_dna_hash = DnaHash::from_raw_32(vec![88u8; 32]);
    let action_timestamp = now_timestamp();
    let bad_proof = sign_membrane_proof(
        &conductor,
        signer.clone(),
        joining_agent.clone(),
        wrong_dna_hash,
        action_timestamp,
    )
    .await?;
    let bad_op = agent_validation_pkg_create_record_op(
        joining_agent.clone(),
        action_timestamp,
        Some(bad_proof),
    );

    let verdict: ValidateCallbackResult = conductor
        .call_fallible(&peer_cell.zome("transactor_integrity"), "validate", bad_op)
        .await?;
    match verdict {
        ValidateCallbackResult::Invalid(msg) => {
            assert!(
                msg.contains("DNA"),
                "expected the DNA-hash check to reject it, got {msg:?}"
            );
        }
        other => panic!("expected the peer to reject the wrong-DNA proof, got {other:?}"),
    }

    // Positive control: the identical path, same peer, same signer, but the
    // proof now names the peer's own real DNA hash, proving the peer's
    // `validate()` isn't simply rejecting everything.
    let good_proof = sign_membrane_proof(
        &conductor,
        signer,
        joining_agent.clone(),
        dna_hash,
        action_timestamp,
    )
    .await?;
    let good_op =
        agent_validation_pkg_create_record_op(joining_agent, action_timestamp, Some(good_proof));
    let verdict: ValidateCallbackResult = conductor
        .call_fallible(&peer_cell.zome("transactor_integrity"), "validate", good_op)
        .await?;
    assert!(
        matches!(verdict, ValidateCallbackResult::Valid),
        "expected the peer to accept a correctly-addressed proof, got {verdict:?}"
    );

    conductor.shutdown().await;
    Ok(())
}

/// Build an `Op::CreateRecord` around a bare `AgentValidationPkg` action, the
/// same shape `validate()`'s `OpRecord::AgentValidationPkg` arm receives.
fn agent_validation_pkg_create_record_op(
    author: AgentPubKey,
    timestamp: Timestamp,
    membrane_proof: Option<MembraneProof>,
) -> Op {
    let action = Action {
        header: ActionHeader {
            author,
            timestamp,
            action_seq: 2,
            prev_action: Some(ActionHash::from_raw_36(vec![0; 36])),
        },
        data: ActionData::AgentValidationPkg(AgentValidationPkgData { membrane_proof }),
    };
    let signed = SignedActionHashed::new_unchecked(action, Signature([0u8; 64]));
    Op::CreateRecord(CreateRecord {
        record: Record::new(signed, RecordEntry::NA),
    })
}
