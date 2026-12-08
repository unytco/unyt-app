use crate::arc_mode::ArcMode;
use crate::zome_call_manager::{TopologyLists, ZomeCallManager};
use crate::zome_call_trait::TransactorZomeCalls;
use anyhow::{Context, Result};
use holochain::prelude::*;
use holochain::sweettest::{
    app_bundle_from_dnas, DynSweetRendezvous, SweetAgents, SweetCell, SweetConductor, SweetDnaFile,
};
use holochain_state::prelude::SourceChainDumpRecord;
use std::rc::Rc;

/// Wrapper around a SweetCell providing typed zome call methods.
///
/// `topology` is an `Rc`-shared handle to the cell lists used for
/// consistency waits. Owned canonically by `TestEnv`; the same `Rc` is
/// cloned onto every agent the env spins up, so any agent's
/// `zome_calls()` sees the full fixture topology without per-call vec
/// cloning. Defaults to an empty shared instance for agents created
/// outside a `TestEnv` (e.g. `UnytNetworkBridgingServer`'s side ZCMs).
pub struct UnytAgent {
    pub cell: Option<SweetCell>,
    pub pubkey: AgentPubKey,
    pub conductor: SweetConductor,
    pub topology: Rc<TopologyLists>,
    pub dna: Option<DnaFile>,
}

impl UnytAgent {
    /// `rendezvous` is the shared in-process bootstrap + iroh relay server
    /// (`SweetLocalRendezvous`) every conductor in a given test routes through.
    /// `arc_mode.conductor_config()` returns a `rendezvous(true)` config whose
    /// `"rendezvous:"` URL placeholders are rewritten by
    /// `from_config_rendezvous` to the actual server addresses owned by this
    /// `Arc`. Tests share one rendezvous across all their conductors so peer
    /// discovery uses the same servers; bridging tests share one rendezvous
    /// across both `TestEnv`s and the bridge server, relying on DNA-hash
    /// separation (different `progenitor_pubkey` per `TestEnv`) to keep the
    /// two networks from gossiping with each other.
    pub async fn new(arc_mode: ArcMode, rendezvous: &DynSweetRendezvous) -> Result<Self> {
        let conductor: SweetConductor =
            SweetConductor::from_config_rendezvous(arc_mode.conductor_config(), rendezvous.clone())
                .await;
        let pubkey = SweetAgents::one(conductor.keystore()).await;

        Ok(Self {
            cell: None,
            pubkey,
            conductor,
            topology: Rc::new(TopologyLists::default()),
            dna: None,
        })
    }

    /// Replace this agent's topology handle, typically with the canonical
    /// `Rc` owned by the surrounding `TestEnv`. Every `ZomeCallManager`
    /// the agent hands out via `zome_calls()` will then see the full
    /// fixture topology.
    pub fn set_topology(&mut self, topology: Rc<TopologyLists>) {
        self.topology = topology;
    }

    /// See `ZomeCallManager::await_consistency` for the wait semantics. Mirrors
    /// the same conditional-consistency wait so direct callers (e.g. the
    /// migration test invoking `progenitor.await_consistency()`) get the same
    /// universal "commit -> read" guarantee.
    /// Thin wrapper over `ZomeCallManager::await_consistency`. The agent's
    /// `full_arc_nodes` / `zero_arc_nodes` are the topology checked.
    pub async fn await_consistency(&self) -> Result<()> {
        self.zome_calls().await_consistency().await
    }

    pub async fn initialize(
        arc_mode: ArcMode,
        app_id: String,
        dna_path: &std::path::Path,
        dna_properties: Option<serde_json::Value>,
        rendezvous: &DynSweetRendezvous,
    ) -> Result<Self> {
        let mut agent = Self::new(arc_mode, rendezvous).await?;
        agent.install_app(app_id, dna_path, dna_properties).await?;
        Ok(agent)
    }

    /// Create a new UnytAgent with its own conductor and install the app
    pub async fn install_app(
        &mut self,
        app_id: String,
        dna_path: &std::path::Path,
        dna_properties: Option<serde_json::Value>,
    ) -> anyhow::Result<()> {
        log::info!(
            "Installing app {} with DNA path {}",
            app_id,
            dna_path.display()
        );
        // Load the DNA file
        let mut dna = SweetDnaFile::from_bundle(dna_path)
            .await
            .context("Failed to load DNA")?;

        // Set DNA properties if provided
        if let Some(props) = dna_properties {
            // Convert JSON to SerializedBytes using msgpack encoding
            let props_bytes = UnsafeBytes::from(
                rmp_serde::to_vec(&props).context("Failed to encode DNA properties")?,
            )
            .into();
            dna = dna.with_properties(props_bytes).await;
        }

        self.dna = Some(dna.clone());
        // Setup app - this will generate its own agent key
        let app = self
            .conductor
            .setup_app_for_agent(&app_id, self.pubkey.clone(), &[dna])
            .await
            .context(format!("Failed to setup app {app_id}"))?;

        // Get the cell
        let cell = app.cells()[0].clone();
        self.cell = Some(cell);
        Ok(())
    }

    pub fn cell(&self) -> &SweetCell {
        self.cell
            .as_ref()
            .expect("Either the cell is not initialized or the app is not installed")
    }

    pub async fn source_chain(&self) -> Result<Vec<SourceChainDumpRecord>> {
        Ok(self
            .conductor
            .raw_handle()
            .dump_full_cell_state(self.cell().cell_id(), None, None)
            .await?
            .source_chain_dump
            .records)
    }

    pub fn dna_hash(&self) -> DnaHash {
        self.cell().cell_id().dna_hash().clone()
    }

    /// Install a `v2` cell for this agent on its existing conductor — a second
    /// DNA with its own network seed, so a migrating agent runs old and new side
    /// by side. With `migration_data`, the cell's `init` opens the migrated chain
    /// from the carried closing package; without it, the cell installs fresh.
    /// Returns the provisioned cell.
    ///
    /// The two cases differ only in install mechanism: a fresh cell goes through
    /// SweetConductor's `setup_app_for_agent` (its peer-info wiring is what the
    /// rest of the harness expects for gossip), which cannot carry
    /// `init_properties`; a migrating cell therefore builds an app bundle and
    /// installs through the raw conductor handle to pass the opening summary.
    pub async fn install_v2_on_same_conductor(
        &mut self,
        app_id: String,
        dna_path: &std::path::Path,
        dna_properties: Option<serde_json::Value>,
        network_seed: String,
        migration_data: Option<rave_engine::types::entries::migration::v0_2::MigrationInitRequest>,
    ) -> Result<SweetCell> {
        let agent = self.pubkey.clone();
        self.install_v2_for(
            agent,
            app_id,
            dna_path,
            dna_properties,
            network_seed,
            migration_data,
        )
        .await
    }

    /// [`Self::install_v2_on_same_conductor`] for another key this conductor's
    /// keystore holds.
    pub async fn install_v2_for(
        &mut self,
        agent: AgentPubKey,
        app_id: String,
        dna_path: &std::path::Path,
        dna_properties: Option<serde_json::Value>,
        network_seed: String,
        migration_data: Option<rave_engine::types::entries::migration::v0_2::MigrationInitRequest>,
    ) -> Result<SweetCell> {
        log::info!(
            "Installing v2 app {app_id} (seed {network_seed}, migrating: {})",
            migration_data.is_some()
        );
        let dna =
            crate::utils::successor_dna_file(dna_path, dna_properties.as_ref(), &network_seed)
                .await?;

        let Some(data) = migration_data else {
            // Fresh install — no opening summary to carry.
            let app = self
                .conductor
                .setup_app_for_agent(&app_id, agent.clone(), &[dna])
                .await
                .context(format!("Failed to setup v2 app {app_id}"))?;
            return Ok(app.cells()[0].clone());
        };

        // Migrating install: the opening summary rides the role's
        // `init_properties`, which `setup_app_*` cannot pass.
        let dna_hash = dna.dna_hash().clone();
        let role_name: RoleName = "alliance".to_string();
        let bundle = app_bundle_from_dnas(&[(role_name.clone(), dna)], false, None)
            .await
            .pack()
            .map_err(|e| anyhow::anyhow!("Failed to pack v2 app bundle: {e:?}"))?;
        let init_properties =
            InitProperties(SerializedBytes::try_from(&data).map_err(|e| {
                anyhow::anyhow!("Failed to encode migration init_properties: {e:?}")
            })?);
        let roles_settings = std::collections::HashMap::from([(
            role_name,
            RoleSettings::Provisioned {
                membrane_proof: None,
                modifiers: None,
                init_properties: Some(init_properties),
            },
        )]);
        self.conductor
            .raw_handle()
            .install_app_bundle(InstallAppPayload {
                source: AppBundleSource::Bytes(bundle),
                agent_key: Some(agent.clone()),
                installed_app_id: Some(app_id.clone()),
                network_seed: None,
                roles_settings: Some(roles_settings),
                ignore_genesis_failure: false,
                // Must stay false: `true` suppresses genesis and rebuilds the chain
                // from the DHT, but this install's whole point is to RUN genesis so
                // `init` applies the migration init_properties and opens the chain.
                restore_from_dht: false,
            })
            .await
            .context(format!("Failed to install migrating v2 app {app_id}"))?;
        self.conductor
            .enable_app(app_id.clone())
            .await
            .context(format!("Failed to enable migrating v2 app {app_id}"))?;

        // The provisioned cell is deterministic: (v2 DNA hash, `agent`).
        self.conductor
            .get_sweet_cell(CellId::new(dna_hash, agent))
            .context("Failed to get v2 SweetCell after migrating install")
    }

    /// Switch this agent to point at a different cell (e.g. after migration to v2).
    pub fn switch_to_cell(&mut self, cell: SweetCell) {
        self.cell = Some(cell);
    }

    /// Create a ZomeCallManager for a specific cell on this agent's conductor.
    /// Useful for making calls to a v2 cell without switching the agent's primary cell.
    pub fn zome_calls_for_cell<'a>(&'a self, cell: &'a SweetCell) -> ZomeCallManager<'a> {
        ZomeCallManager::new(cell, &self.conductor, self.topology.clone())
    }
}

#[async_trait::async_trait(?Send)]
impl TransactorZomeCalls for UnytAgent {
    fn zome_calls(&self) -> ZomeCallManager<'_> {
        ZomeCallManager::new(self.cell(), &self.conductor, self.topology.clone())
    }
}
