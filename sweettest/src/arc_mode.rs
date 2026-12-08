use holochain::sweettest::SweetConductorConfig;
use std::time::Duration;

/// Holochain target arc factor for a test agent's conductor.
///
/// `Full` means the agent participates in the DHT (stores its shard, gossips,
/// serves reads). `Zero` means the agent stores nothing of the DHT and must
/// network-fetch everything it reads. The Unyt app ships both binaries
/// (`make build-linux-default` vs `make build-linux-zero`); the test harness
/// mirrors that by being parameterisable per-agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ArcMode {
    #[default]
    Full,
    Zero,
}

impl ArcMode {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Full => "full_arc",
            Self::Zero => "zero_arc",
        }
    }

    pub fn is_zero(&self) -> bool {
        matches!(self, Self::Zero)
    }

    pub fn target_arc_factor(&self) -> u32 {
        match self {
            Self::Full => 1,
            Self::Zero => 0,
        }
    }

    /// Build a `SweetConductorConfig` whose network section matches this arc mode.
    /// Single config builder so call sites don't branch on the enum themselves.
    ///
    /// Tuning rationale: see [`tune_for_fast_publish`].
    ///
    /// Peer discovery: `rendezvous(true)` leaves `"rendezvous:"` URL
    /// placeholders in `bootstrap_url` / `relay_url`. The
    /// conductor MUST be built via
    /// `SweetConductor::from_config_rendezvous(config, rendezvous)` with a
    /// shared `DynSweetRendezvous` (one per test via
    /// `SweetLocalRendezvous::new`). Using `SweetConductor::from_config` on
    /// this config panics because the `"rendezvous:"` URL is not a real
    /// address. The rendezvous switch is what makes multi-conductor tests
    /// fast — `mem_bootstrap = true` (the previous `standard()` default) is
    /// in-process but its peer-discovery latencies dominate multi-conductor
    /// gossip across the harness's progenitor + fee_collector + N agents.
    /// Holochain's own multi-conductor tests use the same rendezvous setup
    /// for the same reason.
    pub fn conductor_config(&self) -> SweetConductorConfig {
        let mut config = SweetConductorConfig::rendezvous(true);
        config.network.target_arc_factor = self.target_arc_factor();
        tune_for_fast_publish(config)
    }
}

/// Apply the harness-wide 1 s publish tuning to a `SweetConductorConfig`.
///
/// The holochain default `publish_trigger_interval` is a 60–300 s exponential
/// back-off. That is fine for production but kills sweettest throughput —
/// when a zero-arc client commits an op, the progenitor + fee_collector
/// backbone may wait minutes before that op is gossiped + integrated, which
/// makes the per-zome-call `await_consistency` wrapper time out spuriously.
/// Pinning a 1 s publish trigger keeps the harness snappy without changing the
/// production conductor settings.
///
/// Every conductor that participates in the sweettest gossip mesh
/// (`TestEnv` members via `ArcMode::conductor_config`, the bridging server
/// in `UnytNetworkBridgingServer`) MUST go through this helper so the whole
/// harness shares one publish cadence; otherwise the slowest untuned
/// conductor reintroduces the 60–300 s back-off and blows the 30 s
/// `AWAIT_CONSISTENCY_TIMEOUT` in `utils.rs`.
pub fn tune_for_fast_publish(config: SweetConductorConfig) -> SweetConductorConfig {
    config.tune_conductor(|tune| {
        tune.publish_trigger_interval = Some(Duration::from_secs(1));
        tune.min_publish_interval = Some(Duration::from_secs(1));
    })
}
