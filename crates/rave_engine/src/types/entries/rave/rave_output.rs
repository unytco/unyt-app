use crate::types::units::UnitMap;
use hdk::prelude::*;
use itertools::Itertools;
use serde_json::Map;
use serde_json::Value;
use std::collections::BTreeMap;
use std::str::FromStr;
use zfuel::fuel::ZFuel;

/// This is the expected type that the output of the execution_code is expected to match, else the code will fail to be executed
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes, Default)]
pub struct RAVEOutput {
    // This is an optional field that is used to specify the UNYT that would authorized to transfer to the receiver
    pub unyt_allocation: Option<UnitAllocations>,
    // This is an optional field that is used to specify the credit limit that is authorized for the receiver
    // The credit limit var is also going to be used by a lanes credit limit adjustment, this does not set a new credit limit, but will be used when the agent is
    // running a credit check if its assigned as a unyt lane bridge account
    pub credit_limit: Option<UnitMap>,
    // Conserved funds the agreement holds instead of paying out — carried to the
    // next execution and released (spent or returned) by the agreement's script.
    pub locked: Option<UnitMap>,
    /// This is an optional field that is used to specify the carryover that is used to carry over the any data across to the next execution
    #[serde(
        default,
        deserialize_with = "crate::types::bounded_value::deserialize_option"
    )]
    pub carryover: Option<Value>,
    // This is an optional field that is used to specify the computed values that need to be returned by the code template
    #[serde(
        default,
        deserialize_with = "crate::types::bounded_value::deserialize_option"
    )]
    pub computed_values: Option<Value>,
}

pub type UnitAllocations = Vec<Allocation>;
pub trait UnitAllocationsExt {
    fn to_value(&self) -> ExternResult<Value>;
    /// The allocations summed unit by unit.
    ///
    /// Fallible because the sum is: a total past `ZFuel`'s cap for its
    /// precision is an error, and reading that as "no allocation" makes it
    /// indistinguishable from an empty one, which is what conservation
    /// compares against.
    fn get_total_amount(&self) -> ExternResult<UnitMap>;
}

impl UnitAllocationsExt for UnitAllocations {
    fn to_value(&self) -> ExternResult<Value> {
        let mut value = Vec::new();
        for v in self.iter() {
            let a = serde_json::to_value(v).map_err(|e| wasm_error!("{:?}", e))?;
            value.push(a);
        }
        Ok(value.into())
    }
    fn get_total_amount(&self) -> ExternResult<UnitMap> {
        UnitMap::sum_vec(
            self.iter()
                .map(|v| v.amounts.clone())
                .collect::<Vec<UnitMap>>(),
        )
    }
}
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct Allocation {
    pub receiver: AgentPubKeyB64,
    pub amounts: UnitMap,
    pub sources: Vec<ActionHashB64>,
}

impl RAVEOutput {
    /// Everything this output allocates, summed. No allocation totals zero;
    /// an allocation that will not sum is an error, never a zero.
    pub fn get_total_amount(&self) -> ExternResult<UnitMap> {
        match &self.unyt_allocation {
            Some(allocation) => allocation.get_total_amount(),
            None => Ok(UnitMap::new()),
        }
    }
    pub fn is_consumed(&self, parked_spend_id: &ActionHashB64) -> bool {
        if let Some(unyt_allocation) = &self.unyt_allocation {
            unyt_allocation
                .iter()
                .any(|v| v.sources.contains(parked_spend_id))
        } else {
            false
        }
    }
    // get unique sources
    pub fn get_unique_sources(&self) -> Vec<ActionHashB64> {
        if let Some(unyt_allocation) = &self.unyt_allocation {
            unyt_allocation
                .iter()
                .flat_map(|v| v.sources.iter().cloned())
                .unique()
                .collect()
        } else {
            vec![]
        }
    }
    /// Receivers with something to collect. A *name-only* allocation (empty
    /// `amounts`) exists to name conservation sources — e.g. a pure hold
    /// naming its parked funding — not to deposit value: its receiver gets no
    /// deposit notification and is never awaited as an outstanding collector
    /// (there is nothing they could ever collect).
    pub fn get_receivers(&self) -> Vec<AgentPubKey> {
        if let Some(unyt_allocation) = &self.unyt_allocation {
            unyt_allocation
                .iter()
                .filter(|v| !v.amounts.is_empty())
                .map(|v| v.receiver.clone().into())
                .collect::<Vec<AgentPubKey>>()
                .into_iter()
                .unique()
                .collect()
        } else {
            vec![]
        }
    }
}

impl TryFrom<Value> for RAVEOutput {
    type Error = String;

    fn try_from(value: Value) -> Result<Self, Self::Error> {
        match value {
            Value::Object(map) => {
                // Handle optional unyt_allocation
                let unyt_allocation = if let Some(allocation) = map.get("unyt_allocation") {
                    Some(
                        allocation
                            .as_array()
                            .ok_or("'unyt_allocation' must be an array")?
                            .iter()
                            .map(|v| v.try_into())
                            .collect::<Result<Vec<Allocation>, _>>()?,
                    )
                } else {
                    None
                };

                // Handle required credit_limit
                let credit_limit = if let Some(limit) = map.get("credit_limit") {
                    Some(UnitMap::try_from(limit.clone())?)
                } else {
                    None
                };

                // Handle optional computed_values
                let computed_values = map.get("computed_values").cloned();

                // Handle optional carryover
                let carryover = map.get("carryover").cloned();

                // Handle optional locked
                let locked = if let Some(amount) = map.get("locked") {
                    Some(UnitMap::try_from(amount.clone())?)
                } else {
                    None
                };

                Ok(RAVEOutput {
                    unyt_allocation,
                    credit_limit,
                    locked,
                    carryover,
                    computed_values,
                })
            }
            _ => Err("Expected JSON object".to_string()),
        }
    }
}

fn get_receiver_if_array(map: &Map<String, Value>) -> Result<AgentPubKey, String> {
    let receiver = map
        .get("receiver")
        .ok_or("Missing 'receiver' field")?
        .as_array()
        .ok_or("'receiver' must be an array")?
        .iter()
        .map(|v| {
            v.as_u64()
                .ok_or_else(|| "'receiver' array elements must be numbers".to_string())
        })
        .collect::<Result<Vec<u64>, String>>()?;
    let bytes: Vec<u8> = receiver.iter().map(|&x| x as u8).collect();
    AgentPubKey::try_from_raw_39(bytes).map_err(|e| format!("Invalid agent: {e}"))
}
fn get_receiver_if_string(map: &Map<String, Value>) -> Result<AgentPubKey, String> {
    AgentPubKey::try_from(
        map.get("receiver")
            .ok_or("Missing 'receiver' field")?
            .as_str()
            .ok_or("'receiver' must be a string")?
            .to_string(),
    )
    .map_err(|e| format!("Invalid agent: {e}"))
}

impl TryFrom<&Value> for Allocation {
    type Error = String;

    fn try_from(value: &Value) -> Result<Self, Self::Error> {
        match value {
            Value::Object(map) => {
                let sources = if let Some(sources_value) = map.get("sources") {
                    sources_value
                        .as_array()
                        .ok_or("'sources' must be an array")?
                        .iter()
                        .map(|v| {
                            ActionHash::try_from(
                                v.as_str().ok_or("Source must be a string")?.to_string(),
                            )
                            .map_err(|e| format!("Invalid source: {e}"))
                            .map(|h| h.into())
                        })
                        .collect::<Result<Vec<ActionHashB64>, String>>()?
                } else if let Some(source_value) = map.get("source") {
                    // Handle single source for backward compatibility
                    let source = ActionHash::try_from(
                        source_value
                            .as_str()
                            .ok_or("'source' must be a string")?
                            .to_string(),
                    )
                    .map_err(|e| format!("Invalid source: {e}"))?;
                    vec![source.into()]
                } else {
                    return Err("Missing 'sources' or 'source' field".to_string());
                };

                let receiver = if let Ok(receiver) = get_receiver_if_string(map) {
                    receiver
                } else if let Ok(receiver) = get_receiver_if_array(map) {
                    receiver
                } else {
                    return Err("'receiver' must be a string or an array".to_string());
                };

                let amounts = map
                    .get("amounts")
                    .ok_or("Missing 'amounts' field")?
                    .as_object()
                    .ok_or("'amounts' must be an object")?
                    .iter()
                    .map(|(k, v)| {
                        let amount = ZFuel::from_str(
                            v.as_str().ok_or("Amount array elements must be strings")?,
                        )
                        .map_err(|e| bounded_format!("Invalid amount value: {e}"))?;
                        Ok((k.clone(), amount))
                    })
                    .collect::<Result<BTreeMap<String, ZFuel>, String>>()?;

                Ok(Allocation {
                    receiver: receiver.into(),
                    amounts: UnitMap::load(amounts),
                    sources,
                })
            }
            _ => Err("Expected JSON object".to_string()),
        }
    }
}

#[cfg(test)]
mod name_only_allocation_tests {
    use super::*;
    use std::str::FromStr;

    const KEY_A: &str = "uhCAkK5mA8l1XzHdlteX91kwTFBB4ct9Gnaypi3C1FvD0qM1knDR8";

    fn output_with(allocations: UnitAllocations) -> RAVEOutput {
        RAVEOutput {
            unyt_allocation: Some(allocations),
            ..Default::default()
        }
    }

    #[test]
    fn name_only_allocations_are_not_deposit_receivers() {
        // A pure hold: one name-only allocation (empty amounts, sources named)
        // — its receiver must get no deposit notification and never be awaited
        // as an outstanding collector, while its sources still count.
        let name_only = Allocation {
            receiver: AgentPubKeyB64::from_str(KEY_A).unwrap(),
            amounts: UnitMap::new(),
            sources: vec![],
        };
        let out = output_with(vec![name_only]);
        assert!(out.get_receivers().is_empty());

        // A zero-VALUED entry is not name-only: some unit definitions validly
        // allow zero, so its receiver stays a real (collectable) receiver.
        let zero_valued = Allocation {
            receiver: AgentPubKeyB64::from_str(KEY_A).unwrap(),
            amounts: UnitMap::from(vec![(2, "0")]),
            sources: vec![],
        };
        let out = output_with(vec![zero_valued]);
        assert_eq!(out.get_receivers().len(), 1);
    }
}
