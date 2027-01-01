use super::{swapped, ReserveUnits};
use crate::types::entries::{DataBlob, DataBlobExt, Instruction, SmartAgreementExt};
use crate::types::{PermissionSpace, TagFilter, UnitMap};
use hdi::prelude::{ActionHash, ActionHashB64, AgentPubKey, AgentPubKeyB64};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use zfuel::error::ZFuelError;
use zfuel::fuel::ZFuel;

impl ReserveUnits {
    pub fn swaps_out(&self, amount: &UnitMap) -> Option<ZFuel> {
        swapped(amount, &self.credit_unit_index, &self.debit_unit_index)
    }

    pub fn fixed_in(adjustment: &SmartAgreementExt) -> Result<Self, String> {
        serde_json::from_value(fixed_value(adjustment, "reserve_units")?.clone())
            .map_err(|e| format!("its reserve_units do not read: {e}"))
    }
}

pub fn input_rule<'a>(agreement: &'a SmartAgreementExt, name: &str) -> Option<&'a Instruction> {
    agreement
        .input_rules
        .0
        .iter()
        .find(|rule| rule.name == name)
        .map(|rule| &rule.instruction)
}

pub fn fixed_value<'a>(agreement: &'a SmartAgreementExt, name: &str) -> Result<&'a Value, String> {
    match input_rule(agreement, name) {
        Some(Instruction::Fixed(value)) => Ok(value),
        Some(other) => Err(format!("its {name} is not Fixed: {other:?}")),
        None => Err(format!("it names no {name}")),
    }
}

/// The agreement versions whose runs pay what an agent can swap out.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Default)]
pub struct ApprovedList {
    pub agreements: Vec<ActionHashB64>,
}

impl ApprovedList {
    pub fn tag() -> TagFilter {
        TagFilter::System("hot-exit".to_string())
    }

    pub fn read(blob: &DataBlob) -> Result<Self, rmp_serde::decode::Error> {
        rmp_serde::from_slice(&blob.data)
    }

    pub fn blob(&self) -> Result<DataBlob, rmp_serde::encode::Error> {
        Ok(DataBlob {
            permissions: PermissionSpace::Global(None),
            ..DataBlob::new(rmp_serde::to_vec_named(self)?, None, vec![Self::tag()])
        })
    }

    /// The newest version `progenitor` wrote: any agent can write a blob under
    /// the tag.
    pub fn newest(
        found: Vec<Vec<DataBlobExt>>,
        progenitor: &AgentPubKeyB64,
    ) -> Result<Option<(ActionHashB64, Self)>, rmp_serde::decode::Error> {
        found
            .into_iter()
            .flatten()
            .filter(|version| version.author == *progenitor)
            .max_by_key(|version| version.timestamp)
            .map(|version| Ok((version.id, Self::read(&version.data)?)))
            .transpose()
    }
}

/// An action on an agent's chain that its allowance counts.
#[derive(Debug, Clone, PartialEq)]
pub enum Counted {
    RunReceipt {
        agreement: ActionHash,
        funders: Vec<AgentPubKey>,
        amount: UnitMap,
    },
    Commitment {
        id: ActionHash,
        counterparty: AgentPubKey,
        amount: UnitMap,
    },
    Reclaim {
        commitment: ActionHash,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Allowance {
    pub collected: ZFuel,
    pub swapped: ZFuel,
    pub swappable: ZFuel,
}

/// The amount of the credit unit `agent` can swap out to `reserver`, counted
/// from its `chain`: what runs of the `listed` versions paid it in receipts
/// whose funders do not include it, less what its swap outs to `reserver` pay
/// that it has not reclaimed, never below zero. A second key of a funder counts
/// as any other agent: nothing on the chain tells it from a host.
pub fn allowance(
    units: &ReserveUnits,
    agent: &AgentPubKey,
    reserver: &AgentPubKey,
    listed: &ApprovedList,
    chain: &[Counted],
) -> Result<Allowance, ZFuelError> {
    let listed: BTreeSet<ActionHash> = listed.agreements.iter().cloned().map(Into::into).collect();
    let reclaimed: BTreeSet<&ActionHash> = chain
        .iter()
        .filter_map(|counted| match counted {
            Counted::Reclaim { commitment } => Some(commitment),
            _ => None,
        })
        .collect();
    let mut collected = ZFuel::zero();
    let mut swapped = ZFuel::zero();
    for counted in chain {
        match counted {
            Counted::RunReceipt {
                agreement,
                funders,
                amount,
            } if listed.contains(agreement) && !funders.contains(agent) => {
                if let Some(paid) = amount
                    .get(&units.credit_unit_index)
                    .filter(|paid| *paid > ZFuel::zero())
                {
                    collected = (collected + paid)?;
                }
            }
            Counted::Commitment {
                id,
                counterparty,
                amount,
            } if counterparty == reserver && !reclaimed.contains(id) => {
                if let Some(paid) = units.swaps_out(amount) {
                    swapped = (swapped + paid)?;
                }
            }
            _ => {}
        }
    }
    let swappable = if collected > swapped {
        (collected - swapped)?
    } else {
        ZFuel::zero()
    };
    Ok(Allowance {
        collected,
        swapped,
        swappable,
    })
}
