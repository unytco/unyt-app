use crate::arc_mode::ArcMode;
use crate::smart_agreement_library;
use crate::smart_agreement_library::FeeSetting;
use crate::unyt_agent::UnytAgent;
use crate::utils::{await_value_visible, setup_logger, AWAIT_VISIBLE_DEFAULT_TIMEOUT};
use crate::zome_call_manager::TopologyLists;
use crate::zome_call_trait::TransactorZomeCalls;
use anyhow::{Context, Result};
use futures::future::{join_all, try_join, try_join_all};
use futures::Future;
use holochain::prelude::*;
use holochain::sweettest::{DynSweetRendezvous, SweetCell, SweetLocalRendezvous};
use std::cell::Cell;
use std::collections::HashMap;
use std::pin::Pin;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// Test environment setup for integration tests.
///
/// Topology invariant: `progenitor` and `fee_collector` are always
/// `ArcMode::Full`, regardless of the `arc_mode` passed to `setup_test_env`.
/// They form the DHT backbone that the parameterised `agents[]` (which take
/// the requested `arc_mode`) rely on for zero-arc reads.
///
/// Peer discovery: every conductor in this environment is built via
/// `SweetConductor::from_config_rendezvous` against a shared
/// `SweetLocalRendezvous` (real in-process bootstrap + iroh relay servers).
/// Single-`TestEnv` tests create their own rendezvous via `TestEnv::new()`.
/// Bridging tests share one rendezvous across two `TestEnv`s and the bridge
/// server by constructing each via `TestEnv::new_with_rendezvous(rendezvous)`;
/// DNA-hash separation (different `progenitor_pubkey` per env) prevents
/// the two networks from gossiping with each other on the shared servers.
pub struct TestEnv {
    pub rendezvous: DynSweetRendezvous,
    pub fee_collector: Option<UnytAgent>,
    pub progenitor: Option<UnytAgent>,
    pub agents: Vec<UnytAgent>,
    /// Migration-flavour fixture members. Always full-arc (the notary
    /// must store the v1 chain to verify migration close). Empty unless
    /// the test opted in via [`TestEnv::with_notary_count`] before
    /// `setup_test_env`.
    pub notaries: Vec<UnytAgent>,
    pub global_definition: Option<ActionHash>,
    pub arc_mode: ArcMode,
    /// Canonical `Rc<TopologyLists>` shared with every member agent's
    /// `topology` field. Populated by `setup_test_env`. Members are
    /// always full-arc backbone (progenitor + fee_collector + notaries)
    /// plus client agents partitioned by `arc_mode`.
    pub topology: Rc<TopologyLists>,
    /// How many notary agents `setup_test_env` should spin up. Defaults
    /// to 0; the migration test sets it to 1 via
    /// [`TestEnv::with_notary_count`].
    notary_count: usize,
    /// The window every definition this network writes gets. Long by default, so
    /// a network that never changes its terms mid-run never has to rotate to stay
    /// alive. A test that measures new terms sets it short with
    /// [`TestEnv::with_definition_window`] and keeps the network alive per phase.
    definition_window: Duration,
    /// When this network was last rotated by [`TestEnv::await_consistency`].
    last_keep_alive: Cell<Option<Instant>>,
}

impl TestEnv {
    /// Create a new test environment with its own freshly-spawned
    /// `SweetLocalRendezvous` (bootstrap + iroh relay). Most tests want this.
    pub async fn new() -> Self {
        let rendezvous = SweetLocalRendezvous::new().await;
        Self::new_with_rendezvous(rendezvous).await
    }

    /// Create a new test environment that shares an existing rendezvous with
    /// other `TestEnv`s (e.g. bridging tests with two networks plus a bridge
    /// server). Network separation between envs sharing one rendezvous is
    /// enforced by DNA hash, not by bootstrap server.
    pub async fn new_with_rendezvous(rendezvous: DynSweetRendezvous) -> Self {
        println!("Creating new test environment");
        // initialize logger
        setup_logger();
        Self {
            rendezvous,
            fee_collector: None,
            progenitor: None,
            agents: Vec::new(),
            notaries: Vec::new(),
            global_definition: None,
            arc_mode: ArcMode::Full,
            topology: Rc::new(TopologyLists::default()),
            notary_count: 0,
            definition_window: smart_agreement_library::SETTLED_WINDOW,
            last_keep_alive: Cell::new(None),
        }
    }

    /// Opt this env in to migration-style fixtures by spinning up `n`
    /// notary agents alongside the backbone in `setup_test_env`. Their
    /// pubkeys are used as the trusted `notary_agents` in the new DNA's
    /// `GlobalDefinition` (set up inside the migration test) so migration
    /// signatures verify.
    pub fn with_notary_count(mut self, n: usize) -> Self {
        self.notary_count = n;
        self
    }

    /// Run this network on a short definition window, so a change of terms takes
    /// effect within the test rather than in thirty days. A network on a short
    /// window must be written to before each window ends or it freezes: see
    /// `definition_window::keep_network_alive`.
    pub fn with_definition_window(mut self, window: Duration) -> Self {
        self.definition_window = window;
        self
    }

    /// Wait for the full-arc backbone cells to agree on what they have
    /// integrated. Thin wrapper over `ZomeCallManager::await_consistency` — see
    /// there for what this does and does not guarantee; in particular it is not
    /// a "commit on zero-arc -> visible on backbone" barrier. The progenitor is
    /// the canonical source: its topology was populated by `setup_test_env` to
    /// reflect the whole fixture.
    pub async fn await_consistency(&self) -> Result<()> {
        let progenitor = self
            .progenitor
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("await_consistency called before progenitor exists"))?;
        progenitor.await_consistency().await?;
        self.keep_alive_if_due(progenitor).await
    }

    /// A network on a short window has to be written to before each window ends
    /// or it freezes, exactly as a live one does. A scenario pauses here at its
    /// natural boundaries, so this is where such a network rotates.
    ///
    /// **This writes a definition the test did not ask for**, which is worth
    /// knowing when a count of the progenitor's writes looks wrong. It writes
    /// only on a network that opted into a short window through
    /// [`TestEnv::with_definition_window`], only from `await_consistency`, and
    /// at most once per quarter window. A network on the settled window never
    /// writes here at all, and a scenario that never pauses here calls
    /// `keep_network_alive` itself.
    async fn keep_alive_if_due(&self, progenitor: &UnytAgent) -> Result<()> {
        if self.definition_window >= smart_agreement_library::SETTLED_WINDOW {
            return Ok(());
        }
        let due = self.definition_window / 4;
        if self
            .last_keep_alive
            .get()
            .is_some_and(|last| last.elapsed() < due)
        {
            return Ok(());
        }
        self.last_keep_alive.set(Some(Instant::now()));
        crate::definition_window::keep_network_alive(progenitor).await
    }

    /// Re-point every member agent — progenitor, fee collector, notaries,
    /// clients — and the env itself at one new canonical topology, holding
    /// the invariant documented on [`TestEnv::topology`]. Call after
    /// installing successor (v2/v3) cells: build the full-/zero-arc node
    /// lists, then wire them everywhere in one step, so no member is left
    /// consistency-checking the previous network's lists.
    pub fn rewire_topology(
        &mut self,
        full_arc_nodes: Vec<Rc<SweetCell>>,
        zero_arc_nodes: Vec<Rc<SweetCell>>,
    ) {
        let topology = Rc::new(TopologyLists {
            full_arc_nodes,
            zero_arc_nodes,
        });
        if let Some(prog) = self.progenitor.as_mut() {
            prog.set_topology(topology.clone());
        }
        if let Some(fc) = self.fee_collector.as_mut() {
            fc.set_topology(topology.clone());
        }
        for notary in &mut self.notaries {
            notary.set_topology(topology.clone());
        }
        for agent in &mut self.agents {
            agent.set_topology(topology.clone());
        }
        self.topology = topology;
    }

    /// Setup test environment with `num_of_clients` client agents in the requested
    /// `arc_mode`. The progenitor and fee_collector are always full-arc — they
    /// are the DHT backbone the client agents rely on (especially in zero-arc
    /// mode where clients store nothing locally).
    ///
    /// Setup ordering (deterministic for both arc modes; load-bearing for zero-arc):
    /// 1. Bring up the full-arc backbone (progenitor + fee_collector) and wire
    ///    their `full_arc_nodes` BEFORE any zome call so the per-call
    ///    `await_consistency` inside `setup_global_definition` succeeds.
    /// 2. Init the backbone, publish the global definition, await backbone
    ///    consistency.
    /// 3. Bring up the parameterised client agents, wire `full_arc_nodes` on
    ///    everyone, then init the clients.
    /// 4. For zero-arc mode, verify each client can fetch the global
    ///    definition before returning, so the very next zome call in the test
    ///    body cannot fail with "No Global Definition found".
    pub async fn setup_test_env(
        &mut self,
        num_of_clients: usize,
        arc_mode: ArcMode,
        credit_limit: Option<HashMap<String, String>>,
        fee_settings: Option<Vec<FeeSetting>>,
    ) -> Result<()> {
        println!(
            "Setting up test environment with {num_of_clients} agents in {} mode",
            arc_mode.label()
        );
        self.arc_mode = arc_mode;

        // DNA path - use absolute path from CARGO_MANIFEST_DIR
        let dna_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("dnas/alliance/workdir/alliance.dna");

        // ---- Step 1: bring up the full-arc backbone (progenitor + fee_collector + notaries) ----

        let mut progenitor = UnytAgent::new(ArcMode::Full, &self.rendezvous).await?;

        // Pre-spawn notary agents (no app yet) so their pubkeys can be used
        // as the trusted `notary_agents` in the new DNA's GlobalDefinition
        // during migration (set up inside the migration test).
        let mut notaries: Vec<UnytAgent> = Vec::with_capacity(self.notary_count);
        for _ in 0..self.notary_count {
            notaries.push(UnytAgent::new(ArcMode::Full, &self.rendezvous).await?);
        }

        let progenitor_encoded = progenitor.pubkey.to_string();
        let properties = serde_json::json!({
            "progenitor_pubkey": progenitor_encoded,
        });

        progenitor
            .install_app(
                "progenitor".to_string(),
                &dna_path,
                Some(properties.clone()),
            )
            .await?;

        let fee_collector = UnytAgent::initialize(
            ArcMode::Full,
            "fee-collector".to_string(),
            &dna_path,
            Some(properties.clone()),
            &self.rendezvous,
        )
        .await?;

        for (i, notary) in notaries.iter_mut().enumerate() {
            notary
                .install_app(format!("notary-{i}"), &dna_path, Some(properties.clone()))
                .await?;
        }

        // Init backbone + notaries (init is in skip_sync, so no consistency
        // wait inside). The topology fields stay empty until step 3 wires
        // them — the implicit wait inside `call_transactor_zome` on the
        // writes below sees an empty cell list and logs a benign warning,
        // which is fine: the final `self.await_consistency()` at the end of
        // setup is the authoritative sync point.
        try_join(progenitor.init(), fee_collector.init()).await?;
        for notary in &notaries {
            notary.init().await?;
        }

        // ---- Step 2: publish the global definition against a wired backbone ----

        let global_definition = smart_agreement_library::setup_global_definition_with_window(
            &progenitor,
            &fee_collector,
            credit_limit,
            fee_settings,
            self.definition_window,
        )
        .await
        .context("Failed to setup global definition")?;

        // Move backbone + notaries into self; the global def's settlement
        // is covered by the final `self.await_consistency()` below.
        self.fee_collector = Some(fee_collector);
        self.progenitor = Some(progenitor);
        self.notaries = notaries;
        self.global_definition = Some(global_definition);

        // ---- Step 3: bring up parameterised client agents (no init yet) ----

        let mut agent_futures: Vec<Pin<Box<dyn Future<Output = Result<UnytAgent>> + '_>>> =
            Vec::with_capacity(num_of_clients);
        for i in 0..num_of_clients {
            let path = dna_path.clone();
            let props = properties.clone();
            let rendezvous = self.rendezvous.clone();
            let f = async move {
                UnytAgent::initialize(
                    arc_mode,
                    format!("agent-{i}"),
                    &path,
                    Some(props),
                    &rendezvous,
                )
                .await
            };
            agent_futures.push(Box::pin(f));
        }
        let agent_results = join_all(agent_futures).await;
        let mut agents: Vec<UnytAgent> =
            agent_results.into_iter().collect::<Result<Vec<_>, _>>()?;

        // Build the canonical topology: full-arc backbone (progenitor +
        // fee_collector + notaries) plus every full-arc client; zero-arc
        // clients go in the zero-arc list. The per-cell `online` flag fed
        // to `await_conditional_consistency` is implied by which list a
        // cell is in, so every consumer of the topology (UnytAgent +
        // ZomeCallManager via TestEnv) gets the right wait semantics for
        // free.
        let mut full_arc_nodes: Vec<Rc<SweetCell>> = vec![
            Rc::new(self.progenitor.as_ref().unwrap().cell().clone()),
            Rc::new(self.fee_collector.as_ref().unwrap().cell().clone()),
        ];
        for notary in &self.notaries {
            full_arc_nodes.push(Rc::new(notary.cell().clone()));
        }
        let mut zero_arc_nodes: Vec<Rc<SweetCell>> = vec![];
        for agent in &agents {
            if arc_mode.is_zero() {
                zero_arc_nodes.push(Rc::new(agent.cell().clone()));
            } else {
                full_arc_nodes.push(Rc::new(agent.cell().clone()));
            }
        }
        let topology = Rc::new(TopologyLists {
            full_arc_nodes,
            zero_arc_nodes,
        });
        self.topology = topology.clone();
        if let Some(ref mut prog) = self.progenitor {
            prog.set_topology(topology.clone());
        }
        if let Some(ref mut fc) = self.fee_collector {
            fc.set_topology(topology.clone());
        }
        for notary in &mut self.notaries {
            notary.set_topology(topology.clone());
        }
        for agent in &mut agents {
            agent.set_topology(topology.clone());
        }

        // Init clients concurrently now that topology is wired
        try_join_all(agents.iter().map(|a| a.init())).await?;

        self.agents = agents;

        // Bounded consistency wait: sync the newly-init'd clients with the
        // backbone, or the first zome call can race the global-def write.
        self.await_consistency().await?;

        // Step 4: a zero-arc client reads only over the network, and can't until
        // a full-arc peer has grown its arc and re-published its agent-info —
        // which the consistency wait above doesn't cover. Poll each client's own
        // read path until the global definition resolves.
        if arc_mode.is_zero() {
            for (i, agent) in self.agents.iter().enumerate() {
                await_value_visible(
                    &format!("agent-{i} global definition"),
                    AWAIT_VISIBLE_DEFAULT_TIMEOUT,
                    || async { agent.get_current_global_definition().await.map(|_| ()) },
                )
                .await
                .context("zero-arc client never became able to read the global definition")?;
            }

            // ...and the backbone must see THEM: each client's `InitAgent` link
            // is readable only once published to the full-arc backbone, which
            // the wait above doesn't cover. Poll the full-arc progenitor (an
            // authority for the registry anchor) until it sees every member.
            let expected_agents = self.all_agent_pubkeys().len();
            let progenitor = self.progenitor();
            await_value_visible(
                "backbone sees every agent's init link",
                AWAIT_VISIBLE_DEFAULT_TIMEOUT,
                || async {
                    let seen = progenitor.get_all_agents().await?.result.len();
                    if seen == expected_agents {
                        Ok(())
                    } else {
                        Err(anyhow::anyhow!(
                            "backbone sees {seen}/{expected_agents} agents"
                        ))
                    }
                },
            )
            .await
            .context("zero-arc clients' init links never reached the full-arc backbone")?;
        }

        Ok(())
    }

    /// Get fee_collector agent
    pub fn fee_collector(&self) -> &UnytAgent {
        self.fee_collector
            .as_ref()
            .expect("fee_collector not initialized")
    }

    /// Get progenitor agent
    pub fn progenitor(&self) -> &UnytAgent {
        self.progenitor
            .as_ref()
            .expect("progenitor not initialized")
    }

    /// Get all agent pubkeys
    pub fn all_agent_pubkeys(&self) -> Vec<AgentPubKey> {
        let mut pubkeys = vec![
            self.fee_collector().pubkey.clone(),
            self.progenitor().pubkey.clone(),
        ];
        pubkeys.extend(self.notaries.iter().map(|a| a.pubkey.clone()));
        pubkeys.extend(self.agents.iter().map(|a| a.pubkey.clone()));
        pubkeys
    }

    /// Shutdown all conductors to cleanup resources
    pub async fn shutdown(&mut self) -> Result<()> {
        if let Some(ref mut fc) = self.fee_collector {
            fc.conductor.shutdown().await;
        }
        if let Some(ref mut prog) = self.progenitor {
            prog.conductor.shutdown().await;
        }
        for notary in &mut self.notaries {
            notary.conductor.shutdown().await;
        }
        for agent in &mut self.agents {
            agent.conductor.shutdown().await;
        }
        Ok(())
    }
}
