use crate::types::entries::DeclaredEntryType;
use crate::types::{AgreementRequiredAction, Transaction, TransactionDetails, UnitMap};
use hdi::prelude::*;
use itertools::Itertools;
use std::time::Duration;
pub mod rave_output;
pub use rave_output::*;
pub mod parked_link;
pub use parked_link::*;
pub mod rave_input;
pub use rave_input::*;
mod runs;
pub use runs::*;
pub mod zome_inputs;
pub use zome_inputs::{CreateParkedSpendInput, RAVEExecuteInputs};

#[derive(Clone, PartialEq)]
#[hdk_entry_helper]
pub struct RAVE {
    pub code_template: ActionHash,
    pub smart_agreement: ActionHash,
    // Use Box to avoid large stack allocations
    pub required_inputs: Box<RAVEInput>,
    pub output: Box<RAVEOutput>,
    // register global definition and lane definitions like spends
    pub global_definition: ActionHash,
    pub lane_definitions: Vec<ActionHash>,
    /// The time the executor seeded the script with. The conductor assigns the
    /// action's own timestamp only after the script has run, so a script that
    /// reads the time cannot be reproduced from it.
    pub executed_timestamp: Timestamp,
}

/// How far before its action's timestamp a RAVE may record the time it ran.
/// The window has to cover everything between the sample and the commit, so it
/// is the execution's deadline as much as its tolerance: the script's own run,
/// and the second input collection the coordinator does after it, both of which
/// can make host reads.
pub const EXECUTED_TIMESTAMP_TOLERANCE: Duration = Duration::from_secs(120);

#[derive(Serialize, Deserialize, SerializedBytes, Debug, PartialEq, Clone)]
pub struct RAVEWrapper {
    pub id: ActionHash,
    pub author: AgentPubKey,
    pub timestamp: Timestamp,
    pub data: RAVE,
}
impl TryFrom<(RAVEWrapper, AgreementRequiredAction)> for Transaction {
    type Error = WasmError;
    fn try_from(
        (rave_wrapper, required_action): (RAVEWrapper, AgreementRequiredAction),
    ) -> Result<Self, Self::Error> {
        Transaction::from_rave(
            rave_wrapper.id.clone().into(),
            rave_wrapper.author.clone().into(),
            rave_wrapper.timestamp,
            &rave_wrapper.data,
            None,
            required_action,
        )
    }
}
impl TryFrom<&Transaction> for RAVE {
    type Error = WasmError;

    fn try_from(transaction: &Transaction) -> Result<Self, Self::Error> {
        if let TransactionDetails::RAVE {
            code_template,
            smart_agreement,
            smart_agreement_title: _,
            required_inputs,
            output,
            global_definition,
            lane_definitions,
            executed_timestamp,
            total_amount: _,
            receivers: _,
            spenders: _,
            required_action: _,
        } = &transaction.details
        {
            Ok(Self {
                code_template: code_template.clone().into(),
                smart_agreement: smart_agreement.clone().into(),
                required_inputs: Box::new(required_inputs.clone()),
                output: Box::new(output.clone()),
                global_definition: global_definition.clone().into(),
                lane_definitions: lane_definitions
                    .clone()
                    .into_iter()
                    .map(|h| h.into())
                    .collect(),
                executed_timestamp: *executed_timestamp,
            })
        } else {
            Err(wasm_error!("Transaction is not a RAVE"))
        }
    }
}

impl RAVE {
    /// Receivers with something to collect — delegates to
    /// [`RAVEOutput::get_receivers`], the ONE home of the name-only
    /// (empty-`amounts`) exclusion, so the deposit-notification and
    /// awaited-collector views can never disagree on the rule.
    pub fn get_receivers(&self) -> Vec<AgentPubKeyB64> {
        let mut receivers: Vec<AgentPubKeyB64> = self
            .output
            .get_receivers()
            .into_iter()
            .map(Into::into)
            .collect();
        receivers.sort();
        receivers.dedup();
        receivers
    }
    /// gets the RAVE base on the known hash
    pub fn must_get(hash: &ActionHash) -> ExternResult<(Self, Record)> {
        let entry = Self::must_get_record(hash)?;
        let record = entry.clone();
        let rave = Self::try_from(entry)?;
        Ok((rave, record))
    }
    /// A source's spender is the author of the record it names: a parked
    /// link's creator, or, for a lock source, the executor whose previous RAVE
    /// holds the lock.
    fn resolve_source_spender(source: &ActionHashB64) -> ExternResult<AgentPubKeyB64> {
        let record = must_get_valid_record(source.clone().into())?;
        Ok(record.action().author().clone().into())
    }
    pub fn get_all_spenders(&self) -> ExternResult<Vec<AgentPubKeyB64>> {
        let unique_sources = self.output.get_unique_sources();
        let mut spenders = Vec::with_capacity(unique_sources.len());
        for source in unique_sources {
            spenders.push(Self::resolve_source_spender(&source)?);
        }
        spenders.sort();
        spenders.dedup();
        Ok(spenders)
    }

    pub fn is_consumed(&self, parked_spend_id: &ActionHashB64) -> bool {
        self.output.is_consumed(parked_spend_id)
    }

    /// Each source of `receiver`'s allocations, once.
    pub fn sources_for_receiver(
        &self,
        receiver: &AgentPubKeyB64,
    ) -> ExternResult<Vec<ActionHashB64>> {
        let unyt_allocation = self.output.unyt_allocation.as_ref().ok_or_else(|| {
            wasm_error!(
                "No unyt_allocation found in the RAVE output for agent: {:?}",
                receiver
            )
        })?;
        Ok(unyt_allocation
            .iter()
            .filter(|allocation| allocation.receiver == *receiver)
            .flat_map(|allocation| allocation.sources.iter().cloned())
            .unique()
            .collect())
    }

    /// Get spenders for a specific receiver
    pub fn get_spenders_for_receiver(
        &self,
        receiver: &AgentPubKeyB64,
    ) -> ExternResult<Vec<AgentPubKeyB64>> {
        let unique_sources = self.sources_for_receiver(receiver)?;
        let mut spenders = Vec::with_capacity(unique_sources.len());
        for source in unique_sources {
            spenders.push(Self::resolve_source_spender(&source)?);
        }
        spenders.sort();
        spenders.dedup();
        Ok(spenders)
    }
    /// gets the total amount that can be used from the RAVE
    pub fn get_total_amount(&self) -> ExternResult<UnitMap> {
        crate::trace!("RAVE: get_total_amount: self: {:?}", self);
        self.output.get_total_amount()
    }

    pub fn get_amount(
        &self,
        receiver: &AgentPubKeyB64,
    ) -> ExternResult<(UnitMap, Vec<AgentPubKeyB64>)> {
        // trace!("get_amount for agent: {:?}", receiver);

        let unyt_allocation = self.output.unyt_allocation.as_ref().ok_or_else(|| {
            wasm_error!(
                "No unyt_allocation found in the RAVE output for agent: {:?}",
                receiver
            )
        })?;

        // Filter allocations for the specific receiver
        let receiver_allocations: Vec<_> = unyt_allocation
            .iter()
            .filter(|t| t.receiver == receiver.clone())
            .collect();

        if receiver_allocations.is_empty() {
            return Ok((UnitMap::new(), Vec::new()));
        }

        // Get spenders for this receiver using the helper method
        let spenders = self.get_spenders_for_receiver(receiver)?;

        // Sum all amounts for this receiver
        let amounts: Vec<UnitMap> = receiver_allocations
            .iter()
            .map(|allocation| allocation.amounts.clone())
            .collect();

        let total_amount = UnitMap::sum_vec(amounts)?;
        // trace!("total_amount: {:?}", total_amount);
        Ok((total_amount, spenders))
    }
    pub fn get_credit_limit(&self) -> Option<UnitMap> {
        // Use reference to avoid clone
        self.output.credit_limit.clone()
    }
}
