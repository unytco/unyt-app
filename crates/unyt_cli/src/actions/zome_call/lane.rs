use crate::CommonOpts;
use crate::{ALLIANCE, TRANSACTOR};
use anyhow::Result;
use ham::Ham;
use holochain_types::dna::ActionHash;
use rave_engine::types::entries::{global::lane_definition::LaneDefinitionExt, LaneExt};

pub async fn update_lane_definition(value: CommonOpts, definition: String) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let definition: LaneDefinitionExt = serde_json::from_str(&definition)?;

    let result: ActionHash = agent
        .call_zome(ALLIANCE, TRANSACTOR, "update_lane_definition", definition)
        .await?;

    println!("===================");
    println!("Lane Definition Updated:");
    println!("Action Hash: {:#?}", result);
    println!("===================");

    Ok(())
}

pub async fn get_all_lane(value: CommonOpts) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;

    let result: Vec<LaneExt> = agent
        .call_zome(ALLIANCE, TRANSACTOR, "get_all_lane", ())
        .await?;

    println!("{}", serde_json::to_string_pretty(&result)?);

    Ok(())
}
