use crate::json_schema_validator::{validate_json_schema, validate_rave_inputs};
use crate::rhai_engine::tests::evidence::{ran, reserving};
use crate::rhai_engine::tests::{assert_judges_invalid, shipped_template, shipped_template_file};
use crate::rhai_engine::{PresetVariables, RhaiEngine, RhaiEngineOutput};
use crate::test_support::chain::TestChain;
use crate::test_support::evidence::*;
use crate::types::UnitMap;
use ::hdk::hdk::set_hdk;
use ::hdk::prelude::MockHdkT;
use hdi::prelude::*;
use serde_json::{json, Value};

const TEMPLATES: [&str; 2] = [
    "__system_credit_limit_adjustment",
    "_lane_credit_limit_adjustment_unyt",
];

const SWAP: i64 = 1_760_529_600_000;
const RUN_AT: i64 = SWAP + 50;
const WINDOW: i64 = 10_800_000;

/// Bob is the executor. The default reserve units, 2 and 0, are both conserved.
struct Run {
    method: Option<&'static str>,
    proofs: Vec<Value>,
    commitment: Option<String>,
    previous: Value,
    debit: &'static str,
    credit: &'static str,
    window: Option<&'static str>,
    opening: Option<Value>,
    executed_at: i64,
}

impl Run {
    fn bridge(proofs: Vec<Value>) -> Self {
        Self {
            method: Some("bridge"),
            proofs,
            commitment: None,
            previous: Value::Null,
            debit: "2",
            credit: "0",
            window: Some("10800"),
            opening: None,
            executed_at: RUN_AT,
        }
    }

    fn reserve(commitment: &ActionHash) -> Self {
        Self {
            method: Some("reserve"),
            commitment: Some(commitment.to_string()),
            ..Self::bridge(vec![])
        }
    }

    fn after(mut self, previous: Value) -> Self {
        self.previous = previous;
        self
    }

    fn at(mut self, executed_at: i64) -> Self {
        self.executed_at = executed_at;
        self
    }

    fn input(&self) -> Value {
        let mut inputs = json!({
            "previous_execution": { "data": self.previous },
            "unyt_index": { "data": "1" },
            "reserve_units": { "data": {
                "debit_unit_index": self.debit,
                "credit_unit_index": self.credit,
            } },
        });
        if let Some(method) = self.method {
            inputs["call_method"] = json!({ "data": method });
        }
        if let Some(commitment) = &self.commitment {
            inputs["commitment"] = json!({ "data": commitment });
        }
        if let Some(window) = self.window {
            inputs["reserve_window_seconds"] = json!({ "data": window });
        }
        if let Some(opening) = &self.opening {
            inputs["opening_credit_limit"] = json!({ "data": opening });
        }
        let proofs: Vec<Value> = self.proofs.iter().map(|p| json!({ "data": [p] })).collect();
        json!({
            "consumed_inputs": { "proof_of_deposit": proofs },
            "inputs": inputs,
        })
    }

    fn on(&self, template: &str) -> ExternResult<RhaiEngineOutput> {
        self.running(&shipped_template(template))
    }

    fn running(&self, script: &str) -> ExternResult<RhaiEngineOutput> {
        RhaiEngine::new().execute(
            &self.input(),
            rmp_serde::to_vec(script).expect("encode the script"),
            Some(PresetVariables {
                ea_id: reserving(),
                executor: agent(BOB),
                executed_timestamp: millis(self.executed_at),
            }),
        )
    }
}

fn proof(method: &str, amount: &str) -> Value {
    json!({
        "method": method,
        "contract_address": "0x1",
        "amount": amount,
        "depositor_wallet_address": "0x2",
    })
}

fn credit_limit(run: ExternResult<RhaiEngineOutput>) -> Value {
    serde_json::to_value(run.expect("the run").output.credit_limit).expect("JSON")
}

fn previously(run: &ActionHash, limit: Value) -> Value {
    json!({ "id": run.to_string(), "output": { "credit_limit": limit } })
}

#[test]
fn bridge_moves_its_own_unit_by_each_proof_and_keeps_every_other() {
    set_hdk(MockHdkT::new());
    let run = Run::bridge(vec![proof("deposit", "5"), proof("withdraw", "2")]);
    for template in TEMPLATES {
        assert_eq!(
            credit_limit(run.on(template)),
            json!({ "1": "3" }),
            "{template}"
        );
        let carried = previously(&another_commitment(), json!({ "0": "7", "1": "10" }));
        assert_eq!(
            credit_limit(Run::bridge(run.proofs.clone()).after(carried).on(template)),
            json!({ "0": "7", "1": "13" }),
            "{template}"
        );
    }
}

#[test]
fn bridge_refuses_a_proof_of_another_method_and_a_commitment() {
    set_hdk(MockHdkT::new());
    for template in TEMPLATES {
        assert_judges_invalid(
            Run::bridge(vec![proof("mint", "5")]).on(template),
            "Invalid method: mint",
        );
        let mut naming = Run::bridge(vec![proof("deposit", "5")]);
        naming.commitment = Some(another_commitment().to_string());
        assert_judges_invalid(naming.on(template), "bridge takes no commitment");
    }
}

#[test]
fn only_a_first_run_starts_from_the_executors_opening_total() {
    set_hdk(MockHdkT::new());
    let deposit = || {
        let mut run = Run::bridge(vec![proof("deposit", "3")]);
        run.opening = Some(json!({
            agent(BOB).to_string(): { "0": "7", "1": "2" },
            agent(CAROL).to_string(): { "0": "100" },
        }));
        run
    };
    for template in TEMPLATES {
        assert_eq!(
            credit_limit(deposit().on(template)),
            json!({ "0": "7", "1": "5" }),
            "{template}"
        );
        let carried = previously(&another_commitment(), json!({ "1": "4" }));
        assert_eq!(
            credit_limit(deposit().after(carried).on(template)),
            json!({ "1": "7" }),
            "{template}"
        );
        let migrated = json!({ "output": { "credit_limit": { "1": "4" } } });
        assert_eq!(
            credit_limit(deposit().after(migrated).on(template)),
            json!({ "1": "7" }),
            "{template}"
        );
        let mut unopened = deposit();
        unopened.opening = Some(json!({ agent(CAROL).to_string(): { "0": "100" } }));
        assert_eq!(
            credit_limit(unopened.on(template)),
            json!({ "1": "3" }),
            "{template}"
        );
    }
}

/// Alice's commitment to Bob paying `amount`, and the top of Bob's chain: a run
/// of the agreement citing another commitment.
fn reserving_from(amount: Vec<(u32, &str)>) -> (Victim, ActionHash) {
    let victim = victim_at(SWAP, UnitMap::from(amount));
    let mut bob = counterparty(BOB);
    let top = ran(
        &mut bob,
        SWAP + 10,
        &reserving(),
        Some(&another_commitment()),
    );
    serve(&victim, vec![bob], |_| {});
    (victim, top)
}

#[test]
fn reserve_adds_what_a_swap_in_pays_to_the_credit_unit() {
    let (victim, top) = reserving_from(vec![(2, "-5"), (0, "5")]);
    for template in TEMPLATES {
        let first = Run::reserve(&victim.commitment).on(template);
        let signature: Value =
            serde_json::from_str(&shipped_template_file(template, "output_signature.json"))
                .expect("the signature parses");
        let written = serde_json::to_value(&first.clone().expect("the run").output).unwrap();
        assert_eq!(
            validate_json_schema(&signature, &written),
            Ok(()),
            "{template}"
        );
        assert_eq!(credit_limit(first), json!({ "0": "5" }), "{template}");
        let carried = previously(&top, json!({ "0": "3", "1": "4" }));
        assert_eq!(
            credit_limit(Run::reserve(&victim.commitment).after(carried).on(template)),
            json!({ "0": "8", "1": "4" }),
            "{template}"
        );
        let migrated = json!({ "output": { "credit_limit": { "0": "3", "1": "4" } } });
        assert_eq!(
            credit_limit(
                Run::reserve(&victim.commitment)
                    .after(migrated)
                    .on(template)
            ),
            json!({ "0": "8", "1": "4" }),
            "a state carried across a migration has no run to walk from: {template}"
        );
    }
}

#[test]
fn reserve_refuses_a_proof_and_a_missing_commitment() {
    let (victim, _) = reserving_from(vec![(2, "-5"), (0, "5")]);
    for template in TEMPLATES {
        let mut proving = Run::reserve(&victim.commitment);
        proving.proofs = vec![proof("deposit", "5")];
        assert_judges_invalid(proving.on(template), "reserve consumes no proof");

        let mut unnamed = Run::reserve(&victim.commitment);
        unnamed.commitment = None;
        assert_judges_invalid(unnamed.on(template), "reserve names no commitment");

        let not_one = victim.chain.records()[1].action_address().clone();
        assert_judges_invalid(
            Run::reserve(&not_one).on(template),
            "lives at entry def index",
        );
    }
}

#[test]
fn reserve_refuses_a_commitment_to_another_agent_or_not_dated_inside_the_window_before_the_run() {
    let (mut victim, _) = reserving_from(vec![(2, "-5"), (0, "5")]);
    let to_carol = victim.commits_to(agent(CAROL), UnitMap::from(vec![(2, "-5"), (0, "5")]));
    serve(&victim, vec![], |_| {});
    for template in TEMPLATES {
        assert_judges_invalid(
            Run::reserve(&to_carol).on(template),
            "is not to the executor",
        );
        assert_judges_invalid(
            Run::reserve(&victim.commitment).at(SWAP).on(template),
            "is not dated before the run",
        );
        assert_judges_invalid(
            Run::reserve(&victim.commitment)
                .at(SWAP + WINDOW)
                .on(template),
            "is not dated inside the reserve window",
        );
        assert_eq!(
            credit_limit(
                Run::reserve(&victim.commitment)
                    .at(SWAP + WINDOW - 1)
                    .on(template)
            ),
            json!({ "0": "5" }),
            "{template}"
        );
    }
}

#[test]
fn reserve_refuses_any_amount_but_a_swap_of_its_two_units() {
    let names_others = "does not name exactly units 2 and 0";
    let pays_unlike = "does not pay an amount of unit 2 for the same amount of unit 0";
    let out_names_others = "does not name exactly units 0 and 2";
    let out_pays_unlike = "does not pay an amount of unit 0 for the same amount of unit 2";
    for (amount, refusal) in [
        (vec![(2, "-5"), (0, "5"), (3, "-1")], names_others),
        (vec![(2, "-5")], names_others),
        (vec![(3, "-5"), (0, "5")], names_others),
        (vec![(2, "-5"), (0, "6")], pays_unlike),
        (vec![(0, "-5"), (2, "5"), (3, "-1")], out_names_others),
        (vec![(0, "-5")], out_names_others),
        (vec![(0, "-5"), (2, "6")], out_pays_unlike),
        (vec![(2, "0"), (0, "0")], out_pays_unlike),
    ] {
        let (victim, _) = reserving_from(amount.clone());
        for template in TEMPLATES {
            assert_judges_invalid(Run::reserve(&victim.commitment).on(template), refusal);
        }
    }
    let (victim, _) = reserving_from(vec![(2, "-5"), (0, "5")]);
    for template in TEMPLATES {
        let mut one_unit_twice = Run::reserve(&victim.commitment);
        one_unit_twice.debit = "0";
        assert_judges_invalid(
            one_unit_twice.on(template),
            "does not pay an amount of unit 0 for the same amount of unit 0",
        );
    }
}

#[test]
fn reserve_refuses_a_debit_unit_the_commitment_does_not_debit() {
    let (victim, _) = reserving_from(vec![(1, "-5"), (0, "5")]);
    for template in TEMPLATES {
        let mut measured = Run::reserve(&victim.commitment);
        measured.debit = "1";
        assert_judges_invalid(measured.on(template), "does not debit 5 of unit 1");
    }
}

/// A conserved unit's `debited` is what it pays, so only a stand-in for the
/// host can show the script refusing one that differs.
#[test]
fn reserve_refuses_a_debited_amount_other_than_what_the_commitment_pays() {
    set_hdk(MockHdkT::new());
    let commitment = another_commitment();
    let standing_in = format!(
        r#"fn get_commitment(hash) {{
            #{{ "id": hash, "counterparty": "{}", "committed_at": "{}",
                "amount": #{{ "2": "-5", "0": "5" }}, "debited": #{{ "2": "4" }} }}
        }}"#,
        agent(BOB),
        millis(SWAP)
    );
    for template in TEMPLATES {
        let script = format!("{standing_in}\n{}", shipped_template(template));
        assert_judges_invalid(
            Run::reserve(&commitment).running(&script),
            "does not debit 5 of unit 2",
        );
    }
}

#[test]
fn reserve_refuses_a_commitment_an_earlier_run_reserved() {
    let victim = victim_at(SWAP, UnitMap::from(vec![(2, "-5"), (0, "5")]));
    let mut bob = counterparty(BOB);
    let reserved = ran(&mut bob, SWAP + 10, &reserving(), Some(&victim.commitment));
    bob.fill(2, millis(SWAP + 10));
    let top = ran(
        &mut bob,
        SWAP + 20,
        &reserving(),
        Some(&another_commitment()),
    );
    serve(&victim, vec![bob], |_| {});
    for template in TEMPLATES {
        let carried = previously(&top, json!({ "0": "5" }));
        assert_judges_invalid(
            Run::reserve(&victim.commitment).after(carried).on(template),
            &format!("is reserved by run {reserved}"),
        );
        let migrated = json!({ "output": { "credit_limit": { "0": "5" } } });
        assert_eq!(
            credit_limit(
                Run::reserve(&victim.commitment)
                    .after(migrated)
                    .on(template)
            ),
            json!({ "0": "10" }),
            "a state with no id walks nothing: {template}"
        );
    }
}

#[test]
fn a_reserve_with_no_whole_number_of_seconds_for_its_window_is_refused_and_a_bridge_needs_none() {
    let (victim, _) = reserving_from(vec![(2, "-5"), (0, "5")]);
    for template in TEMPLATES {
        for (window, refusal) in [
            (None, "The agreement names no reserve_window_seconds"),
            (Some("3h"), "Not a whole number of seconds"),
            (Some("-1"), "Not a whole number of seconds"),
        ] {
            let mut run = Run::reserve(&victim.commitment);
            run.window = window;
            assert_judges_invalid(run.on(template), refusal);
        }
        let mut bridging = Run::bridge(vec![proof("deposit", "5")]);
        bridging.window = None;
        assert_eq!(
            credit_limit(bridging.on(template)),
            json!({ "1": "5" }),
            "{template}"
        );
    }
}

/// No window and no walk: a later run naming the same swap out, long after it,
/// lowers the total again.
#[test]
fn reserve_takes_what_a_swap_out_pays_from_the_credit_unit_and_never_below_zero() {
    let victim = victim_at(SWAP, UnitMap::from(vec![(0, "-3"), (2, "3")]));
    let mut bob = counterparty(BOB);
    let lowered = ran(&mut bob, SWAP + 10, &reserving(), Some(&victim.commitment));
    serve(&victim, vec![bob], |_| {});
    let reserve = |total: Value| {
        Run::reserve(&victim.commitment)
            .after(previously(&lowered, total))
            .at(SWAP + 2 * WINDOW)
    };
    for template in TEMPLATES {
        assert_eq!(
            credit_limit(reserve(json!({ "0": "5", "1": "4" })).on(template)),
            json!({ "0": "2", "1": "4" }),
            "{template}"
        );
        assert_eq!(
            credit_limit(reserve(json!({ "0": "3" })).on(template)),
            json!({ "0": "0" }),
            "{template}"
        );
        assert_judges_invalid(
            reserve(json!({ "0": "2.999999" })).on(template),
            &format!(
                "The total holds 2.999999 of unit 0, less than the 3 the commitment {} pays",
                victim.commitment
            ),
        );
        assert_judges_invalid(
            Run::reserve(&victim.commitment).on(template),
            "The total holds 0 of unit 0",
        );
    }
}

/// A swap leaves two runs on the executor's chain: the reserve, and the
/// credit check its accept runs.
fn swapped(bob: &mut TestChain, ms: i64, seed: u32) -> ActionHash {
    let reserve = ran(bob, ms, &reserving(), Some(&numbered(seed)));
    bob.fill(1, millis(ms));
    ran(bob, ms, &numbered(u32::MAX), None);
    reserve
}

/// On a chain of swaps alone, a run's charges cover the walk past 496 of them
/// and not 497.
#[test]
fn a_reserve_whose_walk_passes_more_swaps_than_its_budget_reads_is_refused() {
    let swap = || UnitMap::from(vec![(2, "-5"), (0, "5")]);
    let mut victim = victim_at(SWAP, swap());
    let later = victim.commits_at(SWAP + 3, swap());
    let mut bob = counterparty(BOB);
    let top = (0..497)
        .map(|i| swapped(&mut bob, SWAP + 2 + 2 * i64::from(i), i))
        .last()
        .expect("swaps");
    serve(&victim, vec![bob], |_| {});
    let reserve = |commitment: &ActionHash| {
        Run::reserve(commitment)
            .after(previously(&top, json!({})))
            .at(SWAP + 10_000)
    };
    for template in TEMPLATES {
        assert_judges_invalid(
            reserve(&victim.commitment).on(template),
            "walking a chain for a run citing a commitment is host call",
        );
        assert_eq!(
            credit_limit(reserve(&later).on(template)),
            json!({ "0": "5" }),
            "{template}"
        );
    }
}

fn numbered(n: u32) -> ActionHash {
    let mut core = vec![0; 32];
    core[..4].copy_from_slice(&n.to_be_bytes());
    ActionHash::from_raw_32(core)
}

#[test]
fn a_run_naming_no_known_method_is_refused() {
    set_hdk(MockHdkT::new());
    for template in TEMPLATES {
        let mut minting = Run::bridge(vec![]);
        minting.method = Some("mint");
        assert_judges_invalid(minting.on(template), "Unknown method: mint");

        let signature: Value = serde_json::from_str(&shipped_template_file(
            template,
            "runtime_input_signature.json",
        ))
        .expect("the signature parses");
        let mut reserving = Run::reserve(&another_commitment());
        assert_eq!(validate_rave_inputs(&signature, &reserving.input()), Ok(()));
        reserving.opening = Some(json!({ agent(BOB).to_string(): { "0": "5" } }));
        assert_eq!(validate_rave_inputs(&signature, &reserving.input()), Ok(()));
        reserving.opening = Some(json!({ agent(BOB).to_string(): "5" }));
        assert!(validate_rave_inputs(&signature, &reserving.input()).is_err());
        let mut unnamed = Run::bridge(vec![]);
        unnamed.method = None;
        let refused = validate_rave_inputs(&signature, &unnamed.input())
            .expect_err("a run must name its method");
        assert_eq!(refused.path(), ["inputs", "call_method"], "{template}");
    }
}

#[test]
fn both_templates_run_the_same_script_and_signatures() {
    for file in [
        "execution_code.rhai",
        "runtime_input_signature.json",
        "output_signature.json",
    ] {
        assert_eq!(
            shipped_template_file(TEMPLATES[0], file),
            shipped_template_file(TEMPLATES[1], file),
            "{file}"
        );
    }
}
