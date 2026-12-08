//! Validation tests for `validate_global_definition`.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/global_definition/create.rs`.

mod common;
use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::entries::global::lanes::{
    AddressBook, CommonRAVEAgreements, CommonSpecialAgents, LaneDefinition, UnitIssuerMap,
};
use rave_engine::types::{
    ExecutorRules, GlobalDefinition, MigrationConfig, Oracles, PermissionSpace, PredecessorTrust,
    RoleQualification, SystemRAVEAgreements, UnitIndexMap, UnitRecovery,
};
use transactor_integrity::entries::global_definition::create::validate_global_definition;

fn dummy_lane(start_us: i64, expiry_us: i64) -> LaneDefinition {
    LaneDefinition {
        effective_start_date: Timestamp::from_micros(start_us),
        expiration_date: Timestamp::from_micros(expiry_us),
        special_agents: CommonSpecialAgents {
            bridging_agent: AddressBook {
                pub_key: AgentPubKey::from_raw_36(vec![0; 36]).into(),
                address_book_data: serde_json::Value::Null,
            },
            reserver: None,
            ops_accounts: Vec::new(),
            service_infrastructure_account: None,
            unit_issuers: UnitIssuerMap::new(),
        },
        rave_agreements: CommonRAVEAgreements {
            credit_limit_adjustment: Some(credit_limit_adjustment_hash().into()),
            bridging_agreement: None,
            proof_of_service: ActionHash::from_raw_36(vec![1; 36]).into(),
        },
        additional_special_agents: Vec::new(),
        additional_rave_agreements: Vec::new(),
        service_units: UnitIndexMap::new(),
    }
}

fn dummy_global_definition(start_us: i64, expiry_us: i64) -> GlobalDefinition {
    dummy_global_definition_with_migration(start_us, expiry_us, MigrationConfig::default())
}

fn dummy_global_definition_with_migration(
    start_us: i64,
    expiry_us: i64,
    migration: MigrationConfig,
) -> GlobalDefinition {
    let json = serde_json::json!({
        "agreement": fee_collection_agreement_hash(),
        "unit_fees": [],
    });
    let transaction_fee_compute = serde_json::from_value(json).expect("TransactionFeeCompute");
    GlobalDefinition {
        lane_def: dummy_lane(start_us, expiry_us),
        oracles: Oracles {
            pricing_oracle: None,
        },
        system_rave_agreements: SystemRAVEAgreements {
            compute_credit_limit: ActionHash::from_raw_36(vec![2; 36]).into(),
            compute_transaction_fee: transaction_fee_compute,
        },
        migration,
        unit_recovery: None,
    }
}

#[test]
fn valid_when_well_formed() {
    // Effective start in the past, expiry in the future, action timestamp
    // between them; created by the progenitor: should be Valid.
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    // Nothing before it on the chain: this is the network's first definition.
    expect_must_get_agent_activity_empty(&mut mock);
    set_hdk(mock);

    let action = || entry_creation_create(author.clone(), Timestamp::from_micros(1_000));
    let mut named = dummy_global_definition(500, 5_000);
    named.unit_recovery = Some(UnitRecovery {
        agent: agent_pub_key_from_seed_32(150).into(),
        agreement: ActionHash::from_raw_32(vec![151; 32]).into(),
    });

    assert_valid(validate_global_definition(
        dummy_global_definition(500, 5_000),
        action(),
    ));
    assert_valid(validate_global_definition(named, action()));
}

#[test]
fn invalid_when_its_credit_limit_adjustment_admits_an_unlisted_oracle() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_records_by_hash(
        &mut mock,
        vec![
            (
                credit_limit_adjustment_hash(),
                credit_limit_adjustment_record(RoleQualification::Any),
            ),
            (
                fee_collection_agreement_hash(),
                smart_agreement_record(ExecutorRules::AuthorizedExecutor(fee_collector().into())),
            ),
            (
                smart_agreement_code_template_hash(),
                code_template_record(dummy_code_template(PermissionSpace::default())),
            ),
        ],
    );
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));

    assert_invalid_contains(
        validate_global_definition(dummy_global_definition(500, 5_000), action),
        "does not list the agents its oracle role admits",
    );
}

#[test]
fn valid_when_it_names_no_credit_limit_adjustment() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let mut gd = dummy_global_definition(500, 5_000);
    gd.lane_def.rave_agreements.credit_limit_adjustment = None;

    assert_valid(validate_global_definition(gd, action));
}

/// Populated, coherent migration pairs (closing 2-of-2, opening 1-of-1) pass
/// rule 4 — the well-formed exemplar with non-default migration config.
#[test]
fn valid_when_migration_pairs_populated() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    expect_must_get_agent_activity_empty(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            closing_notaries: vec![agent_pub_key_from_seed(1), agent_pub_key_from_seed(2)],
            closing_threshold: 2,
            upgrade_targets: vec![DnaHash::from_raw_36(vec![5; 36])],
            opening_predecessors: vec![PredecessorTrust {
                dna_hash: DnaHash::from_raw_36(vec![6; 36]),
                notaries: vec![agent_pub_key_from_seed(3)],
                threshold: 1,
            }],
        },
    );

    assert_valid(validate_global_definition(gd, action));
}

#[test]
fn invalid_when_expiry_in_past() {
    // Rule 2 of `validate_global_definition`: expiry_date <= action.timestamp
    // is Invalid. No `must_get_*` is reached on this branch — only
    // `dna_info()` from `created_by_progenitor`.
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action_ts = Timestamp::from_micros(1_000);
    let action = entry_creation_create(author, action_ts);
    let gd = dummy_global_definition(100, 500);

    assert_invalid_contains(validate_global_definition(gd, action), "expir");
}

#[test]
fn invalid_when_effective_start_after_expiry() {
    // Rule 3 of `validate_global_definition`: effective_start >= expiry
    // is Invalid even when expiry is in the future relative to the action.
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(100));
    // start=2000, expiry=1000 — effective start AFTER expiry, both in the
    // future relative to action timestamp 100.
    let gd = dummy_global_definition(2_000, 1_000);

    assert_invalid_contains(
        validate_global_definition(gd, action),
        "effective start date",
    );
}

/// Rule 4: a closing threshold above its list size can never be met — the
/// misconfiguration is rejected at commit, not discovered at close time.
#[test]
fn invalid_when_closing_threshold_exceeds_list() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            closing_notaries: vec![agent_pub_key_from_seed(1)],
            closing_threshold: 2,
            ..Default::default()
        },
    );

    assert_invalid_contains(
        validate_global_definition(gd, action),
        "closing threshold 2 exceeds",
    );
}

/// Rule 4, opening direction: same list-size invariant.
#[test]
fn invalid_when_opening_threshold_exceeds_list() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            opening_predecessors: vec![PredecessorTrust {
                dna_hash: DnaHash::from_raw_36(vec![6; 36]),
                notaries: vec![agent_pub_key_from_seed(1), agent_pub_key_from_seed(2)],
                threshold: 3,
            }],
            ..Default::default()
        },
    );

    assert_invalid_contains(
        validate_global_definition(gd, action),
        "opening threshold 3 exceeds",
    );
}

/// Rule 4: a non-empty list with a zero threshold reads as half-enabled — it
/// is rejected at commit rather than silently disabling the direction.
#[test]
fn invalid_when_zero_threshold_with_nonempty_closing_list() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            closing_notaries: vec![agent_pub_key_from_seed(1)],
            closing_threshold: 0,
            ..Default::default()
        },
    );

    assert_invalid_contains(validate_global_definition(gd, action), "zero threshold");
}

/// Rule 4, opening direction: same zero-threshold invariant.
#[test]
fn invalid_when_zero_threshold_with_nonempty_opening_list() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            opening_predecessors: vec![PredecessorTrust {
                dna_hash: DnaHash::from_raw_36(vec![6; 36]),
                notaries: vec![agent_pub_key_from_seed(1)],
                threshold: 0,
            }],
            ..Default::default()
        },
    );

    assert_invalid_contains(validate_global_definition(gd, action), "zero threshold");
}

/// Rule 4: a duplicate key inflates the list length without adding a distinct
/// signer. This case is deliberately chosen so the duplicate check is the ONLY
/// thing that can reject it — `[A, A, B]` with threshold 2 passes the length
/// check (3 ≥ 2) and the threshold is even reachable by the distinct set
/// `{A, B}`, yet the list still carries a phantom slot, so it must be rejected
/// at commit regardless. (A list with threshold > distinct-count would already
/// be unsatisfiable; this proves the rule fires independently of that.)
#[test]
fn invalid_when_duplicate_closing_notary() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            closing_notaries: vec![
                agent_pub_key_from_seed(1),
                agent_pub_key_from_seed(1),
                agent_pub_key_from_seed(2),
            ],
            closing_threshold: 2,
            ..Default::default()
        },
    );

    assert_invalid_contains(validate_global_definition(gd, action), "duplicate key");
}

/// Rule 4, opening direction: same distinct-key invariant.
#[test]
fn invalid_when_duplicate_opening_notary() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            opening_predecessors: vec![PredecessorTrust {
                dna_hash: DnaHash::from_raw_36(vec![6; 36]),
                notaries: vec![agent_pub_key_from_seed(7), agent_pub_key_from_seed(7)],
                threshold: 2,
            }],
            ..Default::default()
        },
    );

    assert_invalid_contains(validate_global_definition(gd, action), "duplicate key");
}

/// Rule 4 (skip): two `opening_predecessors` entries for the same predecessor
/// DNA are rejected — a duplicate would silently shadow one trust set.
#[test]
fn invalid_when_duplicate_opening_predecessor_dna() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            opening_predecessors: vec![
                PredecessorTrust {
                    dna_hash: DnaHash::from_raw_36(vec![6; 36]),
                    notaries: vec![agent_pub_key_from_seed(1)],
                    threshold: 1,
                },
                PredecessorTrust {
                    dna_hash: DnaHash::from_raw_36(vec![6; 36]),
                    notaries: vec![agent_pub_key_from_seed(2)],
                    threshold: 1,
                },
            ],
            ..Default::default()
        },
    );

    assert_invalid_contains(
        validate_global_definition(gd, action),
        "Duplicate opening predecessor DNA",
    );
}

/// Rule 4 (skip): `upgrade_targets` may not name this DNA — a close cannot bind
/// to the DNA it is leaving. The mocked `dna_info().hash` is `test_dna_hash()`.
#[test]
fn invalid_when_upgrade_target_is_this_dna() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            upgrade_targets: vec![test_dna_hash()],
            ..Default::default()
        },
    );

    assert_invalid_contains(
        validate_global_definition(gd, action),
        "must not include this DNA",
    );
}

/// Rule 4 (skip): a duplicated `upgrade_targets` entry is rejected at commit.
#[test]
fn invalid_when_duplicate_upgrade_target() {
    let author = agent_pub_key_from_seed(31);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, author.clone());
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(author, Timestamp::from_micros(1_000));
    let gd = dummy_global_definition_with_migration(
        500,
        5_000,
        MigrationConfig {
            upgrade_targets: vec![
                DnaHash::from_raw_36(vec![5; 36]),
                DnaHash::from_raw_36(vec![5; 36]),
            ],
            ..Default::default()
        },
    );

    assert_invalid_contains(
        validate_global_definition(gd, action),
        "Duplicate upgrade target",
    );
}

#[test]
fn invalid_when_not_created_by_progenitor() {
    // Rule 1: action.author must equal AllianceDnaProps.progenitor_pubkey.
    let progenitor = agent_pub_key_from_seed(31);
    let other = agent_pub_key_from_seed(32);
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor);
    expect_fee_collection_agreement(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(other, Timestamp::from_micros(100));
    let gd = dummy_global_definition(500, 5_000);

    assert_invalid_contains(validate_global_definition(gd, action), "progenitor");
}

#[test]
fn invalid_when_the_dna_properties_cannot_be_read() {
    let mut mock = MockHdkT::new();
    set_unreadable_dna_info(&mut mock);
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(31), Timestamp::from_micros(1_000));
    let gd = dummy_global_definition(500, 5_000);

    assert_invalid_contains(validate_global_definition(gd, action), "DNA properties");
}

#[test]
fn regression_dna_info_read_failure_propagates_host_error() {
    let mut mock = MockHdkT::new();
    mock.expect_dna_info().returning(|_| Err(host_error()));
    set_hdk(mock);

    let action = entry_creation_create(agent_pub_key_from_seed(31), Timestamp::from_micros(1_000));
    let gd = dummy_global_definition(500, 5_000);

    assert_host_error(validate_global_definition(gd, action));
}

mod unit_fees {
    use super::*;
    use rave_engine::types::{
        ExecutorRules, MeasurementUnitProperties, MonetaryUnitProperties, PermissionSpace,
        PossibleParkedLinks, UnitDefinition, UnitFee, UnytType,
    };
    use std::str::FromStr;
    use zfuel::fraction::Fraction;
    use zfuel::fuel::{Precision, ZFuel};

    fn unit_def_hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![seed; 36])
    }

    fn monetary_unit() -> UnitDefinition {
        UnitDefinition {
            unit_type: UnytType::MonetaryUnit(MonetaryUnitProperties::default()),
            unit_symbol: "ZF".to_string(),
            ..Default::default()
        }
    }

    fn measurement_unit() -> UnitDefinition {
        UnitDefinition {
            unit_type: UnytType::MeasurementUnit(MeasurementUnitProperties {
                precision: Precision::DEFAULT,
            }),
            unit_symbol: "KM".to_string(),
            ..Default::default()
        }
    }

    fn unit_fee(unit_index: u8, percent: Fraction) -> UnitFee {
        UnitFee {
            unit_definition: unit_def_hash(unit_index).into(),
            unit_index,
            spender_pay_percent: percent,
            fee_cap: None,
            fee_trigger: ZFuel::from_str("1000").unwrap(),
            exempt_agents: vec![],
        }
    }

    fn one_percent() -> Fraction {
        Fraction::new(1, 100).unwrap()
    }

    /// `Fraction::new`'s guards never run on a value that arrived over the wire,
    /// which is why the validator re-checks the denominator and the range itself.
    fn raw_fraction(numerator: i64, denominator: i64) -> Fraction {
        Fraction {
            numerator,
            denominator,
        }
    }

    fn collector() -> Record {
        smart_agreement_record(ExecutorRules::AuthorizedExecutor(
            AgentPubKey::from_raw_32(vec![77; 32]).into(),
        ))
    }

    fn validate(
        unit_fees: Vec<UnitFee>,
        unit_defs: Vec<(ActionHash, UnitDefinition)>,
    ) -> ExternResult<ValidateCallbackResult> {
        validate_against_agreement(unit_fees, unit_defs, Some(collector()))
    }

    /// `None` leaves the fee collection agreement hash unresolvable.
    fn validate_against_agreement(
        unit_fees: Vec<UnitFee>,
        unit_defs: Vec<(ActionHash, UnitDefinition)>,
        fee_agreement: Option<Record>,
    ) -> ExternResult<ValidateCallbackResult> {
        validate_against_agreement_under(
            unit_fees,
            unit_defs,
            fee_agreement,
            Some(code_template_record(dummy_code_template(
                PermissionSpace::default(),
            ))),
        )
    }

    /// `None` leaves the fee collection agreement's code template unresolvable.
    fn validate_against_agreement_under(
        unit_fees: Vec<UnitFee>,
        unit_defs: Vec<(ActionHash, UnitDefinition)>,
        fee_agreement: Option<Record>,
        code_template: Option<Record>,
    ) -> ExternResult<ValidateCallbackResult> {
        let author = agent_pub_key_from_seed(31);
        let mut mock = MockHdkT::new();
        set_progenitor_dna_info(&mut mock, author.clone());
        expect_unit_definitions_and_fee_agreement_under(
            &mut mock,
            unit_defs,
            fee_agreement,
            code_template,
        );
        expect_must_get_agent_activity_empty(&mut mock);
        set_hdk(mock);

        let mut gd = dummy_global_definition(500, 5_000);
        gd.system_rave_agreements.compute_transaction_fee.unit_fees = unit_fees;
        validate_global_definition(
            gd,
            entry_creation_create(author, Timestamp::from_micros(1_000)),
        )
    }

    fn validate_monetary(unit_fees: Vec<UnitFee>) -> ExternResult<ValidateCallbackResult> {
        let unit_defs = unit_fees
            .iter()
            .map(|fee| (fee.unit_definition.clone().into(), monetary_unit()))
            .collect();
        validate(unit_fees, unit_defs)
    }

    #[test]
    fn valid_when_every_entry_is_chargeable() {
        let mut second = unit_fee(1, Fraction::new(3, 200).unwrap());
        second.fee_cap = Some(ZFuel::from_str("10").unwrap());
        assert_valid(validate_monetary(vec![unit_fee(0, one_percent()), second]));
    }

    #[test]
    fn valid_when_no_unit_carries_a_fee() {
        assert_valid(validate_monetary(vec![]));
    }

    #[test]
    fn invalid_when_a_unit_index_appears_twice() {
        let mut duplicate = unit_fee(0, one_percent());
        duplicate.unit_definition = unit_def_hash(7).into();
        assert_invalid_contains(
            validate_monetary(vec![unit_fee(0, one_percent()), duplicate]),
            "Duplicate transaction fee for unit index 0",
        );
    }

    #[test]
    fn invalid_when_a_unit_definition_appears_twice() {
        let mut duplicate = unit_fee(1, one_percent());
        duplicate.unit_definition = unit_def_hash(0).into();
        assert_invalid_contains(
            validate_monetary(vec![unit_fee(0, one_percent()), duplicate]),
            "Duplicate transaction fee unit definition",
        );
    }

    #[test]
    fn unresolvable_unit_definition_propagates_the_host_short_circuit() {
        assert_host_short_circuit(validate(vec![unit_fee(0, one_percent())], vec![]));
    }

    #[test]
    fn invalid_when_the_unit_is_not_monetary() {
        assert_invalid_contains(
            validate(
                vec![unit_fee(0, one_percent())],
                vec![(unit_def_hash(0), measurement_unit())],
            ),
            "not a monetary unit",
        );
    }

    #[test]
    fn invalid_when_the_percent_has_a_zero_denominator() {
        assert_invalid_contains(
            validate_monetary(vec![unit_fee(0, raw_fraction(1, 0))]),
            "positive denominator",
        );
    }

    #[test]
    fn invalid_when_the_percent_is_negative() {
        assert_invalid_contains(
            validate_monetary(vec![unit_fee(0, raw_fraction(-1, 100))]),
            "between nothing and the whole amount",
        );
    }

    #[test]
    fn invalid_when_the_percent_exceeds_the_whole_amount() {
        assert_invalid_contains(
            validate_monetary(vec![unit_fee(0, raw_fraction(101, 100))]),
            "between nothing and the whole amount",
        );
    }

    #[test]
    fn the_whole_amount_and_nothing_are_both_allowed() {
        assert_valid(validate_monetary(vec![unit_fee(0, raw_fraction(100, 100))]));
        assert_valid(validate_monetary(vec![unit_fee(0, raw_fraction(0, 100))]));
    }

    #[test]
    fn invalid_when_the_denominator_is_negative() {
        // -1/-100 is 1% by value, but `ZFuel * Fraction` rounds on the sign of the
        // remainder, so a negative denominator charges a negative fee on any spend
        // with a remainder. Refused, not normalized.
        assert_invalid_contains(
            validate_monetary(vec![unit_fee(0, raw_fraction(-1, -100))]),
            "positive denominator",
        );
        assert_invalid_contains(
            validate_monetary(vec![unit_fee(0, raw_fraction(1, -100))]),
            "positive denominator",
        );
    }

    #[test]
    fn invalid_when_the_cap_is_negative() {
        let mut fee = unit_fee(0, one_percent());
        fee.fee_cap = Some(ZFuel::from_str("-1").unwrap());
        assert_invalid_contains(
            validate_monetary(vec![fee]),
            "cap for unit index 0 is negative",
        );
    }

    #[test]
    fn valid_when_an_entry_exempts_distinct_agents() {
        let mut fee = unit_fee(0, one_percent());
        fee.exempt_agents = vec![
            AgentPubKey::from_raw_32(vec![11; 32]).into(),
            AgentPubKey::from_raw_32(vec![12; 32]).into(),
        ];
        assert_valid(validate_monetary(vec![fee]));
    }

    #[test]
    fn invalid_when_an_agent_is_exempted_twice_on_one_unit() {
        let mut fee = unit_fee(0, one_percent());
        let agent: AgentPubKeyB64 = AgentPubKey::from_raw_32(vec![11; 32]).into();
        fee.exempt_agents = vec![agent.clone(), agent];
        assert_invalid_contains(validate_monetary(vec![fee]), "Duplicate exempt agent");
    }

    #[test]
    fn the_same_agent_may_be_exempt_on_two_units() {
        let agent: AgentPubKeyB64 = AgentPubKey::from_raw_32(vec![11; 32]).into();
        let mut first = unit_fee(0, one_percent());
        first.exempt_agents = vec![agent.clone()];
        let mut second = unit_fee(1, one_percent());
        second.exempt_agents = vec![agent];
        assert_valid(validate_monetary(vec![first, second]));
    }

    fn validate_charging_against(
        fee_agreement: Option<Record>,
    ) -> ExternResult<ValidateCallbackResult> {
        let fee = unit_fee(0, one_percent());
        let unit_defs = vec![(fee.unit_definition.clone().into(), monetary_unit())];
        validate_against_agreement(vec![fee], unit_defs, fee_agreement)
    }

    #[test]
    fn invalid_when_the_fee_collection_agreement_names_no_authorized_executor() {
        assert_invalid_contains(
            validate_charging_against(Some(smart_agreement_record(ExecutorRules::Any))),
            "names no authorized executor",
        );
    }

    #[test]
    fn invalid_when_the_fee_collection_agreement_is_not_an_agreement() {
        // The hash resolves, but to a record committed under another entry type,
        // which the fetch refuses before anything decodes it.
        assert_invalid_contains(
            validate_charging_against(Some(unit_definition_record(monetary_unit()))),
            "SmartAgreement lives at entry def index",
        );
    }

    fn validate_charging_under(
        code_template: Option<Record>,
    ) -> ExternResult<ValidateCallbackResult> {
        let fee = unit_fee(0, one_percent());
        let unit_defs = vec![(fee.unit_definition.clone().into(), monetary_unit())];
        validate_against_agreement_under(vec![fee], unit_defs, Some(collector()), code_template)
    }

    /// A collection is parked as a credit spend under `spender`. A template
    /// declaring that role otherwise, or declaring roles without it, has it
    /// refused.
    #[test]
    fn invalid_when_the_fee_collection_template_does_not_declare_its_spender_a_credit_spend() {
        for roles in [
            vec![("spender", PossibleParkedLinks::ParkedSpendBalance)],
            vec![("spender", PossibleParkedLinks::ParkedData(true))],
            vec![("other", PossibleParkedLinks::ParkedSpendCredit)],
        ] {
            assert_invalid_contains(
                validate_charging_under(Some(code_template_declaring(&roles))),
                "declares its spender role",
            );
        }
    }

    #[test]
    fn valid_when_the_fee_collection_template_declares_its_spender_a_credit_spend() {
        assert_valid(validate_charging_under(Some(code_template_declaring(&[
            ("spender", PossibleParkedLinks::ParkedSpendCredit),
            ("other", PossibleParkedLinks::ParkedData(true)),
        ]))));
    }

    /// An executor whose template declares no roles loads every kind.
    #[test]
    fn valid_when_the_fee_collection_template_declares_no_roles() {
        assert_valid(validate_charging_under(Some(code_template_record(
            dummy_code_template(PermissionSpace::default()),
        ))));
    }

    #[test]
    fn unresolvable_fee_collection_template_propagates_the_host_short_circuit() {
        assert_host_short_circuit(validate_charging_under(None));
    }

    #[test]
    fn unresolvable_fee_collection_agreement_propagates_the_host_short_circuit() {
        assert_host_short_circuit(validate_charging_against(None));
    }

    #[test]
    fn a_network_charging_nothing_needs_no_collector() {
        assert_valid(validate_against_agreement(
            vec![],
            vec![],
            Some(smart_agreement_record(ExecutorRules::Any)),
        ));
    }

    #[test]
    fn invalid_when_the_trigger_is_negative() {
        let mut fee = unit_fee(0, one_percent());
        fee.fee_trigger = ZFuel::from_str("-1").unwrap();
        assert_invalid_contains(
            validate_monetary(vec![fee]),
            "trigger for unit index 0 is negative",
        );
    }
}
