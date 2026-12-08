//! # JSON Schema Validator
//!
//! Validates a JSON instance against the subset of JSON Schema this platform
//! uses: `type`, either one name or a list of alternatives; `properties`,
//! `required` and `additionalProperties` on an object; `items`, `minItems`,
//! `maxItems` and `uniqueItems` on an array; `minLength`, `maxLength` and
//! `pattern` on a string; `minimum`, `maximum` and `multipleOf` on a number;
//! and `enum`, `const` and `anyOf` on a value of any type. `title`,
//! `description` and `$comment` describe a node. A schema holding any other
//! keyword, or one on a node whose type the check does not read it for, is
//! refused: it would promise what nothing enforces. There is no `$ref`, so a
//! schema cannot cycle.
//!
//! A property the schema admits but does not list as `required` also accepts
//! a null.
//! [`validate_rave_inputs`] reads each of a RAVE's inputs as the value it
//! records under `data`, and nothing else anywhere is unwrapped.
//!
//! ## Cost
//!
//! The schema is the code template author's and the instance is the RAVE
//! author's, so both are attacker-chosen. A check spends from a fixed budget
//! of steps and is invalid once it runs out, whatever the schema nests or the
//! instance holds. Each schema node and each value it visits is a step, a
//! name it looks up or a value it hashes or compares costs a step per few
//! bytes, and a string it matches costs its length times the size of the
//! pattern. A value is visited once however many names its type list repeats,
//! and once for each `anyOf` branch it is tried against.
//!
//! ## Example
//!
//! ```rust
//! use rave_engine::prelude::json_schema_validator::validate_json_schema;
//! use serde_json::json;
//!
//! let schema = json!({
//!     "type": "object",
//!     "properties": {
//!         "name": { "type": "string", "minLength": 3 },
//!         "age": { "type": "integer", "minimum": 0 }
//!     },
//!     "required": ["name", "age"]
//! });
//!
//! let valid_instance = json!({
//!     "name": "John",
//!     "age": 30
//! });
//!
//! assert!(validate_json_schema(&schema, &valid_instance).is_ok());
//! ```

use regex_automata::nfa::thompson::{
    self,
    pikevm::{Cache, PikeVM},
    State, WhichCaptures, NFA,
};
use regex_automata::util::look::Look;
use regex_syntax::ast::{self, Ast, Flag, GroupKind};
use serde_json::{Map, Number, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::hash::{Hash, Hasher};
mod test;

/// The steps one check may spend. Holochain meters a validation at 1e11 wasm
/// instructions and retries a trapped op forever, so past this a check is
/// invalid instead. No step measured costs more than about 500 of those
/// instructions, so this is about 5e9 of them.
const MAX_STEPS: u64 = 10_000_000;

/// The bytes of a name or string one step pays to look up or hash.
const BYTES_PER_STEP: usize = 2;

/// A pattern's weight times the bytes matched against it, per step: matching
/// costs at most that product, and a step visiting a value costs about as much
/// as this many of it.
const MATCH_WORK_PER_STEP: u64 = 4;

/// The steps compiling a pattern costs per unit of its weight. Translating a
/// Unicode class costs more than stepping the states it becomes.
const COMPILE_STEPS_PER_WEIGHT: u64 = 6;

/// The steps a pattern costs per byte of its text, whose parse its weight does
/// not show: a byte of groups nested two hundred deep costs about 6,000
/// metered instructions and adds no state.
const PATTERN_STEPS_PER_BYTE: u64 = 13;

const STEPS_PER_HASH: u64 = 2;

/// The keys of an object one step pays to compare a looked up name against.
const KEYS_PER_STEP: usize = 8;

/// How deep a schema may nest. The check recurses once a schema level, so this
/// bounds that recursion. Hashing for `uniqueItems` recurses through the
/// instance instead, which decoding caps at 1024 levels.
const MAX_SCHEMA_DEPTH: usize = 64;

const TYPE_NAMES: [&str; 8] = [
    "object", "array", "string", "integer", "number", "boolean", "null", "any",
];

const MAX_TYPE_NAMES: usize = TYPE_NAMES.len();

/// The keywords a check reads only once it knows a node's type, each with the
/// types it reads it for. A node holding one must name one of those types.
const TYPE_KEYWORDS: [(&str, &[&str]); 13] = [
    ("properties", &["object"]),
    ("required", &["object"]),
    ("additionalProperties", &["object"]),
    ("items", &["array"]),
    ("minItems", &["array"]),
    ("maxItems", &["array"]),
    ("uniqueItems", &["array"]),
    ("minLength", &["string"]),
    ("maxLength", &["string"]),
    ("pattern", &["string"]),
    ("minimum", &["number", "integer"]),
    ("maximum", &["number", "integer"]),
    ("multipleOf", &["number", "integer"]),
];

/// Codes or unit indexes, what an `enum` is for, fit well inside this.
const MAX_ENUM_MEMBERS: usize = 256;

/// As many as a type list may name, the other way a schema offers a value
/// alternatives.
const MAX_ANY_OF_BRANCHES: usize = 8;

const MAX_PATTERN_BYTES: usize = 1024;

/// The memory one pattern's automaton may take while it compiles, counted at
/// the platform's pointer width, so wasm32 admits about twice the states a
/// native build does.
const MAX_PATTERN_NFA_BYTES: usize = 256 * 1024;

/// Distinct patterns one schema may hold, each compiled once per check.
const MAX_COMPILED_PATTERNS: usize = 64;

/// Assertions that can hold inside a character. The PikeVM discards an empty
/// match that splits one and searches again from the next byte, so a string
/// whose only such matches are inside characters costs its length squared.
const SPLITTING_LOOKS: [Look; 3] = [
    Look::WordAsciiNegate,
    Look::WordStartHalfAscii,
    Look::WordEndHalfAscii,
];

/// A compiled pattern, matched by the PikeVM, whose worst case is every state
/// stepped on every byte, which is what a check is charged. The `regex`
/// crate's faster engines fall back to this one on the patterns they cannot
/// run, so charging less would leave exactly those uncharged.
struct Pattern {
    automaton: PikeVM,
    cache: Cache,
    weight: u64,
}

/// Counts pattern compilations, so a test can tell one from ten thousand.
#[cfg(test)]
pub(crate) mod compiles {
    use std::cell::Cell;

    thread_local! {
        static COUNT: Cell<usize> = const { Cell::new(0) };
    }

    pub(crate) fn count() {
        COUNT.with(|count| count.set(count.get() + 1));
    }

    /// The count since the last call, on this thread.
    pub(crate) fn take() -> usize {
        COUNT.with(|count| count.replace(0))
    }
}

/// Counts matches run, so a test can tell a charge made before one from a
/// charge made after it.
#[cfg(test)]
pub(crate) mod matches {
    use std::cell::Cell;

    thread_local! {
        static COUNT: Cell<usize> = const { Cell::new(0) };
    }

    pub(crate) fn count() {
        COUNT.with(|count| count.set(count.get() + 1));
    }

    pub(crate) fn take() -> usize {
        COUNT.with(|count| count.replace(0))
    }
}

/// Makes every item hash alike, so a test can fill one bucket without finding
/// a 64-bit collision.
#[cfg(test)]
pub(crate) mod collide {
    use std::cell::Cell;

    thread_local! {
        static ALL: Cell<bool> = const { Cell::new(false) };
    }

    pub(crate) fn set(all: bool) {
        ALL.with(|cell| cell.set(all));
    }

    pub(crate) fn all() -> bool {
        ALL.with(Cell::get)
    }
}

/// The steps the last check on this thread spent, so a test can tell a walk
/// from a blow-up without timing one.
#[cfg(test)]
pub(crate) mod spent {
    use std::cell::Cell;

    thread_local! {
        static LAST: Cell<u64> = const { Cell::new(0) };
    }

    pub(crate) fn record(steps: u64) {
        LAST.with(|last| last.set(steps));
    }

    pub(crate) fn last() -> u64 {
        LAST.with(Cell::get)
    }
}

/// Where an instance fails its schema, and why.
///
/// Neither half carries the instance beyond a number it failed on, or the
/// name of a property the schema does not list, cut at `MAX_DETAIL_BYTES`: a
/// RAVE's inputs are the executor's to size, and every node that validates
/// them builds this.
#[derive(Debug, Clone, PartialEq)]
pub struct SchemaMismatch {
    path: Vec<String>,
    reason: String,
    over_budget: bool,
}

impl SchemaMismatch {
    /// The property names and array positions from the root to the value that
    /// failed, or to the required property that is absent.
    pub fn path(&self) -> &[String] {
        &self.path
    }

    pub fn reason(&self) -> &str {
        &self.reason
    }

    /// Whether the check ran out of steps here rather than finding a mismatch.
    pub fn is_over_budget(&self) -> bool {
        self.over_budget
    }

    /// The mismatch, one step further from the root. The descent unwinds
    /// innermost first, so the path is built backwards and turned round once
    /// it reaches the root.
    fn under(mut self, step: impl fmt::Display) -> Self {
        self.path.push(bounded_format!("{step}"));
        self
    }
}

impl From<String> for SchemaMismatch {
    fn from(reason: String) -> Self {
        Self {
            path: Vec::new(),
            reason,
            over_budget: false,
        }
    }
}

impl fmt::Display for SchemaMismatch {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut separator = "";
        for step in &self.path {
            write!(out, "{separator}{step}")?;
            separator = ".";
        }
        if !self.path.is_empty() {
            out.write_str(": ")?;
        }
        out.write_str(&self.reason)
    }
}

#[derive(Clone, Copy)]
enum Segment<'s> {
    Keyword(&'static str),
    Name(&'s str),
    Index(usize),
}

/// A node's place in its schema as a JSON Pointer after `#`, such as
/// `#/properties/a`.
struct Location<'a, 's>(&'a [Segment<'s>]);

impl fmt::Display for Location<'_, '_> {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("#")?;
        for segment in self.0 {
            out.write_str("/")?;
            match segment {
                Segment::Keyword(keyword) => out.write_str(keyword)?,
                Segment::Index(at) => write!(out, "{at}")?,
                Segment::Name(name) => {
                    out.write_str(&name.replace('~', "~0").replace('/', "~1"))?
                }
            }
        }
        Ok(())
    }
}

/// Validates a JSON instance against a JSON schema, checking the schema first.
///
/// Returns the [`SchemaMismatch`] that says where and why the instance fails,
/// or why the schema cannot be checked against, or that the check ran out of
/// steps.
///
/// # Examples
///
/// ```rust
/// use rave_engine::prelude::json_schema_validator::validate_json_schema;
/// use serde_json::json;
///
/// let schema = json!({
///     "type": "object",
///     "properties": {
///         "name": { "type": "string" },
///         "age": { "type": "integer" }
///     },
///     "required": ["name", "age"]
/// });
///
/// let valid_instance = json!({
///     "name": "John",
///     "age": 30
/// });
///
/// assert!(validate_json_schema(&schema, &valid_instance).is_ok());
/// ```
pub fn validate_json_schema(schema: &Value, instance: &Value) -> Result<(), SchemaMismatch> {
    check(schema, instance, Recorded::Plain)
}

/// Validates a RAVE's inputs, as `From<&RAVEInput>` roots them, against its
/// code template's input signature.
///
/// Each input the signature names in `consumed_inputs` and `inputs` is checked
/// as the value it records under `data`, and a list of them entry by entry.
/// Nothing else is unwrapped, so no record the executor adds can stand in for
/// the map that holds it.
pub fn validate_rave_inputs(signature: &Value, inputs: &Value) -> Result<(), SchemaMismatch> {
    check(signature, inputs, Recorded::Root)
}

fn check(schema: &Value, instance: &Value, at: Recorded) -> Result<(), SchemaMismatch> {
    let mut checker = Checker::new();
    let verdict = checker
        .prepare(schema)
        .map_err(SchemaMismatch::from)
        .and_then(|()| checker.validate_instance(schema, instance, false, at));
    #[cfg(test)]
    spent::record(MAX_STEPS - checker.steps_left);
    verdict.map_err(|mut mismatch| {
        mismatch.path.reverse();
        mismatch.over_budget = checker.ran_out;
        mismatch
    })
}

/// Checks that a schema can be checked against:
/// - its root names one supported type, an object root lists its
///   `properties` and an array root its `items`;
/// - every node is an object holding only keywords the check knows, each
///   in the shape the check reads it;
/// - every node names only supported types, and holds a keyword a type is
///   checked by only when it names a type that reads it;
/// - every number in an `enum` or a `const` is a 64-bit integer, not a float
///   such as `1.0`;
/// - every node stays inside the bounds a check holds a schema to.
///
/// A refusal names the node it comes from as a JSON Pointer after `#`.
///
/// # Examples
///
/// ```
/// use serde_json::json;
/// use rave_engine::prelude::json_schema_validator::is_valid_schema;
///
/// let valid_schema = json!({
///     "type": "object",
///     "properties": {
///         "name": { "type": "string" }
///     }
/// });
///
/// assert!(is_valid_schema(&valid_schema).is_ok());
/// ```
pub fn is_valid_schema(schema: &Value) -> Result<(), String> {
    Checker::new().prepare(schema)
}

/// Where a walk stands in a RAVE's recorded inputs, which hold each input as
/// `{"data": <value>}` or a list of those. Everywhere else, and under `data`,
/// a value is itself.
#[derive(Clone, Copy)]
enum Recorded {
    Plain,
    /// The root, holding the `consumed_inputs` and `inputs` maps.
    Root,
    /// One of those two maps.
    Map,
    /// One input: a recorded entry, or a list of them.
    Input,
    /// One entry of a list.
    ListEntry,
}

impl Recorded {
    fn below_property(self) -> Self {
        match self {
            Recorded::Root => Recorded::Map,
            Recorded::Map => Recorded::Input,
            _ => Recorded::Plain,
        }
    }

    fn below_item(self) -> Self {
        match self {
            Recorded::Input => Recorded::ListEntry,
            _ => Recorded::Plain,
        }
    }

    /// The value the schema describes here: an entry's `data` in place of the
    /// entry.
    fn unwrap(self, value: &Value) -> Result<(&Value, Self), String> {
        match self {
            Recorded::Input if value.is_array() => Ok((value, self)),
            Recorded::Input | Recorded::ListEntry => value
                .get("data")
                .map(|data| (data, Recorded::Plain))
                .ok_or_else(|| "Expected an input recorded as {\"data\": <value>}".to_string()),
            _ => Ok((value, self)),
        }
    }
}

struct Checker {
    steps_left: u64,
    ran_out: bool,
    patterns: Vec<Pattern>,
    /// The compiled pattern of each schema node holding one, by the node's
    /// address, so matching a string compares no pattern text.
    pattern_at: BTreeMap<*const Value, usize>,
}

impl Checker {
    fn new() -> Self {
        Checker {
            steps_left: MAX_STEPS,
            ran_out: false,
            patterns: Vec::new(),
            pattern_at: BTreeMap::new(),
        }
    }

    /// Walks the whole schema once, refusing what [`is_valid_schema`] lists,
    /// and compiles each distinct pattern in it.
    fn prepare(&mut self, schema: &Value) -> Result<(), String> {
        match schema.get("type") {
            Some(Value::String(type_name)) => match type_name.as_str() {
                "object" if schema.get("properties").is_none() => {
                    return Err("Object schema must contain 'properties', at #".to_string())
                }
                "array" if schema.get("items").is_none() => {
                    return Err("Array schema must contain 'items', at #".to_string())
                }
                _ => {}
            },
            Some(_) => return Err("'type' in schema must be a string, at #".to_string()),
            None => return Err("Schema must contain a 'type', at #".to_string()),
        }
        self.prepare_node(schema, 1, &mut Vec::new(), &mut BTreeMap::new())
    }

    /// Refuses a type the check does not know, and a keyword no type the node
    /// names is read for. A type list naming `any` admits a value before any
    /// keyword is read.
    fn prepare_type(node: &Value) -> Result<(), String> {
        let names: Vec<&str> = match node.get("type") {
            None => Vec::new(),
            Some(Value::String(type_name)) => vec![type_name],
            Some(Value::Array(type_names)) => {
                if type_names.is_empty() {
                    return Err("A type list must name a type".to_string());
                }
                if type_names.len() > MAX_TYPE_NAMES {
                    return Err(format!("A type list may name {MAX_TYPE_NAMES} types"));
                }
                type_names
                    .iter()
                    .map(|type_name| {
                        type_name
                            .as_str()
                            .ok_or_else(|| "A type list may hold only type names".to_string())
                    })
                    .collect::<Result<_, _>>()?
            }
            Some(_) => {
                return Err("'type' in schema must be a type name or a list of them".to_string())
            }
        };
        if let Some(unknown) = names.iter().find(|name| !TYPE_NAMES.contains(name)) {
            return Err(bounded_format!("Unsupported schema type: {unknown}"));
        }
        let unread = TYPE_KEYWORDS.iter().find(|(keyword, read_for)| {
            node.get(keyword).is_some()
                && (names.contains(&"any") || !names.iter().any(|name| read_for.contains(name)))
        });
        match unread {
            None => Ok(()),
            Some((keyword, _)) if names.is_empty() => Err(format!(
                "A schema node with '{keyword}' must contain a 'type'"
            )),
            Some((keyword, _)) => Err(format!(
                "Schema keyword '{keyword}' is not read on a node of type '{}'",
                names.join("' or '")
            )),
        }
    }

    fn prepare_node<'s>(
        &mut self,
        node: &'s Value,
        depth: usize,
        path: &mut Vec<Segment<'s>>,
        compiled: &mut BTreeMap<&'s str, usize>,
    ) -> Result<(), String> {
        self.prepare_one_node(node, depth, compiled)
            .map_err(|reason| bounded_format!("{reason}, at {}", Location(path)))?;
        if let Some(properties) = node.get("properties").and_then(Value::as_object) {
            for (name, property) in properties {
                let segments = [Segment::Keyword("properties"), Segment::Name(name)];
                self.prepare_child(property, depth, path, &segments, compiled)?;
            }
        }
        for keyword in ["items", "additionalProperties"] {
            if let Some(child) = node.get(keyword).filter(|child| child.is_object()) {
                self.prepare_child(child, depth, path, &[Segment::Keyword(keyword)], compiled)?;
            }
        }
        if let Some(branches) = node.get("anyOf").and_then(Value::as_array) {
            for (at, branch) in branches.iter().enumerate() {
                let segments = [Segment::Keyword("anyOf"), Segment::Index(at)];
                self.prepare_child(branch, depth, path, &segments, compiled)?;
            }
        }
        Ok(())
    }

    fn prepare_child<'s>(
        &mut self,
        child: &'s Value,
        depth: usize,
        path: &mut Vec<Segment<'s>>,
        segments: &[Segment<'s>],
        compiled: &mut BTreeMap<&'s str, usize>,
    ) -> Result<(), String> {
        let parent = path.len();
        path.extend_from_slice(segments);
        self.prepare_node(child, depth + 1, path, compiled)?;
        path.truncate(parent);
        Ok(())
    }

    /// Checks what `node` holds itself, and compiles its pattern.
    fn prepare_one_node<'s>(
        &mut self,
        node: &'s Value,
        depth: usize,
        compiled: &mut BTreeMap<&'s str, usize>,
    ) -> Result<(), String> {
        self.spend(1)?;
        if depth > MAX_SCHEMA_DEPTH {
            return Err(format!("A schema may nest {MAX_SCHEMA_DEPTH} levels deep"));
        }
        let Some(keywords) = node.as_object() else {
            return Err("A schema node must be an object".to_string());
        };
        for (keyword, value) in keywords {
            self.spend_on(keyword)?;
            self.prepare_keyword(keyword, value)?;
        }
        Self::prepare_type(node)?;
        if let Some(pattern) = node.get("pattern").and_then(Value::as_str) {
            if pattern.len() > MAX_PATTERN_BYTES {
                return Err(format!("A pattern may be {MAX_PATTERN_BYTES} bytes long"));
            }
            self.spend(1 + pattern.len() as u64 * PATTERN_STEPS_PER_BYTE)?;
            let index = match compiled.get(pattern) {
                Some(&index) => index,
                None => {
                    let index = self.compile(pattern)?;
                    compiled.insert(pattern, index);
                    index
                }
            };
            self.pattern_at.insert(std::ptr::from_ref(node), index);
        }
        Ok(())
    }

    /// Refuses an unknown keyword, or a value of the wrong shape for its
    /// keyword.
    fn prepare_keyword(&mut self, keyword: &str, value: &Value) -> Result<(), String> {
        let (fits, expected) = match keyword {
            // `prepare_type` checks `type`.
            "type" => return Ok(()),
            "const" => return self.prepare_literal(keyword, value),
            "properties" => {
                for name in value
                    .as_object()
                    .into_iter()
                    .flat_map(|properties| properties.keys())
                {
                    self.spend_on(name)?;
                }
                (value.is_object(), "an object of schemas")
            }
            "required" => {
                let names = value.as_array();
                self.spend(names.map_or(0, Vec::len) as u64)?;
                let fits = names.is_some_and(|names| names.iter().all(Value::is_string));
                (fits, "a list of property names")
            }
            "additionalProperties" => (
                value.is_object() || value.is_boolean(),
                "a schema or a boolean",
            ),
            "items" => (value.is_object(), "a schema"),
            "minItems" | "maxItems" | "minLength" | "maxLength" => {
                (value.is_u64(), "a whole number no less than zero")
            }
            "uniqueItems" => (value.is_boolean(), "a boolean"),
            "pattern" | "title" | "description" | "$comment" => (value.is_string(), "a string"),
            "minimum" | "maximum" => (value.is_number(), "a number"),
            "multipleOf" => (
                value.as_f64().is_some_and(|divisor| divisor > 0.0),
                "a number above zero",
            ),
            "enum" => match value.as_array() {
                Some(members) if members.len() > MAX_ENUM_MEMBERS => {
                    return Err(format!(
                        "Schema keyword 'enum' may list {MAX_ENUM_MEMBERS} values"
                    ))
                }
                Some(members) if !members.is_empty() => {
                    return self.prepare_literal(keyword, value)
                }
                _ => (false, "a list of at least one value"),
            },
            "anyOf" => match value.as_array() {
                Some(branches) if branches.len() > MAX_ANY_OF_BRANCHES => {
                    return Err(format!(
                        "Schema keyword 'anyOf' may hold {MAX_ANY_OF_BRANCHES} schemas"
                    ))
                }
                branches => (
                    branches.is_some_and(|branches| !branches.is_empty()),
                    "a list of at least one schema",
                ),
            },
            _ => {
                return Err(bounded_format!(
                    "The check reads no schema keyword '{keyword}'"
                ))
            }
        };
        if !fits {
            return Err(format!("Schema keyword '{keyword}' must be {expected}"));
        }
        Ok(())
    }

    /// Refuses a literal holding a number serde_json does not hold as an
    /// integer: a float literal would match every decimal that rounds to it,
    /// so `0.1` would match `0.10000000000000001`.
    fn prepare_literal(&mut self, keyword: &str, literal: &Value) -> Result<(), String> {
        let mut pending = vec![literal];
        while let Some(value) = pending.pop() {
            self.spend(1)?;
            match value {
                Value::Number(number) if integer(number).is_none() => {
                    return Err(format!(
                        "Schema keyword '{keyword}' may hold a number only as a 64-bit integer"
                    ))
                }
                Value::Array(items) => pending.extend(items),
                Value::Object(entries) => pending.extend(entries.values()),
                _ => {}
            }
        }
        Ok(())
    }

    fn compile(&mut self, pattern: &str) -> Result<usize, String> {
        if self.patterns.len() >= MAX_COMPILED_PATTERNS {
            return Err(format!(
                "A schema may match against {MAX_COMPILED_PATTERNS} distinct patterns"
            ));
        }
        if is_case_insensitive(pattern)? {
            return Err("A pattern may not match regardless of case".to_string());
        }
        let automaton = PikeVM::builder()
            .thompson(
                thompson::Config::new()
                    .nfa_size_limit(Some(MAX_PATTERN_NFA_BYTES))
                    // A match reads no capture, and each group would add two
                    // slots per state to the cache, which nothing here charges.
                    .which_captures(WhichCaptures::Implicit),
            )
            .build(pattern)
            .map_err(|e| bounded_format!("Invalid regex pattern: {e}"))?;
        #[cfg(test)]
        compiles::count();
        let looks = automaton.get_nfa().look_set_any();
        if SPLITTING_LOOKS.into_iter().any(|look| looks.contains(look)) {
            return Err(
                "A pattern may not assert an ASCII word boundary's absence or half of one"
                    .to_string(),
            );
        }
        let weight = weight_of(automaton.get_nfa());
        self.spend(weight * COMPILE_STEPS_PER_WEIGHT)?;
        let cache = automaton.create_cache();
        self.patterns.push(Pattern {
            automaton,
            cache,
            weight,
        });
        Ok(self.patterns.len() - 1)
    }

    /// Spends `steps`, or all that is left and fails. Nothing is left after a
    /// failure, so no later step can succeed.
    fn spend(&mut self, steps: u64) -> Result<(), String> {
        match self.steps_left.checked_sub(steps) {
            Some(left) => {
                self.steps_left = left;
                Ok(())
            }
            None => {
                self.steps_left = 0;
                self.ran_out = true;
                Err(format!("The check needs more than its {MAX_STEPS} steps"))
            }
        }
    }

    fn spend_on(&mut self, name: &str) -> Result<(), String> {
        self.spend(1 + (name.len() / BYTES_PER_STEP) as u64)
    }

    /// What looking a name up in `object` can cost: an author can make every
    /// key there collide (see [`crate::types::bounded_value`]), so the lookup
    /// compares the name against each of them.
    fn spend_on_lookup(&mut self, object: &Map<String, Value>) -> Result<(), String> {
        self.spend((object.len() / KEYS_PER_STEP) as u64)
    }

    /// `allow_null` is set for a property the schema does not list as
    /// `required`, which may carry a null in place of its value.
    fn validate_instance(
        &mut self,
        schema: &Value,
        value: &Value,
        allow_null: bool,
        at: Recorded,
    ) -> Result<(), SchemaMismatch> {
        self.spend(1)?;
        if let (Recorded::Input | Recorded::ListEntry, Some(entry)) = (at, value.as_object()) {
            self.spend_on_lookup(entry)?;
        }
        let (value, at) = at.unwrap(value)?;
        if allow_null && value.is_null() {
            return Ok(());
        }
        self.validate_value(schema, value, at)
    }

    /// Checks `value`, already unwrapped, against `schema`.
    fn validate_value(
        &mut self,
        schema: &Value,
        value: &Value,
        at: Recorded,
    ) -> Result<(), SchemaMismatch> {
        match schema.get("type") {
            Some(Value::String(type_name)) => self.validate_as(schema, value, type_name, at)?,
            Some(Value::Array(type_names)) => {
                self.validate_as_any(schema, value, type_names, at)?
            }
            // `prepare` admits a node with no type only when it holds none of
            // `TYPE_KEYWORDS`, and refuses a type of any other shape.
            _ => {}
        }
        if let Some(fixed) = schema.get("const") {
            if !self.equal(value, fixed)? {
                return Err("Value is not the one the schema's const names"
                    .to_string()
                    .into());
            }
        }
        if let Some(members) = schema.get("enum").and_then(Value::as_array) {
            if !self.is_among(value, members)? {
                return Err("Value is not one the schema's enum lists"
                    .to_string()
                    .into());
            }
        }
        if let Some(branches) = schema.get("anyOf").and_then(Value::as_array) {
            self.validate_any_of(value, branches, at)?;
        }
        Ok(())
    }

    fn validate_any_of(
        &mut self,
        value: &Value,
        branches: &[Value],
        at: Recorded,
    ) -> Result<(), SchemaMismatch> {
        for branch in branches {
            self.spend(1)?;
            match self.validate_value(branch, value, at) {
                Ok(()) => return Ok(()),
                Err(mismatch) if self.ran_out => return Err(mismatch),
                Err(_) => {}
            }
        }
        Err("Value matches no branch of the schema's anyOf"
            .to_string()
            .into())
    }

    fn is_among(&mut self, value: &Value, members: &[Value]) -> Result<bool, String> {
        for member in members {
            if self.equal(value, member)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether a value is a schema's literal: a number as [`same_number`]
    /// compares it.
    fn equal(&mut self, value: &Value, literal: &Value) -> Result<bool, String> {
        self.same(value, literal, same_number)
    }

    /// Whether two values are alike, a number as `numbers` compares it and an
    /// object whatever order its keys come in. Each value compared is a step,
    /// each string or key a step per few bytes, and each key looked up what
    /// [`Self::spend_on_lookup`] charges, all before it is read.
    fn same(
        &mut self,
        value: &Value,
        other: &Value,
        numbers: fn(&Number, &Number) -> bool,
    ) -> Result<bool, String> {
        self.spend(1)?;
        let mut pending = vec![(value, other)];
        while let Some(pair) = pending.pop() {
            match pair {
                (Value::Null, Value::Null) => {}
                (Value::Bool(value), Value::Bool(other)) if value == other => {}
                (Value::Number(value), Value::Number(other)) if numbers(value, other) => {}
                (Value::String(value), Value::String(other)) if value.len() == other.len() => {
                    self.spend_on(value)?;
                    if value != other {
                        return Ok(false);
                    }
                }
                (Value::Array(values), Value::Array(others)) if values.len() == others.len() => {
                    self.spend(values.len() as u64)?;
                    pending.extend(values.iter().zip(others));
                }
                (Value::Object(entries), Value::Object(others))
                    if entries.len() == others.len() =>
                {
                    for (key, entry) in entries {
                        self.spend_on(key)?;
                        self.spend_on_lookup(others)?;
                        let Some(other) = others.get(key) else {
                            return Ok(false);
                        };
                        pending.push((entry, other));
                    }
                }
                _ => return Ok(false),
            }
        }
        Ok(true)
    }

    /// A type list admits a value one of its types does. Only `any` and the
    /// names of the value's own kind can, so the value is checked once per
    /// distinct one of those rather than walked once per name.
    fn validate_as_any(
        &mut self,
        schema: &Value,
        value: &Value,
        type_names: &[Value],
        at: Recorded,
    ) -> Result<(), SchemaMismatch> {
        let names = || type_names.iter().filter_map(Value::as_str);
        if names().any(|name| name == "any") {
            return Ok(());
        }
        let mut tried: Vec<&str> = Vec::new();
        let mut refusal = None;
        for name in names().filter(|name| is_kind_of(name, value)) {
            if tried.contains(&name) {
                continue;
            }
            tried.push(name);
            match self.validate_as(schema, value, name, at) {
                Ok(()) => return Ok(()),
                Err(mismatch) if self.ran_out => return Err(mismatch),
                Err(mismatch) => refusal = Some(mismatch),
            }
        }
        Err(refusal.unwrap_or_else(|| {
            bounded_format!(
                "Value does not match any of the allowed types: {}",
                names().collect::<Vec<_>>().join(", ")
            )
            .into()
        }))
    }

    fn validate_as(
        &mut self,
        schema: &Value,
        value: &Value,
        type_name: &str,
        at: Recorded,
    ) -> Result<(), SchemaMismatch> {
        match type_name {
            "object" => self.validate_object(schema, value, at),
            "array" => self.validate_array(schema, value, at),
            "string" => Ok(self.validate_string(schema, value)?),
            "number" => Ok(validate_number(schema, value)?),
            "integer" => Ok(validate_integer(schema, value)?),
            "boolean" => Ok(validate_boolean(value)?),
            "null" => Ok(validate_null(value)?),
            "any" => Ok(()),
            _ => Err(bounded_format!("Unsupported type: {type_name}").into()),
        }
    }

    fn validate_object(
        &mut self,
        schema: &Value,
        value: &Value,
        at: Recorded,
    ) -> Result<(), SchemaMismatch> {
        let Some(object) = value.as_object() else {
            return Err("Expected object value".to_string().into());
        };

        let mut required = BTreeSet::new();
        for entry in schema
            .get("required")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let name = entry.as_str();
            self.spend_on(name.unwrap_or_default())?;
            let Some(name) = name else { continue };
            self.spend_on_lookup(object)?;
            if !object.contains_key(name) {
                return Err(SchemaMismatch::from("Missing required field".to_string()).under(name));
            }
            required.insert(name);
        }

        let listed = schema.get("properties").and_then(Value::as_object);
        for (name, property) in listed.into_iter().flatten() {
            self.spend_on(name)?;
            self.spend_on_lookup(object)?;
            if let Some(entry) = object.get(name) {
                let allow_null = !required.contains(name.as_str());
                self.validate_instance(property, entry, allow_null, at.below_property())
                    .map_err(|mismatch| mismatch.under(name))?;
            }
        }

        let additional = match schema.get("additionalProperties") {
            None | Some(Value::Bool(true)) => return Ok(()),
            Some(additional) => additional,
        };
        for (name, entry) in object {
            self.spend_on(name)?;
            if let Some(listed) = listed {
                self.spend_on_lookup(listed)?;
                if listed.contains_key(name) {
                    continue;
                }
            }
            if additional.is_boolean() {
                return Err(
                    SchemaMismatch::from("Property the schema does not list".to_string())
                        .under(name),
                );
            }
            let allow_null = !required.contains(name.as_str());
            self.validate_instance(additional, entry, allow_null, at.below_property())
                .map_err(|mismatch| mismatch.under(name))?;
        }
        Ok(())
    }

    fn validate_array(
        &mut self,
        schema: &Value,
        value: &Value,
        at: Recorded,
    ) -> Result<(), SchemaMismatch> {
        let Some(array) = value.as_array() else {
            return Err("Expected array value".to_string().into());
        };

        if let Some(min_items) = schema.get("minItems").and_then(|m| m.as_u64()) {
            if (array.len() as u64) < min_items {
                return Err(format!(
                    "Array length {} is less than minItems {}",
                    array.len(),
                    min_items
                )
                .into());
            }
        }

        if let Some(max_items) = schema.get("maxItems").and_then(|m| m.as_u64()) {
            if array.len() as u64 > max_items {
                return Err(format!(
                    "Array length {} is greater than maxItems {}",
                    array.len(),
                    max_items
                )
                .into());
            }
        }

        if schema.get("uniqueItems").and_then(Value::as_bool) == Some(true) {
            self.refuse_duplicates(array)?;
        }

        if let Some(items_schema) = schema.get("items") {
            for (position, item) in array.iter().enumerate() {
                self.validate_instance(items_schema, item, false, at.below_item())
                    .map_err(|mismatch| mismatch.under(position))?;
            }
        }

        Ok(())
    }

    /// Refuses an array holding the same item twice, naming both positions.
    ///
    /// Items are bucketed by hash and compared inside a bucket, so the cost is
    /// linear in the array rather than quadratic. A comparison stays the judge
    /// because `serde_json` may be built to preserve an object's key order,
    /// which makes neither a string form nor a byte form canonical.
    ///
    /// Each comparison is charged as it reads. Different items share a bucket
    /// only when their hashes collide, but a container's hash is built from its
    /// members' hashes, so one colliding pair of members makes as many
    /// colliding containers as there are ways to arrange them.
    fn refuse_duplicates(&mut self, array: &[Value]) -> Result<(), String> {
        let mut buckets: BTreeMap<u64, Vec<usize>> = BTreeMap::new();
        for (position, item) in array.iter().enumerate() {
            let hash = self.hash_of(item)?;
            #[cfg(test)]
            let hash = if collide::all() { 0 } else { hash };
            let bucket = buckets.entry(hash).or_default();
            for &first in bucket.iter() {
                if self.same(&array[first], item, Number::eq)? {
                    return Err(format!(
                        "Array contains duplicate items at positions {first} and {position}"
                    ));
                }
            }
            bucket.push(position);
        }
        Ok(())
    }

    /// A hash of a JSON value that two equal values always agree on, whatever
    /// order an object's keys are held in. A nested `uniqueItems` hashes what
    /// sits under it again, so each value hashed is charged.
    fn hash_of(&mut self, value: &Value) -> Result<u64, String> {
        self.spend(STEPS_PER_HASH)?;
        let mut hasher = DefaultHasher::new();
        match value {
            Value::Null => 0u8.hash(&mut hasher),
            Value::Bool(boolean) => (1u8, boolean).hash(&mut hasher),
            // `Number`'s own `Hash` is what agrees with its `==`: it folds the two
            // representations of zero together, where the text of `-0.0` and `0.0`
            // does not.
            Value::Number(number) => (2u8, number).hash(&mut hasher),
            Value::String(string) => {
                self.spend_on(string)?;
                (3u8, string).hash(&mut hasher)
            }
            Value::Array(items) => {
                (4u8, items.len()).hash(&mut hasher);
                for item in items {
                    self.hash_of(item)?.hash(&mut hasher);
                }
            }
            Value::Object(entries) => {
                // Sorted, so the hash does not depend on the order the keys come
                // in. Xor would not depend on it either, but it is linear: an
                // attacker who wants many objects in one bucket can solve for
                // them, and the bucket is where the comparisons are.
                let mut hashed = Vec::with_capacity(entries.len());
                for (key, entry) in entries {
                    self.spend_on(key)?;
                    let mut entry_hasher = DefaultHasher::new();
                    (key, self.hash_of(entry)?).hash(&mut entry_hasher);
                    hashed.push(entry_hasher.finish());
                }
                hashed.sort_unstable();
                (5u8, hashed).hash(&mut hasher);
            }
        }
        Ok(hasher.finish())
    }

    fn validate_string(&mut self, schema: &Value, value: &Value) -> Result<(), String> {
        let Some(string) = value.as_str() else {
            return Err("Expected string value".to_string());
        };

        if let Some(min_length) = schema.get("minLength").and_then(|m| m.as_u64()) {
            if (string.len() as u64) < min_length {
                return Err(format!(
                    "String length {} is less than minLength {}",
                    string.len(),
                    min_length
                ));
            }
        }

        if let Some(max_length) = schema.get("maxLength").and_then(|m| m.as_u64()) {
            if string.len() as u64 > max_length {
                return Err(format!(
                    "String length {} is greater than maxLength {}",
                    string.len(),
                    max_length
                ));
            }
        }

        if let Some(pattern) = schema.get("pattern").and_then(Value::as_str) {
            let index = *self
                .pattern_at
                .get(&std::ptr::from_ref(schema))
                .ok_or("The schema's pattern was not compiled")?;
            let work = self.patterns[index].weight * (string.len() as u64 + 1);
            self.spend(work.div_ceil(MATCH_WORK_PER_STEP))?;
            #[cfg(test)]
            matches::count();
            let Pattern {
                automaton, cache, ..
            } = &mut self.patterns[index];
            if !automaton.is_match(cache, string) {
                return Err(bounded_format!("String does not match pattern: {pattern}"));
            }
        }

        Ok(())
    }
}

/// What stepping every state of `nfa` over one byte can cost: each state, and
/// each transition a `Sparse` state scans or alternate a `Union` state lists.
fn weight_of(nfa: &NFA) -> u64 {
    nfa.states()
        .iter()
        .map(|state| {
            1 + match state {
                State::Sparse(sparse) => sparse.transitions.len() as u64,
                State::Union { alternates } => alternates.len() as u64,
                _ => 0,
            }
        })
        .sum()
}

/// Whether `pattern` turns on matching regardless of case anywhere. Compiling
/// that folds every character of each class it covers one by one, which the
/// automaton's size never shows.
fn is_case_insensitive(pattern: &str) -> Result<bool, String> {
    struct Finder(bool);

    impl ast::Visitor for Finder {
        type Output = bool;
        type Err = ();

        fn finish(self) -> Result<bool, ()> {
            Ok(self.0)
        }

        fn visit_pre(&mut self, node: &Ast) -> Result<(), ()> {
            let flags = match node {
                Ast::Flags(set) => Some(&set.flags),
                Ast::Group(group) => match &group.kind {
                    GroupKind::NonCapturing(flags) => Some(flags),
                    _ => None,
                },
                _ => None,
            };
            if flags.and_then(|flags| flags.flag_state(Flag::CaseInsensitive)) == Some(true) {
                self.0 = true;
            }
            Ok(())
        }
    }

    let parsed = ast::parse::Parser::new()
        .parse(pattern)
        .map_err(|e| bounded_format!("Invalid regex pattern: {e}"))?;
    Ok(ast::visit(&parsed, Finder(false)).unwrap_or(true))
}

fn is_kind_of(name: &str, value: &Value) -> bool {
    match value {
        Value::Null => name == "null",
        Value::Bool(_) => name == "boolean",
        Value::Number(_) => name == "number" || name == "integer",
        Value::String(_) => name == "string",
        Value::Array(_) => name == "array",
        Value::Object(_) => name == "object",
    }
}

/// Below this magnitude, a whole `f64` is the rounding of exactly one integer.
const EXACT_FLOAT_BOUND: f64 = (1_u64 << 53) as f64;

/// Whether a number is a schema's literal, which `prepare` admits only as an
/// integer. The number is compared as it is held, after parsing has rounded
/// any decimal text to an `f64`, so the comparison is exact for every literal
/// a schema can declare. A whole float at or past `EXACT_FLOAT_BOUND` matches
/// none, even one it equals: it may be the rounding of another integer.
fn same_number(number: &Number, literal: &Number) -> bool {
    let Some(literal) = integer(literal) else {
        return false;
    };
    if let Some(number) = integer(number) {
        return number == literal;
    }
    number.as_f64().is_some_and(|float| {
        float.fract() == 0.0 && float.abs() < EXACT_FLOAT_BOUND && float as i128 == literal
    })
}

/// `number` when serde_json holds it as an integer rather than as an `f64`.
fn integer(number: &Number) -> Option<i128> {
    number
        .as_i64()
        .map(i128::from)
        .or_else(|| number.as_u64().map(i128::from))
}

/// Validates a number instance against a number schema.
fn validate_number(schema: &Value, instance: &Value) -> Result<(), String> {
    if !instance.is_number() {
        return Err("Expected number value".to_string());
    }

    let number = instance
        .as_f64()
        .ok_or_else(|| "Failed to get number when validating number".to_string())?;

    // No number is written into these: printing a float can cost thousands of
    // metered instructions, and an `anyOf` builds one per branch it tries.
    if let Some(minimum) = schema.get("minimum").and_then(|m| m.as_f64()) {
        if number < minimum {
            return Err("Value is less than the schema's minimum".to_string());
        }
    }

    if let Some(maximum) = schema.get("maximum").and_then(|m| m.as_f64()) {
        if number > maximum {
            return Err("Value is greater than the schema's maximum".to_string());
        }
    }

    if let Some(multiple_of) = schema.get("multipleOf").and_then(|m| m.as_f64()) {
        if (number / multiple_of).fract() != 0.0 {
            return Err("Value is not a multiple of the schema's multipleOf".to_string());
        }
    }

    Ok(())
}

/// JSON Schema counts a number with no fractional part as an integer however
/// it is written, so `1.0` is one.
fn validate_integer(schema: &Value, instance: &Value) -> Result<(), String> {
    if !instance
        .as_f64()
        .is_some_and(|number| number.fract() == 0.0)
    {
        return Err("Expected integer value".to_string());
    }
    validate_number(schema, instance)
}

/// Validates a boolean instance.
fn validate_boolean(instance: &Value) -> Result<(), String> {
    if !instance.is_boolean() {
        return Err("Expected boolean value".to_string());
    }
    Ok(())
}

/// Validates a null instance.
fn validate_null(instance: &Value) -> Result<(), String> {
    if !instance.is_null() {
        return Err("Expected null value".to_string());
    }
    Ok(())
}

pub fn get_keys_for_consumed_inputs(schema: &Value) -> Result<Vec<String>, String> {
    if let Some(properties) = schema.get("properties") {
        if let Some(obj) = properties.as_object() {
            if let Some(consumed_inputs) = obj.get("consumed_inputs") {
                if let Some(obj) = consumed_inputs.as_object() {
                    if let Some(properties) = obj.get("properties") {
                        if let Some(obj) = properties.as_object() {
                            Ok(obj.keys().cloned().collect())
                        } else {
                            Err("Properties must be an object".to_string())
                        }
                    } else {
                        Ok(Vec::new())
                    }
                } else {
                    Err("Consumed inputs must be an object".to_string())
                }
            } else {
                Ok(Vec::new())
            }
        } else {
            Err("Properties must be an object".to_string())
        }
    } else {
        Ok(Vec::new())
    }
}
pub fn get_keys_for_inputs(schema: &Value) -> Result<Vec<String>, String> {
    if let Some(properties) = schema.get("properties") {
        if let Some(obj) = properties.as_object() {
            if let Some(inputs) = obj.get("inputs") {
                if let Some(obj) = inputs.as_object() {
                    if let Some(properties) = obj.get("properties") {
                        if let Some(obj) = properties.as_object() {
                            Ok(obj.keys().cloned().collect())
                        } else {
                            Err("Properties must be an object".to_string())
                        }
                    } else {
                        Ok(Vec::new())
                    }
                } else {
                    Err("Inputs must be an object".to_string())
                }
            } else {
                Ok(Vec::new())
            }
        } else {
            Err("Properties must be an object".to_string())
        }
    } else {
        Ok(Vec::new())
    }
}

/// Check if a field in the schema is of type array
///
/// # Arguments
///
/// * `schema` - A `serde_json::Value` containing the JSON schema.
/// * `name` - The name of the field to check.
///
/// # Returns
///
/// Returns `Ok(())` if the field exists and is of type array,
/// or `Err(String)` with an error message if the field doesn't exist or is not an array.
///
/// # Examples
///
/// ```
/// use serde_json::json;
/// use rave_engine::prelude::json_schema_validator::check_if_type_array_for_key;
///
/// let schema = json!({
///     "type": "object",
///     "properties": {
///         "items": { "type": "array" },
///         "name": { "type": "string" }
///     }
/// });
///
/// assert!(check_if_type_array_for_key(&schema, "items").is_ok());
/// ```
pub fn check_if_type_array_for_key(schema: &Value, name: &str) -> Result<(), String> {
    if let Some(properties) = schema.get("properties") {
        if let Some(field_schema) = properties.get(name) {
            if let Some(field_type) = field_schema.get("type") {
                if let Some(type_str) = field_type.as_str() {
                    if type_str == "array" {
                        Ok(())
                    } else {
                        Err(bounded_format!("Field is not of type array: '{name}'"))
                    }
                } else {
                    Err(bounded_format!("Type must be a string for field '{name}'"))
                }
            } else {
                Err(bounded_format!("No type specified for field '{name}'"))
            }
        } else {
            Err(bounded_format!("Field not found in schema: '{name}'"))
        }
    } else {
        Err("Schema has no properties".to_string())
    }
}
pub fn get_properties(schema: &Value) -> Result<&Value, String> {
    if let Some(properties) = schema.get("properties") {
        Ok(properties)
    } else {
        Err("Schema has no properties".to_string())
    }
}
pub fn check_if_type_array_for_sub_key(schema: &Value, sub_keys: Vec<&str>) -> Result<(), String> {
    // get the schema of the sub_keys

    let mut schema = schema;
    for key in sub_keys[..sub_keys.len() - 1].iter() {
        if let Some(obj) = get_properties(schema)?.get(key) {
            schema = obj;
        } else {
            return Err(bounded_format!("Field not found in schema: '{key}'"));
        }
    }
    check_if_type_array_for_key(schema, sub_keys[sub_keys.len() - 1])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Instant;

    #[test]
    fn test_validate_json_schema() {
        let schema = json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "age": { "type": "integer" }
            },
            "required": ["name", "age"]
        });

        let valid_instance = json!({
            "name": "John",
            "age": 30
        });

        let invalid_instance = json!({
            "name": "John"
        });

        assert!(validate_json_schema(&schema, &valid_instance).is_ok());
        assert!(validate_json_schema(&schema, &invalid_instance).is_err());
    }

    #[test]
    fn test_is_valid_schema() {
        let valid_schema = json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" }
            }
        });

        let invalid_schema = json!({
            "type": "invalid_type"
        });

        assert!(is_valid_schema(&valid_schema).is_ok());
        assert!(is_valid_schema(&invalid_schema).is_err());
    }

    #[test]
    fn test_check_if_type_array_for_key() {
        let schema = json!({
            "type": "object",
            "properties": {
                "items": { "type": "array" },
                "name": { "type": "string" }
            }
        });

        assert!(check_if_type_array_for_key(&schema, "items").is_ok());
        assert!(check_if_type_array_for_key(&schema, "name").is_err());
        assert!(check_if_type_array_for_key(&schema, "nonexistent").is_err());
    }

    #[test]
    fn test_complex_object_validation() {
        let schema = json!({
            "type": "object",
            "properties": {
                "name": { "type": "string", "minLength": 3 },
                "age": { "type": "integer", "minimum": 0, "maximum": 150 },
                "email": { "type": "string", "pattern": "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$" },
                "address": {
                    "type": "object",
                    "properties": {
                        "street": { "type": "string" },
                        "city": { "type": "string" },
                        "zip": { "type": "string", "pattern": "^\\d{5}$" }
                    },
                    "required": ["street", "city", "zip"]
                },
                "tags": {
                    "type": "array",
                    "items": { "type": "string" },
                    "minItems": 1,
                    "maxItems": 5
                }
            },
            "required": ["name", "age", "email"]
        });

        let valid_instance = json!({
            "name": "John Doe",
            "age": 30,
            "email": "john@example.com",
            "address": {
                "street": "123 Main St",
                "city": "Anytown",
                "zip": "12345"
            },
            "tags": ["tag1", "tag2"]
        });

        let invalid_instance = json!({
            "name": "Jo", // Too short
            "age": 200, // Too old
            "email": "invalid-email",
            "address": {
                "street": "123 Main St",
                "city": "Anytown"
                // Missing zip
            },
            "tags": [] // Empty array
        });

        assert!(validate_json_schema(&schema, &valid_instance).is_ok());
        assert!(validate_json_schema(&schema, &invalid_instance).is_err());
    }

    #[test]
    fn test_array_validation() {
        let schema = json!({
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": { "type": "integer" },
                    "name": { "type": "string" }
                },
                "required": ["id", "name"]
            },
            "minItems": 2,
            "maxItems": 4
        });

        let valid_instance = json!([
            { "id": 1, "name": "Item 1" },
            { "id": 2, "name": "Item 2" }
        ]);

        let invalid_instance = json!([
            { "id": 1 }, // Missing name
            { "name": "Item 2" } // Missing id
        ]);

        assert!(validate_json_schema(&schema, &valid_instance).is_ok());
        assert!(validate_json_schema(&schema, &invalid_instance).is_err());
    }

    #[test]
    fn test_number_validation() {
        let schema = json!({
            "type": "number",
            "minimum": 0,
            "maximum": 100,
            "multipleOf": 0.5
        });

        let valid_instance = json!(50.0);
        let invalid_instance = json!(150.0);

        assert!(validate_json_schema(&schema, &valid_instance).is_ok());
        assert!(validate_json_schema(&schema, &invalid_instance).is_err());
    }

    #[test]
    fn test_string_validation() {
        let schema = json!({
            "type": "string",
            "minLength": 5,
            "maxLength": 10,
            "pattern": "^[A-Za-z]+$"
        });

        let valid_instance = json!("Hello");
        let invalid_instance = json!("Hi123");

        assert!(validate_json_schema(&schema, &valid_instance).is_ok());
        assert!(validate_json_schema(&schema, &invalid_instance).is_err());
    }

    #[test]
    fn test_performance() {
        let schema = json!({
            "type": "object",
            "properties": {
                "data": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "integer" },
                            "value": { "type": "string" }
                        },
                        "required": ["id", "value"]
                    }
                }
            }
        });

        // Create a large instance
        let mut data = Vec::new();
        for i in 0..1000 {
            data.push(json!({
                "id": i,
                "value": format!("Value {}", i)
            }));
        }
        let instance = json!({ "data": data });

        // Measure validation time
        let start = Instant::now();
        let result = validate_json_schema(&schema, &instance);
        let duration = start.elapsed();
        assert!(result.is_ok());
        println!("Validation of 1000 items took: {duration:?}");
        assert!(
            duration.as_millis() < 100,
            "Validation took too long: {duration:?}"
        );
    }

    #[cfg(target_arch = "wasm32")]
    #[wasm_bindgen_test]
    fn test_wasm_compatibility() {
        let schema = json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "age": { "type": "integer" }
            },
            "required": ["name", "age"]
        });

        let valid_instance = json!({
            "name": "John",
            "age": 30
        });

        assert!(validate_json_schema(&schema, &valid_instance).is_ok());
    }

    #[cfg(target_arch = "wasm32")]
    #[wasm_bindgen_test]
    fn test_wasm_complex_validation() {
        let schema = json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "age": { "type": "integer" },
                "items": {
                    "type": "array",
                    "items": { "type": "string" }
                }
            },
            "required": ["name", "age"]
        });

        let valid_instance = json!({
            "name": "John",
            "age": 30,
            "items": ["item1", "item2"]
        });

        assert!(validate_json_schema(&schema, &valid_instance).is_ok());
    }
}
