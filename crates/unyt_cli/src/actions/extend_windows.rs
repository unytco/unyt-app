//! `progenitor extend-windows`: writes the network's global definition and each
//! lane's definition back unchanged, in a window that starts where the newest
//! one ends and ends at `--until`, wherever the newest ends before it.
//!
//! It reads each definition and writes it back, so run it when nobody is editing
//! the network from the app: an edit landing between the read and the write is
//! replaced by what this run read.

use super::{expires, DAY_SECS};
use crate::CommonOpts;
use crate::{ALLIANCE, TRANSACTOR};
use anyhow::{anyhow, bail, ensure, Context, Result};
use ham::Ham;
use holochain_types::dna::{ActionHash, ActionHashB64};
use holochain_types::prelude::Timestamp;
use rave_engine::types::*;
use std::time::Duration;

/// How far a write may reach: the longest `--days`, and how far past now
/// `--until` may be. A window can never be pulled back in once it is written,
/// because a replacement is placed at its predecessor's expiry, so a slipped
/// digit would hold every edit and every permission space pinned to that
/// definition for as long as it names, with a fresh network the only way back.
/// A quarter is the longest wait worth making unrecoverable.
pub(crate) const MAX_DAYS: u32 = 90;

#[derive(Debug, clap::Args)]
pub struct ExtendWindowsArgs {
    /// When every definition this writes ends, as an RFC 3339 timestamp after now
    /// and at most 90 days from it. It is also when the NEXT edit takes effect,
    /// since an edit waits for the window it is written behind to end.
    #[arg(long, value_name = "TIMESTAMP")]
    pub until: Timestamp,
}

pub(crate) fn check_until(now: Timestamp, until: Timestamp) -> Result<()> {
    ensure!(until > now, "--until {until} is not after now, {now}");
    let furthest = expires(now, window(MAX_DAYS))?;
    ensure!(
        until <= furthest,
        "--until {until} is more than {MAX_DAYS} days from now, past {furthest}"
    );
    Ok(())
}

pub(crate) fn window(days: u32) -> Duration {
    Duration::from_secs(u64::from(days) * DAY_SECS)
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Window {
    pub(crate) start: Timestamp,
    pub(crate) expiry: Timestamp,
}

impl Window {
    pub(crate) fn of(definition: &LaneDefinition) -> Self {
        Self {
            start: definition.effective_start_date,
            expiry: definition.expiration_date,
        }
    }

    pub(crate) fn length(&self) -> Result<Duration> {
        self.expiry
            .as_micros()
            .checked_sub(self.start.as_micros())
            .filter(|micros| *micros > 0)
            .and_then(|micros| u64::try_from(micros).ok())
            .map(Duration::from_micros)
            .ok_or_else(|| {
                anyhow!(
                    "a window from {} to {} has no length",
                    self.start,
                    self.expiry
                )
            })
    }
}

/// Starts where the definition ends even when that has passed, since the DNA
/// places a replacement exactly at its predecessor's end. `None` once it already
/// runs to `until`, since a window is never pulled back in.
pub(crate) fn extension(replaced_expiry: Timestamp, until: Timestamp) -> Option<Window> {
    (replaced_expiry < until).then_some(Window {
        start: replaced_expiry,
        expiry: until,
    })
}

/// The global definition written back: the one read, unchanged, carrying the
/// window that follows it. No units, so the extern carries the unit registry
/// forward, and the migration trust too unless `migration` overrides it.
pub(crate) fn extended_global(
    newest: GlobalDefinitionExt,
    window: &Window,
    migration: Option<MigrationConfig>,
) -> InitializeGlobalDefinition {
    let mut global_definition = GlobalDefinition::from(newest);
    global_definition.lane_def.effective_start_date = window.start;
    global_definition.lane_def.expiration_date = window.expiry;
    InitializeGlobalDefinition {
        global_definition,
        new_unit_definitions: vec![],
        migration,
    }
}

/// A lane's definition written back the same way. `origin_id` is what names the
/// lane, and it is the only thing that says which lineage this replaces.
fn extended_lane(newest: LaneDefinitionExt, window: &Window) -> LaneDefinitionCreate {
    LaneDefinitionCreate {
        origin_id: newest.origin_id,
        effective_start_date: window.start,
        expiration_date: window.expiry,
        rave_agreements: newest.rave_agreements,
        special_agents: newest.special_agents,
        additional_rave_agreements: newest.additional_rave_agreements,
        additional_special_agents: newest.additional_special_agents,
        service_units: newest.service_units,
    }
}

pub async fn extend_windows(common: CommonOpts, args: ExtendWindowsArgs) -> Result<()> {
    check_until(Timestamp::now(), args.until)?;

    let agent = Ham::connect(common.ham_config()?).await?;

    // The global definition first, because its window caps network-wide
    // validity: a run that stops part way still leaves it running to `--until`.
    let global = extend_global(&agent, args.until).await?;
    let (lanes, unreached) = extend_lanes(&agent, args.until).await?;

    if !unreached.is_empty() {
        bail!(
            "these lanes were not extended, and the network freezes when their windows end: {}. \
             Run this again once they can be read",
            unreached.join(", ")
        );
    }

    // The soonest boundary is the one that stops the network, so that is what an
    // operator needs told, rather than the date this run asked for.
    let runs_until = lanes.into_iter().fold(global, Timestamp::min);
    println!("The network runs until {runs_until}.");
    Ok(())
}

/// Extends the global definition if it needs it, and answers where its windows
/// end afterwards either way.
async fn extend_global(agent: &Ham, until: Timestamp) -> Result<Timestamp> {
    // The newest, not the one in force: a write replaces the newest of the
    // lineage.
    let newest: GlobalDefinitionExt = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_latest_global_definition", ())
        .await
        .context("reading the global definition to extend")?;

    let expiry = newest.lane_def.expiration_date;
    let Some(placed) = extension(expiry, until) else {
        println!("GlobalDefinition already runs until {expiry}, left alone.");
        return Ok(expiry);
    };

    let action: ActionHash = agent
        .call_zome(
            ALLIANCE,
            TRANSACTOR,
            "initialize_global_definition",
            extended_global(newest, &placed, None),
        )
        .await
        .context("extending the global definition")?;
    println!(
        "GlobalDefinition extended to {}: {}",
        placed.expiry,
        ActionHashB64::from(action)
    );
    Ok(placed.expiry)
}

/// Extends every lane that needs it, and answers where each lane's windows end
/// afterwards, along with the lanes this run could not reach. One lane that
/// cannot be read or written does not stop the rest: every other lane is still
/// extended, and the run fails at the end naming the ones that were not.
async fn extend_lanes(agent: &Ham, until: Timestamp) -> Result<(Vec<Timestamp>, Vec<String>)> {
    // `get_all_lane` answers with each lane's newest definition, which is the
    // one a write replaces.
    let lanes: Vec<LaneExt> = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_all_lane", ())
        .await
        .context("reading the lanes to extend")?;

    let mut runs_until = Vec::with_capacity(lanes.len());
    let mut unreached = Vec::new();
    for lane in lanes {
        let name = lane.basic_properties.name;
        // `get_all_lane` drops a definition it cannot read rather than failing,
        // so absent here is "never given one" and "could not be read" together,
        // and neither can be extended.
        let Some(newest) = lane.definition else {
            println!("Lane {name} answers with no definition, so nothing was extended for it.");
            unreached.push(name);
            continue;
        };

        let expiry = newest.expiration_date;
        let Some(placed) = extension(expiry, until) else {
            println!("Lane {name} already runs until {expiry}, left alone.");
            runs_until.push(expiry);
            continue;
        };

        let written: Result<ActionHash> = agent
            .call_zome(
                ALLIANCE,
                TRANSACTOR,
                "update_lane_definition",
                extended_lane(newest, &placed),
            )
            .await;
        match written {
            Ok(action) => {
                println!(
                    "Lane {name} extended to {}: {}",
                    placed.expiry,
                    ActionHashB64::from(action)
                );
                runs_until.push(placed.expiry);
            }
            Err(e) => {
                println!("Lane {name} could not be extended: {e:?}");
                unreached.push(name);
            }
        }
    }
    Ok((runs_until, unreached))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use holochain_types::dna::AgentPubKey;
    use serde_json::json;

    const DAY: i64 = DAY_SECS as i64 * 1_000_000;

    fn at(days: i64) -> Timestamp {
        Timestamp::from_micros(days * DAY)
    }

    fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_32(vec![seed; 32])
    }

    fn lane_definition(start: Timestamp, expiry: Timestamp) -> LaneDefinition {
        LaneDefinition {
            effective_start_date: start,
            expiration_date: expiry,
            special_agents: CommonSpecialAgents {
                bridging_agent: AddressBook {
                    pub_key: AgentPubKey::from_raw_32(vec![1; 32]).into(),
                    address_book_data: serde_json::Value::Null,
                },
                reserver: Some(AddressBook {
                    pub_key: AgentPubKey::from_raw_32(vec![8; 32]).into(),
                    address_book_data: serde_json::Value::Null,
                }),
                ops_accounts: vec![],
                service_infrastructure_account: None,
                unit_issuers: UnitIssuerMap::new(),
            },
            rave_agreements: CommonRAVEAgreements {
                credit_limit_adjustment: Some(hash(201).into()),
                bridging_agreement: None,
                proof_of_service: hash(202).into(),
            },
            additional_special_agents: vec![],
            additional_rave_agreements: vec![],
            service_units: UnitIndexMap::new(),
        }
    }

    pub(crate) fn global(start: Timestamp, expiry: Timestamp) -> GlobalDefinitionExt {
        GlobalDefinitionExt {
            id: hash(200).into(),
            lane_def: lane_definition(start, expiry),
            oracles: Oracles {
                pricing_oracle: Some(AgentPubKey::from_raw_32(vec![9; 32])),
            },
            system_rave_agreements: SystemRAVEAgreements {
                compute_credit_limit: hash(203).into(),
                compute_transaction_fee: TransactionFeeCompute {
                    agreement: hash(204).into(),
                    unit_fees: vec![],
                },
            },
            migration: MigrationConfig {
                closing_notaries: vec![AgentPubKey::from_raw_32(vec![7; 32])],
                closing_threshold: 1,
                upgrade_targets: vec![],
                opening_predecessors: vec![],
            },
            unit_recovery: Some(UnitRecovery {
                agent: AgentPubKey::from_raw_32(vec![6; 32]).into(),
                agreement: hash(207).into(),
            }),
        }
    }

    fn lane(start: Timestamp, expiry: Timestamp) -> LaneDefinitionExt {
        LaneDefinitionExt::from(hash(205), hash(206), lane_definition(start, expiry))
    }

    #[test]
    fn every_replacement_starts_where_its_definition_ends_and_ends_at_until() {
        let (soon, later, lapsed) = (at(1), at(3), at(-5));
        for replaced_expiry in [soon, later, lapsed] {
            assert_eq!(
                extension(replaced_expiry, at(14)),
                Some(Window {
                    start: replaced_expiry,
                    expiry: at(14)
                })
            );
        }
    }

    #[test]
    fn a_definition_already_running_to_until_or_past_it_is_left_alone() {
        assert_eq!(extension(at(14), at(14)), None);
        assert_eq!(extension(at(30), at(14)), None);
    }

    #[test]
    fn until_is_refused_unless_it_is_after_now_and_within_ninety_days() {
        let now = at(10);
        assert!(check_until(now, at(9)).is_err());
        assert!(check_until(now, now).is_err());
        assert!(check_until(now, at(100)).is_ok());
        assert!(check_until(now, Timestamp::from_micros(at(100).as_micros() + 1)).is_err());
    }

    #[tokio::test]
    async fn a_run_refuses_an_until_before_reaching_the_conductor() {
        use clap::Parser;
        let cli = crate::Cli::try_parse_from([
            "unyt_cli",
            "progenitor",
            "extend-windows",
            "--until",
            "2000-01-01T00:00:00Z",
        ])
        .unwrap();
        let crate::Command::Progenitor {
            cmd: crate::ProgenitorCommand::ExtendWindows(args),
        } = cli.cmd
        else {
            panic!("expected extend-windows");
        };
        let refused = extend_windows(cli.common, args).await.unwrap_err();
        assert!(
            refused.to_string().contains("is not after now"),
            "{refused}"
        );
    }

    #[test]
    fn an_extended_global_definition_changes_only_its_window() {
        let newest = global(at(2), at(3));
        let placed = Window {
            start: at(3),
            expiry: at(33),
        };
        let payload = extended_global(newest.clone(), &placed, None);
        assert_eq!(
            payload.global_definition.lane_def.special_agents.reserver,
            newest.lane_def.special_agents.reserver
        );

        assert_eq!(
            payload.global_definition.lane_def.effective_start_date,
            at(3)
        );
        assert_eq!(payload.global_definition.lane_def.expiration_date, at(33));
        // Nothing else moved: put the old window back and it is the definition
        // that was read. The migration trust rides in the nested field the
        // extern accepts as unchanged, with no override beside it.
        let mut written = payload.global_definition;
        written.lane_def.effective_start_date = at(2);
        written.lane_def.expiration_date = at(3);
        assert_eq!(
            serde_json::to_value(&written).unwrap(),
            serde_json::to_value(GlobalDefinition::from(newest)).unwrap()
        );
        assert!(payload.new_unit_definitions.is_empty());
        assert!(payload.migration.is_none());
    }

    #[test]
    fn a_global_definition_written_back_with_a_migration_override_carries_it() {
        let newest = global(at(2), at(3));
        let placed = Window {
            start: at(3),
            expiry: at(33),
        };
        let override_config = MigrationConfig {
            closing_threshold: 2,
            ..newest.migration.clone()
        };

        let payload = extended_global(newest, &placed, Some(override_config.clone()));

        assert_eq!(payload.migration, Some(override_config));
    }

    #[test]
    fn an_extended_lane_definition_names_its_lane_and_changes_only_its_window() {
        let newest = lane(at(2), at(3));
        let placed = Window {
            start: at(3),
            expiry: at(33),
        };
        let written = extended_lane(newest.clone(), &placed);

        assert_eq!(written.origin_id, newest.origin_id);
        assert_eq!(written.effective_start_date, at(3));
        assert_eq!(written.expiration_date, at(33));
        let mut unchanged = written;
        unchanged.effective_start_date = at(2);
        unchanged.expiration_date = at(3);
        assert_eq!(
            serde_json::to_value(&unchanged).unwrap(),
            json!(LaneDefinitionCreate::from(
                hash(205),
                lane_definition(at(2), at(3))
            ))
        );
    }
}
