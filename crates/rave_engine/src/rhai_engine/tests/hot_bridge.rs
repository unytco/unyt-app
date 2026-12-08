use crate::json_schema_validator::{
    get_keys_for_consumed_inputs, get_keys_for_inputs, validate_rave_inputs,
};
use crate::rhai_engine::tests::{shipped_template, shipped_template_file};
use crate::rhai_engine::{PresetVariables, RhaiEngine, RhaiEngineOutput};
use hdi::prelude::{ActionHash, ActionHashB64, AgentPubKey, AgentPubKeyB64, Timestamp};
use serde_json::{json, Value};

const TEMPLATE: &str = "_automation_bridging_hot_blockchain";
const LANE_TEMPLATE: &str = "_lane_bridging_unyt";
const PLACEHOLDER: &str = "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS";
const SEPOLIA_VAULT: &str = "0xe3e064e3c2eef66cb93da8d8114f5084e92f48d6";
const MAINNET_VAULT: &str = "0x1111111111111111111111111111111111111111";
/// How the engine fails a deposit to a vault the state holds no balance for:
/// the balance is `()`, which `add_fuel` does not take.
const UNHELD_VAULT: &str = "add_fuel ((), ";

fn json_file(template: &str, file: &str) -> Value {
    serde_json::from_str(&shipped_template_file(template, file)).expect("JSON")
}

fn hash(seed: u8) -> String {
    ActionHashB64::from(ActionHash::from_raw_32(vec![seed; 32])).to_string()
}

fn coupon(seed: u8) -> String {
    format!("coupon {seed}")
}

fn agent(seed: u8) -> String {
    AgentPubKeyB64::from(AgentPubKey::from_raw_32(vec![seed; 32])).to_string()
}

fn deposit(seed: u8, vault: &str, amount: &str) -> Value {
    json!({
        "link_hash": hash(seed),
        "data": [{
            "method": "deposit",
            "contract_address": vault,
            "amount": amount,
            "depositor_wallet_address": agent(seed),
        }],
    })
}

struct Withdrawal {
    seed: u8,
    vault: &'static str,
    amount: &'static str,
}

fn input(
    vault: Option<&str>,
    deposits: Vec<Value>,
    withdrawals: &[Withdrawal],
    carried: Value,
) -> Value {
    let mut inputs = json!({
        "previous_execution": { "data": carried },
        "coupons": withdrawals
            .iter()
            .map(|w| json!({ "data": coupon(w.seed), "link_hash": hash(w.seed) }))
            .collect::<Vec<_>>(),
        "cool_down_period": { "data": "2" },
    });
    if let Some(vault) = vault {
        inputs["lock_vault_address"] = json!({ "data": vault });
    }
    json!({
        "consumed_inputs": {
            "bridging_agent_allocations": [],
            "proof_of_deposit": deposits,
            "withdrawer_allocations": withdrawals.iter().map(|w| json!({
                "link_hash": hash(w.seed),
                "data": { "amount": { "1": w.amount }, "source": hash(w.seed) },
            })).collect::<Vec<_>>(),
            "withdraw_contract_address": withdrawals.iter().map(|w| json!({
                "link_hash": hash(w.seed),
                "data": w.vault,
            })).collect::<Vec<_>>(),
            "withdraw_to_address": [],
        },
        "inputs": inputs,
    })
}

fn run(input: &Value) -> Result<RhaiEngineOutput, String> {
    run_template(TEMPLATE, input)
}

fn run_template(template: &str, input: &Value) -> Result<RhaiEngineOutput, String> {
    RhaiEngine::new()
        .execute(
            input,
            rmp_serde::to_vec(&shipped_template(template)).unwrap(),
            Some(PresetVariables {
                ea_id: ActionHash::from_raw_32(vec![200; 32]),
                executor: AgentPubKey::from_raw_32(vec![201; 32]),
                executed_timestamp: Timestamp::from_micros(1_000_000),
            }),
        )
        .map_err(|e| format!("{e:?}"))
}

fn output(out: &RhaiEngineOutput) -> Value {
    serde_json::to_value(&out.output).unwrap()
}

#[test]
fn the_starting_state_holds_only_the_configured_vault() {
    let out = run(&input(Some(MAINNET_VAULT), vec![], &[], Value::Null)).expect("runs");
    assert_eq!(output(&out)["carryover"], json!({ MAINNET_VAULT: "0" }));
}

#[test]
fn a_deposit_to_the_configured_vault_credits_the_depositor() {
    for vault in [SEPOLIA_VAULT, MAINNET_VAULT] {
        let out = run(&input(
            Some(vault),
            vec![deposit(1, vault, "100")],
            &[],
            Value::Null,
        ))
        .expect(vault);
        let out = output(&out);
        assert_eq!(out["carryover"], json!({ vault: "100" }));
        assert_eq!(
            out["unyt_allocation"],
            json!([{ "receiver": agent(1), "amounts": { "1": "100" }, "sources": [hash(1)] }])
        );
    }
}

#[test]
fn a_deposit_to_another_vault_fails() {
    for other in [SEPOLIA_VAULT, "0xeth_mainnet", "0xpolygon_mainnet"] {
        let refused = run(&input(
            Some(MAINNET_VAULT),
            vec![deposit(1, other, "100")],
            &[],
            Value::Null,
        ))
        .expect_err(other);
        assert!(refused.contains(UNHELD_VAULT), "{other}: {refused}");
    }
}

#[test]
fn the_vault_as_shipped_credits_no_real_vault() {
    let refused = run(&input(
        Some(PLACEHOLDER),
        vec![deposit(1, SEPOLIA_VAULT, "100")],
        &[],
        Value::Null,
    ))
    .expect_err("the shipped vault credits");
    assert!(refused.contains(UNHELD_VAULT), "{refused}");
}

#[test]
fn a_withdrawal_from_the_configured_vault_pays_and_one_from_another_is_rejected() {
    let carried = json!({ "output": { "carryover": { MAINNET_VAULT: "100" } } });
    let out = run(&input(
        Some(MAINNET_VAULT),
        vec![],
        &[
            Withdrawal {
                seed: 5,
                vault: MAINNET_VAULT,
                amount: "40",
            },
            Withdrawal {
                seed: 6,
                vault: SEPOLIA_VAULT,
                amount: "10",
            },
        ],
        carried,
    ))
    .expect("runs");
    let rejected = format!("{:?}", out.rejected_links);
    assert_eq!(out.rejected_links.len(), 1, "{rejected}");
    assert!(rejected.contains(&hash(6)), "{rejected}");
    let out = output(&out);
    assert_eq!(out["carryover"], json!({ MAINNET_VAULT: "60" }));
    assert_eq!(
        out["unyt_allocation"],
        json!([{ "receiver": agent(201), "amounts": { "1": "40" }, "sources": [hash(5)] }])
    );
    assert_eq!(
        out["computed_values"],
        json!({ "coupons": { hash(5): coupon(5) } })
    );
}

#[test]
fn a_withdrawal_takes_the_coupon_beside_its_link_and_one_with_none_is_rejected() {
    let carried = json!({ "output": { "carryover": { MAINNET_VAULT: "100" } } });
    let withdrawals: Vec<Withdrawal> = [5, 6, 7]
        .into_iter()
        .map(|seed| Withdrawal {
            seed,
            vault: MAINNET_VAULT,
            amount: "10",
        })
        .collect();
    let mut recorded = input(Some(MAINNET_VAULT), vec![], &withdrawals, carried);
    recorded["inputs"]["coupons"] = json!([
        { "data": coupon(7), "link_hash": hash(7) },
        { "data": coupon(5), "link_hash": hash(5) },
    ]);
    for template in [TEMPLATE, LANE_TEMPLATE] {
        let out = run_template(template, &recorded).expect(template);
        let rejected = serde_json::to_value(&out.rejected_links).unwrap();
        assert_eq!(
            rejected,
            json!([{ "hash": hash(6), "reason": "No coupon provided for this withdrawal" }]),
            "{template}"
        );
        let out = output(&out);
        assert_eq!(
            out["computed_values"],
            json!({ "coupons": { hash(5): coupon(5), hash(7): coupon(7) } }),
            "{template}"
        );
        assert_eq!(
            out["carryover"],
            json!({ MAINNET_VAULT: "80" }),
            "{template}"
        );
    }
}

#[test]
fn a_run_pays_256_withdrawals_within_its_operation_budget() {
    // 256 is the transactor's MAX_CONSUMED_LINKS, and each withdrawal is one consumed link.
    let withdrawals: Vec<Withdrawal> = (0..=u8::MAX)
        .map(|seed| Withdrawal {
            seed,
            vault: MAINNET_VAULT,
            amount: "1",
        })
        .collect();
    let carried = json!({ "output": { "carryover": { MAINNET_VAULT: "256" } } });
    let recorded = input(Some(MAINNET_VAULT), vec![], &withdrawals, carried);
    for template in [TEMPLATE, LANE_TEMPLATE] {
        let out = run_template(template, &recorded).expect(template);
        assert!(out.rejected_links.is_empty(), "{template}");
        assert_eq!(
            output(&out)["carryover"],
            json!({ MAINNET_VAULT: "0" }),
            "{template}"
        );
    }
}

fn carried_testnet_state() -> Value {
    json!({ "output": { "carryover": {
        SEPOLIA_VAULT: "7", "0xeth_mainnet": "0", "0xpolygon_mainnet": "0",
    } } })
}

#[test]
fn a_carried_state_holding_the_vault_is_kept_as_before() {
    let out = run(&input(
        Some(SEPOLIA_VAULT),
        vec![deposit(1, SEPOLIA_VAULT, "3")],
        &[],
        carried_testnet_state(),
    ))
    .expect("runs");
    assert_eq!(
        output(&out)["carryover"],
        json!({ SEPOLIA_VAULT: "10", "0xeth_mainnet": "0", "0xpolygon_mainnet": "0" })
    );
}

#[test]
fn a_carried_state_without_the_vault_stops_the_run_naming_it() {
    for deposits in [vec![], vec![deposit(1, MAINNET_VAULT, "3")]] {
        let refused = run(&input(
            Some(MAINNET_VAULT),
            deposits,
            &[],
            carried_testnet_state(),
        ))
        .expect_err("ran on a carried state without the vault");
        assert!(
            refused.contains("The carried state holds no balance for the configured lock vault")
                && refused.contains(MAINNET_VAULT),
            "{refused}"
        );
    }
}

#[test]
fn the_signature_takes_only_a_lower_case_address() {
    let signature = json_file(TEMPLATE, "runtime_input_signature.json");
    let with = |vault: &str| {
        validate_rave_inputs(&signature, &input(Some(vault), vec![], &[], Value::Null))
    };
    assert_eq!(with(SEPOLIA_VAULT), Ok(()));
    assert_eq!(with(MAINNET_VAULT), Ok(()));
    for refused in [
        PLACEHOLDER,
        "0xE3E064e3C2EEf66cb93dA8D8114F5084E92F48D6",
        "e3e064e3c2eef66cb93da8d8114f5084e92f48d6",
        "0xe3e064e3c2eef66cb93da8d8114f5084e92f48d",
        "0xe3e064e3c2eef66cb93da8d8114f5084e92f48d6a",
        "0xg3e064e3c2eef66cb93da8d8114f5084e92f48d6",
        "",
    ] {
        let mismatch = with(refused).expect_err(refused);
        assert!(
            format!("{mismatch:?}").contains("lock_vault_address"),
            "{refused}: {mismatch:?}"
        );
    }
}

#[test]
fn the_signature_takes_the_coupons_as_a_list_of_strings() {
    let withdrawal = Withdrawal {
        seed: 5,
        vault: MAINNET_VAULT,
        amount: "10",
    };
    for template in [TEMPLATE, LANE_TEMPLATE] {
        let signature = json_file(template, "runtime_input_signature.json");
        let recorded = input(
            Some(MAINNET_VAULT),
            vec![],
            std::slice::from_ref(&withdrawal),
            Value::Null,
        );
        assert_eq!(
            validate_rave_inputs(&signature, &recorded),
            Ok(()),
            "{template}"
        );
        for coupons in [
            Some(json!({ "data": { hash(5): coupon(5) } })),
            Some(json!([{ "data": 5, "link_hash": hash(5) }])),
            None,
        ] {
            let mut refused = recorded.clone();
            let held = refused["inputs"].as_object_mut().unwrap();
            match &coupons {
                Some(coupons) => held.insert("coupons".to_string(), coupons.clone()),
                None => held.remove("coupons"),
            };
            let mismatch = validate_rave_inputs(&signature, &refused).expect_err(template);
            assert_eq!(mismatch.path()[..2], ["inputs", "coupons"], "{coupons:?}");
        }
    }
}

#[test]
fn a_run_without_the_vault_input_fails_and_its_inputs_are_refused() {
    let without = input(None, vec![], &[], Value::Null);
    assert!(run(&without).is_err(), "runs without a vault");
    let mismatch = validate_rave_inputs(
        &json_file(TEMPLATE, "runtime_input_signature.json"),
        &without,
    )
    .expect_err("inputs without a vault");
    assert!(
        format!("{mismatch:?}").contains("lock_vault_address"),
        "{mismatch:?}"
    );
}

#[test]
fn every_declared_input_has_a_rule_and_the_vault_ships_as_its_placeholder() {
    for template in [TEMPLATE, LANE_TEMPLATE] {
        let signature = json_file(template, "runtime_input_signature.json");
        let rules = json_file(template, "agreements/agreement_rules_1.json")["input_rules"].clone();
        let rules = rules.as_array().unwrap();
        let names: Vec<&str> = rules
            .iter()
            .map(|rule| rule["name"].as_str().unwrap())
            .collect();
        for key in get_keys_for_consumed_inputs(&signature)
            .unwrap()
            .into_iter()
            .chain(get_keys_for_inputs(&signature).unwrap())
        {
            assert!(
                names.contains(&key.as_str()),
                "{template}: no rule for {key}"
            );
        }
        let instruction = |name: &str| {
            rules
                .iter()
                .find(|rule| rule["name"] == name)
                .unwrap_or_else(|| panic!("{template}: a {name} rule"))["instruction"]
                .clone()
        };
        assert_eq!(
            instruction("lock_vault_address"),
            json!({ "Fixed": PLACEHOLDER })
        );
        assert_eq!(
            instruction("coupons"),
            json!({ "ExecutorProvidedPerLink": null })
        );
    }
}
