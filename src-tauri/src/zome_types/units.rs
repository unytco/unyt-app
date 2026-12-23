use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer, Serialize};
use zfuel::fuel::ZFuel;

/// Amounts by unit index.
#[derive(Serialize, Debug, Default)]
pub struct UnitMap(BTreeMap<String, ZFuel>);

impl<'de> Deserialize<'de> for UnitMap {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let map = BTreeMap::<String, ZFuel>::deserialize(deserializer)?;
        for key in map.keys() {
            key.parse::<u8>().map_err(serde::de::Error::custom)?;
        }
        Ok(Self(map))
    }
}

#[derive(Serialize, Deserialize, Debug)]
pub struct CarryForwardUnits(BTreeMap<String, Vec<ZFuel>>);
