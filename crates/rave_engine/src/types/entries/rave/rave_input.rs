use hdi::prelude::*;
use serde_json::{json, Value};
use std::{collections::BTreeMap, str::FromStr};

/// The RAVEInputs are going to be consumed by the Rhai engine
/// For this we want to have a structure that makes sense but also is easy to use
/// when writing your RHAI code.
///
/// Consumed_inputs: These inputs will have a required link_hash, that will be deleted after the code is
/// executed and the RAVE is commited to chain.
///
///
/// Inputs: will contain all the other inputs that are not consumed.
///
/// Given this,
/// since the Rhai engin takes input in serde_json::Values,
/// If the dev need to access the "amount" that is in a consumed_input,
/// they would use consumed_inputs.amount.data
/// if they needed the link_hash, they would use consumed_inputs.amount.link_hash
///
/// if they needed receiver_wallet_address that is not consumed,
/// they would use inputs.receiver_wallet_address.data

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct RAVEInput {
    #[serde(deserialize_with = "crate::types::bounded_value::deserialize_boxed")]
    consumed_inputs: Box<serde_json::Value>,
    #[serde(deserialize_with = "crate::types::bounded_value::deserialize_boxed")]
    inputs: Box<serde_json::Value>,
}

/// By reference, so the root the engine and the schema validator read is built
/// once for the pair of them.
impl From<&RAVEInput> for Value {
    fn from(input: &RAVEInput) -> Self {
        let mut root_map = serde_json::Map::new();
        root_map.insert(
            "consumed_inputs".to_string(),
            (*input.consumed_inputs).clone(),
        );
        root_map.insert("inputs".to_string(), (*input.inputs).clone());

        Value::Object(root_map)
    }
}

impl RAVEInput {
    pub fn new(consumed_inputs: RAVEInputHandler, inputs: RAVEInputHandler) -> Self {
        let consumed_inputs: Value = consumed_inputs.into();
        let inputs: Value = inputs.into();
        RAVEInput {
            consumed_inputs: Box::new(consumed_inputs),
            inputs: Box::new(inputs),
        }
    }

    /// Fallible because an unparseable map is not an empty one: a caller that
    /// walks these inputs to constrain them would pass vacuously on junk, so the
    /// leniency has to be a decision each caller states rather than a default.
    pub fn get_consumed_inputs(&self) -> ExternResult<RAVEInputHandler> {
        RAVEInputHandler::try_from(&*self.consumed_inputs)
    }

    /// Fallible for the same reason as [`Self::get_consumed_inputs`]:
    /// `validate_create_rave` parses this map ahead of every rule that names an
    /// input, and a junk map read as an empty one would skip every one of them.
    pub fn get_inputs(&self) -> ExternResult<RAVEInputHandler> {
        RAVEInputHandler::try_from(&*self.inputs)
    }

    /// The `inputs` map as the executor wrote it and as the script is handed
    /// it, or `None` when what the RAVE records under `inputs` is not a map.
    ///
    /// Borrowed rather than parsed, because parsing walks the whole value and
    /// is lossy in the executor's favour: [`RAVEInputHandler::try_from`] turns
    /// a `link_hash` that will not parse into `None` and drops every key it
    /// does not know. A value compared after it can carry fields the script
    /// reads and validation never saw.
    pub fn recorded_inputs(&self) -> Option<&serde_json::Map<String, Value>> {
        self.inputs.as_object()
    }

    /// What [`Self::recorded_inputs`] holds under `key`.
    pub fn recorded_input(&self, key: &str) -> Option<&Value> {
        self.recorded_inputs()?.get(key)
    }

    /// [`Self::recorded_input`] for the `consumed_inputs` map.
    pub fn recorded_consumed_input(&self, key: &str) -> Option<&Value> {
        self.consumed_inputs.as_object()?.get(key)
    }

    /// The action hash a script reads at `inputs.<key>.data`.
    pub fn recorded_action_hash(&self, key: &str) -> Option<ActionHash> {
        crate::types::parse_hash(self.recorded_input(key)?.get("data")?.as_str()?).ok()
    }

    #[deprecated(
        note = "flattens a list of single entries into the array one list-valued entry holds, and prefers a consumed_inputs entry of the same name, so a value it answers may be a shape the script never saw; use get_inputs or get_consumed_inputs"
    )]
    #[allow(deprecated)]
    pub fn get(&self, key: &str) -> Option<Value> {
        let consumed_inputs = self.get_consumed_inputs().unwrap_or_default();
        if let Some(value) = consumed_inputs.get(key) {
            if value != Value::Null {
                return Some(value);
            }
        }
        let inputs = self.get_inputs().unwrap_or_default();
        inputs.get(key)
    }
}

// use this for the standard input
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct RAVEInputHandler(pub BTreeMap<String, RAVEInputStdPayload>);

impl Default for RAVEInputHandler {
    fn default() -> Self {
        Self::new()
    }
}

impl RAVEInputHandler {
    pub fn new() -> Self {
        Self(BTreeMap::new())
    }
    pub fn insert(&mut self, key: String, payload: RAVEInputStdPayload) {
        self.0.insert(key, payload);
    }
    #[deprecated(
        note = "flattens a list of single entries into the array one list-valued entry holds, so a value it answers may be a shape the script never saw; read the map itself"
    )]
    #[allow(deprecated)]
    pub fn get(&self, key: &str) -> Option<Value> {
        self.0.get(key).map(|v| v.get_all_data())
    }
    pub fn get_link_hashes(&self) -> Vec<ActionHashB64> {
        self.0
            .values()
            .flat_map(|v| v.inners().iter().filter_map(|p| p.link_hash.clone()))
            .collect()
    }
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub enum RAVEInputStdPayload {
    Single(RAVEInputStdPayloadInner),
    Vec(Vec<RAVEInputStdPayloadInner>),
}
impl RAVEInputStdPayload {
    pub fn inners(&self) -> &[RAVEInputStdPayloadInner] {
        match self {
            RAVEInputStdPayload::Single(payload) => std::slice::from_ref(payload),
            RAVEInputStdPayload::Vec(payload) => payload,
        }
    }
    #[deprecated(note = "the flattening RAVEInputHandler::get answers with")]
    fn get_all_data(&self) -> serde_json::Value {
        match self {
            RAVEInputStdPayload::Single(payload) => (*payload.data).clone(),
            RAVEInputStdPayload::Vec(payload) => {
                let mut array = Vec::new();
                for p in payload {
                    array.push((*p.data).clone());
                }
                Value::Array(array)
            }
        }
    }
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct RAVEInputStdPayloadInner {
    pub data: Box<serde_json::Value>,
    pub link_hash: Option<ActionHashB64>,
}

impl From<RAVEInputStdPayloadInner> for Value {
    fn from(payload: RAVEInputStdPayloadInner) -> Self {
        let mut map = serde_json::Map::new();
        map.insert("data".to_string(), *payload.data);
        if let Some(link_hash) = payload.link_hash {
            map.insert("link_hash".to_string(), link_hash.to_string().into());
        }
        Value::Object(map)
    }
}

/// The one shape a value validation re-derives may be recorded in, written out
/// the way [`From<RAVEInputHandler>`] below writes a single entry with no
/// parked link behind it: `link_hash` is omitted rather than null, and there is
/// no other key.
///
/// Compared whole, so an extra key the script would read, a null `link_hash`
/// and one that will not parse are each refused, rather than dropped by a parse
/// the script never sees.
pub fn derived_as_recorded(expected: &Value) -> Value {
    json!({ "data": expected })
}

impl From<RAVEInputHandler> for Value {
    fn from(input: RAVEInputHandler) -> Self {
        let mut root_map = serde_json::Map::new();
        for (key, payload) in input.0 {
            let value = match payload {
                RAVEInputStdPayload::Single(payload) => payload.into(),
                RAVEInputStdPayload::Vec(payload) => {
                    Value::Array(payload.into_iter().map(Value::from).collect())
                }
            };
            root_map.insert(key, value);
        }
        Value::Object(root_map)
    }
}

impl TryFrom<&Value> for RAVEInputHandler {
    type Error = WasmError;

    fn try_from(value: &Value) -> Result<Self, Self::Error> {
        let root_map = value.as_object().ok_or(wasm_error!(WasmErrorInner::Guest(
            "RAVEInputStandard from_value expects a JSON object".to_string()
        )))?;
        // need to iterate over the root_map and create a RAVEInputHandler for each key
        let mut handler = BTreeMap::new();
        for (key, inner_value) in root_map.iter() {
            // the inner value will be a vec of RAVEInputStdPayload or a single RAVEInputStdPayload
            if let Some(payload) = inner_value.as_array() {
                let payload = payload
                    .iter()
                    .map(|v| {
                        let data = v.get("data").ok_or(wasm_error!(WasmErrorInner::Guest(
                            "Data not found in RAVEInputStdPayloadInner".to_string()
                        )))?;
                        Ok(RAVEInputStdPayloadInner {
                            data: Box::new(data.clone()),
                            link_hash: v
                                .get("link_hash")
                                .and_then(|v| v.as_str())
                                .map(|s| {
                                    ActionHashB64::from_str(s).map_err(|e| {
                                        wasm_error!(WasmErrorInner::Guest(e.to_string()))
                                    })
                                })
                                .transpose()
                                .ok()
                                .flatten(),
                        })
                    })
                    .collect::<Result<Vec<RAVEInputStdPayloadInner>, WasmError>>()?;
                let payload = RAVEInputStdPayload::Vec(payload);
                handler.insert(key.clone(), payload);
            } else {
                let data = inner_value
                    .get("data")
                    .ok_or(wasm_error!(WasmErrorInner::Guest(
                        "Data not found in RAVEInputStdPayloadInner".to_string()
                    )))?;
                let payload = RAVEInputStdPayloadInner {
                    data: Box::new(data.clone()),
                    link_hash: inner_value
                        .get("link_hash")
                        .and_then(|v| v.as_str())
                        .map(|s| {
                            ActionHashB64::from_str(s)
                                .map_err(|e| wasm_error!(WasmErrorInner::Guest(e.to_string())))
                        })
                        .transpose()
                        .ok()
                        .flatten(),
                };
                handler.insert(key.clone(), RAVEInputStdPayload::Single(payload));
            }
        }
        Ok(RAVEInputHandler(handler))
    }
}
