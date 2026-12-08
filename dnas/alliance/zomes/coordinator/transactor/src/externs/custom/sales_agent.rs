// use super::super::{
//     data_blob::create_data_blob,
//     rave::{create_parked_spend, CreateParkedSpendInput},
// };
// use crate::{
//     entries::rave::{handle_execute, RAVEExecuteInputs},
//     externs::data_blob::get_data_blob,
//     state::ledger::LedgerCoordinatorFn,
// };
// use hdk::prelude::*;
// use rave_engine::types::{entries::DataBlob, Ledger, UnitMap};
// use serde_json::{json, Value};
// use std::str::FromStr;
// use transactor_integrity::{
//     rave::RAVE, lane_definition::LaneDefinition, EntryTypesUnit,
// };
// use zfuel::fuel::ZFuel;

// #[hdk_extern]
// pub fn create_a_conversion_sheet(input: i64) -> ExternResult<ActionHashB64> {
//     let conversion_sheet = json!({
//         "hf_per_usd": input,
//     });
//     let conversion_sheet_bytes =
//         rmp_serde::to_vec(&conversion_sheet).expect("Failed to serialize conversion sheet");
//     let conversion_sheet_hash = create_data_blob(DataBlob(conversion_sheet_bytes))?;
//     Ok(conversion_sheet_hash)
// }

// #[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
// pub struct PODPayload {
//     pub conversion_sheet: ActionHashB64,
//     pub external_currency_amount: i64,
//     pub receiver_wallet_address: AgentPubKey,
//     pub lane_definition_id: ActionHash,
// }
// /// This function will create a proof of deposit
// /// and create a purchase spend link
// #[hdk_extern]
// pub fn create_proof_of_deposit(input: PODPayload) -> ExternResult<ActionHashB64> {
//     // get the conversion sheet
//     let conversion_sheet = get_data_blob(input.conversion_sheet.clone().into())?;

//     // extract the hf_per_usd using a more efficient approach
//     let conversion_sheet_data = rmp_serde::from_slice::<Value>(&conversion_sheet.data.0)
//         .map_err(|_| wasm_error!("Failed to deserialize conversion sheet"))?;

//     let hf_per_usd = conversion_sheet_data
//         .get("hf_per_usd")
//         .and_then(|v| v.as_f64())
//         .ok_or_else(|| wasm_error!("Conversion sheet does not have a hf_per_usd"))?;

//     let expected_fuel_base_units = hf_per_usd * input.external_currency_amount as f64;
//     let fuel = ZFuel::from_str(&expected_fuel_base_units.to_string())?;
//     let mut amount = UnitMap::new();
//     amount.push_base_unit(fuel);

//     let spender_wallet_address = agent_info()?.agent_initial_pubkey;

//     #[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
//     struct Payload {
//         conversion_sheet: ActionHashB64,
//         external_currency_amount: i64,
//         receiver_wallet_address: AgentPubKeyB64,
//         spender_wallet_address: AgentPubKeyB64,
//     }

//     let payload = Payload {
//         conversion_sheet: input.conversion_sheet,
//         external_currency_amount: input.external_currency_amount,
//         receiver_wallet_address: input.receiver_wallet_address.into(),
//         spender_wallet_address: spender_wallet_address.clone().into(),
//     };

//     // Sign and create blob in one step
//     let signature = hdk::prelude::sign(spender_wallet_address, &payload)?;
//     let blob = json!({
//         "payload": payload,
//         "signature": signature.0.to_vec(),
//     });

//     // Optimize serialization by pre-allocating capacity
//     let blob_bytes =
//         rmp_serde::to_vec(&blob).map_err(|_| wasm_error!("Failed to serialize blob"))?;

//     // Create data blob and purchase spend link
//     let blob_hash = create_data_blob(DataBlob(blob_bytes))?;

//     create_purchase_spend_link(CreatePurchaseSpendLinkInput {
//         ct_role_id: None,
//         lane_definition_id: input.lane_definition_id,
//         amount,
//         proof_of_deposit_hash: blob_hash.clone().into(),
//     })?;

//     Ok(blob_hash)
// }

// #[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
// pub struct CreatePurchaseSpendLinkInput {
//     pub ct_role_id: Option<String>,
//     pub lane_definition_id: ActionHash,
//     pub amount: UnitMap,
//     pub proof_of_deposit_hash: ActionHash,
// }

// fn create_purchase_spend_link(input: CreatePurchaseSpendLinkInput) -> ExternResult<()> {
//     let (lane_definition, sales_agent) =
//         validate_sales_agent(input.lane_definition_id.clone())?;

//     create_parked_spend(CreateParkedSpendInput {
//         ea_id: lane_definition
//             .rave_agreements
//             .purchase_of_units
//             .into(),
//         executor: sales_agent.into(),
//         ct_role_id: input.ct_role_id,
//         amount: input.amount,
//         spender_payload: json!({ "proof_of_deposit_hash": input.proof_of_deposit_hash.to_string() }),
//         lane_definition: Some(input.lane_definition_id),
//     })?;

//     Ok(())
// }

// /// This is a special function to executed a special RAVE
// /// This should only be run by the registered sales agent
// /// This function will get the latest redemption EA
// /// calculate the redemption_price
// /// get the balance of this agent (sales_agent)
// /// collected all the redemption raves links and
// #[hdk_extern]
// pub fn execute_redemption_rave(lane_definition_id: ActionHash) -> ExternResult<()> {
//     let (lane_definition, sales_agent) =
//         validate_sales_agent(lane_definition_id.clone())?;

//     // get the redemption price
//     let redemption_price = calculate_redemption_price(lane_definition_id.clone())?;

//     // get the balance of this agent
//     let ledger = Ledger::my_state()?;
//     let redemption_agreement = lane_definition
//         .rave_agreements
//         .redemption_of_units;
//     // Check the _lane_redemption_of_units  to understand the expected inputs
//     let executor_inputs = json!({
//         "redemption_price": redemption_price,
//         "sales_agent_pubkey": sales_agent.to_string(),
//         "sales_agent_balance": ledger.balance,
//     });

//     handle_execute(RAVEExecuteInputs {
//         executor_inputs,
//         ea_id: redemption_agreement.into(),
//         definition: Some(lane_definition_id.clone()), // todo: update when this changes to global def
//         links: vec![],
//         lane_definition: Some(lane_definition_id),
//     })?;

//     Ok(())
// }

// #[hdk_extern]
// pub fn calculate_redemption_price(lane_definition_id: ActionHash) -> ExternResult<f64> {
//     let lane_definition =
//         LaneDefinition::must_get(&lane_definition_id)?;
//     // check that Lane definition is still active
//     lane_definition.is_active(sys_time()?)?;

//     // get the sales_agent for this Lane
//     let sales_agent = lane_definition
//         .special_agents
//         .sales_agent
//         .pub_key;

//     // get the purchase raves executed by this sales agent
//     let sales_agent_chain = get_agent_activity(
//         sales_agent.clone().into(),
//         ChainQueryFilter::new()
//             .action_type(ActionType::Create)
//             .entry_type(EntryTypesUnit::RAVE.try_into()?),
//         ActivityRequest::Full,
//     )?;

//     // Process valid activity more efficiently
//     let valid_activity = sales_agent_chain.valid_activity;
//     debug!("Valid activity retrieved {:?}", valid_activity);

//     // Get RAVEs in a single batch
//     let get_input: Vec<GetInput> = valid_activity
//         .iter()
//         .map(|(_, action_hash)| GetInput::new(action_hash.clone().into(), GetOptions::default()))
//         .collect();

//     let records = HDK.with(|hdk| hdk.borrow().get(get_input))?;

//     // Process RAVEs and extract proof of deposit hashes more efficiently
//     let pod_hashes: Vec<ActionHash> = records
//         .into_iter()
//         .flatten()
//         .filter_map(|r| RAVE::try_from(r).ok())
//         .filter_map(|r| r.required_inputs.get("proof_of_deposit_hash"))
//         .filter_map(|v| {
//             v.as_array().and_then(|arr| {
//                 arr.iter()
//                     .filter_map(|item| item.as_str())
//                     .filter_map(|s| ActionHash::try_from(s).ok())
//                     .next()
//             })
//         })
//         .collect();

//     // Get data blobs in a single batch
//     let blobs: Vec<(DataBlob, Record)> = pod_hashes
//         .into_iter()
//         .filter_map(|hash| DataBlob::must_get(&hash).ok())
//         .collect();
//     // Process conversion sheets more efficiently
//     let conversion_sheets_hashes: Vec<ActionHash> = blobs
//         .into_iter()
//         .filter_map(|(data_blob, _)| rmp_serde::from_slice(&data_blob.0).ok())
//         .filter_map(|r: Value| {
//             r.get("payload")
//                 .and_then(|p| p.get("conversion_sheet"))
//                 .and_then(|v| v.as_str())
//                 .and_then(|s| ActionHash::try_from(s).ok())
//         })
//         .collect();

//     let conversion_sheets_count = conversion_sheets_hashes.len();
//     if conversion_sheets_count == 0 {
//         return Err(wasm_error!("No conversion sheets found"));
//     }

//     // Get conversion sheets in a single batch
//     let conversion_sheets: Vec<(DataBlob, Record)> = conversion_sheets_hashes
//         .into_iter()
//         .filter_map(|hash| DataBlob::must_get(&hash).ok())
//         .collect();

//     // Calculate average hf_per_usd more efficiently
//     let hf_per_usd_sum: f64 = conversion_sheets
//         .into_iter()
//         .filter_map(|(data_blob, _)| rmp_serde::from_slice::<Value>(&data_blob.0).ok())
//         .filter_map(|r| r.get("hf_per_usd").and_then(|v| v.as_f64()))
//         .sum();
//     Ok(hf_per_usd_sum / conversion_sheets_count as f64)
// }

// fn validate_sales_agent(
//     lane_definition_id: ActionHash,
// ) -> ExternResult<(LaneDefinition, AgentPubKeyB64)> {
//     let lane_definition =
//         LaneDefinition::must_get(&lane_definition_id)?;

//     // check that Lane definition is still active
//     lane_definition.is_active(sys_time()?)?;

//     // get the sales_agent for this Lane
//     let sales_agent = lane_definition
//         .special_agents
//         .sales_agent
//         .pub_key
//         .clone();
//     let this_agent = agent_info()?.agent_initial_pubkey;

//     if this_agent != sales_agent.clone().into() {
//         return Err(wasm_error!("You are not authorized to execute this RAVE"));
//     }

//     Ok((lane_definition, sales_agent))
// }
