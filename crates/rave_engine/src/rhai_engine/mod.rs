pub mod error;
use error::*;
pub mod host_calls;
pub(crate) mod memory;
pub mod rhai_functions;
use super::types::bounded_value::{self, under_one_budget, MAX_KEY_BYTES_COMPARED};
use super::types::entries::rave::rave_output::RAVEOutput;
use crate::utils::deterministic_error;
use hdi::prelude::*;
#[cfg(feature = "test-utils")]
pub use memory::CountingAllocator;
pub use memory::MAX_RUN_BYTES;
use rhai::{Array, Dynamic, Engine, EvalAltResult, Map, FLOAT, INT};
use rhai_functions::prelude::*;
use serde_json::{Map as JsonMap, Value};
use std::fmt;

#[cfg(test)]
pub mod tests;

/// Elements one array or BLOB may hold, and properties one object map may
/// hold. Rhai counts a nested value against the value that holds it, so a
/// script's nesting costs one element or one property per level: the deepest
/// it reaches is 2048 levels, either by nesting maps alone or by alternating
/// the two, and rhai's own size count, clone and drop each recurse that deep
/// in rust on the wasm stack.
///
/// The floor is the largest honest run, measured against the shipped library
/// at the coordinator's cap of 256 consumed links: fee collection over 256
/// parked spends peaks at 257 elements and 12 properties, and Holo Hosting
/// proof-of-service, the heaviest template, at 656 and 1600.
///
/// The ceiling is Holochain's 100 billion instruction meter. Rhai re-walks a
/// value of this size on every assignment and every host call, so the cap times
/// the operation budget is the work one script can demand.
///
/// A value a script carries whole is bounded by these too: a data blob holds
/// about a thousand entries, and a serialized `Record`, whose hashes and
/// signature are byte arrays, costs about 410 elements.
pub const MAX_ARRAY_SIZE: usize = 1024;
/// Properties in one object map. Larger than [`MAX_ARRAY_SIZE`] because the
/// honest floor is, and the nesting a script reaches is the smaller of the
/// two, doubled.
pub const MAX_MAP_SIZE: usize = 2048;

/// Levels of script function calls. Rhai's own default is 8 in a debug build
/// and 64 in a release one, so without this the wasm the network runs and a
/// host test disagree. The shipped templates call two levels deep.
pub const MAX_CALL_LEVELS: usize = 16;

/// Levels of nesting the conversions between rhai values and JSON recurse
/// through, far above anything an agreement nests. What bounds a script's own
/// nesting is [`MAX_ARRAY_SIZE`] and [`MAX_MAP_SIZE`]; this keeps a value that
/// crosses the JSON boundary from recursing anywhere near that deep.
pub const MAX_JSON_DEPTH: usize = 64;

/// Register a host-calling function under the name a script calls it by,
/// charging it against the run's budget and adapting its `ExternResult`
/// through [`error::adapt_host_call`].
///
/// The name reaches both the engine and the adapter from one place, so the
/// error a failed host call unwinds with always names the function the script
/// called. Nothing stops a plain `register_fn` alongside these: rhai accepts an
/// `ExternResult` as an opaque return value, so the host error would never
/// unwind at all, and the call would not be charged either. What holds the
/// line is a case per function in `tests::host_error_propagation`, which a new
/// one arrives with.
macro_rules! register_host_fn {
    ($engine:expr, $name:literal, |$($arg:ident: $ty:ty),+ $(,)?| $call:expr) => {
        $engine.register_fn($name, |$($arg: $ty),+| {
            // Charged before the call, so a run over its budget does the work
            // of none of the calls past it.
            host_calls::charge_call($name)?;
            adapt_host_call($name, $call)
        })
    };
}

pub struct RhaiEngine {
    config: RhaiEngineConfig,
}

impl Default for RhaiEngine {
    fn default() -> Self {
        Self::new()
    }
}

pub struct PresetVariables {
    pub ea_id: ActionHash,
    pub executor: AgentPubKey,
    pub executed_timestamp: Timestamp,
}

impl RhaiEngine {
    pub fn new() -> Self {
        Self::with_config(RhaiEngineConfig::default())
    }

    pub fn with_config(config: RhaiEngineConfig) -> Self {
        Self { config }
    }

    fn register_functions(engine: &mut Engine) {
        // Rhai's language core registers `sleep`, and on wasm32 the standard
        // library's `thread::sleep` panics, which traps validation instead of
        // failing it. A function registered on the engine is found before a
        // package one. `disable_symbol` would not do it: that reaches keywords
        // and operators, and `sleep` is an ordinary name.
        fn no_sleep() -> Result<(), Box<EvalAltResult>> {
            Err(rhai_runtime_error("sleep is not available to a script"))
        }
        engine.register_fn("sleep", |_seconds: INT| no_sleep());
        engine.register_fn("sleep", |_seconds: FLOAT| no_sleep());
        engine.register_fn("pad", memory::pad);
        // Deterministic functions: no host call, so they build their own rhai
        // error and the script may catch it.
        engine.register_fn("parse_float", parse_float);
        engine.register_fn("to_num", to_num);
        engine.register_fn("add_fuel", add_fuel);
        engine.register_fn("sub_fuel", sub_fuel);
        engine.register_fn("add_units", add_units);
        engine.register_fn("sub_units", sub_units);
        engine.register_fn("is_greater_than_eq", is_greater_than_eq);
        engine.register_fn("extract_indexes", extract_indexes);
        engine.register_fn("consume_allocations", consume_allocations);
        engine.register_fn("is_before", is_before);
        engine.register_fn("seconds_before", seconds_before);
        // Host-calling functions. Each returns `ExternResult`, so it cannot
        // build a rhai error at all: `register_host_fn!` is what turns one
        // into the right rhai error, in the one place that knows how.
        register_host_fn!(engine, "acceding_sort_allocation", |allocation: Array| {
            acceding_sort_allocation(allocation)
        });
        register_host_fn!(engine, "get_data_blob", |hash: String| get_data_blob(hash));
        register_host_fn!(engine, "get_spend_links_author", |hash: String| {
            get_spend_links_author(hash)
        });
        register_host_fn!(
            engine,
            "parse_record_to_parked_amount_and_source",
            |record: Map| parse_record_to_parked_amount_and_source(record)
        );
        register_host_fn!(engine, "hdi_verify_record_signature", |record: Map| {
            hdi_verify_record_signature(record)
        });
        register_host_fn!(
            engine,
            "hdi_verify_signature",
            |signer: String, signature: Array, data: Dynamic| hdi_verify_signature(
                signer, signature, data
            )
        );
        register_host_fn!(
            engine,
            "check_cool_down_period",
            |spend_link: String,
             agreement_id: String,
             executed_timestamp: String,
             cool_down_period: String,
             withdrawing_unit_index: String| check_cool_down_period(
                spend_link,
                agreement_id,
                executed_timestamp,
                cool_down_period,
                withdrawing_unit_index
            )
        );
        register_host_fn!(engine, "get_commitment", |hash: String| get_commitment(
            hash
        ));
        register_host_fn!(
            engine,
            "find_accept_or_reject_before_close",
            |commitment: String, close: String| find_accept_or_reject_before_close(
                commitment, close
            )
        );
        register_host_fn!(
            engine,
            "find_run_citing",
            |agreement: String, top: String, commitment: String| find_run_citing(
                agreement, top, commitment
            )
        );
        register_host_fn!(
            engine,
            "check_key_is_hash_of_record",
            |key: String, hash: String| check_key_is_hash_of_record(key, hash)
        );
        register_host_fn!(engine, "check_key_is_not_a_public_key", |key: String| {
            check_key_is_not_a_public_key(key)
        });
    }

    pub fn execute(
        &self,
        input: &serde_json::Value,
        code: Vec<u8>,
        preset_variables: Option<PresetVariables>,
    ) -> ExternResult<RhaiEngineOutput> {
        crate::info!("RAVE: Rhai engine execution started");
        // Before the size check, which serializes the whole input: serializing
        // recurses through it with no depth limit of its own. Each field on its
        // own, as the scope conversion takes them, so the input's root costs no
        // level and every entry point allows the same nesting.
        match input.as_object() {
            Some(fields) => {
                for value in fields.values() {
                    Self::check_json_depth(value, 0)?;
                }
            }
            None => Self::check_json_depth(input, 0)?,
        }
        let input_bytes = serialized_len(input)?;
        if input_bytes > self.config.max_script_size {
            return Err(wasm_error!(WasmErrorInner::Guest(
                RhaiError::InputTooLarge.to_string()
            )));
        }
        if code.len() as u64 > self.config.max_script_size {
            return Err(wasm_error!(WasmErrorInner::Guest(
                RhaiError::ScriptError("Script size limit exceeded".to_string()).to_string()
            )));
        }
        let mut engine = Engine::new();
        Self::register_functions(&mut engine);
        engine.set_max_expr_depths(
            self.config.max_recursion_depth as usize,
            self.config.max_recursion_depth as usize,
        );
        engine.set_max_operations(self.config.max_operations);
        engine.set_max_modules(0);
        engine.set_max_string_size(1024 * 1024);
        engine.set_max_array_size(MAX_ARRAY_SIZE);
        engine.set_max_map_size(MAX_MAP_SIZE);
        engine.set_max_call_levels(MAX_CALL_LEVELS);
        // No escape from the caps, but a script that builds its own source hides
        // what it does from anyone reviewing the template. Unlike `sleep` above,
        // `eval` is in rhai's reserved list, so the tokenizer emits it as a
        // reserved token and `disable_symbol` turns that into a lex error.
        engine.disable_symbol("eval");
        // Rhai counts nothing a function pointer holds, so pointers curried
        // into pointers nest past the array and map caps, and dropping them
        // recurses as deep. A closure's captures would do the same, which is why
        // this crate builds rhai with `no_closure`.
        engine.disable_symbol("curry");
        engine.on_progress(|_| memory::over_budget().then(memory::refusal_token));
        crate::trace!(
            "Rhai Engine Input: {input_bytes} bytes holding {}",
            InputNames(input)
        );
        let mut scope = Self::input_to_scope(input)?;
        if let Some(preset_variables) = preset_variables {
            scope.set_value("ea_id", preset_variables.ea_id.to_string());
            scope.set_value("executor_pub_key", preset_variables.executor.to_string());
            scope.set_value(
                "executed_timestamp",
                preset_variables.executed_timestamp.to_string(),
            );
        }
        // Parse and execute the code
        let code: String = rmp_serde::from_slice(&code).map_err(|e| {
            wasm_error!(WasmErrorInner::Guest(bounded_format!(
                "Unable to parse execution code: {e}"
            )))
        })?;

        let ast = match engine.compile(&code) {
            Ok(ast) => ast,
            Err(e) => {
                crate::warn!("RAVE: Rhai engine compilation error | error={:?}", e);
                let error_str = bounded_format!("{e}");
                if error_str.contains("execution timeout") {
                    return Err(wasm_error!(WasmErrorInner::Guest(
                        RhaiError::Timeout(Timestamp::from_micros(0)).to_string()
                    )));
                } else if error_str.contains("Expression exceeds maximum complexity") {
                    return Err(wasm_error!(WasmErrorInner::Guest(
                        RhaiError::RecursionDepthExceeded(self.config.max_recursion_depth)
                            .to_string()
                    )));
                } else if error_str.contains("Too many operations") {
                    return Err(wasm_error!(WasmErrorInner::Guest(
                        RhaiError::OperationLimitExceeded(self.config.max_operations).to_string()
                    )));
                }
                return Err(wasm_error!(WasmErrorInner::Guest(
                    RhaiError::SyntaxError(error_str).to_string()
                )));
            }
        };

        // Clear anything a previous run on this thread left behind.
        take_deferrable_host_error();
        host_calls::reset();
        memory::start_run();
        let (result, decode_refused) = under_one_budget(|| {
            let result = engine.eval_ast_with_scope::<Dynamic>(&mut scope, &ast);
            (result, bounded_value::refused())
        });
        let over_memory = memory::end_run();
        let refused = host_calls::refusal();
        // And hold nothing of this one: what a run read is worth keeping only
        // while it runs.
        host_calls::reset();
        // A fetch this node could not complete is not a verdict on the RAVE,
        // whatever the script went on to produce: rhai's array `sort` and
        // `dedup` discard a comparator's error and carry on. Hand the conductor
        // back the error it came from, so it defers and retries.
        if let Some(error) = take_deferrable_host_error() {
            return Err(error);
        }
        // Refused whatever the script went on to produce: rhai and a host function
        // reading per element both drop the error that ended the call.
        if let Some(error) = refused {
            return Err(error);
        }
        if decode_refused {
            return Err(wasm_error!(WasmErrorInner::Guest(
                RhaiError::DecodeLimitExceeded(MAX_KEY_BYTES_COMPARED).to_string()
            )));
        }
        if over_memory {
            crate::warn!(
                "RAVE: Rhai engine run refused for its memory | result={:?}",
                result
            );
            return Err(wasm_error!(WasmErrorInner::Guest(
                RhaiError::MemoryLimitExceeded(MAX_RUN_BYTES).to_string()
            )));
        }
        match result {
            Ok(output) => {
                crate::info!("RAVE: Rhai engine execution completed successfully");
                let json_output = Self::rhai_dynamic_to_json(output)?;
                RhaiEngineOutput::try_from(json_output)
                    .map_err(|e| wasm_error!(WasmErrorInner::Guest(bounded_format!("{e}"))))
            }
            Err(e) => {
                let error_str = bounded_format!("{e}");
                if error_str.contains("Too many modules imported") {
                    return Err(wasm_error!(WasmErrorInner::Guest(
                        RhaiError::ModuleImportError.to_string()
                    )));
                }

                Err(wasm_error!(WasmErrorInner::Guest(bounded_format!(
                    "Rhai Engine Execution Error: {e:?}"
                ))))
            }
        }
    }

    fn input_to_scope(input: &serde_json::Value) -> ExternResult<rhai::Scope<'_>> {
        let mut scope = rhai::Scope::new();
        if let Some(object) = input.as_object() {
            for (key, value) in object {
                scope.set_value(key.clone(), Self::json_to_rhai_dynamic_nested(value, 0)?);
            }
        }
        Ok(scope)
    }

    /// One level deeper, or the error a value too nested to convert returns.
    ///
    /// Every recursive step on either side of the conversion goes through here,
    /// so a value that would run the wasm stack out is a guest error and an
    /// `Invalid` verdict rather than a trap every validator repeats. Every
    /// caller here reaches it before copying or serializing the value, both of
    /// which recurse through the whole subtree.
    fn descend(depth: usize) -> ExternResult<usize> {
        if depth >= MAX_JSON_DEPTH {
            return Err(deterministic_error!(
                "Value is nested deeper than {MAX_JSON_DEPTH} levels"
            ));
        }
        Ok(depth + 1)
    }

    /// Refuses a value nested past [`MAX_JSON_DEPTH`] without recursing past
    /// that itself.
    fn check_json_depth(value: &Value, depth: usize) -> ExternResult<()> {
        match value {
            Value::Array(items) => {
                let depth = Self::descend(depth)?;
                for item in items {
                    Self::check_json_depth(item, depth)?;
                }
            }
            Value::Object(fields) => {
                let depth = Self::descend(depth)?;
                for field in fields.values() {
                    Self::check_json_depth(field, depth)?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn json_to_rhai_array(items: &[Value], depth: usize) -> ExternResult<Array> {
        let depth = Self::descend(depth)?;
        let mut rhai_array = Array::new();
        for item in items {
            rhai_array.push(Self::json_to_rhai_dynamic_nested(item, depth)?);
        }
        Ok(rhai_array)
    }

    fn json_to_rhai_dynamic(value: &Value) -> ExternResult<Dynamic> {
        Self::json_to_rhai_dynamic_nested(value, 0)
    }

    fn json_to_rhai_dynamic_nested(value: &Value, depth: usize) -> ExternResult<Dynamic> {
        Ok(match value {
            Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    Dynamic::from(i)
                } else if let Some(f) = n.as_f64() {
                    Dynamic::from(f)
                } else {
                    Dynamic::UNIT
                }
            }
            Value::String(s) => Dynamic::from(s.clone()),
            Value::Bool(b) => Dynamic::from(*b),
            Value::Array(items) => Dynamic::from(Self::json_to_rhai_array(items, depth)?),
            Value::Object(fields) => Dynamic::from(Self::json_to_rhai_map(fields, depth)?),
            _ => Dynamic::UNIT,
        })
    }

    fn json_to_rhai_map(fields: &JsonMap<String, Value>, depth: usize) -> ExternResult<rhai::Map> {
        let depth = Self::descend(depth)?;
        let mut rhai_map = rhai::Map::new();
        for (key, value) in fields {
            let dynamic_value = Self::json_to_rhai_dynamic_nested(value, depth)?;
            rhai_map.insert(key.clone().into(), dynamic_value);
        }
        Ok(rhai_map)
    }

    fn rhai_map_to_json(map: Map) -> ExternResult<Value> {
        under_one_budget(|| Self::rhai_map_fields_to_json(map, Self::descend(0)?))
    }

    /// A script's map keys are its own, so filling the JSON object is charged
    /// as decoding one is.
    fn rhai_map_fields_to_json(map: Map, depth: usize) -> ExternResult<Value> {
        let mut json_map = JsonMap::new();
        for (key, value) in map {
            bounded_value::charge(json_map.len(), &key)
                .map_err(|refused| deterministic_error!("{refused}"))?;
            json_map.insert(key.into(), Self::rhai_dynamic_to_json_nested(value, depth)?);
        }
        Ok(Value::Object(json_map))
    }

    /// The numeric variants are read from the value rather than matched by
    /// name: `Dynamic::type_name()` answers with rust's own name for them,
    /// `type_name::<INT>()` and `type_name::<FLOAT>()`, so the spelling follows
    /// rhai's width features and neither `"int"` nor `"float"` is ever
    /// produced. Naming them sends a float through `as_int()`, which fails on
    /// one, and every float then serializes as the same number.
    ///
    /// NaN and the infinities have no JSON number and become `Value::Null`, as
    /// does any type JSON cannot carry, so those do not round-trip.
    fn rhai_dynamic_to_json(value: Dynamic) -> ExternResult<Value> {
        under_one_budget(|| Self::rhai_dynamic_to_json_nested(value, 0))
    }

    fn rhai_dynamic_to_json_nested(value: Dynamic, depth: usize) -> ExternResult<Value> {
        if let Ok(i) = value.as_int() {
            return Ok(Value::Number(serde_json::Number::from(i)));
        }
        if let Ok(f) = value.as_float() {
            return Ok(serde_json::Number::from_f64(f)
                .map(Value::Number)
                .unwrap_or(Value::Null));
        }
        Ok(match value.type_name() {
            "bool" => value.as_bool().map(Value::Bool).unwrap_or(Value::Null),
            "string" => Value::String(value.cast::<String>()),
            "map" => {
                let depth = Self::descend(depth)?;
                Self::rhai_map_fields_to_json(value.cast::<Map>(), depth)?
            }
            "array" => {
                let depth = Self::descend(depth)?;
                let array = value.cast::<Vec<Dynamic>>();
                let mut json_array = Vec::with_capacity(array.len());
                for item in array {
                    json_array.push(Self::rhai_dynamic_to_json_nested(item, depth)?);
                }
                Value::Array(json_array)
            }
            _ => serde_json::json!({"unsupported_type": value.type_name()}),
        })
    }
}

fn serialized_len(value: &Value) -> ExternResult<u64> {
    struct Counted(u64);
    impl std::io::Write for Counted {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 += bytes.len() as u64;
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut counted = Counted(0);
    serde_json::to_writer(&mut counted, value)
        .map_err(|e| deterministic_error!("The input will not serialize: {e}"))?;
    Ok(counted.0)
}

/// The names an input holds, a level down where a field is a map as a RAVE's
/// two input maps are: `consumed_inputs.amount, inputs.receiver`.
struct InputNames<'a>(&'a Value);

impl fmt::Display for InputNames<'_> {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Some(fields) = self.0.as_object() else {
            return Ok(());
        };
        let mut separator = "";
        for (field, value) in fields {
            match value.as_object() {
                Some(names) => {
                    for name in names.keys() {
                        write!(out, "{separator}{field}.{name}")?;
                        separator = ", ";
                    }
                }
                None => {
                    write!(out, "{separator}{field}")?;
                    separator = ", ";
                }
            }
        }
        Ok(())
    }
}

pub struct RhaiEngineConfig {
    pub max_operations: u64,      // Enforced through Rhai's set_max_operations
    pub max_recursion_depth: u32, // Enforced through Rhai's set_max_expr_depths
    pub max_script_size: u64,     // Enforced through input validation
}

impl Default for RhaiEngineConfig {
    fn default() -> Self {
        Self {
            max_operations: 100000,
            max_recursion_depth: 32,
            max_script_size: 1024 * 1024, // 1MB
        }
    }
}

impl RhaiEngineConfig {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_max_operations(mut self, operations: usize) -> Self {
        self.max_operations = operations as u64;
        self
    }

    pub fn with_max_call_depth(mut self, depth: usize) -> Self {
        self.max_recursion_depth = depth as u32;
        self
    }

    pub fn with_max_script_size(mut self, size_bytes: usize) -> Self {
        self.max_script_size = size_bytes as u64;
        self
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct RhaiEngineOutput {
    pub output: RAVEOutput,
    // these links will only be removed from the initial inputs
    pub rejected_links: Vec<ProcessedLinks>,
    // these links will be deleted and removed from the initial inputs
    pub redacted_links: Vec<ProcessedLinks>,
}

impl TryFrom<Value> for RhaiEngineOutput {
    type Error = String;

    fn try_from(value: Value) -> Result<Self, Self::Error> {
        match value {
            Value::Object(map) => {
                // Defaulting an output that will not parse hides the mistake
                // rather than the value: a RAVE that also declares the default
                // matches it at Rule 1 and conserves trivially, while Rule 5
                // still records its inputs as spent, so the payer's parked links
                // and a one-time-run agreement are burned for no payment.
                let output = match map.get("output") {
                    Some(output) => RAVEOutput::try_from(output.clone())
                        .map_err(|e| bounded_format!("Failed to parse output: {e}"))?,
                    None => RAVEOutput::default(),
                };

                let rejected_links = if let Some(links) = map.get("rejected_links") {
                    links
                        .as_array()
                        .ok_or("rejected_links must be an array")?
                        .iter()
                        .map(ProcessedLinks::try_from)
                        .collect::<Result<Vec<ProcessedLinks>, String>>()
                        .map_err(|e| format!("Failed to parse rejected_links: {e}"))?
                } else {
                    vec![]
                };

                let redacted_links = if let Some(links) = map.get("redacted_links") {
                    links
                        .as_array()
                        .ok_or("redacted_links must be an array")?
                        .iter()
                        .map(ProcessedLinks::try_from)
                        .collect::<Result<Vec<ProcessedLinks>, String>>()
                        .map_err(|e| format!("Failed to parse redacted_links: {e}"))?
                } else {
                    vec![]
                };

                Ok(RhaiEngineOutput {
                    output,
                    rejected_links,
                    redacted_links,
                })
            }
            _ => Err("Expected JSON object for RhaiEngineOutput".to_string()),
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct ProcessedLinks {
    pub hash: ActionHashB64,
    reason: String,
}
impl TryFrom<&Value> for ProcessedLinks {
    type Error = String;

    fn try_from(value: &Value) -> Result<Self, Self::Error> {
        let hash_str = value
            .get("hash")
            .ok_or("ProcessedLinks missing required 'hash' field")?
            .as_str()
            .ok_or("ProcessedLinks 'hash' field must be a string")?;

        let action_hash = ActionHash::try_from(hash_str.to_string()).map_err(|e| {
            bounded_format!("Failed to parse hash as ActionHash: {e}: '{hash_str}'")
        })?;

        let reason = value
            .get("reason")
            .ok_or("ProcessedLinks missing required 'reason' field")?
            .as_str()
            .ok_or("ProcessedLinks 'reason' field must be a string")?
            .to_string();

        Ok(ProcessedLinks {
            hash: ActionHashB64::from(action_hash),
            reason,
        })
    }
}
