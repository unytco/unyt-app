//! The definition of a unit of account: its type and that type's properties.
use crate::types::entries::DeclaredEntryType;
use crate::types::{ProposalWrapper, TxStateManager, UnitMap};
use hdi::prelude::*;
use std::collections::BTreeMap;
use zfuel::fuel::{Precision, ZFuel};

fn default_color() -> String {
    "#02b4b3".to_string()
}

/// This is definition of the Unyt type
/// The ActionHash of this definition is used as a the value in the GlobalUnits array
/// This entry should be updated so that the users can get the latest entry for updated information
/// we use this update feature since we dont need to use the details to validate the transactions in the system
#[hdk_entry_helper]
#[derive(Clone)]
pub struct UnitDefinition {
    pub unit_type: UnytType,
    pub unit_symbol: String,
    pub unit_name: String,
    pub unit_description: String,
    #[serde(default = "default_color")] // default color is teal
    pub unit_color: String,
}
impl Default for UnitDefinition {
    fn default() -> Self {
        Self {
            unit_type: UnytType::default(),
            unit_symbol: "-".to_string(),
            unit_name: "".to_string(),
            unit_description: "".to_string(),
            unit_color: default_color(),
        }
    }
}

impl UnitDefinition {
    pub fn base_unit() -> Self {
        Self {
            unit_type: UnytType::default(),
            unit_symbol: "ZF".to_string(),
            unit_name: "Fuel".to_string(),
            unit_description: "Base Unit".to_string(),
            unit_color: default_color(),
        }
    }
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        Self::try_from(Self::must_get_record(hash)?)
    }
    pub fn is_valid_for_zero(&self) -> bool {
        match self.unit_type {
            UnytType::MonetaryUnit(_) => false,
            UnytType::MeasurementUnit(_) => true,
            UnytType::RatedUnit(_) => true,
            UnytType::NameableUnit(_) => true,
        }
    }
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone, Eq, PartialEq)]
pub enum UnytType {
    MonetaryUnit(MonetaryUnitProperties), // Default Internal
    MeasurementUnit(MeasurementUnitProperties),
    RatedUnit(RatedUnitProperties),
    NameableUnit(NameableUnitProperties),
}

impl Default for UnytType {
    fn default() -> Self {
        Self::MonetaryUnit(MonetaryUnitProperties::default())
    }
}

impl UnytType {
    pub fn summarize(
        &self,
        handle: &TxStateManager,
        index: &str,
        prev_balance: &ZFuel,
        unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>> {
        match self {
            UnytType::MonetaryUnit(properties) => {
                properties.summarize(handle, index, prev_balance, unit)
            }
            UnytType::MeasurementUnit(properties) => {
                properties.summarize(handle, index, prev_balance, unit)
            }
            UnytType::RatedUnit(properties) => {
                properties.summarize(handle, index, prev_balance, unit)
            }
            UnytType::NameableUnit(properties) => {
                properties.summarize(handle, index, prev_balance, unit)
            }
        }
    }
    // This means that the unit cannot be distroyed it can only be transferred
    // This also means that the unit type requires a credit limit
    pub fn first_law_of_thermodynamics(&self) -> bool {
        match self {
            UnytType::MonetaryUnit(_) => true,
            UnytType::MeasurementUnit(_) => false,
            UnytType::RatedUnit(_) => false,
            UnytType::NameableUnit(_) => false,
        }
    }
    pub fn is_gateable(&self) -> bool {
        matches!(self, UnytType::RatedUnit(_) | UnytType::NameableUnit(_))
    }
    pub fn should_invert_sign(&self) -> bool {
        match self {
            UnytType::MonetaryUnit(_) => true,
            UnytType::MeasurementUnit(_) => true,
            UnytType::RatedUnit(_) => false,
            UnytType::NameableUnit(_) => false,
        }
    }
    pub fn should_link(&self) -> bool {
        match self {
            UnytType::MonetaryUnit(_) => false,
            UnytType::MeasurementUnit(_) => false,
            UnytType::RatedUnit(properties) => {
                properties.summary_function == StateSummaryFunction::List
            }
            // if carry forward is true, then we should not need to link
            UnytType::NameableUnit(properties) => !properties.carry_forward,
        }
    }
    // todo: not used yet, need to update the summarize function to carry forward
    pub fn should_carry_forward(&self) -> bool {
        match self {
            UnytType::MonetaryUnit(_) => false,
            UnytType::MeasurementUnit(_) => false,
            UnytType::RatedUnit(properties) => {
                properties.summary_function == StateSummaryFunction::List
            }
            UnytType::NameableUnit(properties) => properties.carry_forward,
        }
    }
    pub fn validate_unit(&self, amount: &ZFuel) -> ExternResult<()> {
        match self {
            UnytType::MonetaryUnit(properties) => properties.validate_unit(amount),
            UnytType::MeasurementUnit(properties) => properties.validate_unit(amount),
            UnytType::RatedUnit(properties) => properties.validate_unit(amount),
            UnytType::NameableUnit(properties) => properties.validate_unit(amount),
        }
    }
    pub fn get_precision(&self) -> Precision {
        match self {
            UnytType::MonetaryUnit(properties) => properties.precision,
            UnytType::MeasurementUnit(properties) => properties.precision,
            UnytType::RatedUnit(_) => RatedUnitProperties::precision(),
            UnytType::NameableUnit(_) => NameableUnitProperties::precision(),
        }
    }
    /// Normalizes the ZFuel amount's precision to match this unit type's expected precision.
    ///
    /// This performs a lossless precision conversion:
    /// - First validates that conversion won't lose significant digits
    /// - Then converts to the target precision
    /// - Only removes trailing zeros, never truncates meaningful data
    ///
    /// # Errors
    /// Returns an error if precision conversion would lose data:
    /// - ✅ 3.100 → 3.1 (precision 3 → 1): OK, trailing zeros only
    /// - ❌ 3.45 → precision 1: Error! Would lose the .05
    ///
    /// # Example
    /// ```ignore
    /// // If unit definition expects precision 2:
    /// amount = ZFuel::from_str("100.000")?;  // precision 3
    /// normalize_precision(&mut amount)?;      // → 100.00 (precision 2) ✓
    ///
    /// amount = ZFuel::from_str("100.456")?;  // precision 3
    /// normalize_precision(&mut amount)?;      // → Error! Would lose .006
    /// ```
    pub fn normalize_precision(&self, amount: &mut ZFuel) -> ExternResult<()> {
        let target_precision = self.get_precision();

        // Skip if already at correct precision
        if amount.precision == target_precision {
            return Ok(());
        }

        // Validate that conversion won't lose data
        if !amount.is_valid_precision(target_precision) {
            return Err(wasm_error!(
                "Cannot normalize precision without data loss. Amount: {}, Current precision: {:?}, Target precision: {:?}",
                amount,
                amount.precision,
                target_precision
            ));
        }

        // Perform the conversion (safe because we validated above)
        *amount = amount.to_precision(target_precision)?;
        Ok(())
    }
}

trait UnitTypeProperties {
    fn summarize(
        &self,
        handle: &TxStateManager,
        index: &str,
        balance: &ZFuel,
        unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>> {
        match handle {
            TxStateManager::InitialProposal(_)
            | TxStateManager::CounterProposal(..)
            | TxStateManager::Commitment(_)
            | TxStateManager::ParkedLink { .. } => self.summarize_for_deduct_spend(balance, unit),
            TxStateManager::Reject(history) => {
                if let Some(history) = history.reverting_proposal_for_reject() {
                    self.summarize_for_reject_spend(index, balance, &history)
                } else {
                    Ok(None)
                }
            }
            TxStateManager::Reclaim((_, p)) => {
                let (_, reclaimed_amount, ..) = p.possible_reclaim();
                self.summarize_for_reclaim_spend(index, balance, &reclaimed_amount)
            }
            TxStateManager::Accept(_) => {
                // Accept handles both deductible (negative) and incoming (positive) amounts
                // For negative amounts, deduct (like spend)
                // For positive amounts, add (like accept)
                self.summarize_for_accept(balance, unit)
            }
            TxStateManager::AcceptReceipt(_) | TxStateManager::RAVEReceipt(_) => {
                // Receipt handles both deductible (negative) and incoming (positive) amounts
                // Similar to Accept - for negative amounts deduct, for positive amounts add
                if *unit > ZFuel::zero() {
                    self.summarize_for_accept(balance, unit)
                } else {
                    Ok(Some(*balance))
                }
            }
        }
    }
    fn summarize_for_deduct_spend(
        &self,
        proposed_balance: &ZFuel,
        new_unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>>;

    //? future: the reject and reclaim can be combined into a single function
    fn summarize_for_reject_spend(
        &self,
        index: &str,
        proposed_balance: &ZFuel,
        rejected_proposal: &ProposalWrapper,
    ) -> ExternResult<Option<ZFuel>>;

    fn summarize_for_reclaim_spend(
        &self,
        index: &str,
        pre_balance: &ZFuel,
        reclaiming_units: &UnitMap,
    ) -> ExternResult<Option<ZFuel>>;

    fn summarize_for_accept(
        &self,
        pre_balance: &ZFuel,
        new_unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>>;

    fn validate_unit(&self, amount: &ZFuel) -> ExternResult<()>;
}

/// **Abstract / MonetaryUnit:** Normal fungible monetary_unit units with **variable precision**,
/// **credit limits**, (and no sub properties).
/// This type of unit might be the only type which can **bridge to external** fungible units.
#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone, Eq, PartialEq)]
pub struct MonetaryUnitProperties {
    pub precision: Precision,
    pub is_external: bool,
}

impl Default for MonetaryUnitProperties {
    fn default() -> Self {
        Self {
            precision: Precision::DEFAULT,
            is_external: false,
        }
    }
}

impl UnitTypeProperties for MonetaryUnitProperties {
    fn summarize_for_deduct_spend(
        &self,
        proposed_balance: &ZFuel,
        unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>> {
        if unit < &ZFuel::zero() {
            Ok(Some((proposed_balance + unit)?))
        } else {
            Ok(Some(*proposed_balance))
        }
    }
    fn summarize_for_reject_spend(
        &self,
        index: &str,
        proposed_balance: &ZFuel,
        rejected_proposal: &ProposalWrapper,
    ) -> ExternResult<Option<ZFuel>> {
        // trace!("Summarizing for reject proposal: {:?}", rejected_proposal);
        // the creator of ppp should be the agents whos balance we are updating
        // so deduct the amount from the commitment balance
        let reverted_proposed_balance = if let Some(pv_amt) = rejected_proposal.amount().get(index)
        {
            // check if the pv_amt is negative i.e greater than 0
            if pv_amt < ZFuel::zero() {
                Some((proposed_balance - pv_amt)?)
            } else {
                Some(*proposed_balance)
            }
        } else {
            // unreachable!("Something went wrong, Previous proposal amount should be some since in the initial proposal the commitment balance should have se updated");
            None
        };

        Ok(reverted_proposed_balance)
    }
    fn summarize_for_reclaim_spend(
        &self,
        index: &str,
        pre_balance: &ZFuel,
        reclaiming_units: &UnitMap,
    ) -> ExternResult<Option<ZFuel>> {
        let balance = if let Some(pv_amt) = reclaiming_units.get(index) {
            // check if the pv_amt is negative i.e greater than 0
            if pv_amt < ZFuel::zero() {
                Some((pre_balance - pv_amt)?)
            } else {
                Some(*pre_balance)
            }
        } else {
            // unreachable!("Something went wrong, Previous proposal amount should be some since in the initial proposal the commitment balance should have se updated");
            None
        };
        Ok(balance)
    }
    fn summarize_for_accept(
        &self,
        prev_balance: &ZFuel,
        new_unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>> {
        // here its just a addition of the unit to the balance
        Ok(Some((prev_balance + new_unit)?))
    }

    fn validate_unit(&self, amount: &ZFuel) -> ExternResult<()> {
        if !amount.is_valid_precision(self.precision) {
            return Err(wasm_error!(
                "A MonetaryUnit unit precision does not match the unit definition. Amount precision: {:?}, Expected precision: {:?}",
                amount.precision,
                self.precision
            ));
        }
        Ok(())
    }
}

/// **MeasurementUnit / Measurable:**  Think of these like units like inches, meters, or kilograms so these can define
/// **variable precision**, but they **do NOT use credit limits**
/// because you never run out of inches or kilos (so they are essentially treated as
/// having an infinite credit limit, or not being deducted in a transfer at all...
/// **the numbers are transmitted**, not transferred).
#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone, Eq, PartialEq)]
pub struct MeasurementUnitProperties {
    pub precision: Precision,
    // todo: could include recursive properties
}

impl MeasurementUnitProperties {
    fn abs_value(unit: &ZFuel) -> ExternResult<ZFuel> {
        if unit < &ZFuel::zero() {
            Ok((ZFuel::zero() - unit)?)
        } else {
            Ok(*unit)
        }
    }
}

impl UnitTypeProperties for MeasurementUnitProperties {
    fn summarize_for_deduct_spend(
        &self,
        proposed_balance: &ZFuel,
        unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>> {
        Ok(Some((proposed_balance + Self::abs_value(unit)?)?))
    }
    fn summarize_for_reject_spend(
        &self,
        index: &str,
        proposed_balance: &ZFuel,
        rejected_proposal: &ProposalWrapper,
    ) -> ExternResult<Option<ZFuel>> {
        if let Some(pv_amt) = rejected_proposal.amount().get(index) {
            Ok(Some((proposed_balance - Self::abs_value(&pv_amt)?)?))
        } else {
            Ok(None)
        }
    }
    fn summarize_for_reclaim_spend(
        &self,
        index: &str,
        proposed_balance: &ZFuel,
        reclaiming_units: &UnitMap,
    ) -> ExternResult<Option<ZFuel>> {
        if let Some(pv_amt) = reclaiming_units.get(index) {
            Ok(Some((proposed_balance - Self::abs_value(&pv_amt)?)?))
        } else {
            Ok(Some(*proposed_balance))
        }
    }
    fn summarize_for_accept(
        &self,
        prev_balance: &ZFuel,
        unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>> {
        Ok(Some((prev_balance + Self::abs_value(unit)?)?))
    }

    fn validate_unit(&self, amount: &ZFuel) -> ExternResult<()> {
        if !amount.is_valid_precision(self.precision) {
            return Err(wasm_error!(
                "A MeasurementUnit unit precision does not match the unit definition. Amount precision: {:?}, Expected precision: {:?}",
                amount.precision,
                self.precision
            ));
        }
        Ok(())
    }
}

/// **RatedUnit / Rankable:** These do NOT need variable precision (only whole numbers), nor credit limits,
/// but they may need a **defined range** and a selected **summary function** which
/// can compute carry-forward averages (maybe this only applies to ranged units
/// because averages don't make much sense across unknown ranges).
/// Maybe we make an "anchor" or path for finding rankings more quickly than going
/// through every historical "accept" of any units.
/// The numeric logic involved with these units is "ordinal" -- it's only about the sequence having significance.
#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone, Eq, PartialEq)]
pub struct RatedUnitProperties {
    pub range: Option<(ZFuel, ZFuel)>, // min, max
    pub summary_function: StateSummaryFunction,
}

impl RatedUnitProperties {
    // This should have fixed precision, i.e. just use whole numbers
    pub fn precision() -> Precision {
        Precision::new_min()
    }
}
impl UnitTypeProperties for RatedUnitProperties {
    fn summarize_for_deduct_spend(
        &self,
        _balance: &ZFuel,
        _unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>> {
        // nothing to commit since this is a rated_unit unit that will not go in the negative
        Ok(None)
    }
    fn summarize_for_reject_spend(
        &self,
        _index: &str,
        _proposed_balance: &ZFuel,
        _rejected_proposal: &ProposalWrapper,
    ) -> ExternResult<Option<ZFuel>> {
        // for a rated_unit unit, the balance is not affected by the reject proposal
        Ok(None)
    }
    fn summarize_for_reclaim_spend(
        &self,
        _index: &str,
        _proposed_balance: &ZFuel,
        _reclaiming_units: &UnitMap,
    ) -> ExternResult<Option<ZFuel>> {
        // for a rated_unit unit, the balance is not affected by the reclaim proposal
        Ok(None)
    }
    fn summarize_for_accept(
        &self,
        prev_balance: &ZFuel,
        new_unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>> {
        // here we sumarize based on the summary function
        match self.summary_function {
            StateSummaryFunction::Balance => Ok(Some((prev_balance + new_unit)?)),
            // An `Average` summary needs a count alongside the running total,
            // which the ledger has nowhere to keep yet. Refused rather than
            // left as a `todo!`: a receipt naming such a unit is validated, and
            // a trap there hands the conductor no verdict at all.
            StateSummaryFunction::Average => Err(crate::utils::deterministic_error!(
                "A RatedUnit summarized by average is not supported"
            )),
            StateSummaryFunction::List => {
                // this will be managed in the update_ledger_for_receipt function
                Ok(None)
            }
            StateSummaryFunction::Links => Ok(None),
            StateSummaryFunction::Verbose => Ok(None),
        }
    }

    fn validate_unit(&self, amount: &ZFuel) -> ExternResult<()> {
        // check that the amount is within the range
        if let Some((min, max)) = self.range {
            if amount < &min || amount > &max {
                return Err(wasm_error!(
                    "A RatedUnit unit amount is not within the range. Amount: {:?}, Expected range: {:?}",
                    amount,
                    self.range
                ));
            }
        }
        // check that the amount is a whole number this would mean precision is 0
        if !amount.is_valid_precision(Self::precision()) {
            return Err(wasm_error!(
                "A RatedUnit unit amount is not a whole number. Amount: {:?}, Expected precision: {:?}",
                amount,
                Self::precision()
            ));
        }

        Ok(())
    }
}

/// Types of State Summaries
#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone, Eq, PartialEq)]
pub enum StateSummaryFunction {
    /// - **Balance:** i64 -- The running sum of received units less sent units.
    Balance,
    /// - **Average:** tuple(current_average, number_of_values) -- When a new value is added,
    ///   the running average is updated by multiplying the current_average * number_of_values
    ///   then adding the newest value to that number, and dividing by number_of_values + 1.
    ///   The new carry forward value places that result in the first tuple position,
    ///   and increments the second position by 1.
    Average,
    /// - **List:** array / vec -- Think of this like listing the badges on your boy scout sash.
    ///   Receiving a named value or ranked value adds it to the list.
    ///   (How do revocations occur? Should this be an anchor/path?)
    List,
    /// - **Links:** links attached to an anchor/path -- create links on an anchor for
    ///   single rapid query optimization rather than iterating through chain history.
    Links,
    /// - **Verbose:** boolean. If set, then this unit is not summarizable and the history
    ///   must be iterated_unit through manually to determine ...
    Verbose,
    // - **Custom?:** Should there be a way to do custom summaries defined by smart agreements?
    //   Seems very difficult to carry forward and would probably need to be path based.
    //   Custom(ActionHash), //? future: add custom summary function
}

/// **Named / NameableUnit:** These units provide dictionary look up tables.
/// No math on the numbers for the dictionary positions, because a dictionary
/// position number is not assumed to have  numerical significance
/// (e.g. Western Region, Central Region, Eastern Region wouldn't matter what order you put them in the dictionary).
#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone, Eq, PartialEq)]
pub struct NameableUnitProperties {
    pub dictionary: BTreeMap<ZFuel, DictionaryData>,
    pub carry_forward: bool,
    // if this unit is used for token gating we may need to add this if you want to validate it
    pub expiration_duration: Option<u64>,
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone, Eq, PartialEq)]
pub struct DictionaryData {
    pub name: String,
    // image or icon that will be used to display the nameable unit
    pub badge: Option<String>, // possibly change this to vec of bytes
}

impl NameableUnitProperties {
    pub fn precision() -> Precision {
        Precision::new_min()
    }
}

impl UnitTypeProperties for NameableUnitProperties {
    fn summarize_for_deduct_spend(
        &self,
        _balance: &ZFuel,
        _unit: &ZFuel,
    ) -> ExternResult<Option<ZFuel>> {
        // nothing to commit since this is a nameable_unit unit that will not go in the negative
        Ok(None)
    }
    fn summarize_for_reject_spend(
        &self,
        _index: &str,
        _proposed_balance: &ZFuel,
        _rejected_proposal: &ProposalWrapper,
    ) -> ExternResult<Option<ZFuel>> {
        // for a nameable_unit unit, the balance is not affected by the reject proposal
        Ok(None)
    }
    fn summarize_for_reclaim_spend(
        &self,
        _index: &str,
        _proposed_balance: &ZFuel,
        _reclaiming_units: &UnitMap,
    ) -> ExternResult<Option<ZFuel>> {
        // for a nameable_unit unit, the balance is not affected by the reclaim proposal
        Ok(None)
    }
    fn summarize_for_accept(&self, _balance: &ZFuel, _unit: &ZFuel) -> ExternResult<Option<ZFuel>> {
        // no summary is recorded for nameable_unit units
        Ok(None)
    }
    fn validate_unit(&self, amount: &ZFuel) -> ExternResult<()> {
        if !amount.is_valid_precision(Self::precision()) {
            return Err(wasm_error!(
                    "A NameableUnit unit precision does not match the unit definition. Amount precision: {:?}, Expected precision: {:?}",
                    amount.precision,
                    Self::precision()
                ));
        }
        // check that the amount is defined in the dictionary
        if !self.dictionary.contains_key(amount) {
            return Err(wasm_error!(
                "The NameableUnit unit amount is not defined in the dictionary: {}",
                amount
            ));
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone)]
pub struct UnitDefinitionExt {
    pub index: usize,
    pub unit_type: UnytType,
    pub unit_symbol: String,
    pub unit_name: String,
    pub unit_description: String,
    #[serde(default = "default_color")] // default color is teal
    pub unit_color: String,
}

impl Default for UnitDefinitionExt {
    fn default() -> Self {
        Self {
            index: 0,
            unit_type: UnytType::default(),
            unit_symbol: "Z".to_string(),
            unit_name: "-".to_string(),
            unit_description: "-".to_string(),
            unit_color: default_color(),
        }
    }
}
impl From<UnitDefinitionExt> for UnitDefinition {
    fn from(unit_definition: UnitDefinitionExt) -> Self {
        Self {
            unit_type: unit_definition.unit_type,
            unit_symbol: unit_definition.unit_symbol,
            unit_name: unit_definition.unit_name,
            unit_description: unit_definition.unit_description,
            unit_color: unit_definition.unit_color,
        }
    }
}

impl UnitDefinitionExt {
    pub fn from(index: usize, unit_definition: UnitDefinition) -> Self {
        Self {
            unit_type: unit_definition.unit_type,
            index,
            unit_symbol: unit_definition.unit_symbol,
            unit_name: unit_definition.unit_name,
            unit_description: unit_definition.unit_description,
            unit_color: unit_definition.unit_color,
        }
    }
}

#[cfg(test)]
mod summarize_tests {
    use super::*;

    #[test]
    fn an_average_summary_is_refused_rather_than_trapping_the_wasm() {
        // A receipt naming a `RatedUnit` summarized by average is validated
        // like any other, and a `todo!()` there traps the whole wasm instance:
        // the conductor gets no verdict at all, not even an Invalid one.
        let averaged = RatedUnitProperties {
            range: None,
            summary_function: StateSummaryFunction::Average,
        };
        let one = ZFuel::new(1, RatedUnitProperties::precision()).expect("a whole unit");
        let error = averaged
            .summarize_for_accept(&ZFuel::zero(), &one)
            .expect_err("an unimplemented summary is a refusal, not a trap");
        assert!(!crate::utils::is_deferrable_host_error(&error));
    }
}
