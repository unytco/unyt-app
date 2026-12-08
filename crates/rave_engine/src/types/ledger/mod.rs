mod state;
use super::entries::{Accept, Commitment, Proposal, Receipt, Reclaim, Reject};
use crate::helper_fn::{ChainSource, ChainWalk};
use crate::types::{
    entries::{
        migration::open::OpeningStateSummary,
        parked_link::{ParkedLink, ParkedLinkType},
        DeclaredEntryType, SmartAgreement,
    },
    units::UnitMap,
    ExecutorRules, GlobalDefinitionExt, UnitDefinition,
};
use crate::utils::is_deferrable_host_error;
use hdi::prelude::*;
use hdk::prelude::*;
pub use state::*;
use std::{cmp::Reverse, collections::BTreeMap, str::FromStr};
use zfuel::fuel::ZFuel;

#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq, Eq)]
pub struct Ledger {
    pub balance: UnitMap,
    pub carry_forward_units: CarryForwardUnits,
    //? Future?: Add total_fees: this would the the fees that were ever paid by this agent
    /// Carries no zero entries: the validator compares this map key for key, so a
    /// stray zero fails a write that is otherwise correct.
    pub fees_owed: UnitMap,
    #[serde(default)]
    pub proposed_balance: UnitMap, // Total proposed but not yet spent (cumulative across all active proposals)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeePayer {
    Spender(AgentPubKeyB64),
    /// Nobody: a fee on paying fees is infinite regress.
    NoOne,
}

impl FeePayer {
    pub fn for_parked_spend(
        spender: AgentPubKeyB64,
        agreement: &ActionHash,
        global_definition: &GlobalDefinitionExt,
    ) -> Self {
        if global_definition
            .system_rave_agreements
            .compute_transaction_fee
            .is_collection_agreement(agreement)
        {
            Self::NoOne
        } else {
            Self::Spender(spender)
        }
    }
}

#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq, Eq)]
pub struct CarryForwardUnits(BTreeMap<String, Vec<ZFuel>>);

impl Default for CarryForwardUnits {
    fn default() -> Self {
        Self::new()
    }
}

impl CarryForwardUnits {
    pub fn new() -> Self {
        Self(BTreeMap::new())
    }
}
impl From<Vec<(u32, Vec<&str>)>> for CarryForwardUnits {
    fn from(v: Vec<(u32, Vec<&str>)>) -> Self {
        Self(
            v.into_iter()
                .map(|(k, u)| {
                    (
                        k.to_string(),
                        u.into_iter()
                            .map(|u| {
                                ZFuel::from_str(u).expect("Failed to parse carry forward unit")
                            })
                            .collect(),
                    )
                })
                .collect(),
        )
    }
}
impl From<OpeningStateSummary> for Ledger {
    fn from(o: OpeningStateSummary) -> Self {
        Self {
            balance: o.payload.closing_state.closing_balance,
            carry_forward_units: o.payload.closing_state.closing_carry_forward_units,
            fees_owed: UnitMap::new(),
            proposed_balance: UnitMap::new(),
        }
    }
}

/// An entry type that carries the author's running ledger.
trait CarriesLedger: DeclaredEntryType + for<'a> TryFrom<&'a Entry> {
    fn ledger(self) -> Ledger;
}

impl CarriesLedger for Reclaim {
    fn ledger(self) -> Ledger {
        self.ledger
    }
}
impl CarriesLedger for Proposal {
    fn ledger(self) -> Ledger {
        self.ledger
    }
}
impl CarriesLedger for Reject {
    fn ledger(self) -> Ledger {
        self.ledger
    }
}
impl CarriesLedger for Commitment {
    fn ledger(self) -> Ledger {
        self.ledger
    }
}
impl CarriesLedger for Accept {
    fn ledger(self) -> Ledger {
        self.ledger
    }
}
impl CarriesLedger for Receipt {
    fn ledger(self) -> Ledger {
        self.ledger
    }
}
impl CarriesLedger for OpeningStateSummary {
    fn ledger(self) -> Ledger {
        Ledger::from(self)
    }
}

fn ledger_of<T: CarriesLedger>(entry: &Entry) -> Option<Ledger> {
    T::try_from(entry).ok().map(T::ledger)
}

/// Each entry type that carries its author's ledger: whether an action
/// commits one, and the ledger in its entry.
type LedgerCarrier = (fn(&Action) -> bool, fn(&Entry) -> Option<Ledger>);

const LEDGER_CARRIERS: [LedgerCarrier; 7] = [
    (Reclaim::is_declared_by, ledger_of::<Reclaim>),
    (Proposal::is_declared_by, ledger_of::<Proposal>),
    (Reject::is_declared_by, ledger_of::<Reject>),
    (Commitment::is_declared_by, ledger_of::<Commitment>),
    (Accept::is_declared_by, ledger_of::<Accept>),
    (Receipt::is_declared_by, ledger_of::<Receipt>),
    (
        OpeningStateSummary::is_declared_by,
        ledger_of::<OpeningStateSummary>,
    ),
];

impl Ledger {
    pub fn remove_zero_amounts(&mut self) {
        self.balance.remove_zero_amounts();
        self.proposed_balance.remove_zero_amounts();
    }
    pub fn new(
        balance: Vec<(u32, &str)>,
        carry_forward_units: Vec<(u32, Vec<&str>)>,
        fees: Vec<(u32, &str)>,
        proposed_balance: Vec<(u32, &str)>,
    ) -> Self {
        Self {
            balance: UnitMap::from(balance),
            carry_forward_units: CarryForwardUnits::from(carry_forward_units),
            fees_owed: UnitMap::from(fees),
            proposed_balance: UnitMap::from(proposed_balance),
        }
    }
    pub fn empty() -> Self {
        Self {
            balance: UnitMap::new(),
            carry_forward_units: CarryForwardUnits::new(),
            fees_owed: UnitMap::new(),
            proposed_balance: UnitMap::new(),
        }
    }
    pub fn validate_units(
        &self,
        amount: &UnitMap,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
    ) -> ExternResult<BTreeMap<String, UnitDefinition>> {
        let unit_def_map = amount.get_unit_definition(global_definition, lane_definitions)?;

        amount.validate_units(&unit_def_map)?;
        Ok(unit_def_map)
    }

    pub fn update_ledger_with_fees(&self, fees_paid: &UnitMap) -> ExternResult<Self> {
        Ok(Ledger {
            balance: self.balance.clone(),
            carry_forward_units: self.carry_forward_units.clone(),
            fees_owed: self.owed_minus(fees_paid)?,
            proposed_balance: self.proposed_balance.clone(),
        })
    }

    fn owed_plus(&self, fee: &UnitMap) -> ExternResult<UnitMap> {
        let mut owed = self.fees_owed.clone();
        owed.add(fee.clone())?;
        owed.remove_zero_amounts();
        Ok(owed)
    }

    fn owed_minus(&self, fee: &UnitMap) -> ExternResult<UnitMap> {
        let mut owed = self.fees_owed.clone();
        owed.sub(fee.clone())?;
        owed.remove_zero_amounts();
        Ok(owed)
    }

    // Remember for a Proposal
    //  - the negative number is the spending amount (amount that this agent is sending to counterparty)
    //  - and the positive number is the receiving amount (amount that this agent is receiving from counterparty)
    fn update_ledger_for_proposal(
        &self,
        amount: &UnitMap,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
        payer: &FeePayer,
        history: Option<&ProposalHistory>,
    ) -> ExternResult<(Self, BTreeMap<String, UnitDefinition>, UnitMap)> {
        let mut updated_balance = match history {
            Some(history) => self.released_earlier_proposal(history, payer)?,
            None => self.proposed_balance.clone(),
        };
        let unit_def_map = self.validate_units(amount, lane_definitions, global_definition)?;
        let fee = Self::calculate_fee(amount, global_definition, payer)?;
        crate::trace!("Fee: {:?}", fee);

        updated_balance.summarize(
            &TxStateManager::InitialProposal(amount.clone()),
            amount.clone(),
            &unit_def_map,
        )?;
        crate::trace!("Updated proposed balance: {:?}", updated_balance);
        updated_balance.sub(fee.clone())?;

        crate::trace!("Updated proposed balance after fees: {:?}", updated_balance);
        Ok((
            Ledger {
                balance: self.balance.clone(),
                carry_forward_units: self.carry_forward_units.clone(),
                fees_owed: self.fees_owed.clone(),
                proposed_balance: updated_balance.clone(),
            },
            unit_def_map,
            fee,
        ))
    }

    /// The proposed balance once `history`'s earlier proposal is given back as a
    /// reject of `history` gives it back: over that proposal's own units and the
    /// definitions it named, never the new amount's.
    fn released_earlier_proposal(
        &self,
        history: &ProposalHistory,
        payer: &FeePayer,
    ) -> ExternResult<UnitMap> {
        let Some(earlier) = &history.previous_proposal else {
            return Ok(self.proposed_balance.clone());
        };
        let (released, ..) = self.update_ledger_for_reject(
            &earlier.amount(),
            &earlier.data.lane_definitions,
            &GlobalDefinitionExt::must_get(&earlier.data.global_definition)?,
            payer,
            &NegHistory::Proposal(Box::new(history.clone())),
        )?;
        Ok(released.proposed_balance)
    }

    fn update_ledger_for_commitment(
        &self,
        amount: &UnitMap,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
        payer: &FeePayer,
        history: CH,
    ) -> ExternResult<(Self, BTreeMap<String, UnitDefinition>, UnitMap)> {
        let updated_proposed_balance = match &history {
            CH::CommitmentToProposal(history) => self.released_earlier_proposal(history, payer)?,
            CH::DirectCommitment(_) => self.proposed_balance.clone(),
        };
        let mut updated_balance = self.balance.clone();

        let unit_def_map = self.validate_units(amount, lane_definitions, global_definition)?;
        let fee = Self::calculate_fee(amount, global_definition, payer)?;
        crate::trace!("Fee: {:?}", fee);
        {
            updated_balance.summarize(
                &TxStateManager::Commitment(history.clone()),
                amount.clone(),
                &unit_def_map,
            )?;
            crate::trace!("Updated commitment balance: {:?}", updated_balance);
            updated_balance.sub(fee.clone())?;
            crate::trace!(
                "Updated commitment balance after fees: {:?}",
                updated_balance
            );
        }

        let fees_owed = self.owed_plus(&fee)?;
        crate::trace!("Fees owed: {:?}", fees_owed);
        Ok((
            Ledger {
                balance: updated_balance.clone(),
                carry_forward_units: self.carry_forward_units.clone(),
                fees_owed,
                proposed_balance: updated_proposed_balance,
            },
            unit_def_map,
            fee,
        ))
    }

    fn update_ledger_for_accept(
        &self,
        amount: &UnitMap,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
        payer: &FeePayer,
        history: Box<CommitmentHistory>,
    ) -> ExternResult<(Self, BTreeMap<String, UnitDefinition>, UnitMap)> {
        let mut updated_proposed_balance = self.proposed_balance.clone();
        let mut updated_balance = self.balance.clone();
        let unit_def_map = self.validate_units(amount, lane_definitions, global_definition)?;

        {
            if let Some(p) = &history.proposal {
                updated_proposed_balance.summarize(
                    &TxStateManager::Reject(NegHistory::Commitment(history.clone())),
                    p.amount().clone(),
                    &unit_def_map,
                )?;
                let pre_fees = Self::past_fee(&p.amount(), &p.data.global_definition, payer)?;
                updated_proposed_balance.add(pre_fees)?;
            }
        }
        updated_balance.summarize(
            &TxStateManager::Accept(history.clone()),
            amount.clone(),
            &unit_def_map,
        )?;

        let fee = Self::calculate_fee(amount, global_definition, payer)?;
        updated_balance.sub(fee.clone())?;

        let fees_owed = self.owed_plus(&fee)?;
        Ok((
            Ledger {
                balance: updated_balance,
                carry_forward_units: self.carry_forward_units.clone(),
                fees_owed,
                proposed_balance: updated_proposed_balance.clone(),
            },
            unit_def_map,
            fee,
        ))
    }

    fn update_ledger_for_receipt(
        &self,
        amount: &UnitMap,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
        history: TxStateManager,
    ) -> ExternResult<(Self, BTreeMap<String, UnitDefinition>, UnitMap)> {
        let unit_def_map = self.validate_units(amount, lane_definitions, global_definition)?;

        let mut updated_balance = self.balance.clone();
        updated_balance.summarize(&history, amount.clone(), &unit_def_map)?;

        let mut updated_carry_forward_units = self.carry_forward_units.clone();
        for (index, unit_def) in unit_def_map.iter() {
            if unit_def.unit_type.should_carry_forward() {
                let amount = amount.get(index).ok_or_else(|| {
                    wasm_error!(bounded_format!(
                        "No amount found to carry forward for unit: {index}"
                    ))
                })?;
                if let Some(carry_forward_units) = updated_carry_forward_units.0.get_mut(index) {
                    carry_forward_units.push(amount);
                } else {
                    updated_carry_forward_units
                        .0
                        .insert(index.clone(), vec![amount]);
                }
            }
        }

        Ok((
            Ledger {
                balance: updated_balance,
                carry_forward_units: updated_carry_forward_units,
                fees_owed: self.fees_owed.clone(),
                proposed_balance: self.proposed_balance.clone(),
            },
            unit_def_map,
            UnitMap::new(),
        ))
    }

    fn update_ledger_for_reject(
        &self,
        reverted_amount: &UnitMap,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
        payer: &FeePayer,
        history: &NegHistory,
    ) -> ExternResult<(Self, BTreeMap<String, UnitDefinition>, UnitMap)> {
        let unit_def_map =
            self.validate_units(reverted_amount, lane_definitions, global_definition)?;
        let mut updated_balance = self.proposed_balance.clone();

        updated_balance.summarize(
            &TxStateManager::Reject(history.clone()),
            reverted_amount.clone(),
            &unit_def_map,
        )?;
        if let Some(mp) = history.reverting_proposal_for_reject() {
            let pre_fees = Self::past_fee(&mp.amount(), &mp.data.global_definition, payer)?;
            updated_balance.add(pre_fees)?;
        }
        Ok((
            Ledger {
                balance: self.balance.clone(),
                carry_forward_units: self.carry_forward_units.clone(),
                fees_owed: self.fees_owed.clone(),
                proposed_balance: updated_balance.clone(),
            },
            unit_def_map,
            UnitMap::new(),
        ))
    }

    fn update_ledger_for_reclaim(
        &self,
        amount: &UnitMap,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
        payer: &FeePayer,
        reject_hash_n_reclaiming_proposal: &(ActionHash, NegHistory),
    ) -> ExternResult<(Self, BTreeMap<String, UnitDefinition>, UnitMap)> {
        let unit_def_map = self.validate_units(amount, lane_definitions, global_definition)?;
        let reclaim = TxStateManager::Reclaim(reject_hash_n_reclaiming_proposal.clone());
        let ledger = match &reject_hash_n_reclaiming_proposal.1 {
            NegHistory::Proposal(history) => {
                let mut proposed_balance = self.proposed_balance.clone();
                proposed_balance.summarize(&reclaim, amount.clone(), &unit_def_map)?;
                let proposal = &history.current_proposal;
                proposed_balance.add(Self::past_fee(
                    &proposal.amount(),
                    &proposal.data.global_definition,
                    payer,
                )?)?;
                Ledger {
                    proposed_balance,
                    ..self.clone()
                }
            }
            // The fee a commitment charged stays charged: a collection may
            // already have paid it.
            NegHistory::Commitment(_) => {
                let mut balance = self.balance.clone();
                balance.summarize(&reclaim, amount.clone(), &unit_def_map)?;
                Ledger {
                    balance,
                    ..self.clone()
                }
            }
        };
        Ok((ledger, unit_def_map, UnitMap::new()))
    }
    /// Only the outgoing side of a unit is charged: what the agent receives is free.
    pub(crate) fn calculate_fee(
        amount: &UnitMap,
        global_definition: &GlobalDefinitionExt,
        payer: &FeePayer,
    ) -> ExternResult<UnitMap> {
        let FeePayer::Spender(spender) = payer else {
            return Ok(UnitMap::new());
        };
        // Exempt by rule, not `exempt_agents`: a fee would leave the recovery agent
        // owing what no recovery covers.
        if global_definition
            .unit_recovery
            .as_ref()
            .is_some_and(|recovery| recovery.agent == *spender)
        {
            return Ok(UnitMap::new());
        }
        let charged = Self::charge(amount, global_definition, spender)?;
        // Asking who the collector is costs a `must_get`, so it is asked only where
        // something would otherwise be charged.
        if !charged.is_empty() && Self::is_fee_collector(spender, global_definition)? {
            return Ok(UnitMap::new());
        }
        Ok(charged)
    }

    fn charge(
        amount: &UnitMap,
        global_definition: &GlobalDefinitionExt,
        spender: &AgentPubKeyB64,
    ) -> ExternResult<UnitMap> {
        let mut fees = BTreeMap::new();
        for unit_fee in &global_definition
            .system_rave_agreements
            .compute_transaction_fee
            .unit_fees
        {
            let index = unit_fee.index_key();
            let spent = (ZFuel::zero() - amount.get_safe(&index))?;
            if spent <= ZFuel::zero() {
                continue;
            }
            if unit_fee.exempts(spender) {
                continue;
            }
            // `ZFuel * Fraction` rounds away from zero on any remainder, so any
            // non-zero percent on a non-zero spend yields a non-zero fee.
            let mut fee = (spent * unit_fee.spender_pay_percent)?;
            if let Some(cap) = unit_fee.fee_cap {
                if fee > cap {
                    fee = cap;
                }
            }
            if fee != ZFuel::zero() {
                fees.insert(index, fee);
            }
        }
        Ok(UnitMap::load(fees))
    }

    /// Exempt by rule rather than through `exempt_agents`: a collector charged for
    /// collecting fees returns the money to itself.
    fn is_fee_collector(
        spender: &AgentPubKeyB64,
        global_definition: &GlobalDefinitionExt,
    ) -> ExternResult<bool> {
        let agreement: ActionHash = global_definition
            .system_rave_agreements
            .compute_transaction_fee
            .agreement
            .clone()
            .into();
        // A fetch that could not complete passes through as it arrived;
        // anything else is a configuration fault.
        let fee_collection = SmartAgreement::must_get(&agreement).map_err(|e| {
            if is_deferrable_host_error(&e) {
                e
            } else {
                wasm_error!(bounded_format!(
                    "FeeError: the fee collection agreement {:?} named by global definition {:?} could not be read: {:?}",
                    agreement,
                    global_definition.id,
                    e
                ))
            }
        })?;
        Ok(match fee_collection.executor_rules {
            ExecutorRules::AuthorizedExecutor(collector) => collector == *spender,
            ExecutorRules::Any => false,
        })
    }

    /// Priced against the global definition the past transaction itself named, not
    /// the current one, so a reversal is unaffected by any reconfiguration since.
    fn past_fee(
        amount: &UnitMap,
        global_definition: &ActionHash,
        payer: &FeePayer,
    ) -> ExternResult<UnitMap> {
        let gd = GlobalDefinitionExt::must_get(global_definition)?;
        Self::calculate_fee(amount, &gd, payer)
    }

    /// The ledger the author's chain ends on, read from the newest record that
    /// carries one.
    pub fn calculate_from(chain: &[Record]) -> ExternResult<Ledger> {
        let mut newest_first: Vec<&Record> = chain.iter().collect();
        newest_first.sort_by_key(|record| Reverse(record.action().action_seq()));
        for record in newest_first {
            if let Some(ledger) = Self::on_record(record)? {
                return Ok(ledger);
            }
        }
        Ok(Ledger::empty())
    }

    /// The ledger the newest carrier on `walk` carries, or the empty one for a
    /// chain with none. The walk stops at that carrier and fetches it as a valid
    /// record, so a ledger is never taken from an action no validator accepted.
    pub fn on_chain<S: ChainSource>(walk: &mut ChainWalk<S>) -> ExternResult<Ledger> {
        let mut at = 0;
        while let Some(action) = walk.action(at)? {
            if Self::may_carry(action.action())? {
                if let Some(ledger) = Self::on_record(&walk.record(at)?)? {
                    return Ok(ledger);
                }
            }
            at += 1;
        }
        Ok(Ledger::empty())
    }

    /// Whether `action` is of a kind [`Self::carried_by`] reads a ledger from.
    pub fn may_carry(action: &Action) -> ExternResult<bool> {
        Ok(Self::is_committed_by(action)
            || ParkedLink::from_action(action)?.is_some_and(|link| link.tag_type_spend()))
    }

    /// [`Self::carried_by`] for `record`. Reading its link type asks the host,
    /// whose failure is returned rather than read as a record carrying no ledger.
    pub fn on_record(record: &Record) -> ExternResult<Option<Ledger>> {
        let link = ParkedLink::from_action(record.action())?;
        Ok(Self::carried_by(record, link.as_ref()))
    }

    /// The ledger `record` carries, if it carries one. `link` is `record` read
    /// as a parked link, or `None` where it is not one. A record is read as the
    /// type its author declared, and bytes that will not decode as it are
    /// passed over rather than read as another: the author's chain then
    /// resolves to an older record.
    pub(crate) fn carried_by(record: &Record, link: Option<&ParkedLink>) -> Option<Ledger> {
        if let Some(link) = link {
            if let ParkedLinkType::ParkedSpendBalance(tag)
            | ParkedLinkType::ParkedSpendCredit(tag) = &link.parked_link_type
            {
                return Some(Ledger {
                    balance: tag.new_balance.clone(),
                    carry_forward_units: tag.carry_forward_units.clone(),
                    fees_owed: tag.fees_owed.clone(),
                    proposed_balance: tag.proposed_balance.clone(),
                });
            }
        }
        let RecordEntry::Present(entry) = record.entry() else {
            return None;
        };
        let (_, ledger) = LEDGER_CARRIERS
            .iter()
            .find(|(declared_by, _)| declared_by(record.action()))?;
        ledger(entry)
    }

    pub(crate) fn is_committed_by(action: &Action) -> bool {
        LEDGER_CARRIERS
            .iter()
            .any(|(declared_by, _)| declared_by(action))
    }
}

#[cfg(test)]
mod calculate_from_tests {
    use super::*;

    #[test]
    fn empty_chain_returns_empty_ledger() {
        let ledger = Ledger::calculate_from(&[]).expect("no record asks the host");
        assert_eq!(ledger, Ledger::empty());
    }

    #[test]
    fn empty_ledger_has_zero_balance() {
        let ledger = Ledger::empty();
        assert!(ledger.balance.is_zero());
        assert!(!ledger.balance.is_negative());
        assert!(ledger.proposed_balance.is_zero());
    }

    #[test]
    fn ledger_from_opening_summary_ignores_agreement_carry_forward() {
        use crate::types::entries::migration::open::OpeningStateSummary;
        use crate::types::entries::migration::v0_2::{
            AgreementCarryForward, SummaryState, SummaryStatePayload, SummaryTx,
        };
        use hdi::prelude::{ActionHash, AgentPubKey, DnaHash};

        let base_state = SummaryState {
            opening_balance: UnitMap::new(),
            opening_carry_forward_units: CarryForwardUnits::new(),
            closing_balance: UnitMap::new(),
            closing_carry_forward_units: CarryForwardUnits::new(),
            summary_tx: SummaryTx {
                proposals: vec![],
                commitments: vec![],
                accepts: vec![],
                receipts: vec![],
                rejects: vec![],
                reclaims: vec![],
                spend_links: vec![],
            },
            agreement_carry_forward: vec![],
        };
        let mut with_section = base_state.clone();
        with_section.agreement_carry_forward = vec![AgreementCarryForward {
            smart_agreement_hash: ActionHash::from_raw_36(vec![1; 36]),
            last_execution_action_hash: ActionHash::from_raw_36(vec![2; 36]),
            carryover: serde_json::json!({ "n": 7 }),
            locked: None,
            credit_limit: None,
        }];

        let make = |state: SummaryState| OpeningStateSummary {
            payload: SummaryStatePayload {
                agent_pubkey: AgentPubKey::from_raw_36(vec![3; 36]),
                source_dna_hash: DnaHash::from_raw_36(vec![4; 36]),
                target_dna_hash: DnaHash::from_raw_36(vec![8; 36]),
                closing_state: state,
                chain_top: ActionHash::from_raw_36(vec![5; 36]),
            },
            close_action: ActionHash::from_raw_36(vec![7; 36]),
            notary_signatures: vec![],
            global_definition: ActionHash::from_raw_36(vec![6; 36]),
        };

        assert_eq!(
            Ledger::from(make(base_state)),
            Ledger::from(make(with_section)),
            "agreement_carry_forward must not affect the ledger pull"
        );
    }
}

#[cfg(test)]
mod calculate_fee_tests {
    use super::*;
    use crate::types::entries::global::global_definition::fixture::{
        fee_collection_agreement, global_definition_ext as global_definition,
    };
    use crate::types::{InputRules, PermissionSpace, UnitFee, UnitIndex};
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;
    use zfuel::fraction::Fraction;

    fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![seed; 36])
    }

    /// `from_raw_32` computes the location bytes a `AgentPubKeyB64` checksums on
    /// deserialize; a raw-36 key round-trips through the agreement as garbage.
    fn agent(seed: u8) -> AgentPubKeyB64 {
        AgentPubKey::from_raw_32(vec![seed; 32]).into()
    }

    fn collector() -> AgentPubKeyB64 {
        agent(101)
    }

    fn spender() -> AgentPubKeyB64 {
        agent(102)
    }

    fn fee_collection_record(executor_rules: ExecutorRules) -> Record {
        let agreement = SmartAgreement {
            title: "fee collection".to_string(),
            version: semver::Version::new(0, 0, 0),
            code_template_id: hash(210),
            input_rules: InputRules(vec![]),
            roles: vec![],
            executor_rules,
            tags: vec![],
            permissions: PermissionSpace::default(),
        };
        let action = Action {
            header: ActionHeader {
                author: AgentPubKey::from_raw_36(vec![0; 36]),
                timestamp: Timestamp::from_micros(0),
                action_seq: 1,
                prev_action: Some(hash(0)),
            },
            data: ActionData::Create(CreateData {
                entry_type: EntryType::App(AppEntryDef {
                    entry_index: SmartAgreement::ENTRY_DEF_INDEX,
                    zome_index: 0.into(),
                    visibility: EntryVisibility::Public,
                }),
                entry_hash: EntryHash::from_raw_36(vec![0; 36]),
            }),
        };
        Record::new(
            SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
            RecordEntry::Present(
                Entry::try_from(agreement).expect("serialize the fee collection agreement"),
            ),
        )
    }

    fn set_fee_collection_agreement(executor_rules: ExecutorRules) {
        let record = fee_collection_record(executor_rules);
        set_must_get_valid_record(move |asked| {
            if asked == fee_collection_agreement() {
                Ok(record.clone())
            } else {
                Err(wasm_error!("unexpected fetch of {:?}", asked))
            }
        });
    }

    fn set_unresolvable_fee_collection_agreement() {
        set_must_get_valid_record(|_| Err(wasm_error!(WasmErrorInner::Guest("gone".to_string()))));
    }

    /// A `HostShortCircuit` is the unresolved dependency Holochain retries, not a verdict.
    fn set_unfetched_fee_collection_agreement() {
        set_must_get_valid_record(|_| Err(crate::test_errors::host_short_circuit()));
    }

    fn set_uncompleted_fee_collection_fetch() {
        set_must_get_valid_record(|_| Err(crate::test_errors::host_error()));
    }

    fn set_must_get_valid_record(
        answer: impl Fn(ActionHash) -> ExternResult<Record> + Send + 'static,
    ) {
        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record()
            .returning(move |input| answer(input.0));
        set_hdk(mock);
    }

    fn unit_fee(unit_index: UnitIndex, percent: (i64, i64), cap: Option<&str>) -> UnitFee {
        UnitFee {
            unit_definition: hash(unit_index).into(),
            unit_index,
            spender_pay_percent: Fraction::new(percent.0, percent.1).unwrap(),
            fee_cap: cap.map(|c| c.parse().unwrap()),
            fee_trigger: ZFuel::from_str("1000").unwrap(),
            exempt_agents: vec![],
        }
    }

    fn exempting(unit_fee: UnitFee, agents: &[AgentPubKeyB64]) -> UnitFee {
        UnitFee {
            exempt_agents: agents.to_vec(),
            ..unit_fee
        }
    }

    fn charged_to(
        payer: &FeePayer,
        amount: Vec<(u32, &str)>,
        unit_fees: Vec<UnitFee>,
    ) -> ExternResult<UnitMap> {
        Ledger::calculate_fee(&UnitMap::from(amount), &global_definition(unit_fees), payer)
    }

    fn fee(amount: Vec<(u32, &str)>, unit_fees: Vec<UnitFee>) -> UnitMap {
        set_fee_collection_agreement(ExecutorRules::AuthorizedExecutor(collector()));
        charged_to(&FeePayer::Spender(spender()), amount, unit_fees).unwrap()
    }

    #[test]
    fn prices_every_fee_bearing_unit_in_its_own_unit() {
        let charged = fee(
            vec![(0, "-1000"), (1, "-500")],
            vec![unit_fee(0, (1, 100), None), unit_fee(1, (10, 100), None)],
        );
        assert_eq!(charged, UnitMap::from(vec![(0, "10"), (1, "50")]));
    }

    #[test]
    fn a_unit_with_no_entry_is_not_charged() {
        let charged = fee(
            vec![(0, "-1000"), (1, "-500")],
            vec![unit_fee(0, (1, 100), None)],
        );
        assert_eq!(charged, UnitMap::from(vec![(0, "10")]));
    }

    #[test]
    fn no_entries_charge_nothing() {
        assert!(fee(vec![(0, "-1000")], vec![]).is_empty());
    }

    #[test]
    fn only_the_outgoing_side_is_charged() {
        let charged = fee(
            vec![(0, "1000"), (1, "-200")],
            vec![unit_fee(0, (1, 100), None), unit_fee(1, (1, 100), None)],
        );
        assert_eq!(charged, UnitMap::from(vec![(1, "2")]));
    }

    #[test]
    fn a_unit_absent_from_the_amount_is_not_charged() {
        let charged = fee(vec![(0, "-1000")], vec![unit_fee(1, (1, 100), None)]);
        assert!(charged.is_empty());
    }

    #[test]
    fn the_cap_bounds_one_transaction() {
        let capped = vec![unit_fee(0, (1, 100), Some("10"))];
        assert_eq!(
            fee(vec![(0, "-1000")], capped.clone()),
            UnitMap::from(vec![(0, "10")]),
            "at the cap exactly, the percent is paid"
        );
        assert_eq!(
            fee(vec![(0, "-2000")], capped.clone()),
            UnitMap::from(vec![(0, "10")]),
            "twice the spend still pays the cap"
        );
        assert_eq!(
            fee(vec![(0, "-500")], capped),
            UnitMap::from(vec![(0, "5")]),
            "under the cap, the percent is paid in full"
        );
    }

    #[test]
    fn the_cap_is_per_unit() {
        let charged = fee(
            vec![(0, "-2000"), (1, "-2000")],
            vec![
                unit_fee(0, (1, 100), Some("10")),
                unit_fee(1, (1, 100), None),
            ],
        );
        assert_eq!(charged, UnitMap::from(vec![(0, "10"), (1, "20")]));
    }

    #[test]
    fn no_spend_is_too_small_to_be_charged() {
        let charged = fee(vec![(0, "-0.000001")], vec![unit_fee(0, (1, 100), None)]);
        assert_eq!(charged, UnitMap::from(vec![(0, "0.000001")]));
    }

    #[test]
    fn a_zero_percent_charges_nothing() {
        assert!(fee(vec![(0, "-1000")], vec![unit_fee(0, (0, 100), None)]).is_empty());
    }

    #[test]
    fn a_zero_spend_is_charged_nothing() {
        assert!(fee(vec![(0, "0")], vec![unit_fee(0, (1, 100), None)]).is_empty());
    }

    #[test]
    fn a_fractional_percent_is_held_exactly() {
        // 1.5% of 1000 is 15, a percent no integer field could express
        let charged = fee(vec![(0, "-1000")], vec![unit_fee(0, (3, 200), None)]);
        assert_eq!(charged, UnitMap::from(vec![(0, "15")]));
    }

    #[test]
    fn an_exempt_agent_pays_nothing_on_that_unit_and_normally_on_every_other() {
        let unit_fees = vec![
            exempting(unit_fee(0, (1, 100), None), &[spender()]),
            unit_fee(1, (10, 100), None),
        ];
        let charged = fee(vec![(0, "-1000"), (1, "-500")], unit_fees);
        assert_eq!(charged, UnitMap::from(vec![(1, "50")]));
    }

    #[test]
    fn an_agent_the_list_does_not_name_pays_in_full() {
        let charged = fee(
            vec![(0, "-1000")],
            vec![exempting(
                unit_fee(0, (1, 100), None),
                &[collector(), agent(7)],
            )],
        );
        assert_eq!(charged, UnitMap::from(vec![(0, "10")]));
    }

    #[test]
    fn the_collector_pays_no_fee_on_any_unit() {
        set_fee_collection_agreement(ExecutorRules::AuthorizedExecutor(collector()));
        let charged = charged_to(
            &FeePayer::Spender(collector()),
            vec![(0, "-1000"), (1, "-500")],
            vec![unit_fee(0, (1, 100), None), unit_fee(1, (10, 100), None)],
        )
        .unwrap();
        assert!(charged.is_empty());
    }

    #[test]
    fn an_agreement_naming_no_collector_exempts_nobody() {
        set_fee_collection_agreement(ExecutorRules::Any);
        let charged = charged_to(
            &FeePayer::Spender(collector()),
            vec![(0, "-1000")],
            vec![unit_fee(0, (1, 100), None)],
        )
        .unwrap();
        assert_eq!(charged, UnitMap::from(vec![(0, "10")]));
    }

    #[test]
    fn the_collector_listed_as_exempt_too_still_pays_nothing() {
        set_fee_collection_agreement(ExecutorRules::AuthorizedExecutor(collector()));
        let charged = charged_to(
            &FeePayer::Spender(collector()),
            vec![(0, "-1000"), (1, "-500")],
            vec![
                exempting(unit_fee(0, (1, 100), None), &[collector()]),
                unit_fee(1, (10, 100), None),
            ],
        )
        .unwrap();
        assert!(charged.is_empty());
    }

    #[test]
    fn nobody_is_charged_on_any_unit() {
        // The unresolvable agreement proves the collector is never asked for.
        set_unresolvable_fee_collection_agreement();
        let charged = charged_to(
            &FeePayer::NoOne,
            vec![(0, "-1000"), (1, "-500")],
            vec![unit_fee(0, (1, 100), None), unit_fee(1, (10, 100), None)],
        )
        .unwrap();
        assert!(charged.is_empty());
    }

    #[test]
    fn a_parked_spend_pays_nobody_only_against_the_fee_collection_agreement() {
        let gd = global_definition(vec![]);
        for payer in [spender(), collector()] {
            assert_eq!(
                FeePayer::for_parked_spend(payer.clone(), &fee_collection_agreement(), &gd),
                FeePayer::NoOne
            );
            assert_eq!(
                FeePayer::for_parked_spend(payer.clone(), &hash(205), &gd),
                FeePayer::Spender(payer)
            );
        }
    }

    #[test]
    fn an_unfetched_agreement_is_a_dependency_to_retry_not_a_verdict() {
        set_unfetched_fee_collection_agreement();
        let charged = charged_to(
            &FeePayer::Spender(spender()),
            vec![(0, "-1000")],
            vec![unit_fee(0, (1, 100), None)],
        );
        match charged {
            Err(e) => assert!(
                matches!(e.error, WasmErrorInner::HostShortCircuit(_)),
                "expected the short circuit verbatim, got {:?}",
                e
            ),
            other => panic!("expected Err(HostShortCircuit), got {:?}", other),
        }
    }

    #[test]
    fn a_fee_agreement_fetch_that_could_not_complete_is_a_dependency_to_retry() {
        set_uncompleted_fee_collection_fetch();
        let charged = charged_to(
            &FeePayer::Spender(spender()),
            vec![(0, "-1000")],
            vec![unit_fee(0, (1, 100), None)],
        );
        match charged {
            Err(e) => assert!(
                matches!(e.error, WasmErrorInner::Host(_)),
                "the host error must pass through, not be rewritten: {:?}",
                e
            ),
            other => panic!("expected Err(Host), got {:?}", other),
        }
    }

    #[test]
    fn who_the_collector_is_costs_a_fetch_only_where_something_is_charged() {
        set_unresolvable_fee_collection_agreement();
        let payer = FeePayer::Spender(spender());
        assert!(charged_to(&payer, vec![(0, "-1000")], vec![])
            .unwrap()
            .is_empty());
        assert!(charged_to(
            &payer,
            vec![(0, "-1000")],
            vec![exempting(unit_fee(0, (1, 100), None), &[spender()])]
        )
        .unwrap()
        .is_empty());
        assert!(
            charged_to(
                &payer,
                vec![(0, "-1000")],
                vec![unit_fee(0, (1, 100), None)]
            )
            .is_err(),
            "a charge has to know whether the spender is the collector"
        );
    }
}

#[cfg(test)]
mod fees_owed_tests {
    use super::*;

    fn ledger_owing(fees: Vec<(u32, &str)>) -> Ledger {
        Ledger::new(vec![], vec![], fees, vec![])
    }

    #[test]
    fn accrual_is_per_unit() {
        let owed = ledger_owing(vec![(0, "5")])
            .owed_plus(&UnitMap::from(vec![(0, "2"), (1, "7")]))
            .unwrap();
        assert_eq!(owed, UnitMap::from(vec![(0, "7"), (1, "7")]));
    }

    #[test]
    fn a_reversal_that_clears_a_unit_drops_the_entry() {
        let owed = ledger_owing(vec![(0, "5"), (1, "3")])
            .owed_minus(&UnitMap::from(vec![(1, "3")]))
            .unwrap();
        assert_eq!(owed, UnitMap::from(vec![(0, "5")]));
        assert!(!owed.is_zero());
    }

    #[test]
    fn a_full_sweep_empties_every_unit() {
        let ledger = ledger_owing(vec![(0, "5"), (1, "3")]);
        let swept = ledger
            .update_ledger_with_fees(&ledger.fees_owed.clone())
            .unwrap();
        assert!(swept.fees_owed.is_empty());
    }
}

/// One computation, reported once: the fee a state hands its writer is the one
/// `calculate_fee` produced for the amount that state transacts, so an entry states
/// exactly what was applied to the ledger beside it.
#[cfg(test)]
pub(crate) mod update_ledger_fee_tests {
    use super::*;
    use crate::types::common::Payload;
    use crate::types::entries::global::global_definition::fixture::{
        fee_collection_agreement, global_definition_ext,
    };
    use crate::types::entries::{
        Commitment, CommitmentWrapper, MeasurementUnitProperties, Proposal, ProposalWrapper,
        UnitDefinition, UnytType,
    };
    use crate::types::{GlobalDefinition, UnitFee, UnitIndex};
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;
    use zfuel::fraction::Fraction;
    use zfuel::fuel::Precision;

    pub(crate) fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_32(vec![seed; 32])
    }

    fn unit_definition_hash() -> ActionHash {
        hash(151)
    }

    /// The global definition a past proposal names, so a reversal can be priced
    /// against the one it was written under.
    fn past_definition_hash() -> ActionHash {
        hash(152)
    }

    pub(crate) fn spender() -> AgentPubKey {
        AgentPubKey::from_raw_32(vec![153; 32])
    }

    pub(crate) fn counterparty() -> AgentPubKey {
        AgentPubKey::from_raw_32(vec![154; 32])
    }

    fn measurement_unit_hash() -> ActionHash {
        hash(156)
    }

    fn charging(percent: i64) -> UnitFee {
        UnitFee {
            unit_definition: unit_definition_hash().into(),
            unit_index: 0 as UnitIndex,
            spender_pay_percent: Fraction::new(percent, 100).expect("valid percent"),
            fee_cap: None,
            fee_trigger: ZFuel::from_str("1000").expect("valid trigger"),
            exempt_agents: vec![],
        }
    }

    fn record_of<T: DeclaredEntryType>(entry: Entry) -> Record {
        let action = Action {
            header: ActionHeader {
                author: AgentPubKey::from_raw_36(vec![0; 36]),
                timestamp: Timestamp::from_micros(0),
                action_seq: 1,
                prev_action: Some(hash(0)),
            },
            data: ActionData::Create(CreateData {
                entry_type: EntryType::App(AppEntryDef {
                    entry_index: T::ENTRY_DEF_INDEX,
                    zome_index: 0.into(),
                    visibility: EntryVisibility::Public,
                }),
                entry_hash: EntryHash::from_raw_36(vec![0; 36]),
            }),
        };
        Record::new(
            SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
            RecordEntry::Present(entry),
        )
    }

    /// A network charging `percent` on unit 0 and nothing on unit 1, with a
    /// measurement unit at index 2.
    pub(crate) fn definition_charging(percent: i64) -> GlobalDefinitionExt {
        let mut gd = global_definition_ext(vec![charging(percent)]);
        for (unit, definition) in [
            ("0", unit_definition_hash()),
            ("1", unit_definition_hash()),
            ("2", measurement_unit_hash()),
        ] {
            gd.lane_def
                .service_units
                .0
                .insert(unit.to_string(), definition.into());
        }
        gd
    }

    /// The network charging ten percent, which past transactions name too.
    pub(crate) fn network() -> GlobalDefinitionExt {
        let gd = definition_charging(10);
        serve(Some(&gd));
        gd
    }

    /// Answers the fetches a ledger update makes, with `past` the definition past
    /// transactions name, or `None` where this node has yet to fetch it. A fetch of
    /// anything else fails rather than resolving silently.
    pub(crate) fn serve(past: Option<&GlobalDefinitionExt>) {
        let agreement = record_of::<SmartAgreement>(
            Entry::try_from(SmartAgreement {
                title: "fee collection".to_string(),
                version: semver::Version::new(0, 0, 0),
                code_template_id: hash(210),
                input_rules: crate::types::InputRules(vec![]),
                roles: vec![],
                executor_rules: ExecutorRules::AuthorizedExecutor(
                    AgentPubKey::from_raw_32(vec![155; 32]).into(),
                ),
                tags: vec![],
                permissions: crate::types::PermissionSpace::default(),
            })
            .expect("serialize the fee collection agreement"),
        );
        let unit = record_of::<UnitDefinition>(
            Entry::try_from(UnitDefinition::base_unit()).expect("serialize the unit definition"),
        );
        let measurement = record_of::<UnitDefinition>(
            Entry::try_from(UnitDefinition {
                unit_type: UnytType::MeasurementUnit(MeasurementUnitProperties {
                    precision: Precision::DEFAULT,
                }),
                ..UnitDefinition::base_unit()
            })
            .expect("serialize the measurement unit definition"),
        );
        let past = past.map(|gd| {
            record_of::<GlobalDefinition>(
                Entry::try_from(GlobalDefinition::from(gd.clone()))
                    .expect("serialize the past global definition"),
            )
        });

        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record().returning(move |input| {
            if input.0 == fee_collection_agreement() {
                Ok(agreement.clone())
            } else if input.0 == unit_definition_hash() {
                Ok(unit.clone())
            } else if input.0 == measurement_unit_hash() {
                Ok(measurement.clone())
            } else if input.0 == past_definition_hash() {
                past.clone()
                    .ok_or_else(crate::test_errors::host_short_circuit)
            } else {
                Err(wasm_error!("unexpected fetch of {:?}", input.0))
            }
        });
        set_hdk(mock);
    }

    fn spending(amount: &str) -> UnitMap {
        UnitMap::from(vec![(0, amount)])
    }

    fn proposal_wrapper(amount: UnitMap) -> ProposalWrapper {
        proposal_by(spender(), counterparty(), amount)
    }

    pub(crate) fn proposal_by(
        author: AgentPubKey,
        counterparty: AgentPubKey,
        amount: UnitMap,
    ) -> ProposalWrapper {
        ProposalWrapper {
            id: hash(160).into(),
            author: author.into(),
            timestamp: Timestamp::from_micros(0),
            data: Proposal {
                proposed_amount: amount,
                counterparty,
                payload: Payload::default(),
                timestamp: Timestamp::from_micros(0),
                previous_proposal_hash: None,
                ledger: Ledger::empty(),
                fee: UnitMap::new(),
                global_definition: past_definition_hash(),
                lane_definitions: vec![],
            },
        }
    }

    pub(crate) fn commitment_wrapper(amount: UnitMap) -> CommitmentWrapper {
        CommitmentWrapper {
            id: hash(161).into(),
            author: counterparty().into(),
            timestamp: Timestamp::from_micros(0),
            data: Commitment {
                proposal: None,
                committed_amount: amount,
                fee: UnitMap::new(),
                counterparty: spender(),
                payload: Payload::default(),
                ledger: Ledger::empty(),
                timestamp: Timestamp::from_micros(0),
                global_definition: past_definition_hash(),
                lane_definitions: vec![],
            },
        }
    }

    fn reported_fee(state: TxStateManager, gd: &GlobalDefinitionExt) -> UnitMap {
        state
            .update_ledger(spender(), &Ledger::empty(), &[], gd)
            .expect("the state prices against the network")
            .fee
    }

    fn charged_for(amount: &UnitMap, gd: &GlobalDefinitionExt) -> UnitMap {
        Ledger::calculate_fee(amount, gd, &FeePayer::Spender(spender().into()))
            .expect("the network prices the amount")
    }

    #[test]
    fn a_proposal_reports_the_fee_it_reserved() {
        let gd = network();
        let amount = spending("-100");

        assert_eq!(
            reported_fee(TxStateManager::InitialProposal(amount.clone()), &gd),
            charged_for(&amount, &gd)
        );
    }

    #[test]
    fn a_direct_commitment_reports_the_fee_it_charged() {
        let gd = network();
        let amount = spending("-100");

        assert_eq!(
            reported_fee(
                TxStateManager::Commitment(CH::DirectCommitment(amount.clone())),
                &gd
            ),
            charged_for(&amount, &gd)
        );
    }

    /// The one arm that refunds a past reservation while charging a fresh fee, so
    /// the two could drift.
    #[test]
    fn a_commitment_to_a_proposal_reports_the_fee_it_charged() {
        let gd = network();
        // The commitment inverts the proposal it answers, so a proposal to receive
        // 100 is a commitment to send it.
        let proposed = spending("100");
        let refunded = proposal_wrapper(spending("-40"));

        for previous_proposal in [None, Some(refunded)] {
            assert_eq!(
                reported_fee(
                    TxStateManager::Commitment(CH::CommitmentToProposal(ProposalHistory {
                        current_proposal: proposal_wrapper(proposed.clone()),
                        previous_proposal,
                    })),
                    &gd
                ),
                charged_for(&spending("-100"), &gd),
                "what the commitment charges is its own amount, not the reservation it releases"
            );
        }
    }

    #[test]
    fn an_accept_reports_the_fee_it_charged() {
        let gd = network();
        let committed = spending("100");

        assert_eq!(
            reported_fee(
                TxStateManager::Accept(Box::new(CommitmentHistory {
                    commitment: commitment_wrapper(committed),
                    proposal: None,
                    previous_proposal: None,
                })),
                &gd
            ),
            charged_for(&spending("-100"), &gd)
        );
    }

    /// A parked spend states a positive amount and pays it out, so the fee is the
    /// one charged on the inverted amount that reaches the ledger.
    #[test]
    fn a_parked_spend_reports_the_fee_it_charged() {
        let gd = network();

        assert_eq!(
            reported_fee(
                TxStateManager::ParkedLink {
                    amount: spending("100"),
                    agreement: hash(170),
                },
                &gd
            ),
            charged_for(&spending("-100"), &gd)
        );
    }

    #[test]
    fn a_collection_reports_no_fee() {
        let gd = network();

        assert!(reported_fee(
            TxStateManager::ParkedLink {
                amount: spending("100"),
                agreement: fee_collection_agreement(),
            },
            &gd
        )
        .is_empty());
    }

    #[test]
    fn a_reversal_reports_no_fee_of_its_own() {
        let gd = network();
        let history = NegHistory::Proposal(Box::new(ProposalHistory {
            current_proposal: proposal_wrapper(spending("-100")),
            previous_proposal: None,
        }));

        assert!(reported_fee(TxStateManager::Reject(history.clone()), &gd).is_empty());
        assert!(reported_fee(TxStateManager::Reclaim((hash(171), history)), &gd).is_empty());
    }

    fn holding(balance: &str, owed: Vec<(u32, &str)>) -> Ledger {
        Ledger::new(vec![(0, balance)], vec![], owed, vec![])
    }

    /// The reclaim of [`spender`]'s commitment, which [`counterparty`] rejected.
    fn reclaiming(committed: UnitMap) -> TxStateManager {
        let theirs = commitment_wrapper(committed);
        let commitment = CommitmentWrapper {
            author: spender().into(),
            data: Commitment {
                counterparty: counterparty(),
                ..theirs.data
            },
            ..theirs
        };
        TxStateManager::Reclaim((
            hash(172),
            NegHistory::Commitment(Box::new(CommitmentHistory {
                commitment,
                proposal: None,
                previous_proposal: None,
            })),
        ))
    }

    pub(crate) fn after(
        state: TxStateManager,
        ledger: &Ledger,
        gd: &GlobalDefinitionExt,
    ) -> Ledger {
        state
            .update_ledger(spender(), ledger, &[], gd)
            .expect("the state prices against the network")
            .ledger
    }

    #[test]
    fn a_reclaim_gives_back_the_units_and_keeps_the_fee_charged() {
        let gd = network();
        let committed = spending("-100");
        let charged = after(
            TxStateManager::Commitment(CH::DirectCommitment(committed.clone())),
            &holding("1000", vec![]),
            &gd,
        );
        assert_eq!(charged, holding("890", vec![(0, "10")]));

        assert_eq!(
            after(reclaiming(committed.clone()), &charged, &gd),
            holding("990", vec![(0, "10")]),
            "the fee stays owed until a collection pays it"
        );

        let collected = charged
            .update_ledger_with_fees(&charged.fees_owed)
            .expect("a collection of what is owed");
        assert_eq!(
            after(reclaiming(committed.clone()), &collected, &gd),
            holding("990", vec![]),
            "a fee already collected is not owed again"
        );
        assert_eq!(
            after(reclaiming(committed), &holding("890", vec![(0, "5")]), &gd),
            holding("990", vec![(0, "5")]),
            "a fee another transaction charged since stays owed"
        );
    }

    #[test]
    fn a_reclaim_of_a_proposal_releases_the_fee_it_reserved() {
        let gd = network();
        let proposed = spending("-100");
        let reserved = after(
            TxStateManager::InitialProposal(proposed.clone()),
            &holding("1000", vec![]),
            &gd,
        );
        assert_eq!(
            reserved,
            Ledger::new(vec![(0, "1000")], vec![], vec![], vec![(0, "-110")])
        );

        let reclaim = TxStateManager::Reclaim((
            hash(173),
            NegHistory::Proposal(Box::new(ProposalHistory {
                current_proposal: proposal_wrapper(proposed),
                previous_proposal: None,
            })),
        ));
        assert_eq!(after(reclaim, &reserved, &gd), holding("1000", vec![]));
    }
}

#[cfg(test)]
mod reservation_tests {
    use super::update_ledger_fee_tests::{
        after, commitment_wrapper, counterparty, definition_charging, network, proposal_by, serve,
        spender,
    };
    use super::*;

    fn reserving(proposed: Vec<(u32, &str)>) -> Ledger {
        Ledger::new(vec![], vec![], vec![], proposed)
    }

    fn proposing(amount: &UnitMap, ledger: &Ledger, gd: &GlobalDefinitionExt) -> Ledger {
        after(TxStateManager::InitialProposal(amount.clone()), ledger, gd)
    }

    /// The spender's counter with `amount` to the counterparty's `answer` to the
    /// spender's `earlier`.
    fn counter(earlier: UnitMap, answer: UnitMap, amount: UnitMap) -> TxStateManager {
        TxStateManager::CounterProposal(
            amount,
            ProposalHistory {
                current_proposal: proposal_by(counterparty(), spender(), answer),
                previous_proposal: Some(proposal_by(spender(), counterparty(), earlier)),
            },
        )
    }

    /// The spender proposes `earlier` on top of `ledger`, then makes [`counter`].
    fn countered(
        ledger: &Ledger,
        earlier: UnitMap,
        answer: UnitMap,
        amount: UnitMap,
        gd: &GlobalDefinitionExt,
    ) -> Ledger {
        after(
            counter(earlier.clone(), answer, amount),
            &proposing(&earlier, ledger, gd),
            gd,
        )
    }

    /// The spender's accept of the counterparty's commitment to `proposal`.
    fn accepting(proposal: UnitMap, gd: &GlobalDefinitionExt) -> TxStateManager {
        TxStateManager::Accept(Box::new(CommitmentHistory {
            commitment: commitment_wrapper(
                proposal
                    .invert_signs(gd, &[])
                    .expect("the network defines every unit"),
            ),
            proposal: Some(proposal_by(spender(), counterparty(), proposal)),
            previous_proposal: None,
        }))
    }

    fn paying_100() -> UnitMap {
        UnitMap::from(vec![(0, "-100")])
    }

    #[test]
    fn a_counter_adding_a_unit_leaves_another_negotiations_reservation() {
        let gd = network();
        let other = proposing(&paying_100(), &Ledger::empty(), &gd);

        let ledger = countered(
            &other,
            UnitMap::from(vec![(1, "-5")]),
            UnitMap::from(vec![(1, "4"), (0, "-1")]),
            UnitMap::from(vec![(1, "-4"), (0, "1")]),
            &gd,
        );

        assert_eq!(ledger, reserving(vec![(0, "-110"), (1, "-4")]));
    }

    #[test]
    fn a_counter_to_an_empty_proposal_leaves_another_negotiations_reservation() {
        let gd = network();
        let other = proposing(&paying_100(), &Ledger::empty(), &gd);

        let ledger = countered(
            &other,
            UnitMap::new(),
            UnitMap::from(vec![(0, "3")]),
            UnitMap::from(vec![(0, "-3")]),
            &gd,
        );

        assert_eq!(ledger, reserving(vec![(0, "-113.3")]));
    }

    #[test]
    fn a_counter_dropping_a_unit_gives_back_its_reservation_fee_included() {
        let gd = network();
        let other = proposing(&paying_100(), &Ledger::empty(), &gd);

        let ledger = countered(
            &other,
            UnitMap::from(vec![(0, "-50"), (1, "-5")]),
            UnitMap::from(vec![(1, "5")]),
            UnitMap::from(vec![(1, "-5")]),
            &gd,
        );

        assert_eq!(ledger, reserving(vec![(0, "-110"), (1, "-5")]));
    }

    #[test]
    fn a_counter_gives_back_its_earlier_proposal_under_the_definition_that_proposal_named() {
        let past = definition_charging(20);
        let mut gd = definition_charging(10);
        gd.lane_def.service_units.0.remove("1");
        serve(Some(&past));
        let earlier = UnitMap::from(vec![(0, "-50"), (1, "-5")]);

        let ledger = after(
            counter(
                earlier.clone(),
                UnitMap::from(vec![(0, "10")]),
                UnitMap::from(vec![(0, "-10")]),
            ),
            &proposing(&earlier, &Ledger::empty(), &past),
            &gd,
        );

        assert_eq!(ledger, reserving(vec![(0, "-11")]));
    }

    #[test]
    fn a_counter_waits_for_the_definition_its_earlier_proposal_named() {
        let gd = definition_charging(10);
        serve(None);

        let failure = counter(
            UnitMap::from(vec![(0, "-50")]),
            UnitMap::from(vec![(0, "50")]),
            UnitMap::from(vec![(0, "-40")]),
        )
        .update_ledger(spender(), &Ledger::empty(), &[], &gd)
        .expect_err("the earlier proposal's definition is not held yet");

        assert!(
            matches!(failure.error, WasmErrorInner::HostShortCircuit(_)),
            "{failure:?}"
        );
    }

    #[test]
    fn a_counter_dropping_a_measurement_unit_gives_back_only_its_own_measure() {
        let gd = network();
        let other = proposing(&UnitMap::from(vec![(2, "-7")]), &Ledger::empty(), &gd);

        let ledger = countered(
            &other,
            UnitMap::from(vec![(2, "-5")]),
            UnitMap::from(vec![(0, "1")]),
            UnitMap::from(vec![(0, "-1")]),
            &gd,
        );

        assert_eq!(ledger, reserving(vec![(0, "-1.1"), (2, "7")]));
    }

    #[test]
    fn a_commitment_to_a_counter_dropping_a_unit_gives_back_the_committers_reservation() {
        let gd = network();
        let earlier = UnitMap::from(vec![(0, "-50"), (1, "-5")]);
        let other = proposing(&paying_100(), &Ledger::empty(), &gd);

        let ledger = after(
            TxStateManager::Commitment(CH::CommitmentToProposal(ProposalHistory {
                current_proposal: proposal_by(
                    counterparty(),
                    spender(),
                    UnitMap::from(vec![(1, "5")]),
                ),
                previous_proposal: Some(proposal_by(spender(), counterparty(), earlier.clone())),
            })),
            &proposing(&earlier, &other, &gd),
            &gd,
        );

        assert_eq!(
            ledger,
            Ledger::new(vec![(1, "-5")], vec![], vec![], vec![(0, "-110")])
        );
    }

    #[test]
    fn every_settlement_gives_back_its_own_reservation_once() {
        let gd = network();
        let counter = UnitMap::from(vec![(1, "-4"), (0, "1")]);
        let first = proposing(&paying_100(), &Ledger::empty(), &gd);
        let held = countered(
            &first,
            UnitMap::from(vec![(1, "-5")]),
            UnitMap::from(vec![(1, "4"), (0, "-1")]),
            counter.clone(),
            &gd,
        );
        let mut ledger = proposing(&paying_100(), &held, &gd);
        assert_eq!(
            ledger,
            reserving(vec![(0, "-220"), (1, "-4")]),
            "both proposals hold their reservations"
        );

        for proposal in [paying_100(), paying_100(), counter] {
            ledger = after(accepting(proposal, &gd), &ledger, &gd);
            assert!(
                ledger
                    .proposed_balance
                    .iter()
                    .all(|(_, held)| *held <= ZFuel::zero()),
                "a settlement gave back more than was held: {ledger:?}"
            );
        }

        assert_eq!(
            ledger,
            Ledger::new(
                vec![(0, "-219"), (1, "-4")],
                vec![],
                vec![(0, "20")],
                vec![]
            )
        );
    }
}
