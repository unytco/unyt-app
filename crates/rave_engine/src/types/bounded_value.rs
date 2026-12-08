use crate::rhai_engine::MAX_MAP_SIZE;
use serde::de::{self, DeserializeSeed, Deserializer, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use serde_json::{Map, Number, Value};
use std::cell::Cell;
use std::collections::HashMap;
use std::fmt;
use std::hash::Hash;
use std::marker::PhantomData;

/// Key bytes one budget may compare while it fills objects.
///
/// On wasm32 every node seeds an object's key hash identically, so an author
/// can choose keys that all collide and make each insert compare against every
/// key the object already holds. Under Holochain's meter one key byte compared
/// costs at most about 23 operators, so this is about 4.6% of the 1e11 limit.
/// The DNA's `validate` decodes an op's entry under one budget, and a run
/// decodes what it reads under one and builds its output under another.
///
/// The largest honest object, a bridging run's coupons keyed by link hash at
/// the coordinator's cap of 256 consumed links, compares 1.8 million key bytes.
pub const MAX_KEY_BYTES_COMPARED: u64 = 200_000_000;

/// What one key comparison costs beside the key's bytes, counted in bytes.
const BYTES_PER_COMPARISON: u64 = 3;

#[derive(Clone, Copy)]
struct Budget {
    left: u64,
    refused: bool,
}

thread_local! {
    static OPEN: Cell<Option<Budget>> = const { Cell::new(None) };
}

/// Runs `decode` with every value it decodes charged to one budget of
/// [`MAX_KEY_BYTES_COMPARED`], or to the budget already open around it. A
/// value decoded outside one has a budget of its own.
pub fn under_one_budget<T>(decode: impl FnOnce() -> T) -> T {
    if OPEN.get().is_some() {
        return decode();
    }
    struct Close;
    impl Drop for Close {
        fn drop(&mut self) {
            OPEN.set(None);
        }
    }
    OPEN.set(Some(Budget {
        left: MAX_KEY_BYTES_COMPARED,
        refused: false,
    }));
    let _close = Close;
    decode()
}

/// Whether the open budget has refused a decode: a caller that dropped the
/// error, as a script's `catch` or a ledger read passing a record over does,
/// still sees it here.
pub(crate) fn refused() -> bool {
    OPEN.get().is_some_and(|budget| budget.refused)
}

#[derive(Debug)]
pub(crate) enum Refused {
    NoBudgetOpen,
    OverBudget,
}

impl fmt::Display for Refused {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Refused::NoBudgetOpen => {
                formatter.write_str("an object was filled with no decode budget open")
            }
            Refused::OverBudget => write!(
                formatter,
                "decoding compares more than {MAX_KEY_BYTES_COMPARED} bytes of object keys"
            ),
        }
    }
}

pub(crate) fn charge(held: usize, key: &str) -> Result<(), Refused> {
    let Some(mut budget) = OPEN.get() else {
        return Err(Refused::NoBudgetOpen);
    };
    let compared = held as u64 * (key.len() as u64 + BYTES_PER_COMPARISON);
    match budget.left.checked_sub(compared) {
        Some(left) => budget.left = left,
        None => budget.refused = true,
    }
    OPEN.set(Some(budget));
    if budget.refused {
        return Err(Refused::OverBudget);
    }
    Ok(())
}

/// A JSON value whose objects hold at most [`MAX_MAP_SIZE`] entries each, the
/// most a script map holds, at every depth, and whose keys fit the budget it
/// decodes under. Otherwise it decodes what `serde_json::Value` decodes.
#[derive(Debug)]
pub struct BoundedValue(pub Value);

impl<'de> Deserialize<'de> for BoundedValue {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        under_one_budget(|| {
            deserializer
                .deserialize_any(BoundedVisitor)
                .map(BoundedValue)
        })
    }
}

/// For `#[serde(deserialize_with)]` on a `Value` field.
pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Value, D::Error> {
    BoundedValue::deserialize(deserializer).map(|bounded| bounded.0)
}

/// For `#[serde(deserialize_with)]` on a `Box<Value>` field.
pub fn deserialize_boxed<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Box<Value>, D::Error> {
    deserialize(deserializer).map(Box::new)
}

/// For `#[serde(default, deserialize_with)]` on an `Option<Value>` field.
pub fn deserialize_option<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Option::<BoundedValue>::deserialize(deserializer).map(|value| value.map(|bounded| bounded.0))
}

/// A value an entry holds as MessagePack bytes.
pub fn from_msgpack(bytes: &[u8]) -> Result<Value, rmp_serde::decode::Error> {
    rmp_serde::from_slice::<BoundedValue>(bytes).map(|bounded| bounded.0)
}

/// For `#[serde(deserialize_with)]` on a `HashMap` field, whose keys hash as
/// an object's do.
pub fn deserialize_map<'de, D, K, V>(deserializer: D) -> Result<HashMap<K, V>, D::Error>
where
    D: Deserializer<'de>,
    K: Deserialize<'de> + Eq + Hash + AsRef<str>,
    V: Deserialize<'de>,
{
    struct Entries<K, V>(PhantomData<(K, V)>);

    impl<'de, K, V> Visitor<'de> for Entries<K, V>
    where
        K: Deserialize<'de> + Eq + Hash + AsRef<str>,
        V: Deserialize<'de>,
    {
        type Value = HashMap<K, V>;

        fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
            formatter.write_str("a map")
        }

        fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Self::Value, A::Error> {
            let mut map = HashMap::new();
            let mut read = 0;
            while let Some(key) = entries.next_key::<K>()? {
                read += 1;
                if read > MAX_MAP_SIZE {
                    return Err(past_the_cap());
                }
                charge(map.len(), key.as_ref()).map_err(de::Error::custom)?;
                map.insert(key, entries.next_value()?);
            }
            Ok(map)
        }
    }

    under_one_budget(|| deserializer.deserialize_map(Entries(PhantomData)))
}

fn past_the_cap<E: de::Error>() -> E {
    E::custom(format!("an object holds more than {MAX_MAP_SIZE} keys"))
}

struct BoundedVisitor;

impl<'de> Visitor<'de> for BoundedVisitor {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("any valid JSON value")
    }

    fn visit_bool<E>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_i64<E>(self, value: i64) -> Result<Value, E> {
        Ok(value.into())
    }

    fn visit_u64<E>(self, value: u64) -> Result<Value, E> {
        Ok(value.into())
    }

    fn visit_i128<E: de::Error>(self, value: i128) -> Result<Value, E> {
        Number::deserialize(de::value::I128Deserializer::new(value)).map(Value::Number)
    }

    fn visit_u128<E: de::Error>(self, value: u128) -> Result<Value, E> {
        Number::deserialize(de::value::U128Deserializer::new(value)).map(Value::Number)
    }

    fn visit_f64<E>(self, value: f64) -> Result<Value, E> {
        Ok(Number::from_f64(value).map_or(Value::Null, Value::Number))
    }

    fn visit_str<E>(self, value: &str) -> Result<Value, E> {
        Ok(Value::String(value.to_owned()))
    }

    fn visit_string<E>(self, value: String) -> Result<Value, E> {
        Ok(Value::String(value))
    }

    fn visit_none<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Value, D::Error> {
        deserialize(deserializer)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Value, A::Error> {
        let mut array = Vec::new();
        while let Some(BoundedValue(item)) = items.next_element()? {
            array.push(item);
        }
        Ok(Value::Array(array))
    }

    /// Counts entries rather than distinct keys, since a repeated key costs
    /// its insert too. Keys are read as `serde_json` reads them: the first
    /// only as a string, the rest as `String`, which also takes UTF-8 bytes.
    fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Value, A::Error> {
        let mut object = Map::new();
        let mut read = 0;
        let mut key = entries.next_key_seed(FirstKey)?;
        while let Some(name) = key {
            read += 1;
            if read > MAX_MAP_SIZE {
                return Err(past_the_cap());
            }
            charge(object.len(), &name).map_err(de::Error::custom)?;
            let BoundedValue(value) = entries.next_value()?;
            object.insert(name, value);
            key = entries.next_key()?;
        }
        Ok(Value::Object(object))
    }
}

struct FirstKey;

impl<'de> DeserializeSeed<'de> for FirstKey {
    type Value = String;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<String, D::Error> {
        deserializer.deserialize_str(self)
    }
}

impl<'de> Visitor<'de> for FirstKey {
    type Value = String;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("a string key")
    }

    fn visit_str<E>(self, key: &str) -> Result<String, E> {
        Ok(key.to_owned())
    }

    fn visit_string<E>(self, key: String) -> Result<String, E> {
        Ok(key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NIL: u8 = 0xc0;

    fn object_of(keys: usize) -> Value {
        Value::Object((0..keys).map(|at| (format!("k{at}"), json!(at))).collect())
    }

    fn msgpack(value: &Value) -> Vec<u8> {
        rmp_serde::to_vec_named(value).expect("encodes")
    }

    fn map_header(entries: u16) -> Vec<u8> {
        let mut header = vec![0xde];
        header.extend(entries.to_be_bytes());
        header
    }

    fn text(key: &str) -> Vec<u8> {
        let mut bytes = vec![0xa0 | key.len() as u8];
        bytes.extend(key.as_bytes());
        bytes
    }

    fn binary(key: &[u8]) -> Vec<u8> {
        let mut bytes = vec![0xc4, key.len() as u8];
        bytes.extend(key);
        bytes
    }

    /// A map of two nil values under `first` and `second`, each already encoded.
    fn two_keys(first: Vec<u8>, second: Vec<u8>) -> Vec<u8> {
        [map_header(2), first, vec![NIL], second, vec![NIL]].concat()
    }

    #[test]
    fn an_object_at_the_cap_decodes_whole() {
        let at_cap = json!({ "outer": [object_of(MAX_MAP_SIZE)] });
        assert_eq!(from_msgpack(&msgpack(&at_cap)).expect("at the cap"), at_cap);
    }

    #[test]
    fn an_object_past_the_cap_is_refused_at_any_depth() {
        let past = object_of(MAX_MAP_SIZE + 1);
        let nested = json!({ "a": [{ "b": past.clone() }] });
        for value in [&past, &nested] {
            let refused = from_msgpack(&msgpack(value)).expect_err("past the cap");
            assert!(
                refused.to_string().contains("more than 2048 keys"),
                "{refused}"
            );
            let refused = serde_json::from_str::<BoundedValue>(&value.to_string())
                .expect_err("past the cap, from JSON text");
            assert!(
                refused.to_string().contains("more than 2048 keys"),
                "{refused}"
            );
        }
    }

    #[test]
    fn a_repeated_key_counts_toward_the_cap() {
        let entry = [text("same"), vec![NIL]].concat();
        let bytes = [
            map_header(MAX_MAP_SIZE as u16 + 1),
            entry.repeat(MAX_MAP_SIZE + 1),
        ]
        .concat();
        assert_eq!(
            rmp_serde::from_slice::<Value>(&bytes).expect("serde_json keeps the last"),
            json!({ "same": null })
        );
        assert!(from_msgpack(&bytes).is_err());
    }

    /// Distinct two-byte keys, as many as an object may hold.
    fn two_byte_key(at: usize) -> String {
        const DIGITS: &[u8; 64] =
            b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-";
        String::from_utf8(vec![DIGITS[at / 64], DIGITS[at % 64]]).expect("ascii")
    }

    /// Key bytes an object of `keys` keys, each `len` bytes long, compares.
    fn compared(keys: u64, len: u64) -> u64 {
        keys * (keys - 1) / 2 * (len + BYTES_PER_COMPARISON)
    }

    /// Objects whose keys compare exactly `bytes` key bytes in all.
    fn comparing(bytes: u64) -> Value {
        let objects_of = |count: u64, keys: usize| {
            (0..count).map(move |_| {
                Value::Object(
                    (0..keys)
                        .map(|at| (two_byte_key(at), Value::Null))
                        .collect(),
                )
            })
        };
        let full = compared(MAX_MAP_SIZE as u64, 2);
        let small = compared(64, 2);
        let full_objects = (bytes - BYTES_PER_COMPARISON) / full;
        let rest = bytes - full_objects * full;
        let small_objects = (rest - BYTES_PER_COMPARISON) / small;
        let last = rest - small_objects * small - BYTES_PER_COMPARISON;
        let mut objects: Vec<Value> = objects_of(full_objects, MAX_MAP_SIZE)
            .chain(objects_of(small_objects, 64))
            .collect();
        objects.push(json!({ "!": null, "k".repeat(last as usize): null }));
        Value::Array(objects)
    }

    fn spent_decoding(bytes: &[u8]) -> u64 {
        under_one_budget(|| {
            from_msgpack(bytes).expect("decodes");
            MAX_KEY_BYTES_COMPARED - OPEN.get().expect("a budget is open").left
        })
    }

    #[test]
    fn keys_comparing_the_whole_budget_decode_and_one_byte_more_is_refused() {
        let at_budget = comparing(MAX_KEY_BYTES_COMPARED);
        assert_eq!(spent_decoding(&msgpack(&at_budget)), MAX_KEY_BYTES_COMPARED);
        assert_eq!(
            serde_json::from_str::<BoundedValue>(&at_budget.to_string())
                .expect("at the budget, from JSON text")
                .0,
            at_budget
        );

        let past = comparing(MAX_KEY_BYTES_COMPARED + 1);
        let refused = from_msgpack(&msgpack(&past)).expect_err("past the budget");
        assert!(
            refused.to_string().contains("bytes of object keys"),
            "{refused}"
        );
        assert!(serde_json::from_str::<BoundedValue>(&past.to_string()).is_err());
    }

    #[test]
    fn values_decoded_under_one_budget_share_it() {
        let over_half = msgpack(&comparing(MAX_KEY_BYTES_COMPARED / 2 + 1));
        assert!(from_msgpack(&over_half).is_ok());
        let both = under_one_budget(|| {
            from_msgpack(&over_half)?;
            from_msgpack(&over_half)
        });
        assert!(both.is_err(), "the second shares what the first left");
        assert!(
            from_msgpack(&over_half).is_ok(),
            "the budget closes with its scope"
        );
    }

    #[test]
    fn the_largest_honest_object_spends_under_one_percent_of_the_budget() {
        let coupons: Map<String, Value> = (0..256)
            .map(|at| (format!("uhCkk{at:0>48}"), json!("0".repeat(600))))
            .collect();
        let spent = spent_decoding(&msgpack(&Value::Object(coupons)));
        assert_eq!(spent, compared(256, 53));
        assert!(spent * 100 < MAX_KEY_BYTES_COMPARED, "{spent}");
    }

    #[test]
    fn a_refused_decode_stays_refused_and_is_seen_after_its_error_is_dropped() {
        let at_budget = msgpack(&comparing(MAX_KEY_BYTES_COMPARED));
        under_one_budget(|| {
            assert!(!refused());
            from_msgpack(&at_budget).expect("the whole budget");
            assert!(!refused(), "spending the whole budget refuses nothing");
            let _dropped = from_msgpack(&msgpack(&json!({ "a": 0, "b": 0 })));
            assert!(refused());
            assert!(from_msgpack(&msgpack(&json!({ "a": 0 }))).is_err());
        });
        assert!(!refused(), "outside any budget nothing is refused");
    }

    fn table_keyed_by(keys: impl IntoIterator<Item = String>) -> crate::types::ConversionTable {
        use crate::types::{ConversionData, ConversionTable, ReferenceUnit};
        use hdi::prelude::ActionHash;
        use zfuel::fuel::ZFuel;

        ConversionTable {
            reference_unit: ReferenceUnit {
                symbol: "USD".into(),
                name: "dollar".into(),
            },
            data: keys
                .into_iter()
                .map(|key| {
                    let price = ConversionData {
                        current_price: ZFuel::zero(),
                        volume: String::new(),
                        net_change: String::new(),
                        sources: Vec::new(),
                        contract: None,
                    };
                    (key, price)
                })
                .collect(),
            forex_rates: Vec::new(),
            additional_data: None,
            global_definition: ActionHash::from_raw_36(vec![4; 36]),
        }
    }

    #[test]
    fn an_insert_is_charged_its_key_bytes_and_three_for_each_key_held() {
        let object = json!({ "a": 0, "bb": 0, "ccc": 0, "é": 0 });
        assert_eq!(spent_decoding(&msgpack(&object)), 5 + 2 * 6 + 3 * 5);

        let table = encoded(&table_keyed_by(["é", "ü", "ñ", "ß"].map(String::from)));
        let spent = under_one_budget(|| {
            holochain_serialized_bytes::decode::<_, crate::types::ConversionTable>(&table)
                .expect("decodes");
            MAX_KEY_BYTES_COMPARED - OPEN.get().expect("a budget is open").left
        });
        assert_eq!(spent, 5 + 2 * 5 + 3 * 5);
    }

    fn decodes<T: serde::de::DeserializeOwned + fmt::Debug>(bytes: Vec<u8>) -> bool {
        holochain_serialized_bytes::decode::<_, T>(&bytes).is_ok()
    }

    fn encoded(value: &(impl serde::Serialize + fmt::Debug)) -> Vec<u8> {
        holochain_serialized_bytes::encode(value).expect("encodes")
    }

    fn template() -> crate::types::CodeTemplate {
        crate::types::CodeTemplate {
            version: crate::types::entries::utils::default_version(),
            title: "template".into(),
            execution_engine: Default::default(),
            execution_code: Vec::new(),
            agreement_definition_input: crate::types::AgreementDefInput(json!({})),
            runtime_input_signature: json!({}),
            output_signature: json!({}),
            one_time_run: false,
            aggregate_execution: false,
            tags: Vec::new(),
            permissions: Default::default(),
        }
    }

    #[test]
    fn every_value_an_entry_holds_is_refused_past_the_cap() {
        use crate::types::entries::migration::v0_2::AgreementCarryForward;
        use crate::types::{
            AddressBook, AgreementDefInput, CodeTemplate, ConversionTable, DocDef, Instruction,
            RAVEInput, RAVEOutput,
        };
        use hdi::prelude::{ActionHash, AgentPubKey, AgentPubKeyB64};

        type DecodesHolding = fn(Value) -> bool;
        let fields: [(&str, DecodesHolding); 10] = [
            ("CodeTemplate.agreement_definition_input", |held| {
                let entry = CodeTemplate {
                    agreement_definition_input: AgreementDefInput(held),
                    ..template()
                };
                decodes::<CodeTemplate>(encoded(&entry))
            }),
            ("CodeTemplate.runtime_input_signature", |held| {
                let entry = CodeTemplate {
                    runtime_input_signature: held,
                    ..template()
                };
                decodes::<CodeTemplate>(encoded(&entry))
            }),
            ("CodeTemplate.output_signature", |held| {
                let entry = CodeTemplate {
                    output_signature: held,
                    ..template()
                };
                decodes::<CodeTemplate>(encoded(&entry))
            }),
            ("Instruction::Fixed", |held| {
                decodes::<Instruction>(encoded(&Instruction::Fixed(held)))
            }),
            ("RAVEInput.consumed_inputs", |held| {
                decodes::<RAVEInput>(encoded(&json!({ "consumed_inputs": held, "inputs": {} })))
            }),
            ("RAVEInput.inputs", |held| {
                decodes::<RAVEInput>(encoded(&json!({ "consumed_inputs": {}, "inputs": held })))
            }),
            ("RAVEOutput.carryover", |held| {
                let output = RAVEOutput {
                    carryover: Some(held),
                    ..Default::default()
                };
                decodes::<RAVEOutput>(encoded(&output))
            }),
            ("RAVEOutput.computed_values", |held| {
                let output = RAVEOutput {
                    computed_values: Some(held),
                    ..Default::default()
                };
                decodes::<RAVEOutput>(encoded(&output))
            }),
            ("AddressBook.address_book_data", |held| {
                let book = AddressBook {
                    pub_key: AgentPubKeyB64::from(AgentPubKey::from_raw_32(vec![1; 32])),
                    address_book_data: held,
                };
                decodes::<AddressBook>(encoded(&book))
            }),
            ("AgreementCarryForward.carryover", |held| {
                let carried = AgreementCarryForward {
                    smart_agreement_hash: ActionHash::from_raw_36(vec![2; 36]),
                    last_execution_action_hash: ActionHash::from_raw_36(vec![3; 36]),
                    carryover: held,
                    locked: None,
                    credit_limit: None,
                };
                decodes::<AgreementCarryForward>(encoded(&carried))
            }),
        ];
        for (field, decodes_holding) in fields {
            assert!(
                decodes_holding(object_of(MAX_MAP_SIZE)),
                "{field} at the cap"
            );
            let past = json!([{ "past": object_of(MAX_MAP_SIZE + 1) }]);
            assert!(!decodes_holding(past), "{field} past the cap");
        }

        let schema = |held: Value| DocDef {
            content_schema: msgpack(&held),
            ui_schema: Vec::new(),
            tags: Vec::new(),
        };
        assert!(schema(object_of(MAX_MAP_SIZE))
            .decode_content_schema()
            .is_ok());
        assert!(schema(object_of(MAX_MAP_SIZE + 1))
            .decode_content_schema()
            .is_err());

        let table = |units: usize, key_bytes: usize| {
            table_keyed_by((0..units).map(|at| format!("{at:0>key_bytes$}")))
        };
        assert!(decodes::<ConversionTable>(encoded(&table(MAX_MAP_SIZE, 4))));
        assert!(!decodes::<ConversionTable>(encoded(&table(
            MAX_MAP_SIZE + 1,
            4
        ))));
        let full = MAX_MAP_SIZE as u64;
        assert!(compared(full, 90) <= MAX_KEY_BYTES_COMPARED);
        assert!(decodes::<ConversionTable>(encoded(&table(
            MAX_MAP_SIZE,
            90
        ))));
        assert!(compared(full, 100) > MAX_KEY_BYTES_COMPARED);
        assert!(!decodes::<ConversionTable>(encoded(&table(
            MAX_MAP_SIZE,
            100
        ))));
    }

    /// Whatever `serde_json` decodes, this decodes the same, and whatever it
    /// refuses, this refuses.
    #[test]
    fn decodes_what_serde_json_decodes() {
        let mut inputs: Vec<Vec<u8>> = [
            json!(null),
            json!(true),
            json!(-7),
            json!(u64::MAX),
            json!(1.5),
            json!("text"),
            json!([1, "a", [null, {}], { "x": { "y": [] } }]),
            json!({}),
            object_of(MAX_MAP_SIZE),
        ]
        .iter()
        .map(msgpack)
        .collect();
        inputs.extend([
            two_keys(text("a"), binary(b"b")),
            two_keys(binary(b"a"), text("b")),
            two_keys(text("a"), binary(&[0xff])),
            two_keys(vec![0x01], text("b")),
            binary(b"bytes"),
            [vec![0xca], 0.25f32.to_be_bytes().to_vec()].concat(),
            [vec![0xcb], f64::NAN.to_be_bytes().to_vec()].concat(),
        ]);
        for bytes in inputs {
            let plain = rmp_serde::from_slice::<Value>(&bytes).ok();
            assert_eq!(from_msgpack(&bytes).ok(), plain, "{bytes:02x?}");
        }
    }
}
