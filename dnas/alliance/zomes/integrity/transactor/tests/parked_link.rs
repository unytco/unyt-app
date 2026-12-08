//! Validation tests for the parked-link validators.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/links/parked_link/{mod,delete}.rs`.
//!
//! Three create variants share the same regression contract for
//! `validate_parked_link_basics` (which calls `SmartAgreement::must_get`):
//! `HostShortCircuit` must propagate as `Err(_)`, never collapse to
//! `Ok(Invalid(_))`. They also share the role-qualification gate, which
//! rejects an author who is not qualified for the role the link claims. The
//! delete validator is purely deterministic.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::rave::parked_link::{ParkedData, ParkedSpendData};
use rave_engine::types::{
    CarryForwardUnits, ExecutorRules, Ledger, LinkTypes, ParkedLink, ParkedLinkType,
    PermissionSpace, PossibleParkedLinks, RoleQualification, UnitMap,
};
use serde_json::{json, Value};
use transactor_integrity::links::parked_link::{
    validate_deleting_parked_link, validate_parked_data, validate_parked_spend_balance,
    validate_parked_spend_credit,
};

type Validator = fn(TypedAction<CreateLinkData>) -> ExternResult<ValidateCallbackResult>;

fn role_tag() -> Vec<u8> {
    parked_data_tag("role", None, Value::Null)
}

fn parked_spend_data_tag() -> Vec<u8> {
    parked_spend_tag(
        UnitMap::new(),
        UnitMap::new(),
        Ledger::empty(),
        action_hash_from_seed(1),
    )
}

#[test]
fn parked_data_regression_must_get_smart_agreement_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(160);
    let base = action_hash_from_seed(161);
    let target = agent_pub_key_from_seed(162);
    let action = parked_link_create(
        author,
        Timestamp::from_micros(0),
        LinkTypes::ParkedData,
        base,
        target,
        role_tag(),
    );

    assert_host_short_circuit(validate_parked_data(action));
}

#[test]
fn parked_spend_balance_regression_must_get_smart_agreement_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(163);
    let base = action_hash_from_seed(164);
    let target = agent_pub_key_from_seed(165);
    let action = parked_link_create(
        author,
        Timestamp::from_micros(0),
        LinkTypes::ParkedSpendBalance,
        base,
        target,
        parked_spend_data_tag(),
    );

    assert_host_short_circuit(validate_parked_spend_balance(action));
}

#[test]
fn parked_spend_credit_regression_must_get_smart_agreement_propagates_host_short_circuit() {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    let author = agent_pub_key_from_seed(166);
    let base = action_hash_from_seed(167);
    let target = agent_pub_key_from_seed(168);
    let action = parked_link_create(
        author,
        Timestamp::from_micros(0),
        LinkTypes::ParkedSpendCredit,
        base,
        target,
        parked_spend_data_tag(),
    );

    assert_host_short_circuit(validate_parked_spend_credit(action));
}

/// Reading a link's type asks the host. A host that cannot answer has not said
/// the link is malformed, so each validator retries rather than refusing it.
#[test]
fn a_link_type_the_host_cannot_resolve_propagates_host_short_circuit() {
    let validators: [(LinkTypes, Vec<u8>, Validator); 3] = [
        (LinkTypes::ParkedData, role_tag(), validate_parked_data),
        (
            LinkTypes::ParkedSpendBalance,
            parked_spend_data_tag(),
            validate_parked_spend_balance,
        ),
        (
            LinkTypes::ParkedSpendCredit,
            parked_spend_data_tag(),
            validate_parked_spend_credit,
        ),
    ];
    for (link_type, tag, validate) in validators {
        let mut mock = MockHdkT::new();
        expect_zome_info_short_circuits(&mut mock);
        set_hdk(mock);

        let action = parked_link_create(
            agent_pub_key_from_seed(169),
            Timestamp::from_micros(0),
            link_type,
            action_hash_from_seed(170),
            agent_pub_key_from_seed(171),
            tag,
        );

        assert_host_short_circuit(validate(action));
    }
}

// -----------------------------------------------------------------------------
// Role qualification gate
// -----------------------------------------------------------------------------

/// Drive one create validator against an agreement whose only role is
/// `declared_role` with the given qualification, over a link authored by
/// `author`. `ExecutorRules::Any` and empty input rules leave the qualification
/// check as the only thing `validate_parked_link_basics` can reject on.
///
/// The chain fetch short circuits, so a spend that clears the gate surfaces as
/// `Err(HostShortCircuit)` from the ledger check beyond it rather than as a
/// validation result.
fn validate_against_role(
    validator: fn(TypedAction<CreateLinkData>) -> ExternResult<ValidateCallbackResult>,
    link_type: LinkTypes,
    tag_bytes: Vec<u8>,
    declared_role: &str,
    author: AgentPubKey,
    qualification: RoleQualification,
) -> ExternResult<ValidateCallbackResult> {
    validate_against_role_walking(
        validator,
        link_type,
        tag_bytes,
        declared_role,
        author,
        qualification,
        expect_must_get_agent_activity_short_circuits,
    )
}

/// [`validate_against_role`] with `walk` configuring the author's chain walk.
/// The code template declares no roles, so any role takes any link kind.
fn validate_against_role_walking(
    validator: fn(TypedAction<CreateLinkData>) -> ExternResult<ValidateCallbackResult>,
    link_type: LinkTypes,
    tag_bytes: Vec<u8>,
    declared_role: &str,
    author: AgentPubKey,
    qualification: RoleQualification,
    walk: impl FnOnce(&mut MockHdkT),
) -> ExternResult<ValidateCallbackResult> {
    validate_under_template(
        validator,
        link_type,
        tag_bytes,
        (declared_role, qualification),
        author,
        code_template_record(dummy_code_template(PermissionSpace::default())),
        walk,
    )
}

/// A record it does not hold fails with a host error, so a result that short
/// circuits came from the chain walk, past every record fetch.
fn validate_under_template(
    validator: fn(TypedAction<CreateLinkData>) -> ExternResult<ValidateCallbackResult>,
    link_type: LinkTypes,
    tag_bytes: Vec<u8>,
    (declared_role, qualification): (&str, RoleQualification),
    author: AgentPubKey,
    code_template: Record,
    walk: impl FnOnce(&mut MockHdkT),
) -> ExternResult<ValidateCallbackResult> {
    let ea_id = action_hash_from_seed(180);
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_records_by_hash_missing(
        &mut mock,
        vec![
            (
                ea_id.clone(),
                smart_agreement_record_with_roles(
                    ExecutorRules::Any,
                    vec![ea_role(declared_role, qualification)],
                ),
            ),
            (smart_agreement_code_template_hash(), code_template),
        ],
        host_error,
    );
    walk(&mut mock);
    set_hdk(mock);

    validator(parked_link_create(
        author,
        Timestamp::from_micros(0),
        link_type,
        ea_id,
        link_executor(),
        tag_bytes,
    ))
}

/// The target of every link `validate_against_role` builds. Authorizing it
/// instead of the author must not open the gate: the gate reads `creator`,
/// which is authority derived from `action.author()`.
fn link_executor() -> AgentPubKey {
    agent_pub_key_from_seed_32(181)
}

fn authorized(keys: Vec<&AgentPubKey>) -> RoleQualification {
    RoleQualification::Authorized(keys.into_iter().map(|k| k.clone().into()).collect())
}

#[test]
fn parked_data_invalid_when_author_is_not_authorized_for_the_role() {
    let author = agent_pub_key_from_seed_32(182);
    let holder = agent_pub_key_from_seed_32(183);

    assert_invalid_contains(
        validate_against_role(
            validate_parked_data,
            LinkTypes::ParkedData,
            role_tag(),
            "role",
            author,
            authorized(vec![&holder]),
        ),
        "is not authorized for role role",
    );
}

/// The author is last in the list, so passing on membership rather than on the
/// first entry alone is what is being proved.
#[test]
fn parked_data_valid_when_author_is_authorized_for_the_role() {
    let author = agent_pub_key_from_seed_32(184);
    let other = agent_pub_key_from_seed_32(191);

    assert_valid(validate_against_role(
        validate_parked_data,
        LinkTypes::ParkedData,
        role_tag(),
        "role",
        author.clone(),
        authorized(vec![&other, &author]),
    ));
}

#[test]
fn parked_data_invalid_when_only_the_link_executor_is_authorized() {
    assert_invalid_contains(
        validate_against_role(
            validate_parked_data,
            LinkTypes::ParkedData,
            role_tag(),
            "role",
            agent_pub_key_from_seed_32(206),
            authorized(vec![&link_executor()]),
        ),
        "is not authorized for role role",
    );
}

#[test]
fn parked_data_valid_when_the_role_qualifies_any_agent() {
    assert_valid(validate_against_role(
        validate_parked_data,
        LinkTypes::ParkedData,
        role_tag(),
        "role",
        agent_pub_key_from_seed_32(185),
        RoleQualification::Any,
    ));
}

#[test]
fn parked_data_invalid_when_the_role_requires_kyc() {
    assert_invalid_contains(
        validate_against_role(
            validate_parked_data,
            LinkTypes::ParkedData,
            role_tag(),
            "role",
            agent_pub_key_from_seed_32(186),
            RoleQualification::KYC,
        ),
        "requires KYC qualification, which is not implemented",
    );
}

#[test]
fn parked_spend_balance_invalid_when_author_is_not_authorized_for_the_role() {
    let author = agent_pub_key_from_seed_32(187);
    let holder = agent_pub_key_from_seed_32(188);

    assert_invalid_contains(
        validate_against_role(
            validate_parked_spend_balance,
            LinkTypes::ParkedSpendBalance,
            parked_spend_data_tag(),
            "spender",
            author,
            authorized(vec![&holder]),
        ),
        "is not authorized for role spender",
    );
}

#[test]
fn parked_spend_credit_invalid_when_author_is_not_authorized_for_the_role() {
    let author = agent_pub_key_from_seed_32(189);
    let holder = agent_pub_key_from_seed_32(190);

    assert_invalid_contains(
        validate_against_role(
            validate_parked_spend_credit,
            LinkTypes::ParkedSpendCredit,
            parked_spend_data_tag(),
            "spender",
            author,
            authorized(vec![&holder]),
        ),
        "is not authorized for role spender",
    );
}

#[test]
fn parked_spend_balance_invalid_after_the_authors_chain_closed() {
    let author = agent_pub_key_from_seed_32(194);
    assert_refused_after_close(validate_against_role_walking(
        validate_parked_spend_balance,
        LinkTypes::ParkedSpendBalance,
        parked_spend_data_tag(),
        "spender",
        author.clone(),
        RoleQualification::Any,
        |mock| expect_walk_after_close(mock, author),
    ));
}

#[test]
fn parked_spend_credit_invalid_after_the_authors_chain_closed() {
    let author = agent_pub_key_from_seed_32(195);
    assert_refused_after_close(validate_against_role_walking(
        validate_parked_spend_credit,
        LinkTypes::ParkedSpendCredit,
        parked_spend_data_tag(),
        "spender",
        author.clone(),
        RoleQualification::Any,
        |mock| expect_walk_after_close(mock, author),
    ));
}

/// The spend paths are otherwise only covered for rejection, so these two pin
/// down that a qualified author is let through to the ledger check rather than
/// over-rejected at the gate.
#[test]
fn parked_spend_balance_clears_the_gate_when_the_role_qualifies_any_agent() {
    assert_host_short_circuit(validate_against_role(
        validate_parked_spend_balance,
        LinkTypes::ParkedSpendBalance,
        parked_spend_data_tag(),
        "spender",
        agent_pub_key_from_seed_32(192),
        RoleQualification::Any,
    ));
}

#[test]
fn parked_spend_credit_clears_the_gate_when_the_author_is_authorized() {
    let author = agent_pub_key_from_seed_32(193);

    assert_host_short_circuit(validate_against_role(
        validate_parked_spend_credit,
        LinkTypes::ParkedSpendCredit,
        parked_spend_data_tag(),
        "spender",
        author.clone(),
        authorized(vec![&author]),
    ));
}

#[test]
fn parked_data_invalid_when_the_agreement_does_not_declare_the_role() {
    assert_invalid_contains(
        validate_against_role(
            validate_parked_data,
            LinkTypes::ParkedData,
            role_tag(),
            "a-different-role",
            agent_pub_key_from_seed_32(194),
            RoleQualification::Any,
        ),
        "Role not found in SmartAgreement: role",
    );
}

#[test]
fn parked_data_invalid_when_the_role_authorizes_nobody() {
    assert_invalid_contains(
        validate_against_role(
            validate_parked_data,
            LinkTypes::ParkedData,
            role_tag(),
            "role",
            agent_pub_key_from_seed_32(195),
            authorized(Vec::new()),
        ),
        "is not authorized for role role",
    );
}

// -----------------------------------------------------------------------------
// A link's kind against the one its role declares
// -----------------------------------------------------------------------------

/// Drive `validator` over a link filed under "spender", which the agreement's
/// template declares as `declared`. The chain walk short circuits, so a spend
/// that clears the kind check surfaces as `Err(HostShortCircuit)`.
fn validate_declared_as(
    validator: fn(TypedAction<CreateLinkData>) -> ExternResult<ValidateCallbackResult>,
    link_type: LinkTypes,
    tag_bytes: Vec<u8>,
    declared: PossibleParkedLinks,
) -> ExternResult<ValidateCallbackResult> {
    validate_under_template(
        validator,
        link_type,
        tag_bytes,
        ("spender", RoleQualification::Any),
        agent_pub_key_from_seed_32(207),
        code_template_declaring(&[("spender", declared)]),
        expect_must_get_agent_activity_short_circuits,
    )
}

fn data_tag(consumed: bool) -> Vec<u8> {
    parked_data_tag_consumed("spender", None, Value::Null, consumed)
}

/// Filed as consumed by its role and never deleted by its own flag, so every
/// later run loads it again and Rule 5 refuses that run.
#[test]
fn parked_data_invalid_when_its_flag_says_reusable_under_a_consumed_role() {
    assert_invalid_contains(
        validate_declared_as(
            validate_parked_data,
            LinkTypes::ParkedData,
            data_tag(false),
            PossibleParkedLinks::ParkedData(true),
        ),
        "ParkedLink is ParkedData(false), but its code template declares ParkedData(true) for role spender",
    );
}

#[test]
fn parked_data_invalid_when_its_flag_says_consumed_under_a_reusable_role() {
    assert_invalid_contains(
        validate_declared_as(
            validate_parked_data,
            LinkTypes::ParkedData,
            data_tag(true),
            PossibleParkedLinks::ParkedData(false),
        ),
        "but its code template declares ParkedData(false)",
    );
}

#[test]
fn parked_data_valid_when_its_flag_agrees_with_its_role() {
    for consumed in [true, false] {
        assert_valid(validate_declared_as(
            validate_parked_data,
            LinkTypes::ParkedData,
            data_tag(consumed),
            PossibleParkedLinks::ParkedData(consumed),
        ));
    }
}

#[test]
fn parked_data_invalid_under_a_spend_role() {
    for declared in [
        PossibleParkedLinks::ParkedSpendBalance,
        PossibleParkedLinks::ParkedSpendCredit,
    ] {
        assert_invalid_contains(
            validate_declared_as(
                validate_parked_data,
                LinkTypes::ParkedData,
                data_tag(true),
                declared,
            ),
            "ParkedLink is ParkedData(true)",
        );
    }
}

#[test]
fn parked_spend_invalid_under_a_role_of_another_kind() {
    for declared in [
        PossibleParkedLinks::ParkedData(true),
        PossibleParkedLinks::ParkedSpendCredit,
    ] {
        assert_invalid_contains(
            validate_declared_as(
                validate_parked_spend_balance,
                LinkTypes::ParkedSpendBalance,
                parked_spend_data_tag(),
                declared,
            ),
            "ParkedLink is ParkedSpendBalance",
        );
    }
    for declared in [
        PossibleParkedLinks::ParkedData(true),
        PossibleParkedLinks::ParkedSpendBalance,
    ] {
        assert_invalid_contains(
            validate_declared_as(
                validate_parked_spend_credit,
                LinkTypes::ParkedSpendCredit,
                parked_spend_data_tag(),
                declared,
            ),
            "ParkedLink is ParkedSpendCredit",
        );
    }
}

#[test]
fn parked_spend_clears_the_kind_check_under_its_own_role() {
    assert_host_short_circuit(validate_declared_as(
        validate_parked_spend_balance,
        LinkTypes::ParkedSpendBalance,
        parked_spend_data_tag(),
        PossibleParkedLinks::ParkedSpendBalance,
    ));
    assert_host_short_circuit(validate_declared_as(
        validate_parked_spend_credit,
        LinkTypes::ParkedSpendCredit,
        parked_spend_data_tag(),
        PossibleParkedLinks::ParkedSpendCredit,
    ));
}

/// A template that lists roles refuses a link under any other, whatever the
/// agreement's rules name.
#[test]
fn a_parked_link_invalid_under_a_role_its_template_does_not_declare() {
    let other = [("other", PossibleParkedLinks::ParkedData(true))];
    for declared in [&other[..], &[]] {
        for (validator, link_type, tag) in [
            (
                validate_parked_data as Validator,
                LinkTypes::ParkedData,
                data_tag(false),
            ),
            (
                validate_parked_spend_balance,
                LinkTypes::ParkedSpendBalance,
                parked_spend_data_tag(),
            ),
            (
                validate_parked_spend_credit,
                LinkTypes::ParkedSpendCredit,
                parked_spend_data_tag(),
            ),
        ] {
            assert_invalid_contains(
                validate_under_template(
                    validator,
                    link_type,
                    tag,
                    ("spender", RoleQualification::Any),
                    agent_pub_key_from_seed_32(208),
                    code_template_declaring(declared),
                    expect_must_get_agent_activity_short_circuits,
                ),
                "ParkedLink role is not one its code template declares: spender",
            );
        }
    }
}

#[test]
fn a_parked_link_takes_any_role_when_its_template_declares_none() {
    let no_roles = || code_template_record(dummy_code_template(PermissionSpace::default()));
    for consumed in [true, false] {
        assert_valid(validate_under_template(
            validate_parked_data,
            LinkTypes::ParkedData,
            data_tag(consumed),
            ("spender", RoleQualification::Any),
            agent_pub_key_from_seed_32(208),
            no_roles(),
            expect_must_get_agent_activity_short_circuits,
        ));
    }
    assert_host_short_circuit(validate_under_template(
        validate_parked_spend_credit,
        LinkTypes::ParkedSpendCredit,
        parked_spend_data_tag(),
        ("spender", RoleQualification::Any),
        agent_pub_key_from_seed_32(208),
        no_roles(),
        expect_must_get_agent_activity_short_circuits,
    ));
}

#[test]
fn regression_must_get_code_template_propagates_host_short_circuit() {
    let ea_id = action_hash_from_seed(180);
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            ea_id.clone(),
            smart_agreement_record_with_roles(
                ExecutorRules::Any,
                vec![ea_role("spender", RoleQualification::Any)],
            ),
        )],
    );
    set_hdk(mock);

    assert_host_short_circuit(validate_parked_data(parked_link_create(
        agent_pub_key_from_seed_32(209),
        Timestamp::from_micros(0),
        LinkTypes::ParkedData,
        ea_id,
        link_executor(),
        data_tag(false),
    )));
}

// -----------------------------------------------------------------------------
// get_input_for_key
// -----------------------------------------------------------------------------

/// The names `get_input_for_key` derives from the tag are ordinary declared
/// input names, so a payload naming one is what an executor authors to pass a
/// value of its own off as the link's.
fn parked_data_link_with(amount: Option<UnitMap>, payload: Value) -> ParkedLink {
    ParkedLink {
        id: action_hash_from_seed(196).into(),
        timestamp: Timestamp::from_micros(0),
        ea_id: action_hash_from_seed(197),
        executor: agent_pub_key_from_seed(198),
        creator: agent_pub_key_from_seed(199),
        parked_link_type: ParkedLinkType::ParkedData((
            ParkedData {
                ct_role_id: "role".to_string(),
                amount,
                payload,
            },
            false,
        )),
    }
}

fn parked_data_link(payload: Value) -> ParkedLink {
    parked_data_link_with(Some(UnitMap::from(vec![(0u32, "5")])), payload)
}

fn parked_spend_link(payload: Value) -> ParkedLink {
    ParkedLink {
        id: action_hash_from_seed(201).into(),
        timestamp: Timestamp::from_micros(0),
        ea_id: action_hash_from_seed(202),
        executor: agent_pub_key_from_seed(203),
        creator: agent_pub_key_from_seed(204),
        parked_link_type: ParkedLinkType::ParkedSpendBalance(ParkedSpendData {
            ct_role_id: "spender".to_string(),
            amount: UnitMap::from(vec![(0u32, "7")]),
            fee: UnitMap::new(),
            payload,
            global_definition: action_hash_from_seed(205),
            lane_definitions: Vec::new(),
            new_balance: UnitMap::from(vec![(0u32, "11")]),
            carry_forward_units: CarryForwardUnits::new(),
            fees_owed: UnitMap::from(vec![(0u32, "3")]),
            proposed_balance: UnitMap::new(),
        }),
    }
}

fn forged() -> Value {
    json!({ "0": "999" })
}

#[test]
fn parked_data_derived_keys_come_from_the_tag_not_the_payload() {
    let link = parked_data_link(json!({
        "amount": forged(),
        "role_allocations_invoice": { "amount": forged(), "source": "forged" },
    }));

    assert_eq!(
        link.get_input_for_key("amount").expect("amount resolves"),
        UnitMap::from(vec![(0u32, "5")]).to_value()
    );
    assert_eq!(
        link.get_input_for_key("role_allocations_invoice")
            .expect("allocations invoice resolves"),
        json!({
            "amount": UnitMap::from(vec![(0u32, "5")]),
            "source": link.id.to_string(),
        })
    );
}

#[test]
fn parked_spend_derived_keys_come_from_the_tag_not_the_payload() {
    let link = parked_spend_link(json!({
        "amount": forged(),
        "new_balance": forged(),
        "fees_owed": forged(),
        "global_definition": "forged",
        "spender_allocations": { "amount": forged(), "source": "forged" },
    }));

    assert_eq!(
        link.get_input_for_key("amount").expect("amount resolves"),
        UnitMap::from(vec![(0u32, "7")]).to_value()
    );
    assert_eq!(
        link.get_input_for_key("new_balance")
            .expect("new balance resolves"),
        UnitMap::from(vec![(0u32, "11")]).to_value()
    );
    assert_eq!(
        link.get_input_for_key("fees_owed")
            .expect("fees owed resolves"),
        UnitMap::from(vec![(0u32, "3")]).to_value()
    );
    assert_eq!(
        link.get_input_for_key("global_definition")
            .expect("global definition resolves"),
        Value::from(action_hash_from_seed(205).to_string())
    );
    assert_eq!(
        link.get_input_for_key("spender_allocations")
            .expect("allocations resolve"),
        json!({
            "amount": UnitMap::from(vec![(0u32, "7")]),
            "source": link.id.to_string(),
        })
    );
}

/// An amount-less parked-data link derives an empty amount rather than falling
/// through, so the payload cannot supply one by default either.
#[test]
fn parked_data_with_no_amount_derives_an_empty_one_over_the_payload() {
    let link = parked_data_link_with(None, json!({ "amount": forged() }));

    assert_eq!(
        link.get_input_for_key("amount").expect("amount resolves"),
        UnitMap::new().to_value()
    );
    assert_eq!(
        link.get_input_for_key("role_allocations_invoice")
            .expect("allocations invoice resolves"),
        json!({
            "amount": UnitMap::new(),
            "source": link.id.to_string(),
        })
    );
}

/// The payload is still the answer for every name the tag derives nothing for,
/// so the gate closed on shadowing and not on payload inputs as a whole.
#[test]
fn parked_data_answers_an_undeducible_key_from_the_payload() {
    let link = parked_data_link(json!({ "invoice_ref": "abc" }));

    assert_eq!(
        link.get_input_for_key("invoice_ref")
            .expect("payload key resolves"),
        json!("abc")
    );
}

#[test]
fn parked_spend_answers_an_undeducible_key_from_the_payload() {
    let link = parked_spend_link(json!({ "invoice_ref": "abc" }));

    assert_eq!(
        link.get_input_for_key("invoice_ref")
            .expect("payload key resolves"),
        json!("abc")
    );
}

#[test]
fn parked_link_errors_when_a_key_is_neither_derived_nor_in_the_payload() {
    assert_errs_containing(
        parked_data_link(json!({})).get_input_for_key("missing"),
        "not found in payload",
    );
    assert_errs_containing(
        parked_spend_link(json!({})).get_input_for_key("missing"),
        "not found in payload",
    );
}

// -----------------------------------------------------------------------------
// validate_deleting_parked_link
// -----------------------------------------------------------------------------

fn delete_link(author: AgentPubKey) -> TypedAction<DeleteLinkData> {
    TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(0),
            action_seq: 2,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: DeleteLinkData {
            base_address: action_hash_from_seed(1).into(),
            link_add_address: action_hash_from_seed(2),
        },
    }
}

#[test]
fn delete_valid_when_author_is_executor() {
    set_hdk(MockHdkT::new());

    let executor = agent_pub_key_from_seed(170);
    let original_action = parked_link_create(
        executor.clone(),
        Timestamp::from_micros(0),
        LinkTypes::ParkedData,
        action_hash_from_seed(171),
        executor.clone(),
        role_tag(),
    );
    let action = delete_link(executor);

    assert_valid(validate_deleting_parked_link(original_action, action));
}

#[test]
fn delete_invalid_when_author_is_not_executor() {
    set_hdk(MockHdkT::new());

    let executor = agent_pub_key_from_seed(172);
    let other = agent_pub_key_from_seed(173);
    let original_action = parked_link_create(
        executor.clone(),
        Timestamp::from_micros(0),
        LinkTypes::ParkedData,
        action_hash_from_seed(174),
        executor.clone(),
        role_tag(),
    );
    let action = delete_link(other);

    assert_invalid_contains(
        validate_deleting_parked_link(original_action, action),
        "assigned executor",
    );
}
