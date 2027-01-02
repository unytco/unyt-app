pub mod actions;
use actions::zome_call::global::{Definition, WindowEnd};
use anyhow::Context;
use clap::{Args, Parser, Subcommand, ValueEnum};
use holochain_types::dna::{ActionHashB64, AgentPubKeyB64};
use holochain_types::prelude::Timestamp;
use std::str::FromStr;
use zfuel::fuel::ZFuel;
pub mod library;
pub mod predecessor_agreements;

/// The alliance DNA role and its transactor coordinator zome — every progenitor
/// zome call targets this pair.
pub(crate) const ALLIANCE: &str = "alliance";
pub(crate) const TRANSACTOR: &str = "transactor";

/// Agreement / code-template folder classification (`Public | Lane | System`).
#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum Folder {
    #[value(name = "Public")]
    Public,
    #[value(name = "Lane")]
    Lane,
    #[value(name = "System")]
    System,
}

impl From<Folder> for rave_engine::types::FolderType {
    fn from(folder: Folder) -> Self {
        match folder {
            Folder::Public => Self::Public,
            Folder::Lane => Self::Lane,
            Folder::System => Self::System,
        }
    }
}

#[derive(Debug, Args, Clone)]
pub struct CommonOpts {
    #[arg(long, env = "ADMIN_PORT", default_value = "8800")]
    pub admin_port: u16,

    #[arg(long, env = "APP_PORT", default_value = "30000")]
    pub app_port: u16,

    #[arg(long, env = "APP_ID", default_value = "unyt-progenitor")]
    pub app_id: String,

    /// Per-request timeout (seconds) applied to every Holochain zome call.
    /// Prevents a hung conductor call from blocking the CLI indefinitely.
    #[arg(long, env = "HAM_REQUEST_TIMEOUT_SECS", default_value = "120")]
    pub ham_request_timeout_secs: u64,

    /// Conductor config path; its `keystore.connection_url` is read to sign
    /// zome calls via lair (no cap grant). Defaults to the fleet path.
    #[arg(
        long,
        env = "CONDUCTOR_CONFIG",
        default_value = "/etc/holochain/conductor-config.yaml"
    )]
    pub conductor_config: String,

    /// Lair passphrase file, read to unlock the keystore. Defaults to the
    /// fleet path.
    #[arg(
        long,
        env = "LAIR_PASSPHRASE_FILE",
        default_value = "/var/lib/holochain/lair-passphrase"
    )]
    pub lair_passphrase_file: String,

    /// Skip Ham's `list_app_interfaces` discovery and always attach a fresh
    /// app interface. Use against sandbox conductors that have stale
    /// unrestricted interfaces which reject anonymous connects.
    #[arg(long)]
    pub force_fresh_attach: bool,

    /// Sign by committing a capability grant to this agent's chain when lair
    /// is unavailable. On a chain that has already closed that grant is
    /// invalid, peers warrant the agent for it, and its signed close can never
    /// be served again. Pass it only against a conductor with no external lair
    /// to reach, such as a local sandbox. No environment variable on purpose:
    /// a chain write is asked for per invocation.
    #[arg(long)]
    pub allow_cap_grant_signing: bool,
}

impl CommonOpts {
    /// Build a [`ham::HamConfig`] from these common CLI options. Lair signing
    /// is required unless `--allow-cap-grant-signing` says otherwise: it signs
    /// as the cell's own agent key and writes nothing, where the path `ham`
    /// would otherwise take commits a capability grant to the agent's chain on
    /// every connect.
    pub fn ham_config(&self) -> anyhow::Result<ham::HamConfig> {
        ham::HamConfig::new(self.admin_port, self.app_port, self.app_id.clone())
            .with_request_timeout_secs(self.ham_request_timeout_secs)
            .with_force_fresh_attach(self.force_fresh_attach)
            .with_signing(
                ham::LairCredentials::Node {
                    conductor_config: self.conductor_config.clone().into(),
                    passphrase_file: self.lair_passphrase_file.clone().into(),
                },
                ham::CapGrantOptIn::from_flag(self.allow_cap_grant_signing),
            )
            .context(
                "--conductor-config / --lair-passphrase-file must name a node whose conductor \
                 runs an external lair_server; pass --allow-cap-grant-signing to sign by \
                 committing a capability grant to this agent's chain instead",
            )
    }
}

/// A CLI release's version has four parts, which a Cargo package version cannot hold, so the CLI
/// release's build passes it in as `UNYT_CLI_VERSION`.
const VERSION: &str = version(option_env!("UNYT_CLI_VERSION"));

const fn version(release: Option<&'static str>) -> &'static str {
    match release {
        Some(version) if !version.is_empty() => version,
        _ => env!("CARGO_PKG_VERSION"),
    }
}

#[derive(Debug, Parser)]
#[command(name = "unyt_cli", version = VERSION, about = "An interface for the Unyt app.")]
pub struct Cli {
    #[command(flatten)]
    pub common: CommonOpts,

    #[command(subcommand)]
    pub cmd: Command,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    #[command(
        name = "zome_call",
        alias = "z",
        about = "Call most zome functions provided by the Unyt app. Use at your own risk"
    )]
    ZomeCommand {
        #[command(subcommand)]
        cmd: ZomeCommand,
    },
    #[command(
        alias = "p",
        about = "Progenitor-only operations — inspect and configure a network. Most fail unless your agent is the progenitor."
    )]
    Progenitor {
        #[command(subcommand)]
        cmd: ProgenitorCommand,
    },
}

/// Progenitor operations, grouped by the entity they act on.
#[derive(Debug, Subcommand)]
pub enum ProgenitorCommand {
    /// Inspect the network's GlobalDefinition.
    Global {
        #[command(subcommand)]
        cmd: GlobalCmd,
    },
    /// Inspect the network's lanes.
    Lane {
        #[command(subcommand)]
        cmd: LaneCmd,
    },
    /// Inspect the network's global service units.
    Units {
        #[command(subcommand)]
        cmd: UnitsCmd,
    },
    /// Read and edit the HOT exit list: the agreement versions whose runs pay
    /// the HF an agent can swap back for HOT. Run on the progenitor's node.
    #[command(name = "hot-exit")]
    HotExit {
        #[command(subcommand)]
        cmd: HotExitCmd,
    },
    /// Stand up the HoloFuel network (setup.md).
    #[command(name = "holofuel")]
    Holofuel {
        #[command(subcommand)]
        cmd: HolofuelCmd,
    },
    /// Run the network's settings on until `--until`.
    ///
    /// Writes the global definition and every lane's back unchanged, in a window
    /// from where its newest one ends to `--until`. A network whose settings
    /// expire with nothing after them refuses every spend, and nothing rotates
    /// them on their own, so run this at the end of a standup and whenever the
    /// network needs extending. One already running to `--until` is left alone,
    /// so a second run with the same `--until` writes nothing; one that has
    /// expired is restarted from where it ended.
    #[command(name = "extend-windows")]
    ExtendWindows(actions::extend_windows::ExtendWindowsArgs),
    /// Print the agreements active on this network, as the map `holofuel setup
    /// --carry-forward-from` reads on the network that succeeds this one: the agreement
    /// each role holds here, read off the global definition and every lane. Run it on
    /// this network's progenitor. It writes nothing, and prints the map to stdout only
    /// when every check passes.
    #[command(name = "active-agreements")]
    ActiveAgreements {
        /// Print the map even when lanes name different agreements for one role. That
        /// role is recorded under `role_conflicts` and left out of `roles`.
        #[arg(long)]
        allow_lane_conflict: bool,
    },
}

#[derive(Debug, Args, Clone, Copy)]
#[group(multiple = false)]
pub struct DefinitionWindow {
    /// How many days the definition this writes runs for, from 1 to 90, or
    /// reaches past now when the one it replaces has lapsed. Without it or
    /// `--until`, as long as the one it replaces and at least a day, and
    /// refused if that is longer than 90.
    #[arg(
        long,
        value_parser = clap::value_parser!(u32)
            .range(1..=actions::extend_windows::MAX_DAYS as i64),
    )]
    days: Option<u32>,
    /// When the definition this writes ends, as an RFC 3339 timestamp after
    /// now, at most 90 days from now, and after the one it replaces ends,
    /// where this one starts.
    #[arg(long, value_name = "TIMESTAMP")]
    until: Option<Timestamp>,
}

impl DefinitionWindow {
    pub fn end(self) -> WindowEnd {
        match (self.days, self.until) {
            (Some(days), _) => WindowEnd::Days(days),
            (None, Some(until)) => WindowEnd::Until(until),
            (None, None) => WindowEnd::KeepLength,
        }
    }
}

#[derive(Debug, Subcommand)]
pub enum GlobalCmd {
    /// Print the full applied GlobalDefinition config as JSON.
    Get,
    /// Apply a migration config to the GlobalDefinition: the headless
    /// counterpart of the migration wizard, for fleet progenitors whose key
    /// lives in a server conductor's lair.
    #[command(name = "set-migration")]
    SetMigration {
        /// JSON file: a bare migration object or a full GD with `.migration`.
        #[arg(long)]
        file: String,
        #[command(flatten)]
        window: DefinitionWindow,
    },
    /// Name the network's recovery agent: publish the shipped unit recovery
    /// agreement with the agent as its executor, and write the newest
    /// GlobalDefinition back naming both.
    #[command(name = "set-recovery")]
    SetRecovery {
        /// The agent to name, as its base64 key.
        #[arg(long, value_parser = AgentPubKeyB64::from_str)]
        agent: AgentPubKeyB64,
        #[command(flatten)]
        window: DefinitionWindow,
    },
    /// Publish the shipped global credit limit adjustment, with the reserver's
    /// total opening at `--opening-total`, and write the newest
    /// GlobalDefinition back naming it.
    #[command(name = "set-adjustment")]
    SetAdjustment {
        /// The HF the reserver's total opens at: its HF limit, unit 0 of
        /// `zome_call credit_limit` on its node.
        #[arg(long, value_name = "HF", value_parser = hf_amount)]
        opening_total: String,
        #[command(flatten)]
        window: DefinitionWindow,
    },
}

fn hf_amount(typed: &str) -> Result<String, String> {
    ZFuel::from_str(typed)
        .map(|_| typed.to_string())
        .map_err(|e| format!("not an amount: {e:?}"))
}

#[derive(Debug, Subcommand)]
pub enum HotExitCmd {
    /// Print the newest list as JSON.
    List,
    /// Add an agreement version, and print the list it leaves.
    Add {
        /// The agreement version, as its base64 action hash.
        #[arg(long, value_parser = ActionHashB64::from_str)]
        agreement: ActionHashB64,
    },
    /// Remove an agreement version, and print the list it leaves.
    Remove {
        /// The agreement version, as its base64 action hash.
        #[arg(long, value_parser = ActionHashB64::from_str)]
        agreement: ActionHashB64,
    },
}

#[derive(Debug, Subcommand)]
pub enum LaneCmd {
    /// List all lanes as JSON.
    List,
}

#[derive(Debug, Subcommand)]
pub enum UnitsCmd {
    /// List all global service units as JSON.
    List,
}

#[derive(Debug, Subcommand)]
pub enum HolofuelCmd {
    /// Apply the two-lane HoloFuel config.
    Setup(Box<actions::holofuel::SetupArgs>),
}

#[derive(Debug, Subcommand)]
pub enum ZomeCommand {
    #[command(name = "whoami", alias = "w", about = "See your agent's public key")]
    WhoAmI,

    #[command(name = "ledger", alias = "l", about = "See your ledger")]
    GetLedger,

    #[command(
        name = "credit_limit",
        alias = "cl",
        about = "See your credit limit: what a credit check would grant your agent now"
    )]
    GetCreditLimit,

    #[command(
        name = "get_current_global_definition",
        alias = "gpd",
        about = "Print the network's current GlobalDefinition migration config as JSON"
    )]
    GetGlobalDefinitions,

    #[command(
        name = "get_latest_global_definition",
        about = "Print the network's newest GlobalDefinition migration config as JSON, whether or not it is in force yet: the one a write replaces"
    )]
    GetLatestGlobalDefinition,

    #[command(
        name = "schedule_unyt_bridging_n1_collect_withdrawals",
        alias = "sun1",
        about = "Schedule UNYT bridging N1 collect withdrawals"
    )]
    ScheduleUnytBridgingN1CollectWithdrawals {
        #[arg(long)]
        connect_bridge_agent: String,

        #[arg(long)]
        connect_bridge_dna: String,

        #[arg(long)]
        contract_address: String,
    },

    #[command(
        name = "unyt_bridging_n2_initiate_deposit",
        alias = "un2",
        about = "UNYT bridging N2 initiate deposit"
    )]
    UnytBridgingN2InitiateDeposit,

    #[command(
        name = "create_smart_agreement",
        alias = "csa",
        about = "Create a SmartAgreement from a JSON payload file (use '-' for stdin). ActionHashB64/AgentPubKeyB64 strings in the payload are auto-converted."
    )]
    CreateSmartAgreement {
        #[arg(
            long,
            help = "Path to JSON payload matching SmartAgreement, or '-' for stdin"
        )]
        payload_file: String,
    },

    #[command(
        name = "create_proposal",
        alias = "cp",
        about = "Create a payment proposal (the `create_proposal` extern) from a JSON payload file (use '-' for stdin). ProposalInput = { counterparty: AgentPubKeyB64, amount: UnitMap (e.g. {\"0\": \"5\"} for the base unit; values are strings), note?, lane_definitions? }. Headless counterpart of the in-app transfer modal."
    )]
    CreateProposal {
        #[arg(
            long,
            help = "Path to JSON payload matching ProposalInput, or '-' for stdin"
        )]
        payload_file: String,
    },

    #[command(
        name = "create_commitment",
        alias = "cc",
        about = "Create a payment commitment (the `create_commitment` extern) from a JSON payload file (use '-' for stdin). CommitmentInput = { counterparty: AgentPubKeyB64, amount: UnitMap (a payment is negative: {\"0\": \"-5\"} pays 5 of the base unit; values are strings), note?, lane_definitions?: [ActionHashB64] }."
    )]
    CreateCommitment {
        #[arg(
            long,
            help = "Path to JSON payload matching CommitmentInput, or '-' for stdin"
        )]
        payload_file: String,
    },

    #[command(
        name = "execute_rave",
        about = "Run a smart agreement (the `execute_rave` extern) from a JSON payload file (use '-' for stdin). RAVEExecuteInputs = { ea_id: ActionHashB64, global_definition: ActionHashB64, executor_inputs: the agreement's executor provided inputs, lane_definitions?: [ActionHashB64] }. Prints the run's hash and output."
    )]
    ExecuteRave {
        #[arg(
            long,
            help = "Path to JSON payload matching RAVEExecuteInputs, or '-' for stdin"
        )]
        payload_file: String,
    },

    #[command(
        name = "get_chain_standing",
        about = "Print what the network serves for an agent's chain (the `get_chain_standing` extern) as JSON: its status, every warrant against it and each of its actions the network rejected."
    )]
    GetChainStanding {
        #[arg(long, value_parser = AgentPubKeyB64::from_str, help = "The agent, as its base64 key")]
        agent: AgentPubKeyB64,
    },

    #[command(
        name = "get_recovered_commitments",
        about = "Print every commitment recovered under every recovery agreement the network named (the `get_recovered_commitments` extern) as a JSON array of { commitment, method, agent, agreement, run }."
    )]
    GetRecoveredCommitments,

    #[command(
        name = "update_smart_agreement",
        alias = "usa",
        about = "Update an existing SmartAgreement. Payload must match UpdateSmartAgreementInput { previous_smart_agreement_hash, updated_smart_agreement }."
    )]
    UpdateSmartAgreement {
        #[arg(long, help = "Path to JSON payload, or '-' for stdin")]
        payload_file: String,
    },

    #[command(
        name = "create_code_template",
        alias = "cct",
        about = "Create a CodeTemplate from a JSON payload file (use '-' for stdin)."
    )]
    CreateCodeTemplate {
        #[arg(
            long,
            help = "Path to JSON payload matching CodeTemplate, or '-' for stdin"
        )]
        payload_file: String,
    },

    #[command(
        name = "update_code_template",
        alias = "uct",
        about = "Update an existing CodeTemplate. Payload matches UpdateCodeTemplateInput."
    )]
    UpdateCodeTemplate {
        #[arg(long, help = "Path to JSON payload, or '-' for stdin")]
        payload_file: String,
    },

    #[command(
        name = "get_smart_agreement",
        alias = "gsa",
        about = "Fetch a single SmartAgreementExt by ActionHashB64 and print as JSON."
    )]
    GetSmartAgreement {
        #[arg(long)]
        hash: String,
    },

    #[command(
        name = "get_all_smart_agreements",
        alias = "gasa",
        about = "List all agreements in a folder as JSON (outer = identity, inner = versions). Use to find the current head hash for updates."
    )]
    GetAllSmartAgreements {
        #[arg(long)]
        folder: Folder,
    },

    #[command(
        name = "get_code_template",
        alias = "gct",
        about = "Fetch a single CodeTemplateExt by ActionHashB64 and print as JSON."
    )]
    GetCodeTemplate {
        #[arg(long)]
        hash: String,
    },

    #[command(
        name = "get_code_templates_by_folder",
        alias = "gctf",
        about = "List code templates in a folder as JSON."
    )]
    GetCodeTemplatesByFolder {
        #[arg(long)]
        folder: Folder,
    },

    #[command(
        name = "reserver",
        about = "Run as the lane's reserver: reserve each swap commitment sent to this agent through the lane's credit limit adjustment, then accept it. Reject any commitment that is not the swap, and any swap not reserved within the adjustment's reserve_window_seconds. With a HOT exit list, accept each swap out that its sender's allowance covers, then reserve it to lower the total"
    )]
    Reserver {
        #[arg(
            long,
            help = "Run as a daemon: re-evaluate every N seconds after the previous tick completes. If omitted, runs once and exits."
        )]
        run_interval_sec: Option<u64>,
        #[arg(
            long,
            env = "HOT_EXIT_LIST",
            value_name = "ACTION_HASH",
            value_parser = ActionHashB64::from_str,
            help = "The HOT exit list version whose agreements' runs pay what a sender can swap out. Without it, a swap out is rejected as any other commitment that is not the swap."
        )]
        hot_exit_list: Option<ActionHashB64>,
    },

    #[command(
        name = "collect_fees",
        alias = "cf",
        about = "Run as the network's fee collector: execute the fee-collection agreement on the fees parked to this agent, in batches the DNA accepts, then accept each fee-collection RAVE as a receipt. A failed batch or RAVE is left for the next run rather than stopping the collection."
    )]
    CollectFees,

    #[command(
        name = "voucher_payer",
        about = "Pay HoloFuel voucher claims: commit to each inbound payment request whose note is a payload the voucher worker signed, after reserving its claim with the worker"
    )]
    VoucherPayer {
        #[arg(long, env = "VOUCHER_WORKER_URL")]
        worker_url: String,
        #[arg(
            long,
            env = "VOUCHER_WORKER_PUBKEY_HEX",
            help = "The worker's public key, as GET /v1/public-key serves it"
        )]
        worker_pubkey_hex: String,
        #[arg(
            long,
            env = "VOUCHER_DNA_HASH",
            help = "Optional: checked against the app cell's DNA hash at start"
        )]
        dna_hash: Option<String>,
        #[arg(
            long,
            default_value = "0",
            help = "The unit the claims are paid in. The fee comes from the network's global definition."
        )]
        unit_index: String,
        #[arg(
            long,
            value_parser = clap::value_parser!(u64).range(1..),
            help = "Run as a daemon: re-evaluate every N seconds after the previous tick completes. If omitted, runs once and exits."
        )]
        run_interval_sec: Option<u64>,
    },
}

impl ZomeCommand {
    pub fn global_definition(&self) -> Option<Definition> {
        match self {
            ZomeCommand::GetGlobalDefinitions => Some(Definition::Current),
            ZomeCommand::GetLatestGlobalDefinition => Some(Definition::Latest),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::{CommandFactory, Parser};
    use rave_engine::types::FolderType;

    /// clap's own structural check — catches conflicting flags, bad defaults,
    /// duplicate names, etc. at test time rather than first run.
    #[test]
    fn cli_definition_is_valid() {
        Cli::command().debug_assert();
    }

    #[test]
    fn a_release_build_prints_the_release_version() {
        assert_eq!(version(Some("0.116.0.1")), "0.116.0.1");
        assert_eq!(version(Some("0.116.0-dev.0.0")), "0.116.0-dev.0.0");
    }

    #[test]
    fn any_other_build_prints_the_crate_version() {
        assert_eq!(version(None), env!("CARGO_PKG_VERSION"));
        assert_eq!(version(Some("")), env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn version_flag_prints_the_build_version() {
        assert_eq!(
            Cli::command().render_version(),
            format!("unyt_cli {VERSION}\n")
        );
        let printed = Cli::try_parse_from(["unyt_cli", "--version"]).unwrap_err();
        assert_eq!(printed.kind(), clap::error::ErrorKind::DisplayVersion);
        assert_eq!(printed.to_string(), format!("unyt_cli {VERSION}\n"));
    }

    #[test]
    fn parses_nested_zome_subcommand_and_alias() {
        for argv in [
            ["unyt_cli", "zome_call", "whoami"],
            ["unyt_cli", "z", "whoami"],
        ] {
            let cli = Cli::try_parse_from(argv).unwrap();
            assert!(matches!(
                cli.cmd,
                Command::ZomeCommand {
                    cmd: ZomeCommand::WhoAmI
                }
            ));
        }
    }

    #[test]
    fn parses_voucher_payer() {
        let cli = Cli::try_parse_from([
            "unyt_cli",
            "zome_call",
            "voucher_payer",
            "--worker-url",
            "https://vouchers.test",
            "--worker-pubkey-hex",
            "00",
            "--dna-hash",
            "uhC0k",
        ])
        .unwrap();
        assert!(matches!(
            cli.cmd,
            Command::ZomeCommand {
                cmd: ZomeCommand::VoucherPayer {
                    run_interval_sec: None,
                    ..
                }
            }
        ));
    }

    #[test]
    fn voucher_payer_bounds_its_numbers() {
        let parse = |extra: &[&str]| {
            let mut args = vec![
                "unyt_cli",
                "zome_call",
                "voucher_payer",
                "--worker-url",
                "https://vouchers.test",
                "--worker-pubkey-hex",
                "00",
            ];
            args.extend_from_slice(extra);
            Cli::try_parse_from(args)
        };
        assert!(parse(&[]).is_ok(), "--dna-hash is optional");
        assert!(parse(&["--run-interval-sec", "1"]).is_ok());
        assert!(parse(&["--run-interval-sec", "0"]).is_err());
    }

    #[test]
    fn common_opts_defaults_carry_over() {
        let cli = Cli::try_parse_from(["unyt_cli", "zome_call", "ledger"]).unwrap();
        assert_eq!(cli.common.admin_port, 8800);
        assert_eq!(cli.common.app_port, 30000);
        assert_eq!(cli.common.app_id, "unyt-progenitor");
        assert_eq!(cli.common.ham_request_timeout_secs, 120);
        assert!(!cli.common.force_fresh_attach);
        assert!(!cli.common.allow_cap_grant_signing);
    }

    #[test]
    fn common_opts_flags_override_defaults() {
        let cli = Cli::try_parse_from([
            "unyt_cli",
            "--admin-port",
            "9999",
            "--force-fresh-attach",
            "zome_call",
            "ledger",
        ])
        .unwrap();
        assert_eq!(cli.common.admin_port, 9999);
        assert!(cli.common.force_fresh_attach);
    }

    const LAIR_URL: &str = "unix:///var/lib/holochain/lair/socket?k=abc123";

    /// A node laid out as the fleet lays one out: a conductor config naming an
    /// external `lair_server`, and the passphrase that unlocks it.
    fn node_with_lair() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("temp dir");
        std::fs::write(
            dir.path().join("conductor-config.yaml"),
            format!("keystore:\n  type: lair_server\n  connection_url: {LAIR_URL}\n"),
        )
        .expect("write conductor config");
        std::fs::write(dir.path().join("lair-passphrase"), b"deadbeef\n")
            .expect("write lair passphrase");
        dir
    }

    /// A node with neither file on it: the machine `unyt_cli` runs a local
    /// sandbox on, pointed at the fleet's paths by default.
    fn node_with_nothing() -> tempfile::TempDir {
        tempfile::tempdir().expect("temp dir")
    }

    /// The common options an operator would type to point the CLI at `node`.
    fn opts_for_node(
        node: &tempfile::TempDir,
        conductor_config: &str,
        extra: &[&str],
    ) -> CommonOpts {
        let mut argv = vec![
            "unyt_cli".to_string(),
            "--conductor-config".to_string(),
            node.path().join(conductor_config).display().to_string(),
            "--lair-passphrase-file".to_string(),
            node.path().join("lair-passphrase").display().to_string(),
        ];
        argv.extend(extra.iter().map(|a| a.to_string()));
        argv.extend(["zome_call".to_string(), "ledger".to_string()]);
        Cli::try_parse_from(argv).expect("parse").common
    }

    #[test]
    fn the_cli_connects_through_lair() {
        let node = node_with_lair();
        let cfg = opts_for_node(&node, "conductor-config.yaml", &[])
            .ham_config()
            .expect("a node with an external lair_server configures lair signing");
        assert_eq!(
            cfg.lair.expect("lair signing").connection_url.as_str(),
            LAIR_URL
        );
        assert!(
            !cfg.allow_cap_grant_signing,
            "reading a node's lair is not permission to write to its chain"
        );
    }

    #[test]
    fn a_node_without_lair_stops_the_cli() {
        // Both answers a node can fail with, neither of which may fall back
        // without the flag: no lair on the node at all, and a passphrase whose
        // conductor config is not where the operator said.
        for node in [node_with_nothing(), node_with_lair()] {
            let err = opts_for_node(&node, "absent-conductor-config.yaml", &[])
                .ham_config()
                .expect_err(
                    "without lair there is no signing path that does not write to the chain",
                )
                .to_string();
            assert!(err.contains("--allow-cap-grant-signing"), "{err}");
        }
    }

    #[test]
    fn the_flag_is_the_one_way_to_ask_for_the_chain_write() {
        // Neither file, which is the whole of the absence: a node still
        // carrying a passphrase was provisioned with a lair, so its config
        // path is a typo, and a typo is fatal either way.
        let node = node_with_nothing();
        let cfg = opts_for_node(
            &node,
            "absent-conductor-config.yaml",
            &["--allow-cap-grant-signing"],
        )
        .ham_config()
        .expect("the operator asked for the cap-grant path by name");
        assert!(cfg.lair.is_none());
        assert!(cfg.allow_cap_grant_signing);
        opts_for_node(&node, "absent-conductor-config.yaml", &[])
            .ham_config()
            .expect_err("nothing but the flag reaches the chain-writing path");
    }

    #[test]
    fn nothing_in_the_environment_can_ask_for_the_chain_write() {
        let cmd = Cli::command();
        let flag = cmd
            .get_arguments()
            .find(|a| a.get_id() == "allow_cap_grant_signing")
            .expect("the flag is part of the CLI");
        assert!(
            flag.get_env().is_none(),
            "an env source would let a systemd unit or a stray export put this agent back on \
             the chain-writing path without anyone typing it"
        );
    }

    #[test]
    fn the_flag_still_prefers_lair_when_the_node_has_it() {
        let node = node_with_lair();
        let cfg = opts_for_node(
            &node,
            "conductor-config.yaml",
            &["--allow-cap-grant-signing"],
        )
        .ham_config()
        .expect("lair signing stays available");
        assert_eq!(
            cfg.lair.expect("lair signing").connection_url.as_str(),
            LAIR_URL,
            "the flag permits the chain write, it does not ask for one"
        );
    }

    #[test]
    fn folder_value_enum_accepts_capitalized_and_rejects_unknown() {
        let cli = Cli::try_parse_from([
            "unyt_cli",
            "zome_call",
            "get_all_smart_agreements",
            "--folder",
            "Public",
        ])
        .unwrap();
        assert!(matches!(
            cli.cmd,
            Command::ZomeCommand {
                cmd: ZomeCommand::GetAllSmartAgreements {
                    folder: Folder::Public
                }
            }
        ));
        assert!(Cli::try_parse_from([
            "unyt_cli",
            "zome_call",
            "get_all_smart_agreements",
            "--folder",
            "public",
        ])
        .is_err());
    }

    #[test]
    fn folder_maps_to_rave_folder_type() {
        assert!(matches!(
            FolderType::from(Folder::Public),
            FolderType::Public
        ));
        assert!(matches!(FolderType::from(Folder::Lane), FolderType::Lane));
        assert!(matches!(
            FolderType::from(Folder::System),
            FolderType::System
        ));
    }

    #[test]
    fn each_global_definition_read_calls_the_zome_function_it_is_named_for() {
        for name in [
            "get_current_global_definition",
            "get_latest_global_definition",
        ] {
            let Command::ZomeCommand { cmd } = Cli::try_parse_from(["unyt_cli", "zome_call", name])
                .unwrap()
                .cmd
            else {
                panic!("expected a zome call");
            };
            assert_eq!(cmd.global_definition().map(Definition::zome_fn), Some(name));
        }
    }

    #[test]
    fn parses_progenitor_read_commands() {
        assert!(matches!(
            Cli::try_parse_from(["unyt_cli", "progenitor", "global", "get"])
                .unwrap()
                .cmd,
            Command::Progenitor {
                cmd: ProgenitorCommand::Global {
                    cmd: GlobalCmd::Get
                }
            }
        ));
        assert!(matches!(
            Cli::try_parse_from(["unyt_cli", "progenitor", "lane", "list"])
                .unwrap()
                .cmd,
            Command::Progenitor {
                cmd: ProgenitorCommand::Lane { cmd: LaneCmd::List }
            }
        ));
        assert!(matches!(
            Cli::try_parse_from(["unyt_cli", "progenitor", "units", "list"])
                .unwrap()
                .cmd,
            Command::Progenitor {
                cmd: ProgenitorCommand::Units {
                    cmd: UnitsCmd::List
                }
            }
        ));
        // `p` alias resolves to the same group.
        assert!(matches!(
            Cli::try_parse_from(["unyt_cli", "p", "global", "get"])
                .unwrap()
                .cmd,
            Command::Progenitor { .. }
        ));
    }

    #[test]
    fn active_agreements_refuses_a_lane_conflict_unless_asked() {
        let allows = |args: &[&str]| match Cli::try_parse_from(
            ["unyt_cli", "progenitor", "active-agreements"]
                .iter()
                .chain(args),
        )
        .unwrap()
        .cmd
        {
            Command::Progenitor {
                cmd:
                    ProgenitorCommand::ActiveAgreements {
                        allow_lane_conflict,
                    },
            } => allow_lane_conflict,
            other => panic!("expected active-agreements, got {other:?}"),
        };
        assert!(!allows(&[]));
        assert!(allows(&["--allow-lane-conflict"]));
    }

    #[test]
    fn extend_windows_requires_an_rfc_3339_until() {
        use holochain_types::prelude::Timestamp;
        let until = |args: &[&str]| -> Result<Timestamp, clap::Error> {
            let argv = [&["unyt_cli", "progenitor", "extend-windows"][..], args].concat();
            match Cli::try_parse_from(argv)?.cmd {
                Command::Progenitor {
                    cmd: ProgenitorCommand::ExtendWindows(args),
                } => Ok(args.until),
                other => panic!("expected extend-windows, got {other:?}"),
            }
        };
        assert_eq!(
            until(&["--until", "2026-11-01T00:00:00Z"]).unwrap(),
            Timestamp::from_micros(1_793_491_200_000_000)
        );
        assert_eq!(
            until(&[]).unwrap_err().kind(),
            clap::error::ErrorKind::MissingRequiredArgument
        );
        assert!(until(&["--until", "2026-11-01"]).is_err());
    }

    const RECOVERY_AGENT: &str = "uhCAkIvv3yjHL18FjfMg1XWX-bDP8gUoQ0ySGpy74_t_ZKhuVFB-N";

    #[test]
    fn execute_rave_takes_a_payload_file() {
        assert!(matches!(
            Cli::try_parse_from(["unyt_cli", "zome_call", "execute_rave", "--payload-file", "-"])
                .unwrap()
                .cmd,
            Command::ZomeCommand {
                cmd: ZomeCommand::ExecuteRave { payload_file }
            } if payload_file == "-"
        ));
        assert!(Cli::try_parse_from(["unyt_cli", "zome_call", "execute_rave"]).is_err());
    }

    #[test]
    fn the_reserver_runs_once_or_every_interval_on_the_hot_exit_list_it_is_given() {
        let parsed = |args: &[&str]| match Cli::try_parse_from(args).unwrap().cmd {
            Command::ZomeCommand {
                cmd:
                    ZomeCommand::Reserver {
                        run_interval_sec,
                        hot_exit_list,
                    },
            } => (run_interval_sec, hot_exit_list),
            other => panic!("parsed as {other:?}"),
        };
        assert_eq!(parsed(&["unyt_cli", "zome_call", "reserver"]), (None, None));
        let list = ActionHashB64::from(holochain_types::dna::ActionHash::from_raw_32(vec![2; 32]));
        assert_eq!(
            parsed(&[
                "unyt_cli",
                "zome_call",
                "reserver",
                "--run-interval-sec",
                "30",
                "--hot-exit-list",
                &list.to_string(),
            ]),
            (Some(30), Some(list))
        );
    }

    #[test]
    fn parses_collect_fees_and_its_alias() {
        for name in ["collect_fees", "cf"] {
            assert!(matches!(
                Cli::try_parse_from(["unyt_cli", "zome_call", name])
                    .unwrap()
                    .cmd,
                Command::ZomeCommand {
                    cmd: ZomeCommand::CollectFees
                }
            ));
        }
    }

    #[test]
    fn the_runbook_reads_take_an_agent_key_or_nothing() {
        let parse = |args: &[&str]| {
            Cli::try_parse_from(["unyt_cli", "zome_call"].iter().chain(args)).map(|cli| cli.cmd)
        };
        assert!(matches!(
            parse(&["get_chain_standing", "--agent", RECOVERY_AGENT]).unwrap(),
            Command::ZomeCommand {
                cmd: ZomeCommand::GetChainStanding { agent }
            } if agent.to_string() == RECOVERY_AGENT
        ));
        assert!(parse(&["get_chain_standing"]).is_err());
        assert!(parse(&["get_chain_standing", "--agent", "uhCAknotakey"]).is_err());
        assert!(matches!(
            parse(&["get_recovered_commitments"]).unwrap(),
            Command::ZomeCommand {
                cmd: ZomeCommand::GetRecoveredCommitments
            }
        ));
    }

    #[test]
    fn parses_credit_limit_and_its_alias() {
        for name in ["credit_limit", "cl"] {
            assert!(matches!(
                Cli::try_parse_from(["unyt_cli", "zome_call", name])
                    .unwrap()
                    .cmd,
                Command::ZomeCommand {
                    cmd: ZomeCommand::GetCreditLimit
                }
            ));
        }
    }

    #[test]
    fn each_definition_write_takes_its_days_or_its_until_only_when_asked() {
        let end_of = |args: &[&str]| {
            Cli::try_parse_from(["unyt_cli", "progenitor", "global"].iter().chain(args)).map(
                |cli| match cli.cmd {
                    Command::Progenitor {
                        cmd: ProgenitorCommand::Global { cmd },
                    } => match cmd {
                        GlobalCmd::SetMigration { file, window } => {
                            assert_eq!(file, "f");
                            window.end()
                        }
                        GlobalCmd::SetRecovery { agent, window } => {
                            assert_eq!(agent.to_string(), RECOVERY_AGENT);
                            window.end()
                        }
                        GlobalCmd::SetAdjustment {
                            opening_total,
                            window,
                        } => {
                            assert_eq!(opening_total, "1000.50");
                            window.end()
                        }
                        other => panic!("expected a definition write, got {other:?}"),
                    },
                    other => panic!("expected a global command, got {other:?}"),
                },
            )
        };
        let until = "2026-11-15T00:00:00Z";
        let until_at = Timestamp::from_str(until).unwrap();
        for command in [
            &["set-migration", "--file", "f"][..],
            &["set-recovery", "--agent", RECOVERY_AGENT],
            &["set-adjustment", "--opening-total", "1000.50"],
        ] {
            let with = |end: &[&str]| end_of(&[command, end].concat());
            assert_eq!(with(&[]).unwrap(), WindowEnd::KeepLength, "{command:?}");
            assert_eq!(
                with(&["--days", "1"]).unwrap(),
                WindowEnd::Days(1),
                "{command:?}"
            );
            assert_eq!(
                with(&["--days", "90"]).unwrap(),
                WindowEnd::Days(90),
                "{command:?}"
            );
            assert!(with(&["--days", "0"]).is_err(), "{command:?}");
            assert!(with(&["--days", "91"]).is_err(), "{command:?}");
            assert_eq!(
                with(&["--until", until]).unwrap(),
                WindowEnd::Until(until_at),
                "{command:?}"
            );
            assert!(with(&["--until", "next week"]).is_err(), "{command:?}");
            assert!(
                with(&["--days", "1", "--until", until]).is_err(),
                "{command:?}"
            );
        }
        assert!(end_of(&["set-recovery"]).is_err());
        assert!(end_of(&["set-recovery", "--agent", "uhCAknotakey"]).is_err());
        assert!(end_of(&["set-adjustment"]).is_err());
        assert!(end_of(&["set-adjustment", "--opening-total", "lots"]).is_err());
    }

    #[test]
    fn hot_exit_lists_or_adds_or_removes_one_agreement_version() {
        let agreement =
            ActionHashB64::from(holochain_types::dna::ActionHash::from_raw_32(vec![1; 32]));
        let parsed = |args: &[&str]| {
            Cli::try_parse_from(["unyt_cli", "progenitor", "hot-exit"].iter().chain(args)).map(
                |cli| match cli.cmd {
                    Command::Progenitor {
                        cmd: ProgenitorCommand::HotExit { cmd },
                    } => cmd,
                    other => panic!("expected a hot-exit command, got {other:?}"),
                },
            )
        };
        assert!(matches!(parsed(&["list"]).unwrap(), HotExitCmd::List));
        let typed = agreement.to_string();
        for name in ["add", "remove"] {
            match (name, parsed(&[name, "--agreement", &typed]).unwrap()) {
                ("add", HotExitCmd::Add { agreement: read })
                | ("remove", HotExitCmd::Remove { agreement: read }) => {
                    assert_eq!(read, agreement)
                }
                (_, other) => panic!("{name} parsed as {other:?}"),
            }
            assert!(parsed(&[name]).is_err(), "{name}");
            assert!(
                parsed(&[name, "--agreement", "uhCkknotahash"]).is_err(),
                "{name}"
            );
        }
    }
}
