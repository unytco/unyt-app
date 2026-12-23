//! The old-copy check, the restore grant and the join fresh of the app
//! (`src-tauri/src/account_check`, `src-tauri/src/account_restore`), run on real conductors
//! through the same files the app builds. Here they build on the root's holochain 0.7.1 and in
//! the app on 0.7.3, so they keep to the API both share.
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{bail, Context};
use holochain::conductor::api::error::ConductorApiResult;
use holochain::conductor::api::{AdminInterfaceApi, AdminRequest, AdminResponse};
use holochain::conductor::ConductorHandle;
use holochain::prelude::{
    AppBundleSource, AppStatus, CellId, DisabledAppReason, DnaFile, ExternIO,
    GrantZomeCallCapabilityPayload, InstallAppPayload, RoleSettings, ZomeCallParams,
    ZomeCallResponse,
};
use holochain::sweettest::{app_bundle_from_dnas, SweetAgents, SweetCell, SweetConductor};
use holochain_state::data::{DatabaseIdentifier, Dht};
use sweettest::prelude::*;
use tokio::time::Instant;

#[path = "../../../src-tauri/src/account_check/calls.rs"]
mod calls;
#[path = "../../../src-tauri/src/account_restore/grant.rs"]
mod grant;
#[path = "../../../src-tauri/src/account_restore/join_fresh.rs"]
mod join_fresh;
#[allow(dead_code)]
#[path = "../../../src-tauri/src/account_check/verdict.rs"]
mod verdict;
// calls.rs reads its types from super::zome_types: here the DNA's own, which the app's copies
// match byte for byte (src-tauri/src/zome_types/wire.rs).
use rave_engine::types::ext_types as zome_types;

use calls::{network_verdict, FirstSeqs, ZomeCaller};
use join_fresh::{settle, JoinFresh, Probe};
use verdict::Verdict;

/// Network answers take time to settle, and a restore retries every 5 s.
const SETTLE_TIMEOUT: Duration = Duration::from_secs(180);

struct Device<'a>(&'a SweetConductor);

impl ZomeCaller for Device<'_> {
    async fn call(&self, params: ZomeCallParams) -> Result<ExternIO, String> {
        let response: ConductorApiResult<_> = self.0.raw_handle().call_zome(params).await;
        match response {
            Ok(Ok(ZomeCallResponse::Ok(output))) => Ok(output),
            other => Err(format!("{other:?}")),
        }
    }
}

async fn await_verdict(
    device: &SweetConductor,
    cell_id: &CellId,
    first_seqs: &FirstSeqs,
    expected: Verdict,
) -> Result<()> {
    let deadline = Instant::now() + SETTLE_TIMEOUT;
    loop {
        let verdict = network_verdict(&Device(device), cell_id, first_seqs).await;
        if verdict == Ok(expected) {
            return Ok(());
        }
        if Instant::now() > deadline {
            bail!("the old-copy check gives {verdict:?}, not {expected:?}");
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

const APP_ID: &str = "restored";

async fn install(
    device: &SweetConductor,
    dna: &DnaFile,
    agent: &AgentPubKey,
    restore_from_dht: bool,
) -> Result<()> {
    let bundle = app_bundle_from_dnas(&[("alliance".to_string(), dna.clone())], false, None)
        .await
        .pack()?;
    let roles = HashMap::from([(
        "alliance".to_string(),
        RoleSettings::Provisioned {
            membrane_proof: None,
            modifiers: None,
            init_properties: None,
        },
    )]);
    device
        .raw_handle()
        .install_app_bundle(InstallAppPayload {
            source: AppBundleSource::Bytes(bundle),
            agent_key: Some(agent.clone()),
            installed_app_id: Some(APP_ID.to_string()),
            network_seed: None,
            roles_settings: Some(roles),
            ignore_genesis_failure: false,
            restore_from_dht,
        })
        .await?;
    Ok(())
}

async fn status(device: &SweetConductor) -> Result<Option<AppStatus>> {
    let app = device
        .raw_handle()
        .get_app_info(&APP_ID.to_string())
        .await?;
    Ok(app.map(|app| app.status))
}

/// Returns at `Disabled(NeverStarted)`, before any enable.
async fn restored_on_a_new_device(
    env: &TestEnv,
    agent: &UnytAgent,
    arc_mode: ArcMode,
) -> Result<SweetConductor> {
    let device = SweetConductor::create_with_defaults(
        arc_mode.conductor_config(),
        Some(agent.conductor.keystore()),
        Some(env.rendezvous.clone()),
    )
    .await;
    let dna = agent.dna.clone().context("the agent has its network")?;
    install(&device, &dna, &agent.pubkey, true).await?;
    let deadline = Instant::now() + SETTLE_TIMEOUT;
    loop {
        match status(&device)
            .await?
            .context("the restored app is installed")?
        {
            AppStatus::AwaitingRestore if Instant::now() < deadline => {
                tokio::time::sleep(Duration::from_secs(1)).await
            }
            AppStatus::Disabled(DisabledAppReason::NeverStarted) => return Ok(device),
            status => bail!("the restore ends in {status:?}"),
        }
    }
}

async fn restore_on_a_new_device(
    env: &TestEnv,
    agent: &UnytAgent,
    arc_mode: ArcMode,
) -> Result<(SweetConductor, SweetCell)> {
    let device = restored_on_a_new_device(env, agent, arc_mode).await?;
    device.enable_app(APP_ID.to_string()).await?;
    let dna = agent.dna.clone().context("the agent has its network")?;
    let cell = device.get_sweet_cell(CellId::new(dna.dna_hash().clone(), agent.pubkey.clone()))?;
    Ok((device, cell))
}

/// The device reads its first local sequence number before the account moves on. A
/// full-arc device then receives the new actions as an authority, so only that first read
/// shows its copy is old.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn an_old_copy_is_behind_on_both_arcs(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut env = TestEnv::new().await;
    env.setup_test_env(1, arc_mode, None, None).await?;
    let alice = &env.agents[0];
    let alice_cell = alice.cell().cell_id().clone();
    await_verdict(
        &alice.conductor,
        &alice_cell,
        &FirstSeqs::default(),
        Verdict::InStep,
    )
    .await?;

    let (device, cell) = restore_on_a_new_device(&env, alice, arc_mode).await?;
    let first_seqs = FirstSeqs::default();
    await_verdict(&device, cell.cell_id(), &first_seqs, Verdict::InStep).await?;

    let blob = DataBlob::new(rmp_serde::to_vec(&json!({ "moved": "on" }))?, None, vec![]);
    alice.create_data_blob(blob).await?.expect();
    alice.await_consistency().await?;
    await_verdict(&device, cell.cell_id(), &first_seqs, Verdict::Behind).await?;
    await_verdict(
        &alice.conductor,
        &alice_cell,
        &FirstSeqs::default(),
        Verdict::InStep,
    )
    .await
}

async fn notary_check(
    device: &SweetConductor,
    cell_id: &CellId,
    caller: &AgentPubKey,
) -> Result<ZomeCallResponse> {
    let payload = migration::v0_2::SummaryStatePayload {
        agent_pubkey: caller.clone(),
        source_dna_hash: cell_id.dna_hash().clone(),
        target_dna_hash: cell_id.dna_hash().clone(),
        closing_state: migration::v0_2::SummaryState {
            opening_balance: UnitMap::new(),
            opening_carry_forward_units: CarryForwardUnits::new(),
            closing_balance: UnitMap::new(),
            closing_carry_forward_units: CarryForwardUnits::new(),
            summary_tx: migration::v0_2::SummaryTx::default(),
            agreement_carry_forward: Vec::new(),
        },
        chain_top: ActionHash::from_raw_36(vec![0; 36]),
    };
    let (nonce, expires_at) =
        holochain_nonce::fresh_nonce(Timestamp::now()).map_err(|e| anyhow::anyhow!("{e}"))?;
    let params = ZomeCallParams {
        provenance: caller.clone(),
        cell_id: cell_id.clone(),
        zome_name: "transactor".into(),
        fn_name: "notary_check_closing_summary".into(),
        cap_secret: None,
        payload: ExternIO::encode(payload)?,
        nonce,
        expires_at,
    };
    Ok(device.raw_handle().call_zome(params).await??)
}

async fn chain_head(
    conductor: &SweetConductor,
    cell_id: &CellId,
) -> Result<Option<(ActionHash, u32, Timestamp)>> {
    let chain = conductor
        .get_agent_source_chain(cell_id.agent_pubkey(), cell_id.dna_hash())
        .await;
    Ok(chain.chain_head()?.map(|head| head.into_tuple()))
}

async fn missing_grant(
    conductor: &SweetConductor,
    cell_id: &CellId,
) -> Result<Option<GrantZomeCallCapabilityPayload>> {
    let cells = HashSet::from([cell_id.clone()]);
    let grants = conductor
        .raw_handle()
        .capability_grant_info(&cells, false)
        .await?;
    Ok(grant::missing_participant_grant(&grants, cell_id.clone()))
}

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn a_restored_device_takes_the_chain_and_needs_the_grant_of_the_app(
    #[case] arc_mode: ArcMode,
) -> Result<()> {
    let mut env = TestEnv::new().await;
    env.setup_test_env(1, arc_mode, None, None).await?;
    let alice = &env.agents[0];
    let blob = DataBlob::new(
        rmp_serde::to_vec(&json!({ "before": "restore" }))?,
        None,
        vec![],
    );
    alice.create_data_blob(blob).await?.expect();
    alice.await_consistency().await?;

    let (device, cell) = restore_on_a_new_device(&env, alice, arc_mode).await?;
    let restored_head = chain_head(&device, cell.cell_id()).await?;
    assert!(restored_head.is_some());
    assert_eq!(
        restored_head,
        chain_head(&alice.conductor, alice.cell().cell_id()).await?
    );
    await_verdict(
        &device,
        cell.cell_id(),
        &FirstSeqs::default(),
        Verdict::InStep,
    )
    .await?;

    let peer = AgentPubKey::from_raw_32(vec![7; 32]);
    let before = notary_check(&device, cell.cell_id(), &peer).await?;
    assert!(
        matches!(before, ZomeCallResponse::Unauthorized(..)),
        "before the grant: {before:?}"
    );
    let grant = missing_grant(&device, cell.cell_id())
        .await?
        .context("the restored chain already holds the grant")?;
    device
        .raw_handle()
        .grant_zome_call_capability(grant)
        .await?;
    let after = notary_check(&device, cell.cell_id(), &peer).await?;
    assert!(
        matches!(after, ZomeCallResponse::Ok(_)),
        "after the grant: {after:?}"
    );
    assert!(missing_grant(&device, cell.cell_id()).await?.is_none());
    assert!(missing_grant(&alice.conductor, alice.cell().cell_id())
        .await?
        .is_none());
    Ok(())
}

/// Sends requests through the admin API, as the runtime of the app does, so a disable sets
/// `Disabled(User)` and a failed enable names `CellWithoutGenesis`, as in the app.
struct Admin(ConductorHandle);

impl Admin {
    async fn request(&self, request: AdminRequest) -> Result<(), String> {
        let response = AdminInterfaceApi::new(self.0.clone())
            .handle_request(Ok(request))
            .await
            .map_err(|e| format!("{e:?}"))?;
        match response {
            AdminResponse::Error(e) => Err(format!("{e:?}")),
            _ => Ok(()),
        }
    }
}

impl Probe for Admin {
    async fn enable(&mut self) -> Result<(), String> {
        let installed_app_id = APP_ID.to_string();
        self.request(AdminRequest::EnableApp { installed_app_id })
            .await
    }

    async fn uninstall(&mut self) -> Result<(), String> {
        let installed_app_id = APP_ID.to_string();
        self.request(AdminRequest::UninstallApp {
            installed_app_id,
            force: false,
        })
        .await
    }
}

/// The disable that the press of join fresh makes before it restarts the app.
async fn press_join_fresh(device: &SweetConductor) -> Result<()> {
    let installed_app_id = APP_ID.to_string();
    Admin(device.raw_handle())
        .request(AdminRequest::DisableApp { installed_app_id })
        .await
        .map_err(anyhow::Error::msg)
}

async fn restart_and_settle(device: &mut SweetConductor) -> Result<JoinFresh> {
    device.shutdown().await;
    device.startup().await;
    let status = status(device).await?.context("the app is installed")?;
    settle(&status, &mut Admin(device.raw_handle()))
        .await
        .map_err(anyhow::Error::msg)
}

fn files(root: &Path) -> BTreeSet<PathBuf> {
    let mut found = BTreeSet::new();
    let mut dirs = vec![root.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                dirs.push(path);
            } else if let Ok(relative) = path.strip_prefix(root) {
                found.insert(relative.to_path_buf());
            }
        }
    }
    found
}

fn deleted(before: &BTreeSet<PathBuf>, root: &Path) -> Vec<PathBuf> {
    before.difference(&files(root)).cloned().collect()
}

/// No peer holds a chain of a new member, so its restore waits. A join fresh then
/// replaces the waiting app, and the account joins with one genesis.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn a_join_fresh_with_no_chain_here_joins_as_a_new_member(
    #[case] arc_mode: ArcMode,
) -> Result<()> {
    let mut env = TestEnv::new().await;
    env.setup_test_env(1, arc_mode, None, None).await?;
    let dna = env.agents[0].dna.clone().context("the network is set up")?;
    let mut device = SweetConductor::create_with_defaults(
        arc_mode.conductor_config(),
        None,
        Some(env.rendezvous.clone()),
    )
    .await;
    let member = SweetAgents::one(device.keystore()).await;
    install(&device, &dna, &member, true).await?;
    tokio::time::sleep(Duration::from_secs(15)).await;
    assert_eq!(status(&device).await?, Some(AppStatus::AwaitingRestore));
    let before = files(device.db_path());

    press_join_fresh(&device).await?;
    assert_eq!(restart_and_settle(&mut device).await?, JoinFresh::Joined);

    assert_eq!(status(&device).await?, None);
    let store = Dht::new(Arc::new(dna.dna_hash().clone()));
    let store = store.database_id();
    let uninstalled: BTreeSet<String> = deleted(&before, device.db_path())
        .iter()
        .filter_map(|path| Some(path.file_name()?.to_string_lossy().into_owned()))
        .collect();
    assert!(uninstalled.contains(store), "{uninstalled:?}");
    let store_files = [
        store.to_string(),
        format!("{store}-wal"),
        format!("{store}-shm"),
    ];
    assert!(
        uninstalled.is_subset(&store_files.into()),
        "{uninstalled:?}"
    );
    install(&device, &dna, &member, false).await?;
    device.enable_app(APP_ID.to_string()).await?;
    let cell_id = CellId::new(dna.dna_hash().clone(), member);
    await_verdict(&device, &cell_id, &FirstSeqs::default(), Verdict::InStep).await?;
    let (_, seq, _) = chain_head(&device, &cell_id).await?.context("a chain")?;
    assert!(seq >= 2, "genesis and init: {seq}");
    assert_eq!(deleted(&before, device.db_path()), Vec::<PathBuf>::new());
    Ok(())
}

/// A press after Holochain's restore set its status leaves `Disabled(NeverStarted)`. A
/// restart between the chain write and that status leaves `Disabled(User)` over the chain,
/// which an enable then a disable stands in for here. Either way the next start keeps the
/// chain and the restored account opens.
#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn a_join_fresh_with_the_chain_here_keeps_it_and_opens_restored(
    #[case] arc_mode: ArcMode,
) -> Result<()> {
    let mut env = TestEnv::new().await;
    env.setup_test_env(1, arc_mode, None, None).await?;
    let alice = &env.agents[0];
    let blob = DataBlob::new(
        rmp_serde::to_vec(&json!({ "before": "restore" }))?,
        None,
        vec![],
    );
    alice.create_data_blob(blob).await?.expect();
    alice.await_consistency().await?;
    let head = chain_head(&alice.conductor, alice.cell().cell_id()).await?;
    let cell_id = alice.cell().cell_id().clone();

    let mut device = restored_on_a_new_device(&env, alice, arc_mode).await?;
    let before = files(device.db_path());
    press_join_fresh(&device).await?;
    let restored = Some(AppStatus::Disabled(DisabledAppReason::NeverStarted));
    assert_eq!(status(&device).await?, restored);
    assert_eq!(restart_and_settle(&mut device).await?, JoinFresh::Restore);
    assert_eq!(status(&device).await?, restored);

    device.enable_app(APP_ID.to_string()).await?;
    press_join_fresh(&device).await?;
    let pressed = Some(AppStatus::Disabled(DisabledAppReason::User));
    assert_eq!(status(&device).await?, pressed);
    assert_eq!(restart_and_settle(&mut device).await?, JoinFresh::Restore);

    assert_eq!(status(&device).await?, Some(AppStatus::Enabled));
    assert_eq!(chain_head(&device, &cell_id).await?, head);
    await_verdict(&device, &cell_id, &FirstSeqs::default(), Verdict::InStep).await?;
    assert_eq!(deleted(&before, device.db_path()), Vec::<PathBuf>::new());
    Ok(())
}
