use anyhow::Result;
use holochain::prelude::*;
use holochain::sweettest::{
    DynSweetRendezvous, SweetAgents, SweetApp, SweetConductor, SweetConductorConfig,
};

use crate::arc_mode::tune_for_fast_publish;
use crate::prelude::{TopologyLists, ZomeCallManager};
use std::rc::Rc;

pub struct UnytNetworkBridgingServer {
    conductor: SweetConductor,
    pub pubkey: AgentPubKey,
    bridge_network_1: SweetApp,
    bridge_network_2: SweetApp,
}

impl UnytNetworkBridgingServer {
    /// `rendezvous` is the in-process bootstrap + iroh relay server shared
    /// with both bridged `TestEnv`s. The bridge conductor joins both
    /// networks (each identified by its own DNA hash); the shared
    /// rendezvous only lets each network's gossip find its own peers,
    /// not the other's.
    pub async fn new(
        network_1: DnaFile,
        network_2: DnaFile,
        rendezvous: DynSweetRendezvous,
    ) -> Result<Self> {
        let config = tune_for_fast_publish(SweetConductorConfig::rendezvous(true));
        let mut conductor = SweetConductor::from_config_rendezvous(config, rendezvous).await;
        let pubkey = SweetAgents::one(conductor.keystore()).await;

        let bridge_network_1 = conductor
            .setup_app_for_agent("bridge_network_1", pubkey.clone(), &[network_1])
            .await?;

        let bridge_network_2 = conductor
            .setup_app_for_agent("bridge_network_2", pubkey.clone(), &[network_2])
            .await?;

        Ok(Self {
            conductor,
            pubkey,
            bridge_network_1,
            bridge_network_2,
        })
    }

    /// Get ZomeCallManager for network 1. The bridge server is not a member
    /// of either side's `TestEnv`, so it carries no shared topology — its
    /// ZCMs only check the bridge cell itself.
    pub fn zome_calls_network_1(&self) -> ZomeCallManager<'_> {
        let cell = &self.bridge_network_1.cells()[0];
        ZomeCallManager::new(cell, &self.conductor, Rc::new(TopologyLists::default()))
    }

    /// Get ZomeCallManager for network 2. See `zome_calls_network_1`.
    pub fn zome_calls_network_2(&self) -> ZomeCallManager<'_> {
        let cell = &self.bridge_network_2.cells()[0];
        ZomeCallManager::new(cell, &self.conductor, Rc::new(TopologyLists::default()))
    }
}
