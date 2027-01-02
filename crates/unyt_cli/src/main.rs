use clap::Parser;
use unyt_cli::*;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // Logs go to stderr, so stdout stays the commands' JSON. `RUST_LOG` overrides the default.
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "warn,unyt_cli=info,ham=info".into()),
        )
        .with_writer(std::io::stderr)
        .init();
    let cli = Cli::parse();

    match cli.cmd {
        Command::ZomeCommand { cmd } => match cmd {
            ZomeCommand::WhoAmI => {
                _ = actions::dashboard::whoami(cli.common).await?;
                return Ok(());
            }
            ZomeCommand::GetLedger => actions::dashboard::get_ledger(cli.common).await?,
            ZomeCommand::GetCreditLimit => actions::dashboard::get_credit_limit(cli.common).await?,
            cmd @ (ZomeCommand::GetGlobalDefinitions | ZomeCommand::GetLatestGlobalDefinition) => {
                if let Some(definition) = cmd.global_definition() {
                    actions::zome_call::global::print_global_definition(cli.common, definition)
                        .await?
                }
            }
            ZomeCommand::ScheduleUnytBridgingN1CollectWithdrawals {
                connect_bridge_agent,
                connect_bridge_dna,
                contract_address,
            } => {
                actions::zome_call::bridging::schedule_unyt_bridging_n1_collect_withdrawals(
                    cli.common,
                    connect_bridge_agent,
                    connect_bridge_dna,
                    contract_address,
                )
                .await?
            }
            ZomeCommand::UnytBridgingN2InitiateDeposit => {
                actions::zome_call::bridging::unyt_bridging_n2_initiate_deposit(cli.common).await?
            }
            ZomeCommand::CreateSmartAgreement { payload_file } => {
                actions::zome_call::smart_agreement::create_smart_agreement(
                    cli.common,
                    payload_file,
                )
                .await?
            }
            ZomeCommand::CreateProposal { payload_file } => {
                actions::zome_call::smart_agreement::create_proposal(cli.common, payload_file)
                    .await?
            }
            ZomeCommand::CreateCommitment { payload_file } => {
                actions::zome_call::smart_agreement::create_commitment(cli.common, payload_file)
                    .await?
            }
            ZomeCommand::ExecuteRave { payload_file } => {
                actions::zome_call::smart_agreement::execute_rave(cli.common, payload_file).await?
            }
            ZomeCommand::GetChainStanding { agent } => {
                actions::zome_call::recovery::print_chain_standing(cli.common, agent).await?
            }
            ZomeCommand::GetRecoveredCommitments => {
                actions::zome_call::recovery::print_recovered_commitments(cli.common).await?
            }
            ZomeCommand::UpdateSmartAgreement { payload_file } => {
                actions::zome_call::smart_agreement::update_smart_agreement(
                    cli.common,
                    payload_file,
                )
                .await?
            }
            ZomeCommand::CreateCodeTemplate { payload_file } => {
                actions::zome_call::smart_agreement::create_code_template(cli.common, payload_file)
                    .await?
            }
            ZomeCommand::UpdateCodeTemplate { payload_file } => {
                actions::zome_call::smart_agreement::update_code_template(cli.common, payload_file)
                    .await?
            }
            ZomeCommand::GetSmartAgreement { hash } => {
                actions::zome_call::smart_agreement::get_smart_agreement(cli.common, hash).await?
            }
            ZomeCommand::GetAllSmartAgreements { folder } => {
                actions::zome_call::smart_agreement::get_all_smart_agreements(cli.common, folder)
                    .await?
            }
            ZomeCommand::GetCodeTemplate { hash } => {
                actions::zome_call::smart_agreement::get_code_template(cli.common, hash).await?
            }
            ZomeCommand::GetCodeTemplatesByFolder { folder } => {
                actions::zome_call::smart_agreement::get_code_templates_by_folder(
                    cli.common, folder,
                )
                .await?
            }
            ZomeCommand::Reserver {
                run_interval_sec,
                hot_exit_list,
            } => {
                actions::zome_call::reserver::reserver(cli.common, run_interval_sec, hot_exit_list)
                    .await?
            }
            ZomeCommand::CollectFees => {
                actions::zome_call::collect_fees::collect_fees(cli.common).await?
            }
            ZomeCommand::VoucherPayer {
                worker_url,
                worker_pubkey_hex,
                dna_hash,
                unit_index,
                run_interval_sec,
            } => {
                actions::zome_call::voucher_payer::voucher_payer(
                    cli.common,
                    actions::zome_call::voucher_payer::Options {
                        worker_url,
                        worker_pubkey_hex,
                        dna_hash,
                        unit_index,
                        run_interval_sec,
                    },
                )
                .await?
            }
        },
        Command::Progenitor { cmd } => match cmd {
            ProgenitorCommand::Global { cmd } => match cmd {
                GlobalCmd::Get => actions::zome_call::global::get_global_config(cli.common).await?,
                GlobalCmd::SetMigration { file, window } => {
                    actions::zome_call::global::set_migration_config(cli.common, file, window.end())
                        .await?
                }
                GlobalCmd::SetRecovery { agent, window } => {
                    actions::zome_call::global::set_unit_recovery(cli.common, agent, window.end())
                        .await?
                }
                GlobalCmd::SetAdjustment {
                    opening_total,
                    window,
                } => {
                    actions::zome_call::global::set_adjustment(
                        cli.common,
                        opening_total,
                        window.end(),
                    )
                    .await?
                }
            },
            ProgenitorCommand::HotExit { cmd } => {
                actions::zome_call::hot_exit::hot_exit(cli.common, cmd).await?
            }
            ProgenitorCommand::Lane { cmd } => match cmd {
                LaneCmd::List => actions::zome_call::lane::get_all_lane(cli.common).await?,
            },
            ProgenitorCommand::Units { cmd } => match cmd {
                UnitsCmd::List => {
                    actions::zome_call::global::get_global_units_details(cli.common).await?
                }
            },
            ProgenitorCommand::Holofuel { cmd } => match cmd {
                HolofuelCmd::Setup(args) => actions::holofuel::setup(cli.common, *args).await?,
            },
            ProgenitorCommand::ExtendWindows(args) => {
                actions::extend_windows::extend_windows(cli.common, args).await?
            }
            ProgenitorCommand::ActiveAgreements {
                allow_lane_conflict,
            } => {
                actions::zome_call::active_agreements::print_active_agreements(
                    cli.common,
                    allow_lane_conflict,
                )
                .await?
            }
        },
    }

    Ok(())
}
