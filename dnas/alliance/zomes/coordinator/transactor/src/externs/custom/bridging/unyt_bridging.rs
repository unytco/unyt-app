use crate::{
    entries::rave::handle_parked_spend_transaction_processor,
    externs::{
        core::actions::create_receipt_from_rave,
        lane_calls::get_lane_definitions_for_unique_indices,
        progenitor_calls::global_definition::get_current_global_definition,
        rave::{create_parked_link, execute_rave, get_parked_links_by_ea},
    },
};
use hdk::prelude::*;
use itertools::Itertools;
use rave_engine::{debug, warn};
use serde_json::json;
use transactor_integrity::prelude::*;
use zfuel::fuel::ZFuel;

/* Transfer In flow */
// The mirroring side sends a call_remote to the bridge agent
// The bridge agent send the signal using call to the appropriate sending bridge agent side
// the sending bridge agent side will send a call_remote to the agent that is going to send the amount(withdrawer)
// The withdrawer side will send a signal to the UI to notify the user
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct TransferInRequestPayload {
    pub id: String,
    // The agent that will receive the amount eventually
    // the agent who will receive the amount
    pub mirroring_agent_address: AgentPubKeyB64,
    // The agent who will trigger the first spend
    // the agent who will send the amount
    source_agent_address: AgentPubKeyB64,
    pub amount: UnitMap,
    pub contract_address: String,
    mirroring_bridging_agent: AgentPubKeyB64, // the bridging agent on the mirroring side
    source_bridging_agent: AgentPubKeyB64,    // the bridging agent on the source side
    source_dna_hash: DnaHashB64,              // the DNA hash of the source side
}
#[hdk_extern]
pub fn trigger_transfer_in_request(input: TransferInRequestPayload) -> ExternResult<()> {
    let agent = agent_info()?.agent_initial_pubkey;
    debug!("{:?}: Triggering withdrawal request...", agent);

    let response = hdk::prelude::call_remote(
        input.mirroring_bridging_agent.clone().into(),
        "transactor",
        FunctionName::new("__forward_transfer_in_request"),
        None,
        input,
    )?;
    debug!("withdrawal request response: {:?}", response);
    Ok(())
}

#[hdk_extern]
pub fn __forward_transfer_in_request(input: TransferInRequestPayload) -> ExternResult<()> {
    let agent = agent_info()?.agent_initial_pubkey;
    debug!("{:?}: Bridge agent triggering withdrawal request...", agent);
    let cell_id = CellId::new(
        input.source_dna_hash.clone().into(),
        input.source_bridging_agent.clone().into(),
    );
    let response = hdk::prelude::call(
        CallTargetCell::OtherCell(cell_id),
        "transactor",
        FunctionName::new("__listening_for_transfer_in_request"),
        None,
        input,
    )?;
    debug!("listening for withdrawal request response: {:?}", response);
    Ok(())
}

#[hdk_extern]
pub fn __listening_for_transfer_in_request(input: TransferInRequestPayload) -> ExternResult<()> {
    let agent = agent_info()?.agent_initial_pubkey;
    debug!("{:?}: Listening for withdrawal request...", agent);
    debug!(
        "Withdrawal request payload: {:?}",
        input.source_agent_address
    );
    let response = hdk::prelude::call_remote(
        input.source_agent_address.clone().into(),
        "transactor",
        FunctionName::new("__notify_user_of_transfer_in_request"),
        None,
        input,
    )?;
    debug!("Sent signal to withdrawal request listener: {}", response);
    Ok(())
}

#[hdk_extern]
pub fn __notify_user_of_transfer_in_request(input: TransferInRequestPayload) -> ExternResult<()> {
    let agent = agent_info()?.agent_initial_pubkey;
    debug!("{:?}: Notifying user of withdrawal request...", agent);
    // send a signal to the UI to notify the user
    let signal_payload = json!({
        "id": input.id.clone(),
        "type": "transfer_in_request",
        "mirroring_bridging_agent": input.mirroring_bridging_agent.clone(),
        "mirroring_agent_address": input.mirroring_agent_address.clone(),
        "amount": input.amount.clone(),
        "contract_address": input.contract_address.clone(),
    });
    debug!(
        "Transfer in signal emitted from backend: {:?}",
        signal_payload
    );
    let response = hdk::prelude::emit_signal(signal_payload);
    debug!("emit signal response: {:?}", response);
    Ok(())
}

// todo: make this function infallible
/// unyt bridge n1 checks the bridging agreement withdrawals request
/// executes agreement and collects withdrawal amount
/// remote call the appropriate bridge agent(running on the same conductor) that will initiate deposit
#[hdk_extern]
pub fn schedule_unyt_bridging_n1_collect_withdrawals(
    input: UnytBridgingAgentInitiateInput,
) -> ExternResult<String> {
    debug!("initializing unyt bridging agent...");
    let global_definition = get_current_global_definition(Some(GetStrategy::Network))?;
    // check that its the proper bridge agent
    let bridge_agent = global_definition
        .lane_def
        .special_agents
        .bridging_agent
        .clone();
    if bridge_agent.pub_key != agent_info()?.agent_initial_pubkey.into() {
        return Err(wasm_error!("You are not the bridge agent for this lane"));
    }
    debug!("checking bridging agreement...");
    let bridging_agreement = global_definition
        .lane_def
        .rave_agreements
        .bridging_agreement
        .as_ref()
        .ok_or_else(|| wasm_error!("No bridging agreement set for this lane"))?
        .clone();
    debug!("checking parked links...");
    let parked_links = get_parked_links_by_ea(bridging_agreement.clone().into())?;
    debug!("found {} parked links", parked_links.len());
    if parked_links.is_empty() {
        debug!("no parked links found, skipping execution...");
        return Ok("No parked links found".to_string());
    }
    // validate links have the proper information
    let filter_links = parked_links
        .into_iter()
        .filter_map(|link| {
            if let TransactionDetails::ParkedSpend {
                attached_payload, ..
            } = &link.details
            {
                debug!("Processing attached payload: {:?}", attached_payload);
                let requestor_address = AgentPubKey::try_from(
                    attached_payload
                        .get("withdraw_to_address")
                        .ok_or_else(|| wasm_error!("Missing 'withdraw_to_address' field"))
                        .ok()?
                        .as_str()
                        .ok_or_else(|| wasm_error!("'withdraw_to_address' must be a string"))
                        .ok()?
                        .to_string(),
                )
                .map_err(|e| wasm_error!("Invalid withdraw to address: {}", e))
                .ok()?;
                Some((requestor_address, link.amount.clone(), link))
            } else {
                warn!("Invalid link details: {:?}", link.details);
                None
            }
        })
        .collect::<Vec<(AgentPubKey, UnitMap, Transaction)>>();

    debug!("executing rave...");
    // lets process one link at a time
    // let links = filter_links
    //     .iter()
    //     .map(|(_, _, link)| link.clone())
    //     .collect::<Vec<_>>();

    let (requestor_address, requested_amount, link_to_process) =
        if let Some(link) = filter_links.first() {
            link
        } else {
            return Ok("No links to process".to_string());
        };

    let unique_indices = link_to_process.amount.get_unit_indexes();

    let lane_definitions = get_lane_definitions_for_unique_indices(unique_indices)?;
    let (_, rave_hash) = execute_rave(RAVEExecuteInputs {
        ea_id: bridging_agreement.into(),
        executor_inputs: serde_json::json!({
            "call_method": "withdraw",
        }),
        links: vec![link_to_process.clone()],
        global_definition: global_definition.id.clone().into(),
        lane_definitions,
        strategy: GetStrategy::Local,
    })?;

    debug!("rave executed successfully, hash: {}", rave_hash);
    // get links to collect from
    debug!("creating receipt from rave...");
    // now collec from raves
    let receipt_hash = create_receipt_from_rave(ReceiptInput {
        hash: rave_hash.clone().into(),
        note: None,
    })?;
    debug!("receipt created successfully, hash: {}", receipt_hash);
    // use the parked links to know how much transfer was requested
    // let receiver_initiate_input = filter_links
    //     .iter()
    //     .map(|(requestor_address, amount, _)| {
    // find units assigned in the amount
    // iter over the amounts and the first index that is not zero and use that as the amount
    let mut units = ZFuel::zero();
    for (_, amount) in requested_amount.into_iter() {
        if amount != ZFuel::zero() {
            units = amount;
            break;
        }
    }
    let receiver_initiate_input = ReceiverInitiateInput {
        requestor_address: requestor_address.clone(),
        amount: units,
        proof: rave_hash.clone(),
        contract_address: input.contract_address.clone(),
    };
    // })
    // .collect::<Vec<_>>();
    let receiver_initiate_input = vec![receiver_initiate_input];
    // and pass that to the appropriate bridge agent call remote
    debug!("calling receiver end initiate...");
    let cell_id = CellId::new(
        input.connect_bridge_dna.clone(),
        input.connect_bridge_agent.clone(),
    );
    let _ = hdk::prelude::call(
        CallTargetCell::OtherCell(cell_id),
        "transactor",
        FunctionName::new("__unyt_bridging_n2_oracle_deposit"),
        None,
        receiver_initiate_input,
    )?;
    debug!("receiver end initiate completed successfully");
    Ok("completed successfully".to_string())
}

// todo: make this function infallible
/// todo: trigger on post commit?
#[hdk_extern]
pub fn unyt_bridging_n2_initiate_deposit(_: ()) -> ExternResult<String> {
    debug!("initializing unyt bridging agent...");
    let gd = get_current_global_definition(Some(GetStrategy::Network))?;
    // check that you are the bridging agent
    let bridging_agent = gd.lane_def.special_agents.bridging_agent;
    if bridging_agent.pub_key != agent_info()?.agent_initial_pubkey.into() {
        return Err(wasm_error!(
            "You are not the bridging agent for this agreement"
        ));
    }
    debug!("checking credit limit adjustment agreement...");
    // Step 1:Check newly added invoices to the adjustment credit limit
    let credit_limit_adjustment_agreement = gd
        .lane_def
        .rave_agreements
        .credit_limit_adjustment
        .ok_or_else(|| wasm_error!("The global definition names no credit limit adjustment"))?;
    debug!("getting parked links...");
    let parked_links = get_parked_links_by_ea(credit_limit_adjustment_agreement.clone().into())?;
    debug!("found {} parked links", parked_links.len());
    // Step 2: if any new invoices found, run the credit limit adjustment
    if !parked_links.is_empty() {
        // need to get all the lane definitions
        // first find the unique indexs for all transactions
        let unique_indices = parked_links
            .iter()
            .flat_map(|link| link.amount.get_unit_indexes())
            .collect::<BTreeSet<String>>()
            .into_iter()
            .unique()
            .collect::<Vec<_>>();
        debug!("unique indices: {:?}", unique_indices);
        // select the lane definitions for the unique indices
        let lane_definitions = get_lane_definitions_for_unique_indices(unique_indices)?;
        debug!("lane definitions: {:?}", lane_definitions);
        debug!(
            "executing credit limit adjustment rave: {:?}",
            credit_limit_adjustment_agreement
        );
        let _ = execute_rave(RAVEExecuteInputs {
            ea_id: credit_limit_adjustment_agreement.into(),
            executor_inputs: json!({ "call_method": "bridge" }),
            links: parked_links.clone(),
            global_definition: gd.id.clone().into(),
            lane_definitions,
            strategy: GetStrategy::Local,
        })?;
    }
    debug!("N2 getting bridging agreement...");
    // Process one link at a time
    let link_to_process = if let Some(link) = parked_links.first() {
        link
    } else {
        return Ok("No links to process".to_string());
    };
    // Step 3: use the processed parked links to create an appropriate spend link
    let bridging_agreement = gd
        .lane_def
        .rave_agreements
        .bridging_agreement
        .as_ref()
        .ok_or_else(|| wasm_error!("No bridging agreement set for this lane"))?
        .clone();
    debug!("extracting pod from links...");
    // for each invoice that was processed, create a spend link, which means extract the proof of deposit
    // from the invoice and put it into the parked spend
    // extracting pod from links
    let mut pod_inputs = Vec::new();
    let mut invoiced_amount = UnitMap::new();
    // processing one link at a time
    //? future: see that we process based on MAX_TAG_SIZE = 1000 kb
    // for link in parked_links {
    if let TransactionDetails::Parked {
        attached_payload, ..
    } = link_to_process.clone().details
    {
        let pod = attached_payload.get("proof_of_deposit");
        if let Some(pod) = pod {
            // Each parked link's `proof_of_deposit` is an array of flat proof
            // objects (see `__unyt_bridging_n2_oracle_deposit` and the
            // bridge-orchestrator's `run_bridge_cycle` step 2). Flatten one
            // level so the bridging RAVE's `for pod_link in proof_of_deposit
            // { for pod in pod_link.data { pod.contract_address } }` shape
            // (e.g. `_lane_bridging_hf_2_yf`) sees objects, not nested arrays.
            if let Some(arr) = pod.as_array() {
                pod_inputs.extend(arr.iter().cloned());
            } else {
                pod_inputs.push(pod.clone());
            }
            invoiced_amount.add(link_to_process.amount.clone())?;
        }
    }
    // }
    debug!("invoiced amount: {:?}", invoiced_amount);
    if invoiced_amount.is_zero() {
        warn!("BRIDGING: No invoiced amount from oracle found");
        return Ok("No invoiced amount from oracle found".to_string());
    }
    debug!("creating parked spend transaction processor...");
    let unique_indices = invoiced_amount.get_unit_indexes();
    let lane_definitions = get_lane_definitions_for_unique_indices(unique_indices)?;
    let (link, _) = handle_parked_spend_transaction_processor(
        bridging_agreement.clone().into(),
        "bridging_agent".to_string(),
        Some(agent_info()?.agent_initial_pubkey),
        invoiced_amount,
        serde_json::json!({
            "proof_of_deposit": pod_inputs,
        }),
        lane_definitions.clone(),
        GetStrategy::Local,
    )?;
    debug!("parked spend transaction processor created successfully");
    let (parked_link, record) = ParkedLink::must_get_with_record(&link)?;
    let transaction = Transaction::from_parked(&parked_link, Some(&record), None)?;
    debug!("transaction created successfully: {:?}", transaction);
    // Step 4: execute the bridging agreement
    let rave_result = execute_rave(RAVEExecuteInputs {
        ea_id: bridging_agreement.into(),
        executor_inputs: json!(
            {
                "call_method": "deposit",
            }
        ),
        links: vec![transaction],
        global_definition: gd.id.clone().into(),
        lane_definitions,
        strategy: GetStrategy::Local,
    })?;
    debug!("Deposit result: {:?}", rave_result);
    Ok("completed successfully".to_string())
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct ReceiverInitiateInput {
    requestor_address: AgentPubKey,
    amount: ZFuel,
    proof: ActionHash,
    contract_address: String,
}
// todo: make this function infallible
/// unyt bridge n2 checks the bridging agreement withdrawals request
/// executes agreement and collects withdrawal amount
/// remote call the appropriate bridge agent(running on the same conductor) that will initiate deposit
#[hdk_extern]
fn __unyt_bridging_n2_oracle_deposit(input: Vec<ReceiverInitiateInput>) -> ExternResult<()> {
    debug!("receiving receiver end initiate inputs...");
    debug!("getting current global definition...");
    // this should be Network in production
    let global_definition = get_current_global_definition(Some(GetStrategy::Local))?;
    let credit_limit_adjustment = global_definition
        .lane_def
        .rave_agreements
        .credit_limit_adjustment
        .ok_or_else(|| wasm_error!("The global definition names no credit limit adjustment"))?;
    debug!(
        "adding {} links to the credit limit adjustment agreement...",
        input.len()
    );
    let a_hash = credit_limit_adjustment.clone().into();
    let agreement = SmartAgreement::must_get(&a_hash)?;
    let code_template = CodeTemplate::must_get(&agreement.code_template_id)?;
    // check the agreement definition input to get the index of the bridging to unit
    debug!("code template: {:?}", code_template);
    let bridging_to_unit_index = code_template
        .agreement_definition_input
        .0
        .get("properties")
        .ok_or_else(|| wasm_error!("Missing 'properties' field"))?
        .get("scheduler_properties")
        .ok_or_else(|| wasm_error!("Missing 'scheduler_properties' field"))?
        .get("bridging_to")
        .ok_or_else(|| wasm_error!("Missing 'bridging_to' field"))?
        .get("index")
        .ok_or_else(|| wasm_error!("Missing 'index' field"))?
        .as_i64()
        .unwrap_or(0) as u32;
    for input in input {
        let amount = input.amount.to_string();
        let unit_map = UnitMap::from(vec![(bridging_to_unit_index as u32, amount.as_str())]);
        let _ = create_parked_link(CreateParkedLinkInput {
            ea_id: a_hash.clone(),
            executor: Some(agent_info()?.agent_initial_pubkey),
            parked_link_type: ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: "oracle".to_string(),
                    amount: Some(unit_map),
                    // todo: update this to get it passed from the sender bridge
                    payload: json!({
                        "proof_of_deposit": [{
                            "method": "deposit",
                            "contract_address": input.contract_address.clone(),
                            "amount": amount,
                            "depositor_wallet_address": AgentPubKeyB64::from(input.requestor_address.clone())
                        }]
                    }),
                },
                true,
            )),
        })?;
    }
    Ok(())
}
