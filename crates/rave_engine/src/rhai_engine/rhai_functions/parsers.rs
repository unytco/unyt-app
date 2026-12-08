use crate::rhai_engine::error::rhai_runtime_error;
use crate::types::UnitMap;
use hdi::prelude::Timestamp;
use rhai::{Array, Dynamic, EvalAltResult, ImmutableString, Map};
use std::{collections::BTreeMap, str::FromStr, time::Duration};
use zfuel::fuel::ZFuel;

/// Functions for parsing and type conversion in the RAVE engine.
/// This module provides utility functions for parsing different data types.
///
/// Parses a string into a float, or 0.0 if it will not parse.
///
/// The silent zero is kept because agreements already call this and validation
/// re-runs the identical script, so both sides read the same zero. `to_num` is
/// the one that refuses; new agreements read authored numbers through it.
pub fn parse_float(s: String) -> f64 {
    s.parse::<f64>().unwrap_or(0.0)
}

/// Reads a numeric agreement field that may arrive as either JSON shape — a
/// number (`0.5`) or a numeric string (`"0.5"`).
///
/// `parse_float` covers neither hazard of *authored* data (price sheets,
/// invoice logs, runtime inputs): Rhai dispatches host functions by argument
/// type, so a number-typed field fails with an opaque "function not found",
/// and an unparseable string collapses to a silent `0.0` — which in a price
/// sheet reads as a free service. `to_num` accepts both shapes and refuses
/// anything else (or a non-finite value) loudly, naming the offending value
/// so the authoring mistake is findable from the error alone.
pub fn to_num(value: Dynamic) -> Result<f64, Box<EvalAltResult>> {
    if let Ok(f) = value.as_float() {
        if !f.is_finite() {
            return Err(rhai_runtime_error(format!(
                "to_num: {f} is not a finite number"
            )));
        }
        return Ok(f);
    }
    if let Ok(i) = value.as_int() {
        return Ok(i as f64);
    }
    if let Some(string) = value.read_lock::<ImmutableString>() {
        return match string.parse::<f64>() {
            Ok(f) if f.is_finite() => Ok(f),
            _ => Err(rhai_runtime_error(bounded_format!(
                "to_num: value is not a finite number: \"{}\"",
                &*string
            ))),
        };
    }
    Err(rhai_runtime_error(bounded_format!(
        "to_num: expected a number or numeric string, got {} ({})",
        value.type_name(),
        value
    )))
}

pub fn add_units(a: Map, b: Map) -> Result<Map, Box<EvalAltResult>> {
    let mut a = parse_amount(a)?;
    let b = parse_amount(b)?;
    a.add(b).map_err(|e| rhai_runtime_error(e.to_string()))?;
    Ok(a.to_map())
}

pub fn sub_units(a: Map, b: Map) -> Result<Map, Box<EvalAltResult>> {
    let mut a = parse_amount(a)?;
    let b = parse_amount(b)?;
    a.sub(b).map_err(|e| rhai_runtime_error(e.to_string()))?;
    Ok(a.to_map())
}

pub fn extract_indexes(amount: Map, indexes: Array) -> Result<Map, Box<EvalAltResult>> {
    // convert amount to UnitMap
    let units = parse_amount(amount)?;
    // convert index array to vec of strings
    let indexes: Vec<String> = indexes.into_iter().map(|index| index.to_string()).collect();
    let mut extracted_amount = Map::new();
    for (key, value) in units.into_iter() {
        if indexes.contains(&key) {
            extracted_amount.insert(key.into(), value.to_string().into());
        }
    }
    Ok(extracted_amount)
}

fn parse_amount(amount: Map) -> Result<UnitMap, Box<EvalAltResult>> {
    let mut units = BTreeMap::new();
    for (key, value) in amount.iter() {
        units.insert(
            key.to_string(),
            fuel_of(value).ok_or_else(|| {
                rhai_runtime_error(bounded_format!("Failed to parse unit amount: {value}"))
            })?,
        );
    }
    Ok(UnitMap::load(units))
}

/// A map or an array never spells a fuel amount, and is not rendered to find
/// that out.
pub(super) fn fuel_of(value: &Dynamic) -> Option<ZFuel> {
    if value.is_map() || value.is_array() {
        return None;
    }
    ZFuel::from_str(&value.to_string()).ok()
}

pub fn add_fuel(a: String, b: String) -> Result<String, Box<EvalAltResult>> {
    let a = ZFuel::from_str(&a)
        .map_err(|_| rhai_runtime_error(bounded_format!("Failed to parse unit a amount: {a}")))?;
    let b = ZFuel::from_str(&b)
        .map_err(|_| rhai_runtime_error(bounded_format!("Failed to parse fuel b amount: {b}")))?;
    let c = (a + b)
        .map_err(|_| rhai_runtime_error(format!("Failed to add fuel amounts: {} + {}", a, b)))?;
    Ok(c.to_string())
}

pub fn sub_fuel(a: String, b: String) -> Result<String, Box<EvalAltResult>> {
    let a = ZFuel::from_str(&a)
        .map_err(|_| rhai_runtime_error(bounded_format!("Failed to parse fuel amount: {a}")))?;
    let b = ZFuel::from_str(&b)
        .map_err(|_| rhai_runtime_error(bounded_format!("Failed to parse fuel amount: {b}")))?;
    let c = (a - b).map_err(|_| {
        rhai_runtime_error(format!("Failed to subtract fuel amounts: {} - {}", a, b))
    })?;
    Ok(c.to_string())
}

/// Checks if the first fuel amount is greater than the second fuel amount
///
/// # Arguments
///
/// * `a` - The first fuel amount
/// * `b` - The second fuel amount
///
/// # Returns
///
/// * `bool` - True if the first fuel amount is greater than the second fuel amount, false otherwise
pub fn is_greater_than_eq(a: String, b: String) -> Result<bool, Box<EvalAltResult>> {
    let a = ZFuel::from_str(&a).map_err(|_| rhai_runtime_error("Failed to parse fuel amount"))?;
    let b = ZFuel::from_str(&b).map_err(|_| rhai_runtime_error("Failed to parse fuel amount"))?;
    Ok(a >= b)
}

fn time(text: &str) -> Result<Timestamp, Box<EvalAltResult>> {
    Timestamp::try_from(text)
        .map_err(|e| rhai_runtime_error(bounded_format!("Not a time ({e}): {text}")))
}

/// Times as the engine writes them carry as many fraction digits as they need,
/// so their text does not sort as their time does.
pub fn is_before(earlier: String, later: String) -> Result<bool, Box<EvalAltResult>> {
    Ok(time(&earlier)? < time(&later)?)
}

pub fn seconds_before(later: String, seconds: String) -> Result<String, Box<EvalAltResult>> {
    let span = seconds.parse::<u64>().map_err(|e| {
        rhai_runtime_error(bounded_format!(
            "Not a whole number of seconds ({e}): {seconds}"
        ))
    })?;
    (time(&later)? - Duration::from_secs(span))
        .ok()
        .map(|earlier| earlier.to_string())
        // Holochain writes a time it cannot put in RFC 3339 as its microseconds.
        .filter(|earlier| time(earlier).is_ok())
        .ok_or_else(|| {
            rhai_runtime_error(bounded_format!(
                "{span} seconds before {later} is not a time"
            ))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn before(earlier: &str, later: &str) -> Result<bool, Box<EvalAltResult>> {
        is_before(earlier.to_string(), later.to_string())
    }

    fn seconds(later: &str, span: &str) -> Result<String, Box<EvalAltResult>> {
        seconds_before(later.to_string(), span.to_string())
    }

    #[test]
    fn a_time_is_before_a_later_one_however_many_fraction_digits_either_carries() {
        let whole = "2026-10-15T12:00:01Z";
        let half_past = "2026-10-15T12:00:01.500Z";
        assert!(whole > half_past, "as text the whole second sorts after");
        assert!(before(whole, half_past).unwrap());
        assert!(!before(half_past, whole).unwrap());
        assert!(before("2026-10-15T12:00:01.099999Z", "2026-10-15T12:00:01.1Z").unwrap());
        assert!(before("2026-10-15T12:00:00Z", "2026-10-15T12:00:00.000001Z").unwrap());
    }

    #[test]
    fn a_time_is_not_before_itself_however_it_is_written() {
        assert!(!before("2026-10-15T12:00:01Z", "2026-10-15T12:00:01Z").unwrap());
        assert!(!before("2026-10-15T12:00:01.500Z", "2026-10-15T12:00:01.5Z").unwrap());
    }

    #[test]
    fn a_value_that_is_not_a_time_is_refused_by_name() {
        for (earlier, later) in [
            ("yesterday", "2026-10-15T12:00:01Z"),
            ("2026-10-15T12:00:01Z", "1760529601000000"),
            ("2026-10-15T12:00:01Z", ""),
        ] {
            let refused = before(earlier, later).unwrap_err().to_string();
            assert!(refused.contains("Not a time"), "{refused}");
        }
        let refused = seconds("1760529601000000", "1").unwrap_err().to_string();
        assert!(refused.contains("Not a time"), "{refused}");
    }

    #[test]
    fn a_time_seconds_before_another_is_written_as_the_engine_writes_times() {
        assert_eq!(
            seconds("2026-10-15T12:00:00Z", "10800").unwrap(),
            "2026-10-15T09:00:00Z"
        );
        assert_eq!(
            seconds("2026-10-15T12:00:00.5Z", "1").unwrap(),
            "2026-10-15T11:59:59.500Z"
        );
        assert_eq!(
            seconds("2026-10-15T12:00:00.000001+02:00", "0").unwrap(),
            "2026-10-15T10:00:00.000001Z"
        );
        let start = seconds("2026-10-15T12:00:00Z", "10800").unwrap();
        assert!(before(&start, "2026-10-15T09:00:00.000001Z").unwrap());
        assert!(!before(&start, "2026-10-15T09:00:00.000Z").unwrap());
    }

    #[test]
    fn a_span_that_is_not_whole_seconds_or_leaves_no_time_is_refused() {
        for span in ["", "-1", "1.5", "3h", " 1", "18446744073709551616"] {
            let refused = seconds("2026-10-15T12:00:00Z", span)
                .unwrap_err()
                .to_string();
            assert!(
                refused.contains("Not a whole number of seconds"),
                "{refused}"
            );
        }
        for span in ["70000000000", "18446744073709551615"] {
            let refused = seconds("2026-10-15T12:00:00Z", span)
                .unwrap_err()
                .to_string();
            assert!(refused.contains("is not a time"), "{span}: {refused}");
        }
    }

    #[test]
    fn to_num_accepts_both_json_shapes() {
        assert_eq!(to_num(Dynamic::from(0.5_f64)).unwrap(), 0.5);
        assert_eq!(to_num(Dynamic::from(7_i64)).unwrap(), 7.0);
        assert_eq!(to_num(Dynamic::from("0.5".to_string())).unwrap(), 0.5);
        assert_eq!(to_num(Dynamic::from("-2.99".to_string())).unwrap(), -2.99);
        assert_eq!(to_num(Dynamic::from("0".to_string())).unwrap(), 0.0);
    }

    #[test]
    fn to_num_names_the_offending_value_instead_of_silent_zero() {
        // parse_float("O.5") == 0.0 — a typo'd price-sheet rate silently
        // becomes a free service. to_num must refuse and NAME the value.
        let err = to_num(Dynamic::from("O.5".to_string()))
            .unwrap_err()
            .to_string();
        assert!(err.contains("O.5"), "error must name the value: {err}");
        assert!(to_num(Dynamic::from(String::new())).is_err());
    }

    #[test]
    fn to_num_refuses_non_numeric_types_and_non_finite() {
        let err = to_num(Dynamic::from(true)).unwrap_err().to_string();
        assert!(err.contains("bool"), "error must name the type: {err}");
        assert!(to_num(Dynamic::UNIT).is_err());
        assert!(to_num(Dynamic::from("NaN".to_string())).is_err());
        assert!(to_num(Dynamic::from("inf".to_string())).is_err());
        assert!(to_num(Dynamic::from(f64::NAN)).is_err());
    }

    #[test]
    fn test_parse_float_positive() {
        assert_eq!(parse_float("2.99".to_string()), 2.99);
        assert_eq!(parse_float("100.5".to_string()), 100.5);
        assert_eq!(parse_float("0.5".to_string()), 0.5);
    }

    #[test]
    fn test_parse_float_negative() {
        assert_eq!(parse_float("-2.99".to_string()), -2.99);
        assert_eq!(parse_float("-100.5".to_string()), -100.5);
        assert_eq!(parse_float("-0.5".to_string()), -0.5);
    }

    #[test]
    fn test_parse_float_integers() {
        assert_eq!(parse_float("42".to_string()), 42.0);
        assert_eq!(parse_float("-42".to_string()), -42.0);
        assert_eq!(parse_float("0".to_string()), 0.0);
    }

    #[test]
    fn test_parse_float_leading_decimal() {
        // Rust's f64::parse() actually supports leading decimals!
        assert_eq!(parse_float(".99".to_string()), 0.99);
        assert_eq!(parse_float(".5".to_string()), 0.5);
    }

    #[test]
    fn test_parse_float_invalid() {
        assert_eq!(parse_float("invalid".to_string()), 0.0);
        assert_eq!(parse_float("".to_string()), 0.0);
        assert_eq!(parse_float("abc123".to_string()), 0.0);
    }

    #[test]
    fn test_parse_float_edge_cases() {
        assert_eq!(parse_float("0.0".to_string()), 0.0);
        assert_eq!(parse_float("-0.0".to_string()), -0.0);
        assert_eq!(parse_float("  2.99  ".to_string()), 0.0); // Whitespace causes failure
    }

    #[test]
    fn test_parse_float_with_trim() {
        // If you want to handle whitespace, trim first
        let with_whitespace = "  2.99  ";
        assert_eq!(parse_float(with_whitespace.trim().to_string()), 2.99);

        let with_leading_space = " .99";
        assert_eq!(parse_float(with_leading_space.trim().to_string()), 0.99);
    }

    #[test]
    fn test_parse_float_substring_scenario() {
        // Simulating the scenario from rideshare code
        let negative_amount = "-2.99";
        let positive_amount = "2.99";

        // Substring of negative number (removing the minus sign)
        let result_neg = parse_float(negative_amount[1..].to_string());
        assert_eq!(result_neg, 2.99);

        // Substring of positive number - actually works!
        let result_pos = parse_float(positive_amount[1..].to_string());
        assert_eq!(result_pos, 0.99); // ".99" parses successfully to 0.99
    }
}
