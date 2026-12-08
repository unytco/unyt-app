use hdi::prelude::*;
use std::collections::HashMap;
use zfuel::fuel::ZFuel;

#[hdk_entry_helper]
#[derive(Clone, PartialEq, Eq)]
pub struct ConversionTable {
    pub reference_unit: ReferenceUnit,
    #[serde(deserialize_with = "crate::types::bounded_value::deserialize_map")]
    pub data: HashMap<String, ConversionData>, // the key is the unit index in the network
    pub forex_rates: Vec<ForexRate>, // the forex rates for the reference unit
    pub additional_data: Option<Vec<u8>>, // this is for additional data for future proofing purposes
    // This is for validation to check if the author of the conversion table
    // is the same as the pricing oracle in the valid global definition
    pub global_definition: ActionHash,
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone, PartialEq, Eq)]
pub struct ConversionSheetExt {
    pub hash: ActionHashB64,
    pub entry: ConversionTable,
    pub timestamp: Timestamp,
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct ReferenceUnit {
    pub symbol: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct ConversionData {
    pub current_price: ZFuel,     // the current price in reference units
    pub volume: String,           // the volume of the unit in reference units
    pub net_change: String,       // the net change in the price of the unit in reference units
    pub sources: Vec<String>,     // the sources of the data
    pub contract: Option<String>, // the contract of the data
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ForexRate {
    pub symbol: String,
    pub name: String,
    pub rate: ZFuel,
}
