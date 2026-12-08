//! Validation tests for `validate_create_smart_agreement` and
//! `validate_update_smart_agreement`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/smart_agreement/{create,update}.rs`.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::smart_agreement::{
    DataFetchInstruction, HdiCall, InputRules, Instruction, ProvidedBy, ReturnType, TransformInput,
    MAX_HDK_QUERIES,
};
use rave_engine::types::{
    AgreementDefInput, EARole, MigrationConfig, PermissionSpace, PossibleParkedLinks,
    RoleQualification, SmartAgreement,
};
use std::path::{Path, PathBuf};
use transactor_integrity::entries::smart_agreement::{
    validate_create_smart_agreement, validate_update_smart_agreement,
};

#[test]
fn regression_get_code_template_propagates_host_short_circuit() {
    // Phase 1 Pattern C regression: `validate_create_smart_agreement`'s
    // first line is `smart_agreement.get_code_template()?`, which calls
    // `must_get_valid_record`. Before Phase 1, this used `if let Ok(...)`
    // silently collapsing `HostShortCircuit` into `Invalid`. After Phase 1
    // it uses `?`, propagating the host error verbatim.
    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(22);
    let action = entry_creation_create(author, timestamp_millis(1));
    let sa = dummy_smart_agreement(action_hash_from_seed(15));

    assert_host_short_circuit(validate_create_smart_agreement(action, sa));
}

/// The one validator that reads the progenitor off the properties itself rather
/// than through the shared gate.
#[test]
fn invalid_when_the_dna_properties_cannot_be_read() {
    let code_template_id = action_hash_from_seed(80);
    let mut mock = MockHdkT::new();
    set_unreadable_dna_info(&mut mock);
    expect_records_by_hash(
        &mut mock,
        vec![(
            code_template_id.clone(),
            code_template_record(dummy_code_template(PermissionSpace::Default)),
        )],
    );
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(22), timestamp_millis(1));
    let sa = dummy_smart_agreement(code_template_id);

    assert_invalid_contains(
        validate_create_smart_agreement(action, sa),
        "DNA properties",
    );
}

// -----------------------------------------------------------------------------
// Rules 3 and 4: what the input rules name
// -----------------------------------------------------------------------------

/// Two roles on the agreement, under a code template with no role list whose
/// signature declares no `properties`, so no input name is required of the
/// rules and the rules themselves decide the verdict.
fn two_role_agreement(rules: Vec<DataFetchInstruction>) -> (SmartAgreement, MockHdkT) {
    two_role_agreement_under(
        code_template_record(dummy_code_template(PermissionSpace::Default)),
        rules,
    )
}

fn two_role_agreement_under(
    code_template: Record,
    rules: Vec<DataFetchInstruction>,
) -> (SmartAgreement, MockHdkT) {
    let code_template_id = action_hash_from_seed(80);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(81));
    expect_records_by_hash(&mut mock, vec![(code_template_id.clone(), code_template)]);

    let mut sa = dummy_smart_agreement(code_template_id);
    sa.roles = vec![
        ea_role("seller", RoleQualification::Any),
        ea_role("buyer", RoleQualification::Any),
    ];
    sa.input_rules = InputRules(rules);
    (sa, mock)
}

fn provided_by(name: &str, role: &str) -> DataFetchInstruction {
    DataFetchInstruction {
        name: name.to_string(),
        instruction: Instruction::ProvidedBy(ProvidedBy(role.to_string())),
    }
}

fn executor_provided(name: &str) -> DataFetchInstruction {
    DataFetchInstruction {
        name: name.to_string(),
        instruction: Instruction::ExecutorProvided,
    }
}

fn code_template_with_inputs(consumed: &[&str], inputs: &[&str]) -> Record {
    let properties = |names: &[&str]| {
        let named: serde_json::Map<String, serde_json::Value> = names
            .iter()
            .map(|name| (name.to_string(), serde_json::json!({})))
            .collect();
        serde_json::json!({ "type": "object", "properties": named })
    };
    let mut template = dummy_code_template(PermissionSpace::Default);
    template.runtime_input_signature = serde_json::json!({
        "type": "object",
        "properties": {
            "consumed_inputs": properties(consumed),
            "inputs": properties(inputs),
        },
    });
    code_template_record(template)
}

#[test]
fn valid_when_every_input_its_template_signature_names_has_a_rule() {
    let (sa, mock) = two_role_agreement_under(
        code_template_with_inputs(&["seller_amount"], &["fee", "note"]),
        vec![
            executor_provided("note"),
            provided_by("seller_amount", "seller"),
            executor_provided("fee"),
        ],
    );
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(87), timestamp_millis(1));

    assert_valid(validate_create_smart_agreement(action, sa));
}

#[test]
fn invalid_when_an_input_its_template_signature_names_has_no_rule() {
    for (rules, missing) in [
        (
            vec![
                executor_provided("note"),
                provided_by("seller_amount", "seller"),
            ],
            "fee",
        ),
        (
            vec![executor_provided("note"), executor_provided("fee")],
            "seller_amount",
        ),
    ] {
        let (sa, mock) = two_role_agreement_under(
            code_template_with_inputs(&["seller_amount"], &["fee", "note"]),
            rules,
        );
        set_hdk(mock);

        let action = entry_creation_create(agent_pub_key_from_seed(88), timestamp_millis(1));

        assert_invalid_contains(
            validate_create_smart_agreement(action, sa),
            &format!("Input rule not found in rules for {missing}"),
        );
    }
}

/// A role is named by its id alone, whatever it is called.
#[test]
fn invalid_when_an_input_rule_names_a_role_the_agreement_lacks() {
    let (mut sa, mock) = two_role_agreement(vec![
        provided_by("seller_amount", "seller"),
        provided_by("buyer_amount", "buyer"),
        provided_by("arbiter_fee", "arbiter"),
    ]);
    sa.roles[1].display_name = "arbiter".to_string();
    sa.roles[1].description = "arbiter".to_string();
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(89), timestamp_millis(1));

    assert_invalid_contains(
        validate_create_smart_agreement(action, sa),
        "Invalid rule: Role not found: arbiter",
    );
}

/// Both rules name a role on the agreement, so nothing but the duplicate name is wrong.
#[test]
fn invalid_when_two_input_rules_share_a_name() {
    let (sa, mock) = two_role_agreement(vec![
        provided_by("amount", "seller"),
        provided_by("amount", "buyer"),
    ]);
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(82), timestamp_millis(1));

    assert_invalid_contains(
        validate_create_smart_agreement(action, sa),
        "Duplicate input rule name amount",
    );
}

/// The check sits above the `ProvidedBy` branch, so a repeated name is refused
/// whatever the rules do with it.
#[test]
fn invalid_when_two_rules_share_a_name_without_naming_a_role() {
    let (sa, mock) = two_role_agreement(vec![
        executor_provided("amount"),
        executor_provided("amount"),
    ]);
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(84), timestamp_millis(1));

    assert_invalid_contains(
        validate_create_smart_agreement(action, sa),
        "Duplicate input rule name amount",
    );
}

fn querying(queries: usize) -> DataFetchInstruction {
    DataFetchInstruction {
        name: "history".to_string(),
        instruction: Instruction::Query(HdiCall::MustGetAgentActivity(
            agent_pub_key_from_seed(87),
            ChainFilter::new(action_hash_from_seed(88)),
            TransformInput {
                hdk_queries: vec![hdk::prelude::QueryFilter::new(); queries],
                filter_entry_type: Vec::new(),
                return_type: ReturnType::Count,
            },
        )),
    }
}

#[test]
fn invalid_when_a_query_input_runs_more_queries_than_a_walk_allows() {
    let (sa, mock) = two_role_agreement(vec![querying(MAX_HDK_QUERIES + 1)]);
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(89), timestamp_millis(1));

    assert_invalid_contains(
        validate_create_smart_agreement(action, sa),
        "Query input history runs 9 queries over its walk",
    );
}

#[test]
fn valid_when_a_query_input_runs_as_many_queries_as_a_walk_allows() {
    let (sa, mock) = two_role_agreement(vec![querying(MAX_HDK_QUERIES)]);
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(89), timestamp_millis(1));

    assert_valid(validate_create_smart_agreement(action, sa));
}

#[test]
fn valid_when_each_input_rule_has_its_own_name() {
    let (sa, mock) = two_role_agreement(vec![
        provided_by("seller_amount", "seller"),
        provided_by("buyer_amount", "buyer"),
    ]);
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(83), timestamp_millis(1));

    assert_valid(validate_create_smart_agreement(action, sa));
}

// -----------------------------------------------------------------------------
// Rule 6: roles its code template declares
// -----------------------------------------------------------------------------

#[test]
fn invalid_when_a_role_is_one_its_template_does_not_declare() {
    let seller = [("seller", PossibleParkedLinks::ParkedData(false))];
    for (declared, undeclared) in [(&seller[..], "buyer"), (&[][..], "seller")] {
        let (sa, mock) = two_role_agreement_under(code_template_declaring(declared), Vec::new());
        set_hdk(mock);

        let action = entry_creation_create(agent_pub_key_from_seed(85), timestamp_millis(1));

        assert_invalid_contains(
            validate_create_smart_agreement(action, sa),
            &format!("SmartAgreement role is not one its code template declares: {undeclared}"),
        );
    }
}

#[test]
fn valid_when_every_role_is_one_its_template_declares() {
    let (sa, mock) = two_role_agreement_under(
        code_template_declaring(&[
            ("buyer", PossibleParkedLinks::ParkedSpendCredit),
            ("arbiter", PossibleParkedLinks::ParkedData(true)),
            ("seller", PossibleParkedLinks::ParkedData(false)),
        ]),
        vec![
            provided_by("seller_amount", "seller"),
            provided_by("buyer_amount", "buyer"),
        ],
    );
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(86), timestamp_millis(1));

    assert_valid(validate_create_smart_agreement(action, sa));
}

#[test]
fn every_shipped_agreement_names_declared_roles_and_bounded_queries() {
    fn templates_under(folder: &Path, found: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(folder).expect("the library is checked out") {
            let path = entry.expect("a library entry").path();
            if path.join("agreement_definition_input.json").is_file() {
                found.push(path);
            } else if path.is_dir() {
                templates_under(&path, found);
            }
        }
    }
    let read = |path: &Path| std::fs::read_to_string(path).expect("read a library file");
    let mut templates = Vec::new();
    templates_under(
        &Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../../../smart_agreement_library/library"),
        &mut templates,
    );

    let mut agreements = 0;
    for template in templates {
        let declared: AgreementDefInput =
            serde_json::from_str(&read(&template.join("agreement_definition_input.json")))
                .expect("a template's definition input is JSON");
        assert!(
            declared.get_expected_roles().is_some(),
            "{} lists no readable roles",
            template.display()
        );
        let files =
            std::fs::read_dir(template.join("agreements")).expect("a template's agreements");
        for file in files {
            let path = file.expect("an agreement file").path();
            if !path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("agreement_rules_"))
            {
                continue;
            }
            let agreement: serde_json::Value =
                serde_json::from_str(&read(&path)).expect("an agreement is JSON");
            let roles: Vec<EARole> =
                serde_json::from_value(agreement["roles"].clone()).expect("an agreement's roles");
            assert_eq!(declared.undeclared_role(&roles), None, "{}", path.display());
            let rules: InputRules = serde_json::from_value(agreement["input_rules"].clone())
                .expect("an agreement's input rules");
            assert!(rules.check_query_bounds().is_ok(), "{}", path.display());
            agreements += 1;
        }
    }
    assert!(agreements > 0, "no shipped agreement was checked");
}

// -----------------------------------------------------------------------------
// validate_update_smart_agreement
// -----------------------------------------------------------------------------

fn update_action(author: AgentPubKey) -> TypedAction<UpdateData> {
    let entry_type = EntryType::App(AppEntryDef {
        entry_index: 0.into(),
        zome_index: 0.into(),
        visibility: EntryVisibility::Public,
    });
    TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(100),
            action_seq: 2,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: UpdateData {
            original_action_address: action_hash_from_seed(1),
            original_entry_address: EntryHash::from_raw_36(vec![8; 36]),
            entry_type,
            entry_hash: EntryHash::from_raw_36(vec![9; 36]),
        },
    }
}

fn gd_hash() -> ActionHash {
    action_hash_from_seed(90)
}

/// The agreement that exists at the address `update_action` names as its original, alongside the
/// code template and global definition the create rules and the permission check then reach.
fn resolving(owner: AgentPubKey, permissions: PermissionSpace) -> SmartAgreement {
    resolving_under(
        owner,
        permissions,
        code_template_record(dummy_code_template(PermissionSpace::Default)),
    )
}

fn resolving_under(
    owner: AgentPubKey,
    permissions: PermissionSpace,
    code_template: Record,
) -> SmartAgreement {
    let code_template_id = action_hash_from_seed(80);
    let mut original = dummy_smart_agreement(code_template_id.clone());
    original.permissions = permissions;

    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(81));
    expect_records_by_hash(
        &mut mock,
        vec![
            (code_template_id, code_template),
            (
                action_hash_from_seed(1),
                record_with_app_entry_at::<SmartAgreement>(
                    owner,
                    Timestamp::from_micros(1),
                    1,
                    Entry::try_from(original.clone()).expect("serialize SmartAgreement into Entry"),
                ),
            ),
            (
                gd_hash(),
                global_definition_record(test_global_definition_with_window(
                    MigrationConfig::default(),
                    0,
                    i64::MAX,
                )),
            ),
        ],
    );
    set_hdk(mock);
    original
}

#[test]
fn update_invalid_when_a_default_space_agreement_is_updated_by_another_agent() {
    let replacement = resolving(agent_pub_key_from_seed(71), PermissionSpace::Default);
    let action = update_action(agent_pub_key_from_seed(70));

    assert_invalid_contains(
        validate_update_smart_agreement(action, replacement),
        "may not edit the SmartAgreement",
    );
}

#[test]
fn update_valid_when_a_global_space_editor_updates_another_agents_agreement() {
    let replacement = resolving(
        agent_pub_key_from_seed(91),
        PermissionSpace::Global(Some(gd_hash())),
    );
    let action = update_action(global_special_agent());

    assert_valid(validate_update_smart_agreement(action, replacement));
}

#[test]
fn update_invalid_when_an_unrelated_agent_updates_a_global_space_agreement() {
    let replacement = resolving(
        agent_pub_key_from_seed(91),
        PermissionSpace::Global(Some(gd_hash())),
    );
    let action = update_action(agent_pub_key_from_seed(92));

    assert_invalid_contains(
        validate_update_smart_agreement(action, replacement),
        "may not edit the SmartAgreement",
    );
}

/// Authorising from the submitted replacement would let any agent name a space they run and be
/// handed the entry.
#[test]
fn update_invalid_when_a_non_owner_declares_a_space_it_controls() {
    let mut replacement = resolving(agent_pub_key_from_seed(91), PermissionSpace::Default);
    replacement.permissions = PermissionSpace::Global(Some(gd_hash()));
    let action = update_action(global_special_agent());

    assert_invalid_contains(
        validate_update_smart_agreement(action, replacement),
        "may not edit the SmartAgreement",
    );
}

#[test]
fn update_invalid_when_the_replacement_names_a_role_its_template_does_not_declare() {
    let owner = agent_pub_key_from_seed(91);
    let mut replacement = resolving_under(
        owner.clone(),
        PermissionSpace::Default,
        code_template_declaring(&[]),
    );
    replacement.roles = vec![ea_role("seller", RoleQualification::Any)];

    assert_invalid_contains(
        validate_update_smart_agreement(update_action(owner), replacement),
        "SmartAgreement role is not one its code template declares: seller",
    );
}

#[test]
fn update_regression_unresolved_original_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(73));
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let mut sa = dummy_smart_agreement(action_hash_from_seed(75));
    sa.permissions = PermissionSpace::Global(Some(action_hash_from_seed(76)));

    assert_host_short_circuit(validate_update_smart_agreement(
        update_action(agent_pub_key_from_seed(74)),
        sa,
    ));
}
