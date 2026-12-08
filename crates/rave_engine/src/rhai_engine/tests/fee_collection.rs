//! Runs the shipped `__system_transaction_fee_collection` template through the
//! real engine.

use crate::rhai_engine::tests::shipped_template;
use crate::rhai_engine::RhaiEngine;
use crate::types::entries::rave::rave_output::{RAVEOutput, UnitAllocations};
use hdi::prelude::{ActionHash, ActionHashB64, AgentPubKey, AgentPubKeyB64};
use serde_json::{json, Value};

fn fee_collection_script() -> Vec<u8> {
    rmp_serde::to_vec(&shipped_template("__system_transaction_fee_collection")).unwrap()
}

fn collector() -> String {
    AgentPubKeyB64::from(AgentPubKey::from_raw_32(vec![1; 32])).to_string()
}

fn source(seed: u8) -> String {
    ActionHashB64::from(ActionHash::from_raw_32(vec![seed; 32])).to_string()
}

fn allocation(amount: Value, seed: u8) -> Value {
    json!({ "data": { "amount": amount, "source": source(seed) } })
}

fn run(allocations: Vec<Value>) -> RAVEOutput {
    let input = json!({
        "consumed_inputs": { "spender_allocations": allocations },
        "inputs": { "receiver": { "data": collector() } },
    });
    RhaiEngine::new()
        .execute(&input, fee_collection_script(), None)
        .expect("the fee collection template must run")
        .output
}

fn allocations(out: &RAVEOutput) -> UnitAllocations {
    out.unyt_allocation.clone().expect("unyt_allocation")
}

fn amounts(out: &RAVEOutput) -> Value {
    serde_json::to_value(&allocations(out)[0].amounts).unwrap()
}

fn merged_sources(out: &RAVEOutput) -> Vec<String> {
    allocations(out)[0]
        .sources
        .iter()
        .map(|s| s.to_string())
        .collect()
}

#[test]
fn every_parked_spend_merges_into_one_allocation() {
    let out = run(vec![
        allocation(json!({ "0": "2", "1": "3.5" }), 1),
        allocation(json!({ "0": "1", "2": "0.25" }), 2),
    ]);
    let merged = allocations(&out);
    assert_eq!(merged.len(), 1, "the collector receives one allocation");
    assert_eq!(merged[0].receiver.to_string(), collector());
    assert_eq!(
        amounts(&out),
        json!({ "0": "3", "1": "3.5", "2": "0.25" }),
        "every unit of every parked spend counts, each summed in its own unit"
    );
    assert_eq!(
        merged_sources(&out),
        vec![source(1), source(2)],
        "the one allocation names every spend it merged"
    );
}

#[test]
fn a_spend_carrying_no_amount_still_names_its_source() {
    // A drop-off never parks a zero, so this cannot arise from one. If it did,
    // conservation would still count the parked spend.
    let out = run(vec![
        allocation(json!({}), 1),
        allocation(json!({ "0": "2" }), 2),
    ]);
    assert_eq!(amounts(&out), json!({ "0": "2" }));
    assert_eq!(merged_sources(&out), vec![source(1), source(2)]);
}

#[test]
fn amounts_are_summed_exactly() {
    // 0.1 + 0.2 is 0.30000000000000004 in f64, and a percentage of a spend lands
    // on exactly these amounts.
    let out = run(vec![
        allocation(json!({ "0": "0.1" }), 1),
        allocation(json!({ "0": "0.2" }), 2),
    ]);
    assert_eq!(amounts(&out), json!({ "0": "0.3" }));
}

#[test]
fn the_collection_computes_no_values() {
    let out = run(vec![allocation(json!({ "0": "2" }), 1)]);
    assert!(out.computed_values.is_none());
}

#[test]
fn nothing_parked_allocates_nothing() {
    let out = run(vec![]);
    assert!(allocations(&out).is_empty());
}

#[test]
fn the_most_parked_spends_one_execution_can_consume_merge() {
    // The coordinator caps an execution at 256 consumed links, each spend here
    // carrying every unit index the shipped lanes use. That is the largest
    // honest run of this template, and what the engine's value caps have to
    // leave room for: it peaks at 257 array elements and 12 map properties.
    let units: Value =
        json!({ "0": "1", "1": "1", "2": "1", "3": "1", "4": "1", "5": "1", "6": "1" });
    let out = run((0..=u8::MAX)
        .map(|seed| allocation(units.clone(), seed))
        .collect());
    assert_eq!(merged_sources(&out).len(), 256, "every spend is named");
    assert_eq!(
        amounts(&out),
        json!({ "0": "256", "1": "256", "2": "256", "3": "256", "4": "256", "5": "256", "6": "256" }),
        "every unit of every spend is summed"
    );
}
