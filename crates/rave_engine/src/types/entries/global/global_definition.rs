use crate::types::entries::{DeclaredEntryType, LaneDefinition};
use crate::types::units::{UnitIndex, UnitMap};
use hdi::prelude::*;
use zfuel::{fraction::Fraction, fuel::ZFuel};

/// Intention is to have this be the same as the LaneDefinition
/// For now, so constrain all the changes we will keep it as two different data types
#[hdk_entry_helper]
pub struct GlobalDefinition {
    pub lane_def: LaneDefinition,
    pub oracles: Oracles,
    pub system_rave_agreements: SystemRAVEAgreements,
    /// Migration trust config — the closing notary pair, the approved upgrade
    /// targets, and the per-predecessor opening trust, grouped so it is clear
    /// they configure migration together. `#[serde(default)]` so a GD-write
    /// payload that omits `migration` deserializes to the empty default (the
    /// extern then preserves the prior config) instead of failing to decode.
    #[serde(default)]
    pub migration: MigrationConfig,
    #[serde(default)]
    pub unit_recovery: Option<UnitRecovery>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct UnitRecovery {
    pub agent: AgentPubKeyB64,
    pub agreement: ActionHashB64,
}

/// The migration trust config gating chains leaving and entering this DNA.
/// Progenitor-controlled and updatable on chain so notaries, targets, and
/// accepted predecessors can change without a DNA reinstall.
///
/// Outbound: `closing_notaries`/`closing_threshold` (who signs chains leaving
/// this DNA, M-of-N) plus `upgrade_targets` (the successor DNAs a close may bind
/// to). Inbound: `opening_predecessors`, one entry per predecessor DNA whose
/// closes may open onto this one, carrying that predecessor's closing pair
/// (mirrored in at release time). Direct skip — a chain opens onto the furthest
/// target it has a proven, progenitor-wired path to, in one close + one open.
///
/// Invariants, enforced by the GlobalDefinition validator at create/update:
/// every threshold ≤ its list length; a non-empty list requires a threshold
/// ≥ 1; an empty list requires a threshold of 0 (a zero/empty pair rejects every
/// close/open rather than passing trivially); `opening_predecessors` DNAs are
/// distinct; `upgrade_targets` are distinct and never this DNA.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq, Default)]
pub struct MigrationConfig {
    /// Notaries trusted to sign chains leaving this DNA (N).
    pub closing_notaries: Vec<AgentPubKey>,
    /// How many distinct closing-notary signatures a close must carry (M).
    pub closing_threshold: u32,
    /// The successor DNAs a close leaving this DNA may bind to (its
    /// `target_dna_hash`). A close to a target absent from this list is rejected.
    pub upgrade_targets: Vec<DnaHash>,
    /// The predecessor DNAs whose closes may open onto this one, each carrying
    /// that predecessor's closing notary set + threshold (mirrored in). A close
    /// whose `source_dna_hash` has no entry here is rejected at open.
    pub opening_predecessors: Vec<PredecessorTrust>,
}

/// One accepted predecessor's opening trust: the predecessor DNA plus the closing
/// notary pair (keys + threshold) that DNA signs its leaving chains with. Looked
/// up at open time by the incoming close's `source_dna_hash`.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct PredecessorTrust {
    /// A predecessor DNA whose closes open onto this one.
    pub dna_hash: DnaHash,
    /// That predecessor's `closing_notaries` (mirrored in).
    pub notaries: Vec<AgentPubKey>,
    /// That predecessor's `closing_threshold`.
    pub threshold: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct Oracles {
    pub pricing_oracle: Option<AgentPubKey>,
}

impl GlobalDefinition {
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        Self::try_from(Self::must_get_record(hash)?)
    }
    pub fn is_valid_timestamp(&self, action: &Action) -> ExternResult<()> {
        self.lane_def.is_valid_timestamp(action)
    }
    pub fn check_special_agent(&self, agent: &AgentPubKeyB64) -> bool {
        self.lane_def.check_special_agent(agent)
    }
    pub fn is_credit_check_agreement(&self, agreement: &ActionHashB64) -> bool {
        self.system_rave_agreements.compute_credit_limit == *agreement
    }
    pub fn is_enforced_agreement(&self, agreement: &ActionHashB64) -> bool {
        self.system_rave_agreements.compute_credit_limit == agreement.clone()
            || self
                .system_rave_agreements
                .compute_transaction_fee
                .agreement
                == agreement.clone()
            || self.lane_def.is_enforced_agreement(agreement)
            || self
                .unit_recovery
                .as_ref()
                .is_some_and(|recovery| recovery.agreement == *agreement)
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct SystemRAVEAgreements {
    pub compute_credit_limit: ActionHashB64,
    pub compute_transaction_fee: TransactionFeeCompute,
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct TransactionFeeCompute {
    pub agreement: ActionHashB64,
    pub unit_fees: Vec<UnitFee>,
}

/// A unit not listed is not charged, so an empty `unit_fees` charges nothing.
/// A receiver-pay percent is deliberately absent: the payer bears the fee.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct UnitFee {
    /// Lets the global-definition validator refuse a non-monetary unit at write
    /// time without reaching a lane. An operator-error signal only: nothing binds
    /// it to `unit_index`, which is what a charge is keyed by.
    pub unit_definition: ActionHashB64,
    pub unit_index: UnitIndex,
    pub spender_pay_percent: Fraction,
    /// Bounds one transaction, where `fee_trigger` is what accumulates.
    pub fee_cap: Option<ZFuel>,
    pub fee_trigger: ZFuel,
    pub exempt_agents: Vec<AgentPubKeyB64>,
}

impl UnitFee {
    pub fn index_key(&self) -> String {
        self.unit_index.to_string()
    }
    /// A zero trigger is a valid configuration, so owing something is part of the
    /// test: a unit owing nothing would otherwise sit at its trigger permanently.
    fn is_at_trigger(&self, fees_owed: &UnitMap) -> bool {
        let owed = fees_owed.get_safe(&self.index_key());
        owed > ZFuel::zero() && owed >= self.fee_trigger
    }
    pub fn exempts(&self, agent: &AgentPubKeyB64) -> bool {
        self.exempt_agents.contains(agent)
    }
}

/// A fee for a unit the same write creates, since nothing can name that unit until
/// the write has made it. A fee on an existing unit is a whole [`UnitFee`].
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct FeeTerms {
    pub spender_pay_percent: Fraction,
    pub fee_cap: Option<ZFuel>,
    pub fee_trigger: ZFuel,
    pub exempt_agents: Vec<AgentPubKeyB64>,
}

impl FeeTerms {
    pub fn on_unit(self, unit_index: UnitIndex, unit_definition: ActionHashB64) -> UnitFee {
        UnitFee {
            unit_definition,
            unit_index,
            spender_pay_percent: self.spender_pay_percent,
            fee_cap: self.fee_cap,
            fee_trigger: self.fee_trigger,
            exempt_agents: self.exempt_agents,
        }
    }
}

impl TransactionFeeCompute {
    pub fn is_collection_agreement(&self, agreement: &ActionHash) -> bool {
        ActionHash::from(self.agreement.clone()) == *agreement
    }

    pub fn units_at_trigger(&self, fees_owed: &UnitMap) -> Vec<String> {
        self.unit_fees
            .iter()
            .filter(|fee| fee.is_at_trigger(fees_owed))
            .map(|fee| fee.index_key())
            .collect()
    }

    /// The coordinator's dropoff and the validator's gate share this predicate, so a
    /// client never builds what validation would reject.
    pub fn is_collection_due(&self, fees_owed: &UnitMap) -> bool {
        self.unit_fees
            .iter()
            .any(|fee| fee.is_at_trigger(fees_owed))
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub struct GlobalDefinitionExt {
    pub id: ActionHashB64,
    pub lane_def: LaneDefinition,
    pub oracles: Oracles,
    pub system_rave_agreements: SystemRAVEAgreements,
    pub migration: MigrationConfig,
    #[serde(default)]
    pub unit_recovery: Option<UnitRecovery>,
}

impl GlobalDefinitionExt {
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        Ok(Self::from((
            hash.clone().into(),
            GlobalDefinition::must_get(hash)?,
        )))
    }
}

impl From<GlobalDefinitionExt> for GlobalDefinition {
    fn from(global_definition_ext: GlobalDefinitionExt) -> Self {
        GlobalDefinition {
            lane_def: global_definition_ext.lane_def,
            oracles: global_definition_ext.oracles,
            system_rave_agreements: global_definition_ext.system_rave_agreements,
            migration: global_definition_ext.migration,
            unit_recovery: global_definition_ext.unit_recovery,
        }
    }
}

impl From<(ActionHashB64, GlobalDefinition)> for GlobalDefinitionExt {
    fn from((hash, global_definition): (ActionHashB64, GlobalDefinition)) -> Self {
        GlobalDefinitionExt {
            id: hash,
            lane_def: global_definition.lane_def,
            oracles: global_definition.oracles,
            system_rave_agreements: global_definition.system_rave_agreements,
            migration: global_definition.migration,
            unit_recovery: global_definition.unit_recovery,
        }
    }
}

#[cfg(any(test, feature = "test-utils"))]
pub mod fixture {

    use super::*;
    use crate::types::entries::global::lanes::{
        AddressBook, CommonRAVEAgreements, CommonSpecialAgents, UnitIssuerMap,
    };
    use crate::types::{MigrationConfig, SystemRAVEAgreements, UnitIndexMap};

    /// `from_raw_32` computes the location bytes an `ActionHashB64` checksums on
    /// deserialize, so a fixture built here survives a round trip through a record.
    fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_32(vec![seed; 32])
    }

    pub fn fee_collection_agreement() -> ActionHash {
        hash(204)
    }

    pub fn global_definition_ext(unit_fees: Vec<UnitFee>) -> GlobalDefinitionExt {
        GlobalDefinitionExt {
            id: hash(200).into(),
            lane_def: LaneDefinition {
                effective_start_date: Timestamp::from_micros(0),
                expiration_date: Timestamp::from_micros(i64::MAX),
                special_agents: CommonSpecialAgents {
                    bridging_agent: AddressBook {
                        pub_key: AgentPubKey::from_raw_32(vec![1; 32]).into(),
                        address_book_data: serde_json::Value::Null,
                    },
                    reserver: None,
                    ops_accounts: vec![],
                    service_infrastructure_account: None,
                    unit_issuers: UnitIssuerMap::new(),
                },
                rave_agreements: CommonRAVEAgreements {
                    credit_limit_adjustment: Some(hash(201).into()),
                    bridging_agreement: None,
                    proof_of_service: hash(202).into(),
                },
                additional_special_agents: vec![],
                additional_rave_agreements: vec![],
                service_units: UnitIndexMap::new(),
            },
            oracles: Oracles {
                pricing_oracle: None,
            },
            system_rave_agreements: SystemRAVEAgreements {
                compute_credit_limit: hash(203).into(),
                compute_transaction_fee: TransactionFeeCompute {
                    agreement: fee_collection_agreement().into(),
                    unit_fees,
                },
            },
            migration: MigrationConfig::default(),
            unit_recovery: None,
        }
    }
}

#[cfg(test)]
mod added_field_tests {
    use super::*;
    use crate::types::entries::global::lanes::AddressBook;

    fn recovery(agent: u8, agreement: u8) -> UnitRecovery {
        UnitRecovery {
            agent: AgentPubKey::from_raw_32(vec![agent; 32]).into(),
            agreement: ActionHash::from_raw_32(vec![agreement; 32]).into(),
        }
    }

    #[test]
    fn a_definition_keeps_its_global_reserver_and_unit_recovery_through_its_entry_and_every_conversion(
    ) {
        let mut written = fixture::global_definition_ext(vec![]);
        let reserver = AddressBook {
            pub_key: AgentPubKey::from_raw_32(vec![5; 32]).into(),
            address_book_data: serde_json::Value::Null,
        };
        written.lane_def.special_agents.reserver = Some(reserver.clone());
        written.unit_recovery = Some(recovery(5, 6));

        let entry = Entry::try_from(GlobalDefinition::from(written.clone())).unwrap();
        let read =
            GlobalDefinitionExt::from((written.id, GlobalDefinition::try_from(&entry).unwrap()));

        assert_eq!(read.lane_def.special_agents.reserver, Some(reserver));
        assert_eq!(read.unit_recovery, Some(recovery(5, 6)));
    }

    #[derive(Serialize, Deserialize, Debug)]
    struct Before {
        lane_def: LaneDefinition,
        oracles: Oracles,
        system_rave_agreements: SystemRAVEAgreements,
        migration: MigrationConfig,
    }

    impl From<GlobalDefinition> for Before {
        fn from(gd: GlobalDefinition) -> Self {
            Before {
                lane_def: gd.lane_def,
                oracles: gd.oracles,
                system_rave_agreements: gd.system_rave_agreements,
                migration: gd.migration,
            }
        }
    }

    #[test]
    fn a_definition_written_without_a_unit_recovery_reads_as_naming_none() {
        let gd = GlobalDefinition::from(fixture::global_definition_ext(vec![]));
        let bytes = holochain_serialized_bytes::encode(&Before::from(gd)).unwrap();

        let read: GlobalDefinition = holochain_serialized_bytes::decode(&bytes).unwrap();

        assert_eq!(read.unit_recovery, None);
    }

    #[test]
    fn a_reader_built_before_the_field_ignores_it() {
        let mut gd = GlobalDefinition::from(fixture::global_definition_ext(vec![]));
        gd.unit_recovery = Some(recovery(5, 6));
        let bytes = holochain_serialized_bytes::encode(&gd).unwrap();

        let read: Before = holochain_serialized_bytes::decode(&bytes).unwrap();

        assert_eq!(read.migration, gd.migration);
    }
}

#[cfg(test)]
mod transaction_fee_compute_tests {
    use super::*;
    use std::str::FromStr;
    use zfuel::fuel::ZFuel;

    fn unit_fee(unit_index: UnitIndex, trigger: &str) -> UnitFee {
        UnitFee {
            unit_definition: ActionHash::from_raw_36(vec![unit_index; 36]).into(),
            unit_index,
            spender_pay_percent: Fraction::new(1, 100).unwrap(),
            fee_cap: None,
            fee_trigger: trigger.parse().unwrap(),
            exempt_agents: vec![],
        }
    }

    fn fee_compute(unit_fees: Vec<UnitFee>) -> TransactionFeeCompute {
        TransactionFeeCompute {
            agreement: ActionHash::from_raw_36(vec![9; 36]).into(),
            unit_fees,
        }
    }

    #[test]
    fn no_entries_never_collects() {
        let owed = UnitMap::from(vec![(0u32, "500")]);
        assert!(!fee_compute(vec![]).is_collection_due(&owed));
    }

    #[test]
    fn collects_once_any_unit_reaches_its_own_trigger() {
        let fees = fee_compute(vec![unit_fee(0, "100"), unit_fee(1, "5")]);
        let owed = UnitMap::from(vec![(0u32, "10"), (1u32, "5")]);
        assert_eq!(fees.units_at_trigger(&owed), vec!["1".to_string()]);
        assert!(fees.is_collection_due(&owed));
    }

    #[test]
    fn does_not_collect_while_every_unit_is_under_its_trigger() {
        let fees = fee_compute(vec![unit_fee(0, "100"), unit_fee(1, "5")]);
        let owed = UnitMap::from(vec![(0u32, "99"), (1u32, "4")]);
        assert!(fees.units_at_trigger(&owed).is_empty());
        assert!(!fees.is_collection_due(&owed));
    }

    #[test]
    fn owing_nothing_is_never_due_even_at_a_zero_trigger() {
        let fees = fee_compute(vec![unit_fee(0, "0")]);
        assert!(!fees.is_collection_due(&UnitMap::new()));
        assert!(!fees.is_collection_due(&UnitMap::from(vec![(0u32, "0")])));
        assert!(fees.is_collection_due(&UnitMap::from(vec![(0u32, "0.000001")])));
    }

    #[test]
    fn a_zero_trigger_on_one_unit_does_not_collect_another_unit_early() {
        let fees = fee_compute(vec![unit_fee(0, "0"), unit_fee(1, "1000")]);
        let owed = UnitMap::from(vec![(1u32, "5")]);
        assert!(fees.units_at_trigger(&owed).is_empty());
        assert!(!fees.is_collection_due(&owed));
    }

    #[test]
    fn a_negative_owed_amount_is_never_at_its_trigger() {
        let fees = fee_compute(vec![unit_fee(0, "0")]);
        let owed = UnitMap::from(vec![(0u32, "-1")]);
        assert!(fees.units_at_trigger(&owed).is_empty());
    }

    #[test]
    fn a_unit_with_no_entry_never_triggers_a_collection() {
        let fees = fee_compute(vec![unit_fee(0, "100")]);
        let owed = UnitMap::from(vec![(1u32, "9999")]);
        assert!(!fees.is_collection_due(&owed));
    }

    #[test]
    fn zfuel_precision_does_not_change_the_comparison() {
        let fees = fee_compute(vec![unit_fee(0, "10")]);
        let owed = UnitMap::load(
            [("0".to_string(), ZFuel::from_str("10.000000").unwrap())]
                .into_iter()
                .collect(),
        );
        assert!(fees.is_collection_due(&owed));
    }
}

#[cfg(test)]
mod fee_terms_tests {
    use super::*;

    #[test]
    fn terms_charge_the_unit_they_are_handed_and_name_no_other() {
        let unit: ActionHashB64 = ActionHash::from_raw_36(vec![7; 36]).into();
        let terms = FeeTerms {
            spender_pay_percent: Fraction::new(3, 200).unwrap(),
            fee_cap: Some("5".parse().unwrap()),
            fee_trigger: "10".parse().unwrap(),
            exempt_agents: vec![AgentPubKey::from_raw_36(vec![8; 36]).into()],
        };

        let fee = terms.clone().on_unit(4, unit.clone());

        assert_eq!(fee.unit_index, 4);
        assert_eq!(fee.unit_definition, unit);
        assert_eq!(fee.spender_pay_percent, terms.spender_pay_percent);
        assert_eq!(fee.fee_cap, terms.fee_cap);
        assert_eq!(fee.fee_trigger, terms.fee_trigger);
        assert_eq!(fee.exempt_agents, terms.exempt_agents);
    }
}
