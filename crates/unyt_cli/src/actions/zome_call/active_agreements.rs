use crate::predecessor_agreements::{bridging_agreement, build, Provenance};
use crate::CommonOpts;
use crate::{ALLIANCE, TRANSACTOR};
use anyhow::{Context, Result};
use ham::Ham;
use holochain_types::dna::ActionHash;
use holochain_types::prelude::Timestamp;
use rave_engine::types::entries::{GlobalDefinitionExt, LaneExt, SmartAgreementExt};

/// Reads the agreements active on this network and prints them to stdout as one JSON
/// map, and nothing else, so a caller capturing stdout gets the whole map or none of
/// it. Warnings go to stderr.
///
/// Writes nothing: it reads the global definition in force, every lane, and the
/// bridging agreement the map names, for its vault.
pub async fn print_active_agreements(common: CommonOpts, allow_lane_conflict: bool) -> Result<()> {
    let app_id = common.app_id.clone();
    let agent = Ham::connect(common.ham_config()?).await?;

    let global: GlobalDefinitionExt = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_current_global_definition", ())
        .await?;
    let lanes: Vec<LaneExt> = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_all_lane", ())
        .await?;
    let bridge: Option<SmartAgreementExt> = match bridging_agreement(&lanes) {
        Some(hash) => Some(
            agent
                .call_zome(
                    ALLIANCE,
                    TRANSACTOR,
                    "get_smart_agreement",
                    ActionHash::from(hash.clone()),
                )
                .await
                .with_context(|| format!("reading the bridging agreement {hash} for its vault"))?,
        ),
        None => None,
    };

    let cell = agent.cell_id();
    let provenance = Provenance {
        generated: Timestamp::now(),
        app_id,
        agent: cell.agent_pubkey().clone().into(),
        dna_hash: cell.dna_hash().clone().into(),
    };
    let built = build(
        &global,
        &lanes,
        bridge.as_ref(),
        provenance,
        allow_lane_conflict,
    )?;

    for warning in &built.warnings {
        eprintln!("warning: {warning}");
    }
    println!("{}", built.json);
    Ok(())
}
