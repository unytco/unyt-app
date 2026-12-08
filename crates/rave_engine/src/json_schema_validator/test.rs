#[cfg(test)]
mod tests {
    use crate::bounded::MAX_DETAIL_BYTES;
    use crate::json_schema_validator::*;
    use serde_json::json;

    // Test: Valid schema
    #[test]
    fn test_valid_schema() {
        let schema = json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "age": { "type": "integer" }
            },
            "required": ["name", "age"]
        });

        let result = is_valid_schema(&schema);
        assert_eq!(result, Ok(()));
    }

    // Test: Invalid schema (missing 'type')
    #[test]
    fn test_invalid_schema_missing_type() {
        let schema = json!({
            "properties": {
                "name": { "type": "string" },
                "age": { "type": "integer" }
            }
        });

        let result = is_valid_schema(&schema);
        assert_eq!(
            result,
            Err("Schema must contain a 'type', at #".to_string())
        );
    }

    // Test: Invalid schema (unsupported type)
    #[test]
    fn test_invalid_schema_unsupported_type() {
        let schema = json!({
            "type": "unsupported_type",
            "properties": {
                "name": { "type": "string" }
            }
        });

        let result = is_valid_schema(&schema);
        assert_eq!(
            result,
            Err("Unsupported schema type: unsupported_type, at #".to_string())
        );
    }

    // Test: Valid instance against valid schema
    #[test]
    fn test_validate_json_schema_valid() {
        let schema = json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "age": { "type": "integer" }
            },
            "required": ["name", "age"]
        });

        let instance = json!({
            "name": "John",
            "age": 30
        });

        let result = validate_json_schema(&schema, &instance);
        assert_eq!(result, Ok(()));
    }

    // Test: Invalid instance against valid schema
    #[test]
    fn test_validate_json_schema_invalid() {
        let schema = json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "age": { "type": "integer" }
            },
            "required": ["name", "age"]
        });

        let instance = json!({
            "name": "John"
        });

        let mismatch = validate_json_schema(&schema, &instance).expect_err("age is required");
        assert_eq!(mismatch.path(), ["age"]);
        assert_eq!(mismatch.reason(), "Missing required field");
    }

    // Test: Basic types validation
    #[test]
    fn test_basic_types() {
        let schema = json!({
            "type": "object",
            "properties": {
                "string_field": { "type": "string" },
                "number_field": { "type": "number" },
                "integer_field": { "type": "integer" },
                "boolean_field": { "type": "boolean" },
                "null_field": { "type": "null" },
                "array_field": { "type": "array" }
            }
        });

        let valid_instance = json!({
            "string_field": "test",
            "number_field": 10.5,
            "integer_field": 42,
            "boolean_field": true,
            "null_field": null,
            "array_field": [1, 2, 3]
        });

        assert_eq!(validate_json_schema(&schema, &valid_instance), Ok(()));

        let invalid_instance = json!({
            "string_field": 123,  // wrong type
            "number_field": "10.5", // wrong type
            "integer_field": 42.5,  // not an integer
            "boolean_field": "true", // wrong type
            "null_field": 0,        // wrong type
            "array_field": "not an array" // wrong type
        });

        assert!(validate_json_schema(&schema, &invalid_instance).is_err());
    }

    // Test: Array validation
    #[test]
    fn test_array_validation() {
        let schema = json!({
            "type": "array",
            "items": { "type": "string" },
            "minItems": 2,
            "maxItems": 4,
            "uniqueItems": true
        });

        let valid_instance = json!(["a", "b", "c"]);
        assert_eq!(validate_json_schema(&schema, &valid_instance), Ok(()));

        let invalid_length = json!(["a"]);
        assert!(validate_json_schema(&schema, &invalid_length).is_err());

        let invalid_type = json!([1, "b", "c"]);
        assert!(validate_json_schema(&schema, &invalid_type).is_err());

        let duplicate_items = json!(["a", "a", "b"]);
        assert!(validate_json_schema(&schema, &duplicate_items).is_err());
    }

    // Test: Number constraints
    #[test]
    fn test_number_constraints() {
        let schema = json!({
            "type": "object",
            "properties": {
                "value": {
                    "type": "number",
                    "minimum": 0,
                    "maximum": 100,
                    "multipleOf": 5
                }
            }
        });

        let valid_instance = json!({ "value": 25 });
        assert_eq!(validate_json_schema(&schema, &valid_instance), Ok(()));

        let invalid_min = json!({ "value": -1 });
        assert!(validate_json_schema(&schema, &invalid_min).is_err());

        let invalid_max = json!({ "value": 101 });
        assert!(validate_json_schema(&schema, &invalid_max).is_err());

        let invalid_multiple = json!({ "value": 27 });
        assert!(validate_json_schema(&schema, &invalid_multiple).is_err());
    }

    // Test: String constraints
    #[test]
    fn test_string_constraints() {
        let schema = json!({
            "type": "object",
            "properties": {
                "value": {
                    "type": "string",
                    "minLength": 3,
                    "maxLength": 10,
                    "pattern": "^[A-Za-z]+$"
                }
            }
        });

        let valid_instance = json!({ "value": "Hello" });
        assert_eq!(validate_json_schema(&schema, &valid_instance), Ok(()));

        let invalid_min_length = json!({ "value": "ab" });
        assert!(validate_json_schema(&schema, &invalid_min_length).is_err());

        let invalid_max_length = json!({ "value": "toolongstring" });
        assert!(validate_json_schema(&schema, &invalid_max_length).is_err());

        let invalid_pattern = json!({ "value": "Hello123" });
        assert!(validate_json_schema(&schema, &invalid_pattern).is_err());
    }

    // Test: Nested array validation
    #[test]
    fn test_nested_array_validation() {
        let schema = json!({
            "type": "object",
            "properties": {
                "unyt_allocation": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "agent": { "type": "string" },
                            "amount": {
                                "type": "array",
                                "items": { "type": "number" }
                            }
                        },
                        "required": ["agent", "amount"]
                    }
                }
            },
            "required": ["unyt_allocation"]
        });

        let valid_instance = json!({
            "unyt_allocation": [{
                "agent": "uhCAkL9ry68Urot_86esnhqYjPJqTCXC5Te403Ho7s_QNM4Jtr9eT",
                "amount": [10]
            }]
        });

        let result = validate_json_schema(&schema, &valid_instance);
        assert_eq!(result, Ok(()));

        let invalid_instance = json!({
            "unyt_allocation": [{
                "agent": "uhCAkL9ry68Urot_86esnhqYjPJqTCXC5Te403Ho7s_QNM4Jtr9eT",
                "amount": ["10"]  // string instead of number
            }]
        });

        let result = validate_json_schema(&schema, &invalid_instance);
        assert!(result.is_err());
    }

    // -----------------------------------------------------------------------
    // What the instance costs to check, and what an optional property takes.
    // -----------------------------------------------------------------------

    fn unique_array_schema() -> serde_json::Value {
        json!({ "type": "array", "items": { "type": "any" }, "uniqueItems": true })
    }

    #[test]
    fn a_duplicate_is_found_wherever_it_sits() {
        let schema = unique_array_schema();
        let distinct: Vec<serde_json::Value> = (0..2000).map(|i| json!({ "i": i })).collect();
        assert_eq!(validate_json_schema(&schema, &json!(distinct)), Ok(()));

        for pair in [(0, 1), (0, 1999), (1998, 1999)] {
            let mut items = distinct.clone();
            items[pair.1] = items[pair.0].clone();
            assert!(
                validate_json_schema(&schema, &json!(items)).is_err(),
                "a duplicate at {pair:?} must be found"
            );
        }
    }

    #[test]
    fn checking_for_duplicates_is_linear_in_the_array() {
        // Loose on purpose: it is here to catch a return to comparing every
        // pair, which is 1.25 billion comparisons at this length and takes
        // tens of seconds, not to measure the machine.
        let items: Vec<serde_json::Value> = (0..50_000).map(|i| json!({ "i": i })).collect();
        let started = std::time::Instant::now();
        assert_eq!(
            validate_json_schema(&unique_array_schema(), &json!(items)),
            Ok(())
        );
        let elapsed = started.elapsed();
        assert!(elapsed.as_secs() < 10, "checking took {elapsed:?}");
    }

    #[test]
    fn a_duplicate_object_is_found_whatever_order_its_keys_are_written_in() {
        // `serde_json` may be built to preserve key order, so the two objects
        // below are not the same text, and `==` is what says they are equal.
        let items = json!([
            { "a": 1, "b": { "c": [1, 2], "d": null } },
            { "b": { "d": null, "c": [1, 2] }, "a": 1 },
        ]);
        assert!(validate_json_schema(&unique_array_schema(), &items).is_err());
    }

    #[test]
    fn the_two_zeroes_are_one_duplicate() {
        // `serde_json` compares two floats as `f64`, where `-0.0 == 0.0`, so
        // the two have to land in one bucket for `==` to be asked at all.
        assert!(validate_json_schema(&unique_array_schema(), &json!([0.0, -0.0])).is_err());
    }

    #[test]
    fn items_are_duplicates_only_when_serde_json_calls_them_equal() {
        crate::json_schema_validator::collide::set(true);
        let integer_after_float = validate_json_schema(&unique_array_schema(), &json!([1.0, 1]));
        let same_float = validate_json_schema(&unique_array_schema(), &json!([1.5, 1.5]));
        crate::json_schema_validator::collide::set(false);
        assert_eq!(integer_after_float, Ok(()));
        assert!(same_float.is_err_and(|e| e.reason().contains("positions 0 and 1")));
    }

    #[test]
    fn an_array_is_not_a_duplicate_of_its_own_reordering() {
        let items = json!([[1, 2], [2, 1]]);
        assert_eq!(validate_json_schema(&unique_array_schema(), &items), Ok(()));
    }

    #[test]
    fn one_pattern_compiles_once_however_many_strings_it_checks() {
        let schema = json!({
            "type": "array",
            "items": { "type": "string", "pattern": "^[0-9]+$" },
        });
        let instance: serde_json::Value =
            json!((0..10_000).map(|i| i.to_string()).collect::<Vec<String>>());

        crate::json_schema_validator::compiles::take();
        assert_eq!(validate_json_schema(&schema, &instance), Ok(()));
        assert_eq!(
            crate::json_schema_validator::compiles::take(),
            1,
            "the pattern is compiled once per call, not once per string"
        );
    }

    #[test]
    fn each_distinct_pattern_compiles_once() {
        let schema = json!({
            "type": "object",
            "properties": {
                "digits": { "type": "array", "items": { "type": "string", "pattern": "^[0-9]+$" } },
                "letters": { "type": "array", "items": { "type": "string", "pattern": "^[a-z]+$" } },
            },
            "required": ["digits", "letters"],
        });
        let instance = json!({
            "digits": ["1", "2", "3"],
            "letters": ["a", "b", "c"],
        });

        crate::json_schema_validator::compiles::take();
        assert_eq!(validate_json_schema(&schema, &instance), Ok(()));
        assert_eq!(crate::json_schema_validator::compiles::take(), 2);
    }

    /// A schema of `count` distinct patterns, each over its own array, and the
    /// instance that satisfies it. Properties sort by name, so the highest
    /// numbered pattern is the last one reached.
    fn many_patterns(count: usize, items: usize) -> (serde_json::Value, serde_json::Value) {
        let mut properties = serde_json::Map::new();
        let mut instance = serde_json::Map::new();
        for i in 0..count {
            properties.insert(
                format!("p{i:03}"),
                json!({ "type": "array", "items": { "type": "string", "pattern": format!("^{i}[0-9]*$") } }),
            );
            instance.insert(
                format!("p{i:03}"),
                json!(vec![i.to_string(); if i + 1 == count { items } else { 1 }]),
            );
        }
        (
            json!({ "type": "object", "properties": properties }),
            serde_json::Value::Object(instance),
        )
    }

    #[test]
    fn a_schema_at_the_pattern_bound_still_checks() {
        let (schema, instance) = many_patterns(MAX_COMPILED_PATTERNS, 1);
        crate::json_schema_validator::compiles::take();
        assert_eq!(validate_json_schema(&schema, &instance), Ok(()));
        assert_eq!(
            crate::json_schema_validator::compiles::take(),
            MAX_COMPILED_PATTERNS,
            "one compile per distinct pattern"
        );
    }

    #[test]
    fn a_schema_past_the_pattern_bound_is_refused_before_it_compiles_the_one_past_it() {
        // What one check compiles cannot grow with the schema its author wrote,
        // so past the bound the check is refused and the pattern past it is
        // never compiled.
        let (schema, instance) = many_patterns(MAX_COMPILED_PATTERNS + 1, 10_000);
        crate::json_schema_validator::compiles::take();
        let result = validate_json_schema(&schema, &instance);
        assert!(
            matches!(&result, Err(e) if e.reason().contains("distinct patterns")),
            "the check is refused, got {result:?}"
        );
        assert_eq!(
            crate::json_schema_validator::compiles::take(),
            MAX_COMPILED_PATTERNS,
            "the pattern past the bound is not compiled"
        );
    }

    fn optional_and_required_schema() -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "receiver": { "type": "string" },
                "note": { "type": "string" },
                "either": { "type": ["string", "integer"] },
            },
            "required": ["receiver"],
        })
    }

    #[test]
    fn an_optional_property_takes_a_null_and_a_required_one_does_not() {
        let schema = optional_and_required_schema();
        let receiver = "uhCAkL9ry68Urot_86esnhqYjPJqTCXC5Te403Ho7s_QNM4Jtr9eT";

        assert_eq!(
            validate_json_schema(&schema, &json!({ "receiver": receiver, "note": null })),
            Ok(())
        );
        assert_eq!(
            validate_json_schema(&schema, &json!({ "receiver": receiver, "either": null })),
            Ok(())
        );
        assert!(validate_json_schema(&schema, &json!({ "receiver": null })).is_err());
    }

    #[test]
    fn an_optional_input_records_a_null_and_a_required_one_does_not() {
        let signature = json!({
            "type": "object",
            "properties": { "inputs": optional_and_required_schema() },
        });
        let receiver = json!({ "data": "uhCAkL9ry68Urot_86esnhqYjPJqTCXC5Te403Ho7s_QNM4Jtr9eT" });

        assert_eq!(
            validate_rave_inputs(
                &signature,
                &json!({ "inputs": { "receiver": receiver, "note": { "data": null } } })
            ),
            Ok(())
        );
        assert!(validate_rave_inputs(
            &signature,
            &json!({ "inputs": { "receiver": { "data": null } } })
        )
        .is_err());
    }

    #[test]
    fn an_optional_property_that_is_present_is_still_checked() {
        let schema = optional_and_required_schema();
        let receiver = "uhCAkL9ry68Urot_86esnhqYjPJqTCXC5Te403Ho7s_QNM4Jtr9eT";

        assert!(
            validate_json_schema(&schema, &json!({ "receiver": receiver, "note": 7 })).is_err()
        );
        assert!(
            validate_json_schema(&schema, &json!({ "receiver": receiver, "either": true }))
                .is_err()
        );
        assert_eq!(
            validate_json_schema(&schema, &json!({ "receiver": receiver, "either": 7 })),
            Ok(())
        );
    }

    // -----------------------------------------------------------------------
    // What a mismatch says: where the value that failed sits, never the value.
    // -----------------------------------------------------------------------

    fn signature_holding(schema: serde_json::Value) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "inputs": {
                    "type": "object",
                    "properties": { "bulk": schema },
                },
            },
        })
    }

    #[test]
    fn a_mismatch_names_the_path_to_the_value_that_failed() {
        let schema = signature_holding(json!({
            "type": "array",
            "items": { "type": "object", "properties": { "to": { "type": "string" } } },
        }));
        let instance = json!({ "inputs": { "bulk": { "data": [{ "to": "a" }, { "to": 7 }] } } });
        let mismatch = validate_rave_inputs(&schema, &instance).expect_err("item 1 is refused");
        assert_eq!(mismatch.path(), ["inputs", "bulk", "1", "to"]);
        assert_eq!(
            mismatch.to_string(),
            "inputs.bulk.1.to: Expected string value"
        );
    }

    #[test]
    fn a_mismatch_carries_none_of_the_value_that_failed() {
        let bulk: Vec<u64> = (0..100_000).collect();
        for schema in [
            json!({ "type": "string" }),
            json!({ "type": "object", "properties": {} }),
        ] {
            let instance = json!({ "inputs": { "bulk": { "data": bulk } } });
            let mismatch = validate_rave_inputs(&signature_holding(schema), &instance)
                .expect_err("an array is neither a string nor an object");
            assert_eq!(mismatch.path(), ["inputs", "bulk"]);
            assert!(
                mismatch.to_string().len() < 64,
                "the mismatch copied the value: {} bytes",
                mismatch.to_string().len()
            );
        }
    }

    #[test]
    fn a_mismatch_bounds_what_the_schema_author_wrote() {
        let key = "k".repeat(10 * MAX_DETAIL_BYTES);
        let pattern = format!("^{}$", "p".repeat(MAX_PATTERN_BYTES - 2));
        let schema = json!({
            "type": "object",
            "properties": { key.clone(): { "type": "string", "pattern": pattern } },
            "required": [key],
        });
        let mismatch = validate_json_schema(&schema, &json!({ key.clone(): "q" }))
            .expect_err("the pattern refuses q");
        assert!(mismatch.path()[0].len() <= MAX_DETAIL_BYTES + '…'.len_utf8());
        assert!(mismatch.reason().len() <= MAX_DETAIL_BYTES + '…'.len_utf8());
        let missing = validate_json_schema(&schema, &json!({})).expect_err("the key is required");
        assert!(missing.path()[0].len() <= MAX_DETAIL_BYTES + '…'.len_utf8());
    }

    // -----------------------------------------------------------------------
    // What a check may cost, whatever the schema nests or the instance holds.
    // -----------------------------------------------------------------------

    use crate::json_schema_validator::spent;
    use serde_json::Value;

    fn is_over_budget(result: &Result<(), SchemaMismatch>) -> bool {
        matches!(result, Err(mismatch) if mismatch.is_over_budget()
            && mismatch.reason().contains("needs more than its"))
    }

    /// `depth` levels, each a type list naming `object` twice, over an instance
    /// whose leaf is a number where a string is expected. Every level's object
    /// alternative fails at the leaf, which a walk per name pays for twice a
    /// level.
    fn nested_type_lists(depth: usize) -> (Value, Value) {
        let mut schema = json!({ "type": "string" });
        let mut instance = json!(1);
        for _ in 0..depth {
            schema = json!({ "type": ["object", "object"], "properties": { "a": schema } });
            instance = json!({ "a": instance });
        }
        (
            json!({ "type": "object", "properties": { "a": schema } }),
            json!({ "a": instance }),
        )
    }

    #[test]
    fn a_type_list_walks_a_value_once_however_deep_the_lists_nest() {
        for depth in [10, 22, MAX_SCHEMA_DEPTH - 2] {
            let (schema, instance) = nested_type_lists(depth);
            let mismatch =
                validate_json_schema(&schema, &instance).expect_err("the leaf is a number");
            assert_eq!(
                mismatch.reason(),
                "Expected string value",
                "at depth {depth}"
            );
            assert_eq!(mismatch.path().len(), depth + 1);
            assert!(
                spent::last() < 20 * depth as u64,
                "depth {depth} spent {} steps",
                spent::last()
            );
        }
    }

    #[test]
    fn a_type_list_admits_what_any_of_its_types_admits() {
        let objects = json!({
            "type": "array",
            "items": { "type": ["object", "null"], "properties": { "n": { "type": "number" } } },
        });
        assert_eq!(
            validate_json_schema(&objects, &json!([{ "n": 1 }, null])),
            Ok(())
        );
        let deep = validate_json_schema(&objects, &json!([{ "n": "1" }])).expect_err("n is text");
        assert_eq!(deep.path(), ["0", "n"]);
        let neither = validate_json_schema(&objects, &json!([true])).expect_err("a boolean");
        assert_eq!(
            neither.reason(),
            "Value does not match any of the allowed types: object, null"
        );

        let scalars = json!({ "type": "array", "items": { "type": ["string", "integer"] } });
        assert_eq!(validate_json_schema(&scalars, &json!(["a", 3])), Ok(()));
        let anything = json!({ "type": "array", "items": { "type": ["null", "any"] } });
        assert_eq!(validate_json_schema(&anything, &json!([true, {}])), Ok(()));
    }

    /// `objects` empty objects, each checked against a schema of `properties`
    /// properties.
    fn many_objects_many_properties(objects: usize, properties: usize) -> (Value, Value) {
        let properties: serde_json::Map<String, Value> = (0..properties)
            .map(|i| (format!("p{i}"), json!({ "type": "string" })))
            .collect();
        (
            json!({ "type": "array", "items": { "type": "object", "properties": properties } }),
            json!(vec![json!({}); objects]),
        )
    }

    #[test]
    fn each_schema_property_an_object_is_checked_against_is_charged() {
        let (schema, instance) = many_objects_many_properties(100, 100);
        assert_eq!(validate_json_schema(&schema, &instance), Ok(()));
        assert!(spent::last() > 100 * 100, "{} steps", spent::last());

        let (schema, instance) = many_objects_many_properties(10_000, 10_000);
        assert!(is_over_budget(&validate_json_schema(&schema, &instance)));
    }

    #[test]
    fn each_required_entry_an_object_is_checked_against_is_charged() {
        let names: Vec<String> = (0..1_000).map(|at| format!("r{at}")).collect();
        let holding: serde_json::Map<String, Value> =
            names.iter().map(|name| (name.clone(), json!(0))).collect();
        let schema = json!({
            "type": "array",
            "items": { "type": "object", "properties": {}, "required": names },
        });
        let instance = json!(vec![Value::Object(holding); 50]);
        assert_eq!(validate_json_schema(&schema, &instance), Ok(()));
        assert!(spent::last() >= 50 * 1_000, "{} steps", spent::last());
    }

    #[test]
    fn each_name_looked_up_is_charged_the_keys_of_the_object_it_looks_in() {
        use crate::rhai_engine::MAX_MAP_SIZE;
        let per_lookup = (MAX_MAP_SIZE / KEYS_PER_STEP) as u64;
        let wide = |value: Value| -> serde_json::Map<String, Value> {
            (0..MAX_MAP_SIZE)
                .map(|at| (format!("k{at}"), value.clone()))
                .collect()
        };
        let spent_on = |schema: Value, instance: Value| {
            assert_eq!(validate_json_schema(&schema, &instance), Ok(()));
            spent::last()
        };
        let ten_wide = json!(vec![Value::Object(wide(json!(0))); 10]);
        let each = |schema: Value| json!({ "type": "array", "items": schema });

        let listed = each(json!({ "type": "object", "properties": { "k0": { "type": "any" } } }));
        assert!(spent_on(listed, ten_wide.clone()) >= 10 * per_lookup);
        let required = each(json!({ "type": "object", "properties": {}, "required": ["k0"] }));
        assert!(spent_on(required, ten_wide) >= 10 * per_lookup);

        let unlisted: serde_json::Map<String, Value> =
            (0..16).map(|at| (format!("x{at}"), json!(0))).collect();
        let ten_narrow = json!(vec![Value::Object(unlisted); 10]);
        let mut schema = json!({ "type": "object", "properties": wide(json!({ "type": "any" })) });
        let without = spent_on(each(schema.clone()), ten_narrow.clone());
        schema["additionalProperties"] = json!({ "type": "any" });
        let with = spent_on(each(schema), ten_narrow);
        assert!(
            with - without >= 10 * 16 * per_lookup,
            "{without}, then {with}"
        );

        let literal = Value::Object(wide(json!(0)));
        let fixed = json!({ "type": "object", "properties": {}, "enum": [literal.clone()] });
        assert!(spent_on(fixed, literal) >= MAX_MAP_SIZE as u64 * per_lookup);

        let mut entry = wide(json!(0));
        entry.insert("data".into(), json!(0));
        let entries = vec![Value::Object(entry); 10];
        let signature = json!({
            "type": "object",
            "properties": {
                "inputs": {
                    "type": "object",
                    "properties": { "paid": { "type": "array", "items": { "type": "any" } } },
                },
            },
        });
        let inputs = json!({ "inputs": { "paid": entries } });
        assert_eq!(validate_rave_inputs(&signature, &inputs), Ok(()));
        assert!(spent::last() >= 10 * per_lookup, "{} steps", spent::last());
    }

    #[test]
    fn a_pattern_is_charged_its_weight_times_the_bytes_it_reads_before_it_runs() {
        // Two thousand states live on every byte, and none of them ever match.
        let schema = json!({ "type": "string", "pattern": "[ab]*a[ab]{2000}[^ab]" });
        let text = json!("ab".repeat(50_000));
        crate::json_schema_validator::matches::take();
        assert!(is_over_budget(&validate_json_schema(&schema, &text)));
        assert_eq!(
            crate::json_schema_validator::matches::take(),
            0,
            "the match ran before it was charged"
        );

        let short = json!("ab".repeat(500));
        let refused = validate_json_schema(&schema, &short).expect_err("never matches");
        assert!(!refused.is_over_budget());
    }

    #[test]
    fn a_sparse_state_is_charged_every_transition_it_scans() {
        // Some three hundred states, each scanning sixty-four ranges for a
        // byte that only the last of them admits, and every state live on
        // every byte.
        let class: String = (0..64u8).map(|i| format!("\\x{:02x}", i * 2 + 1)).collect();
        let schema = json!({
            "type": "string",
            "pattern": format!("[{class}]*[{class}]{{300}}[^{class}]"),
        });
        let text = json!("\u{7f}".repeat(10_000));
        assert!(is_over_budget(&validate_json_schema(&schema, &text)));
    }

    #[test]
    fn a_pattern_full_of_groups_caches_no_slot_for_them() {
        let schema = json!({
            "type": "string",
            "pattern": format!("a{{5000}}{}", "()".repeat(500)),
        });
        let mut checker = Checker::new();
        assert_eq!(checker.prepare(&schema), Ok(()));
        let cache = checker.patterns[0].cache.memory_usage();
        assert!(cache < 1024 * 1024, "the cache holds {cache} bytes");
    }

    #[test]
    fn a_pattern_that_can_match_inside_a_character_is_refused() {
        // The PikeVM would retry each of those matches from the next byte.
        for pattern in [r"(?-u:\B)", r"(?-u:\b{start-half})", r"(?-u:\b{end-half})"] {
            let schema = json!({ "type": "string", "pattern": pattern });
            assert!(
                is_valid_schema(&schema).is_err_and(|e| e.contains("word boundary")),
                "{pattern} was accepted"
            );
        }
        for pattern in [r"(?-u:\b)", r"\B", r"\b{start-half}"] {
            let schema = json!({ "type": "string", "pattern": pattern });
            assert_eq!(is_valid_schema(&schema), Ok(()), "{pattern} was refused");
        }
    }

    #[test]
    fn a_pattern_that_ignores_case_is_refused_before_it_compiles() {
        crate::json_schema_validator::compiles::take();
        for pattern in [r"(?i)\p{Any}", r"x(?i:y)", r"(?xi)z"] {
            let schema = json!({ "type": "string", "pattern": pattern });
            assert!(
                is_valid_schema(&schema).is_err_and(|e| e.contains("regardless of case")),
                "{pattern} was accepted"
            );
        }
        assert_eq!(crate::json_schema_validator::compiles::take(), 0);
        for pattern in [r"(?-i)x", r"\(\?i\)", r"[(?i)]"] {
            let schema = json!({ "type": "string", "pattern": pattern });
            assert_eq!(is_valid_schema(&schema), Ok(()), "{pattern} was refused");
        }
    }

    #[test]
    fn a_pattern_is_charged_by_the_bytes_of_its_text() {
        let nested = format!("{}a{}", "(".repeat(240), ")".repeat(240));
        let schema = json!({
            "type": "object",
            "properties": { "a": { "type": "string", "pattern": nested } },
        });
        assert_eq!(validate_json_schema(&schema, &json!({})), Ok(()));
        assert!(spent::last() >= 13 * 481, "{} steps", spent::last());
    }

    #[test]
    fn a_comparison_is_charged_the_heavier_item() {
        // An object compared on the left looks up, and so hashes, each of its
        // keys in the other, so a heavy item can cost every comparison it
        // takes part in.
        let heavy = json!({ "k".repeat(1024 * 1024): 0, "b": 0 });
        let mut items = vec![heavy];
        items.extend((0..30).map(|i| json!({ "a": i, "b": 0 })));
        crate::json_schema_validator::collide::set(true);
        let verdict = validate_json_schema(&unique_array_schema(), &json!(items));
        crate::json_schema_validator::collide::set(false);
        assert!(is_over_budget(&verdict), "got {verdict:?}");
    }

    #[test]
    fn compiling_a_pattern_is_charged_its_weight() {
        let schema = json!({
            "type": "object",
            "properties": { "a": { "type": "string", "pattern": "[ab]*a[ab]{2000}[^ab]" } },
        });
        assert_eq!(validate_json_schema(&schema, &json!({})), Ok(()));
        // Two thousand states, at six steps each.
        assert!(spent::last() >= 6 * 2000, "{} steps", spent::last());
    }

    #[test]
    fn each_value_visited_is_charged() {
        let schema = json!({ "type": "array", "items": { "type": "null" } });
        assert_eq!(
            validate_json_schema(&schema, &json!(vec![(); 100_000])),
            Ok(())
        );
        assert!(spent::last() >= 100_000, "{} steps", spent::last());
    }

    #[test]
    fn a_check_that_runs_out_stays_out() {
        let mut checker = Checker::new();
        assert!(checker.spend(MAX_STEPS).is_ok());
        assert!(checker.spend(1).is_err());

        let mut checker = Checker::new();
        assert!(checker.spend(MAX_STEPS + 1).is_err());
        assert!(checker.spend(1).is_err(), "a failed spend leaves nothing");
    }

    #[test]
    fn comparing_items_that_share_a_bucket_is_charged() {
        let items = json!((0..5_000).map(|i| json!([i])).collect::<Vec<_>>());
        crate::json_schema_validator::collide::set(true);
        let colliding = validate_json_schema(&unique_array_schema(), &items);
        let duplicate = validate_json_schema(&unique_array_schema(), &json!([[1], [2], [1]]));
        crate::json_schema_validator::collide::set(false);
        assert!(is_over_budget(&colliding), "got {colliding:?}");
        assert!(duplicate.is_err_and(|e| e.reason().contains("positions 0 and 2")));
        assert_eq!(validate_json_schema(&unique_array_schema(), &items), Ok(()));
    }

    #[test]
    fn a_value_a_nested_unique_items_hashes_again_is_charged_again() {
        let instance = json!((0..100u64)
            .map(|row| (0..100u64).map(|i| row * 1000 + i).collect::<Vec<_>>())
            .collect::<Vec<_>>());
        let unique_rows = |inner: bool| {
            json!({
                "type": "array",
                "uniqueItems": true,
                "items": { "type": "array", "uniqueItems": inner, "items": { "type": "any" } },
            })
        };
        assert_eq!(validate_json_schema(&unique_rows(false), &instance), Ok(()));
        let once = spent::last();
        assert!(
            once >= 100 * 100,
            "the rows' numbers hashed in {once} steps"
        );
        assert_eq!(validate_json_schema(&unique_rows(true), &instance), Ok(()));
        let twice = spent::last();
        assert!(twice >= once + 100 * 100, "{once} steps, then {twice}");
    }

    #[test]
    fn a_long_name_or_string_costs_in_proportion_to_its_length() {
        let name = "n".repeat(64 * 1024);
        let schema = json!({
            "type": "object",
            "properties": { name.clone(): { "type": "array", "uniqueItems": true, "items": { "type": "any" } } },
            "required": [name.clone()],
        });
        let long = |c: char| c.to_string().repeat(64 * 1024);
        let keyed = json!({ long('k'): 1 });
        assert_eq!(
            validate_json_schema(&schema, &json!({ name: [long('x'), long('y'), keyed] })),
            Ok(())
        );
        // The name prepared, required and looked up; two strings and a key
        // hashed: six reads of 64 KiB, at a step per two bytes.
        assert!(spent::last() >= 6 * 32 * 1024, "{} steps", spent::last());
    }

    #[test]
    fn a_schema_is_refused_past_each_bound_it_is_held_to() {
        let nested = |depth: usize| {
            let mut schema = json!({ "type": "any" });
            for _ in 1..depth {
                schema = json!({ "type": "array", "items": schema });
            }
            schema
        };
        assert_eq!(is_valid_schema(&nested(MAX_SCHEMA_DEPTH)), Ok(()));
        assert!(is_valid_schema(&nested(MAX_SCHEMA_DEPTH + 1))
            .is_err_and(|e| e.contains("levels deep")));

        let list =
            |names: usize| json!({ "type": "array", "items": { "type": vec!["null"; names] } });
        assert_eq!(is_valid_schema(&list(MAX_TYPE_NAMES)), Ok(()));
        assert!(is_valid_schema(&list(MAX_TYPE_NAMES + 1)).is_err_and(|e| e.contains("may name")));

        let pattern = |pattern: String| json!({ "type": "string", "pattern": pattern });
        assert_eq!(
            is_valid_schema(&pattern("a".repeat(MAX_PATTERN_BYTES))),
            Ok(())
        );
        assert!(is_valid_schema(&pattern("a".repeat(MAX_PATTERN_BYTES + 1)))
            .is_err_and(|e| e.contains("bytes long")));
        assert_eq!(is_valid_schema(&pattern(r"\w{10}".to_string())), Ok(()));
        assert!(is_valid_schema(&pattern(r"\w{20}".to_string()))
            .is_err_and(|e| e.contains("exceeded limit")));
    }

    #[test]
    fn a_type_the_check_cannot_read_refuses_the_schema_wherever_it_sits() {
        let under_a_property = |type_name: &Value| json!({ "type": "object", "properties": { "a": { "type": type_name } } });
        let under_items = |type_name: &Value| json!({ "type": "array", "items": { "type": "array", "items": { "type": type_name } } });
        for (type_name, reason) in [
            (json!("strnig"), "Unsupported schema type: strnig"),
            (json!(["null", "strnig"]), "Unsupported schema type: strnig"),
            (json!(["null", 1]), "A type list may hold only type names"),
            (json!([]), "A type list must name a type"),
            (
                json!(1),
                "'type' in schema must be a type name or a list of them",
            ),
        ] {
            for (schema, unreached, at) in [
                (under_a_property(&type_name), json!({}), "#/properties/a"),
                (under_items(&type_name), json!([]), "#/items/items"),
            ] {
                let reason = format!("{reason}, at {at}");
                assert_eq!(is_valid_schema(&schema), Err(reason.clone()), "{schema}");
                let refusal = validate_json_schema(&schema, &unreached)
                    .expect_err("the schema is refused before any value reaches the node");
                assert_eq!(refusal.reason(), reason);
            }
        }
    }

    /// Every keyword a type is checked by, with a node that names the type and
    /// a value the keyword refuses, so dropping the type would switch a check
    /// off.
    #[test]
    fn a_node_holding_a_keyword_its_type_is_checked_by_must_name_the_type() {
        let keywords = [
            (
                "properties",
                json!({ "type": "object", "properties": { "a": { "type": "string" } } }),
                json!({ "a": 1 }),
            ),
            (
                "required",
                json!({ "type": "object", "required": ["a"] }),
                json!({}),
            ),
            (
                "additionalProperties",
                json!({ "type": "object", "additionalProperties": false }),
                json!({ "a": 1 }),
            ),
            (
                "items",
                json!({ "type": "array", "items": { "type": "string" } }),
                json!([1]),
            ),
            (
                "minItems",
                json!({ "type": "array", "minItems": 1 }),
                json!([]),
            ),
            (
                "maxItems",
                json!({ "type": "array", "maxItems": 0 }),
                json!([1]),
            ),
            (
                "uniqueItems",
                json!({ "type": "array", "uniqueItems": true }),
                json!([1, 1]),
            ),
            (
                "minLength",
                json!({ "type": "string", "minLength": 2 }),
                json!("a"),
            ),
            (
                "maxLength",
                json!({ "type": "string", "maxLength": 1 }),
                json!("ab"),
            ),
            (
                "pattern",
                json!({ "type": "string", "pattern": "^a$" }),
                json!("b"),
            ),
            (
                "minimum",
                json!({ "type": "number", "minimum": 1 }),
                json!(0),
            ),
            (
                "maximum",
                json!({ "type": "number", "maximum": 0 }),
                json!(1),
            ),
            (
                "multipleOf",
                json!({ "type": "integer", "multipleOf": 2 }),
                json!(3),
            ),
        ];
        let mut listed: Vec<&str> = keywords.iter().map(|(keyword, ..)| *keyword).collect();
        let mut known: Vec<&str> = TYPE_KEYWORDS.iter().map(|(keyword, _)| *keyword).collect();
        listed.sort_unstable();
        known.sort_unstable();
        assert_eq!(listed, known);

        for (keyword, mut node, refused) in keywords {
            let typed = json!({ "type": "array", "items": node.clone() });
            assert_eq!(is_valid_schema(&typed), Ok(()), "{typed}");
            assert!(
                validate_json_schema(&typed, &json!([refused])).is_err(),
                "{keyword} checks nothing under its type"
            );

            node.as_object_mut().expect("a node").remove("type");
            for (schema, unreached, at) in [
                (
                    json!({ "type": "object", "properties": { "a": node.clone() } }),
                    json!({}),
                    "#/properties/a",
                ),
                (
                    json!({ "type": "array", "items": { "type": "array", "items": node } }),
                    json!([]),
                    "#/items/items",
                ),
            ] {
                let reason =
                    format!("A schema node with '{keyword}' must contain a 'type', at {at}");
                assert_eq!(is_valid_schema(&schema), Err(reason.clone()), "{schema}");
                let refusal = validate_json_schema(&schema, &unreached)
                    .expect_err("the schema is refused before any value reaches the node");
                assert_eq!(refusal.reason(), reason);
            }
        }
    }

    #[test]
    fn a_node_whose_keywords_read_any_value_needs_no_type() {
        for node in [
            json!({}),
            json!({ "description": "anything", "title": "a", "$comment": "b" }),
            json!({ "anyOf": [{ "type": "string" }, { "type": "number" }] }),
            json!({ "enum": ["a", 1] }),
            json!({ "const": { "a": [1] } }),
        ] {
            let schema = json!({ "type": "object", "properties": { "a": node.clone() } });
            assert_eq!(is_valid_schema(&schema), Ok(()), "{node}");
            let schema = json!({ "type": "array", "items": node.clone() });
            assert_eq!(is_valid_schema(&schema), Ok(()), "{node}");
        }
    }

    /// Every name the schema may use, with a value the check admits under it,
    /// so a name admitted when the schema is written is one a value can pass.
    #[test]
    fn every_type_name_a_schema_may_use_admits_a_value_of_its_kind() {
        let kinds = [
            ("object", json!({})),
            ("array", json!([])),
            ("string", json!("s")),
            ("integer", json!(1)),
            ("number", json!(1.5)),
            ("boolean", json!(true)),
            ("null", json!(null)),
            ("any", json!(0)),
        ];
        let mut named: Vec<&str> = kinds.iter().map(|(name, _)| *name).collect();
        let mut known = TYPE_NAMES.to_vec();
        named.sort_unstable();
        known.sort_unstable();
        assert_eq!(named, known);

        for (name, value) in kinds {
            for type_name in [json!(name), json!([name])] {
                let schema = json!({ "type": "array", "items": { "type": type_name } });
                assert_eq!(
                    validate_json_schema(&schema, &json!([value.clone()])),
                    Ok(()),
                    "{name}"
                );
            }
        }
    }

    /// The file `name` of every template in the library, with its path.
    fn shipped_signatures(name: &str) -> Vec<(std::path::PathBuf, Value)> {
        fn templates_under(folder: &std::path::Path, found: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(folder).expect("the library is checked out") {
                let path = entry.expect("a library entry").path();
                if path.join("runtime_input_signature.json").is_file() {
                    found.push(path);
                } else if path.is_dir() {
                    templates_under(&path, found);
                }
            }
        }
        let library = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../smart_agreement_library/library");
        let mut templates = Vec::new();
        templates_under(&library, &mut templates);
        assert!(
            !templates.is_empty(),
            "no template under {}",
            library.display()
        );
        templates
            .into_iter()
            .map(|template| {
                let path = template.join(name);
                let text = std::fs::read_to_string(&path).expect("every template has it");
                let schema = serde_json::from_str(&text).expect("a template file is JSON");
                (path, schema)
            })
            .collect()
    }

    #[test]
    fn every_shipped_template_signs_with_valid_schemas() {
        for signature in ["runtime_input_signature.json", "output_signature.json"] {
            for (path, schema) in shipped_signatures(signature) {
                assert_eq!(is_valid_schema(&schema), Ok(()), "{}", path.display());
                if let Some(computed_values) = schema.pointer("/properties/computed_values") {
                    assert_eq!(
                        is_valid_schema(computed_values),
                        Ok(()),
                        "{}",
                        path.display()
                    );
                }
            }
        }
    }

    /// If the whole library fits one budget, each template's three values fit
    /// their entry's.
    #[test]
    fn every_shipped_template_decodes_as_a_code_template_holds_it() {
        crate::types::bounded_value::under_one_budget(|| {
            for value in [
                "agreement_definition_input.json",
                "runtime_input_signature.json",
                "output_signature.json",
            ] {
                for (path, schema) in shipped_signatures(value) {
                    let bytes = rmp_serde::to_vec_named(&schema).expect("a value encodes");
                    let decoded = crate::types::bounded_value::from_msgpack(&bytes)
                        .unwrap_or_else(|refused| panic!("{}: {refused}", path.display()));
                    assert_eq!(decoded, schema, "{}", path.display());
                }
            }
        });
    }

    /// `proof` is what the bridge orchestrator files; its `lock_id` stands for
    /// the fields a producer adds that no template requires.
    #[test]
    fn a_shipped_deposit_proof_is_refused_without_each_field_its_producers_send() {
        let proof = json!({
            "method": "deposit",
            "contract_address": "0xe3e064e3c2eef66cb93da8d8114f5084e92f48d6",
            "amount": "100",
            "depositor_wallet_address": "uhCAkYoBhEs3GyOWslej78VfMRmSSdc2TXsRQmqFn5b3v8jl58Kkj",
            "lock_id": "0x01:0",
        });
        let declaring: Vec<_> = shipped_signatures("runtime_input_signature.json")
            .into_iter()
            .filter_map(|(path, schema)| {
                let node =
                    schema.pointer("/properties/consumed_inputs/properties/proof_of_deposit");
                node.cloned().map(|node| (path, node))
            })
            .collect();
        assert!(!declaring.is_empty(), "no template takes a deposit proof");

        for (path, node) in declaring {
            let path = path.display();
            assert_eq!(
                validate_json_schema(&node, &json!([[proof]])),
                Ok(()),
                "{path}"
            );
            for field in [
                "method",
                "contract_address",
                "amount",
                "depositor_wallet_address",
            ] {
                let mut missing = proof.clone();
                missing.as_object_mut().expect("a proof").remove(field);
                let mismatch = validate_json_schema(&node, &json!([[missing]]))
                    .expect_err(&format!("{path} admits a proof without {field}"));
                assert_eq!(mismatch.path(), ["0", "0", field], "{path}");
                assert_eq!(mismatch.reason(), "Missing required field", "{path}");

                let mut not_text = proof.clone();
                not_text[field] = json!(100);
                let mismatch = validate_json_schema(&node, &json!([[not_text]]))
                    .expect_err(&format!("{path} admits a {field} that is not a string"));
                assert_eq!(mismatch.reason(), "Expected string value", "{path}");
            }
        }
    }

    #[test]
    fn an_integer_is_a_number_with_no_fractional_part() {
        let integer = json!({ "type": "integer" });
        for whole in [
            json!(0),
            json!(-3),
            json!(u64::MAX),
            json!(i64::MIN),
            json!(1.0),
            json!(-2.0),
            json!(1e20),
        ] {
            assert_eq!(validate_json_schema(&integer, &whole), Ok(()), "{whole}");
        }
        for not_whole in [json!(1.5), json!(-0.25), json!(1e-7), json!("1")] {
            let mismatch = validate_json_schema(&integer, &not_whole).expect_err("not an integer");
            assert_eq!(mismatch.reason(), "Expected integer value", "{not_whole}");
        }

        let bounded = json!({ "type": "integer", "minimum": 0 });
        assert!(validate_json_schema(&bounded, &json!(-1)).is_err());
        let integer_or_number =
            json!({ "type": "array", "items": { "type": ["integer", "number"] } });
        assert_eq!(
            validate_json_schema(&integer_or_number, &json!([1.5])),
            Ok(())
        );
        let integer_or_string =
            json!({ "type": "array", "items": { "type": ["integer", "string"] } });
        let mismatch = validate_json_schema(&integer_or_string, &json!([1.5])).expect_err("1.5");
        assert_eq!(mismatch.path(), ["0"]);
    }

    #[test]
    fn a_pattern_that_will_not_compile_refuses_the_schema_wherever_it_sits() {
        let schema = json!({
            "type": "object",
            "properties": { "a": { "type": "string", "pattern": "(" } },
        });
        assert!(is_valid_schema(&schema).is_err_and(|e| e.contains("Invalid regex pattern")));
        assert!(validate_json_schema(&schema, &json!({})).is_err());
    }

    // -----------------------------------------------------------------------
    // Where a RAVE's inputs are unwrapped: at each input, and nowhere else.
    // -----------------------------------------------------------------------

    fn requiring_amount() -> Value {
        json!({
            "type": "object",
            "properties": {
                "consumed_inputs": {
                    "type": "object",
                    "properties": { "paid": { "type": "array", "items": { "type": "number" } } },
                },
                "inputs": {
                    "type": "object",
                    "properties": { "amount": { "type": "string" } },
                    "required": ["amount"],
                },
            },
        })
    }

    #[test]
    fn a_record_named_data_does_not_stand_in_for_the_inputs() {
        let forged = json!({ "inputs": { "data": { "data": 0, "amount": { "data": "1" } } } });
        let mismatch =
            validate_rave_inputs(&requiring_amount(), &forged).expect_err("amount is missing");
        assert_eq!(mismatch.path(), ["inputs", "amount"]);
        assert_eq!(mismatch.reason(), "Missing required field");

        let honest = json!({ "inputs": { "amount": { "data": "1" } } });
        assert_eq!(validate_rave_inputs(&requiring_amount(), &honest), Ok(()));
    }

    #[test]
    fn an_input_is_unwrapped_once() {
        let twice = json!({ "inputs": { "amount": { "data": { "data": "1" } } } });
        let mismatch = validate_rave_inputs(&requiring_amount(), &twice).expect_err("an object");
        assert_eq!(mismatch.reason(), "Expected string value");

        let bare = json!({ "inputs": { "amount": "1" } });
        let mismatch = validate_rave_inputs(&requiring_amount(), &bare).expect_err("unrecorded");
        assert_eq!(mismatch.path(), ["inputs", "amount"]);
        assert!(mismatch.reason().contains("recorded as"));
    }

    #[test]
    fn a_list_input_is_unwrapped_entry_by_entry() {
        let paying = |entries: Value| json!({ "consumed_inputs": { "paid": entries }, "inputs": { "amount": { "data": "1" } } });
        let entries = json!([{ "data": 1 }, { "data": 2, "link_hash": "h" }]);
        assert_eq!(
            validate_rave_inputs(&requiring_amount(), &paying(entries)),
            Ok(())
        );

        let entries = json!([{ "data": 1 }, { "data": "2" }]);
        let mismatch = validate_rave_inputs(&requiring_amount(), &paying(entries))
            .expect_err("entry 1 is text");
        assert_eq!(mismatch.path(), ["consumed_inputs", "paid", "1"]);
    }

    #[test]
    fn a_plain_check_unwraps_nothing() {
        let schema = json!({
            "type": "object",
            "properties": { "a": { "type": "number" } },
            "required": ["a"],
        });
        assert!(validate_json_schema(&schema, &json!({ "data": { "a": 1 } })).is_err());
        assert!(validate_json_schema(&schema, &json!({ "a": { "data": 1 } })).is_err());
        assert_eq!(validate_json_schema(&schema, &json!({ "a": 1 })), Ok(()));
    }

    // -----------------------------------------------------------------------
    // What a schema may hold: the keywords the check reads, each in the shape
    // it reads it, on nodes that are objects.
    // -----------------------------------------------------------------------

    /// `node` under a property, under `items`, under `additionalProperties`
    /// and as an `anyOf` branch, each with a value that reaches no node and the
    /// place a refusal names.
    fn wherever(node: &Value) -> Vec<(Value, Value, String)> {
        vec![
            (
                json!({ "type": "object", "properties": { "a": node } }),
                json!({}),
                "#/properties/a".to_string(),
            ),
            (
                json!({ "type": "array", "items": node }),
                json!([]),
                "#/items".to_string(),
            ),
            (
                json!({ "type": "object", "properties": {}, "additionalProperties": node }),
                json!({}),
                "#/additionalProperties".to_string(),
            ),
            (
                json!({
                    "type": "object",
                    "properties": { "a": { "anyOf": [{ "type": "null" }, node] } },
                }),
                json!({}),
                "#/properties/a/anyOf/1".to_string(),
            ),
        ]
    }

    fn refused_wherever(node: &Value, reason: &str) {
        for (schema, unreached, at) in wherever(node) {
            let reason = format!("{reason}, at {at}");
            assert_eq!(is_valid_schema(&schema), Err(reason.clone()), "{schema}");
            let refusal = validate_json_schema(&schema, &unreached)
                .expect_err("the schema is refused before any value reaches the node");
            assert_eq!(refusal.reason(), reason, "{schema}");
        }
    }

    #[test]
    fn a_keyword_the_check_does_not_read_refuses_the_schema_wherever_it_sits() {
        for keyword in [
            "format",
            "oneOf",
            "allOf",
            "not",
            "if",
            "then",
            "else",
            "$ref",
            "$defs",
            "definitions",
            "$schema",
            "$id",
            "default",
            "examples",
            "patternProperties",
            "propertyNames",
            "minProperties",
            "maxProperties",
            "dependentRequired",
            "dependentSchemas",
            "exclusiveMinimum",
            "exclusiveMaximum",
            "contains",
            "minContains",
            "maxContains",
            "prefixItems",
            "unevaluatedProperties",
            "unevaluatedItems",
            "readOnly",
            "nullable",
        ] {
            let node = json!({ "type": "string", keyword: 1 });
            refused_wherever(
                &node,
                &format!("The check reads no schema keyword '{keyword}'"),
            );
        }
        let root = json!({ "type": "object", "properties": {}, "$schema": "x" });
        assert_eq!(
            is_valid_schema(&root),
            Err("The check reads no schema keyword '$schema', at #".to_string())
        );
    }

    #[test]
    fn a_node_that_is_not_an_object_refuses_the_schema() {
        for node in [
            json!(true),
            json!(false),
            json!("string"),
            json!(1),
            json!(null),
            json!([]),
        ] {
            for (schema, unreached, at) in wherever(&node) {
                // There it is the keyword's value, not a node:
                // a_keyword_whose_value_the_check_cannot_read_refuses_the_schema
                // covers its shape.
                if at.ends_with("/items") || at.ends_with("/additionalProperties") {
                    continue;
                }
                let reason = format!("A schema node must be an object, at {at}");
                assert_eq!(is_valid_schema(&schema), Err(reason.clone()), "{schema}");
                let refusal = validate_json_schema(&schema, &unreached)
                    .expect_err("the schema is refused before any value reaches the node");
                assert_eq!(refusal.reason(), reason, "{schema}");
            }
        }
    }

    #[test]
    fn a_keyword_whose_value_the_check_cannot_read_refuses_the_schema() {
        let cases: [(&str, &str, Vec<Value>, &str); 19] = [
            (
                "properties",
                "object",
                vec![json!([]), json!("a")],
                "an object of schemas",
            ),
            (
                "required",
                "object",
                vec![json!([1]), json!(["a", 1]), json!("a"), json!({})],
                "a list of property names",
            ),
            (
                "additionalProperties",
                "object",
                vec![json!("a"), json!(1), json!([])],
                "a schema or a boolean",
            ),
            (
                "items",
                "array",
                vec![json!([{ "type": "string" }]), json!(true)],
                "a schema",
            ),
            (
                "minItems",
                "array",
                vec![json!(-1), json!(1.5), json!(1.0), json!("1")],
                "a whole number no less than zero",
            ),
            (
                "maxItems",
                "array",
                vec![json!(-1), json!(2.0)],
                "a whole number no less than zero",
            ),
            (
                "minLength",
                "string",
                vec![json!(-1), json!("2")],
                "a whole number no less than zero",
            ),
            (
                "maxLength",
                "string",
                vec![json!(0.5), json!(null)],
                "a whole number no less than zero",
            ),
            (
                "uniqueItems",
                "array",
                vec![json!("true"), json!(1)],
                "a boolean",
            ),
            (
                "pattern",
                "string",
                vec![json!(1), json!(["a"])],
                "a string",
            ),
            (
                "minimum",
                "number",
                vec![json!("0"), json!(null)],
                "a number",
            ),
            ("maximum", "number", vec![json!(true)], "a number"),
            (
                "multipleOf",
                "number",
                vec![json!(0), json!(-2), json!("2")],
                "a number above zero",
            ),
            (
                "enum",
                "string",
                vec![json!([]), json!("a"), json!({})],
                "a list of at least one value",
            ),
            (
                "anyOf",
                "string",
                vec![json!([]), json!({ "type": "string" })],
                "a list of at least one schema",
            ),
            ("title", "string", vec![json!(1)], "a string"),
            ("description", "string", vec![json!([])], "a string"),
            ("$comment", "string", vec![json!(true)], "a string"),
            ("$comment", "object", vec![json!({})], "a string"),
        ];
        for (keyword, type_name, values, expected) in cases {
            for value in values {
                let node = json!({ "type": type_name, keyword: value });
                refused_wherever(
                    &node,
                    &format!("Schema keyword '{keyword}' must be {expected}"),
                );
            }
        }
    }

    /// A value each type keyword admits, on a node of each type that does not
    /// read it.
    #[test]
    fn a_keyword_on_a_type_that_does_not_read_it_refuses_the_schema() {
        let admitted = |keyword: &str| match keyword {
            "properties" | "items" => json!({}),
            "required" => json!([]),
            "additionalProperties" | "uniqueItems" => json!(true),
            "pattern" => json!("a"),
            _ => json!(1),
        };
        for (keyword, read_for) in TYPE_KEYWORDS {
            for type_name in TYPE_NAMES {
                let node = json!({ "type": type_name, keyword: admitted(keyword) });
                if read_for.contains(&type_name) {
                    assert_eq!(
                        is_valid_schema(&json!({ "type": "array", "items": node })),
                        Ok(()),
                        "{node}"
                    );
                    continue;
                }
                refused_wherever(
                    &node,
                    &format!(
                        "Schema keyword '{keyword}' is not read on a node of type '{type_name}'"
                    ),
                );
            }
            let reader = read_for[0];
            let listed = json!({ "type": [reader, "null"], keyword: admitted(keyword) });
            assert_eq!(
                is_valid_schema(&json!({ "type": "array", "items": listed })),
                Ok(())
            );
            refused_wherever(
                &json!({ "type": [reader, "any"], keyword: admitted(keyword) }),
                &format!(
                    "Schema keyword '{keyword}' is not read on a node of type '{reader}' or 'any'"
                ),
            );
        }
    }

    #[test]
    fn a_schema_holding_every_keyword_the_check_reads_is_valid() {
        let schema = json!({
            "type": "object",
            "title": "Every keyword",
            "description": "One node of each shape",
            "$comment": "an annotation",
            "properties": {
                "text": { "type": "string", "minLength": 1, "maxLength": 9, "pattern": "^a" },
                "count": { "type": "integer", "minimum": 0, "maximum": 9, "multipleOf": 1 },
                "list": { "type": "array", "items": { "type": "any" }, "minItems": 0, "maxItems": 9, "uniqueItems": true },
                "kind": { "enum": ["a", "b"] },
                "fixed": { "const": 1 },
                "either": { "anyOf": [{ "type": "string" }, { "type": "null" }] },
                "units": { "type": "object", "additionalProperties": { "type": "string" } },
                "closed": { "type": "object", "properties": {}, "additionalProperties": false },
                "open": { "type": "object", "additionalProperties": true },
            },
            "required": ["text"],
        });
        assert_eq!(is_valid_schema(&schema), Ok(()));
        let instance = json!({
            "text": "abc",
            "count": 3,
            "list": [1, "1"],
            "kind": "b",
            "fixed": 1.0,
            "either": null,
            "units": { "0": "1" },
            "closed": {},
            "open": { "x": 1 },
        });
        assert_eq!(validate_json_schema(&schema, &instance), Ok(()));
    }

    #[test]
    fn an_enum_or_an_any_of_past_its_bound_refuses_the_schema() {
        let listing = |members: usize| json!({ "enum": vec![json!(0); members] });
        assert_eq!(
            is_valid_schema(&json!({ "type": "array", "items": listing(256) })),
            Ok(())
        );
        refused_wherever(&listing(257), "Schema keyword 'enum' may list 256 values");

        let branching = |branches: usize| json!({ "anyOf": vec![json!({}); branches] });
        assert_eq!(
            is_valid_schema(&json!({ "type": "array", "items": branching(8) })),
            Ok(())
        );
        refused_wherever(&branching(9), "Schema keyword 'anyOf' may hold 8 schemas");
    }

    #[test]
    fn a_refusal_names_a_property_as_a_json_pointer_does() {
        let schema = json!({
            "type": "object",
            "properties": { "a/b~c": { "type": "string", "format": "email" } },
        });
        assert_eq!(
            is_valid_schema(&schema),
            Err("The check reads no schema keyword 'format', at #/properties/a~1b~0c".to_string())
        );
    }

    #[test]
    fn a_refusal_bounds_the_place_it_names() {
        let name = "n".repeat(10 * MAX_DETAIL_BYTES);
        let schema = json!({
            "type": "object",
            "properties": { name: { "type": "string", "format": "email" } },
        });
        let refusal = is_valid_schema(&schema).expect_err("format is not read");
        assert!(
            refusal.starts_with("The check reads no schema keyword 'format', at #/properties/n")
        );
        assert!(
            refusal.len() <= MAX_DETAIL_BYTES + '…'.len_utf8(),
            "{} bytes",
            refusal.len()
        );
    }

    // -----------------------------------------------------------------------
    // What `additionalProperties`, `enum`, `const` and `anyOf` admit, and what
    // checking them costs.
    // -----------------------------------------------------------------------

    #[test]
    fn additional_properties_checks_each_property_the_schema_does_not_list() {
        let schema = json!({
            "type": "object",
            "properties": { "note": { "type": "string" } },
            "additionalProperties": { "type": "integer" },
            "required": ["due"],
        });
        assert_eq!(
            validate_json_schema(&schema, &json!({ "note": "a", "due": 1, "more": 2 })),
            Ok(())
        );
        let mismatch =
            validate_json_schema(&schema, &json!({ "note": "a", "due": 1, "more": "2" }))
                .expect_err("more is text");
        assert_eq!(mismatch.path(), ["more"]);
        assert_eq!(mismatch.reason(), "Expected integer value");

        let listed = validate_json_schema(&schema, &json!({ "note": 1, "due": 1 }))
            .expect_err("a listed property is checked against its own schema");
        assert_eq!(listed.path(), ["note"]);
        assert_eq!(listed.reason(), "Expected string value");

        assert_eq!(
            validate_json_schema(&schema, &json!({ "due": 1, "more": null })),
            Ok(()),
            "a property the schema does not require takes a null"
        );
        let due = validate_json_schema(&schema, &json!({ "due": null }))
            .expect_err("a required one does not");
        assert_eq!(due.path(), ["due"]);
        assert_eq!(due.reason(), "Expected integer value");
    }

    #[test]
    fn additional_properties_false_admits_only_the_properties_listed() {
        let closed = json!({
            "type": "object",
            "properties": { "note": { "type": "string" } },
            "additionalProperties": false,
        });
        assert_eq!(
            validate_json_schema(&closed, &json!({ "note": "a" })),
            Ok(())
        );
        let mismatch = validate_json_schema(&closed, &json!({ "note": "a", "more": 1 }))
            .expect_err("more is not listed");
        assert_eq!(mismatch.path(), ["more"]);
        assert_eq!(mismatch.reason(), "Property the schema does not list");

        let open = json!({ "type": "object", "properties": {}, "additionalProperties": true });
        assert_eq!(validate_json_schema(&open, &json!({ "more": [1] })), Ok(()));
    }

    #[test]
    fn an_input_the_signature_does_not_list_is_unwrapped_as_a_listed_one_is() {
        let signature = json!({
            "type": "object",
            "properties": {
                "inputs": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": { "type": "string" },
                },
            },
        });
        assert_eq!(
            validate_rave_inputs(
                &signature,
                &json!({ "inputs": { "note": { "data": "a" } } })
            ),
            Ok(())
        );
        let mismatch =
            validate_rave_inputs(&signature, &json!({ "inputs": { "note": { "data": 1 } } }))
                .expect_err("note is a number");
        assert_eq!(mismatch.path(), ["inputs", "note"]);
        assert_eq!(mismatch.reason(), "Expected string value");
    }

    #[test]
    fn each_property_additional_properties_reads_is_charged() {
        let many: serde_json::Map<String, Value> =
            (0..10_000).map(|i| (format!("p{i}"), json!(i))).collect();
        let instance = json!(many);
        let open = json!({ "type": "object", "properties": {} });
        assert_eq!(validate_json_schema(&open, &instance), Ok(()));
        let unread = spent::last();

        let each_read = json!({
            "type": "object",
            "properties": {},
            "additionalProperties": { "type": "any" },
        });
        assert_eq!(validate_json_schema(&each_read, &instance), Ok(()));
        assert!(
            spent::last() >= unread + 2 * 10_000,
            "{} steps against {unread} unread",
            spent::last()
        );
    }

    #[test]
    fn const_admits_only_the_value_it_names() {
        let schema = json!({ "type": "array", "items": { "const": { "a": [1, "x"], "b": null } } });
        assert_eq!(
            validate_json_schema(&schema, &json!([{ "b": null, "a": [1.0, "x"] }])),
            Ok(()),
            "the same value, its keys in another order and its number written as a float"
        );
        for other in [
            json!({ "a": [1, "x"] }),
            json!({ "a": [1, "x"], "b": null, "c": 1 }),
            json!({ "a": ["x", 1], "b": null }),
            json!({ "a": [1, "y"], "b": null }),
            json!({ "a": [2, "x"], "b": null }),
            json!({ "a": [1, "x"], "b": false }),
            json!({ "a": [1], "b": null }),
            json!({ "a": [1, "x", 2], "b": null }),
            json!("a"),
        ] {
            let mismatch = validate_json_schema(&schema, &json!([other]))
                .expect_err("not the value the schema names");
            assert_eq!(mismatch.path(), ["0"]);
            assert_eq!(
                mismatch.reason(),
                "Value is not the one the schema's const names"
            );
        }
    }

    #[test]
    fn enum_admits_only_the_values_it_lists() {
        let schema = json!({
            "type": "array",
            "items": { "enum": ["a", 1, null, { "k": [true] }] },
        });
        assert_eq!(
            validate_json_schema(&schema, &json!(["a", 1.0, null, { "k": [true] }])),
            Ok(())
        );
        for other in [
            json!("b"),
            json!(2),
            json!(false),
            json!({ "k": [false] }),
            json!([]),
        ] {
            let mismatch = validate_json_schema(&schema, &json!([other]))
                .expect_err("not a value the schema lists");
            assert_eq!(
                mismatch.reason(),
                "Value is not one the schema's enum lists"
            );
        }

        let typed = json!({ "type": "array", "items": { "type": "string", "enum": ["a", 1] } });
        let mismatch = validate_json_schema(&typed, &json!([1])).expect_err("1 is no string");
        assert_eq!(mismatch.reason(), "Expected string value");

        let nullable = json!({
            "type": "array",
            "items": { "type": ["string", "null"], "enum": ["a", null] },
        });
        assert_eq!(validate_json_schema(&nullable, &json!(["a", null])), Ok(()));
        let mismatch = validate_json_schema(&nullable, &json!(["b"])).expect_err("b is not listed");
        assert_eq!(
            mismatch.reason(),
            "Value is not one the schema's enum lists"
        );
    }

    #[test]
    fn a_type_list_leaves_const_and_any_of_to_check() {
        let fixed =
            json!({ "type": "array", "items": { "type": ["integer", "null"], "const": 1 } });
        assert_eq!(validate_json_schema(&fixed, &json!([1])), Ok(()));
        let mismatch = validate_json_schema(&fixed, &json!([2])).expect_err("2 is not 1");
        assert_eq!(
            mismatch.reason(),
            "Value is not the one the schema's const names"
        );

        let narrowed = json!({
            "type": "array",
            "items": { "type": ["string", "null"], "anyOf": [{ "const": "a" }, { "const": null }] },
        });
        assert_eq!(validate_json_schema(&narrowed, &json!(["a", null])), Ok(()));
        let mismatch = validate_json_schema(&narrowed, &json!(["b"])).expect_err("b matches none");
        assert_eq!(
            mismatch.reason(),
            "Value matches no branch of the schema's anyOf"
        );
    }

    #[test]
    fn numbers_compare_by_their_exact_value() {
        let equal = |fixed: Value, value: Value| {
            let schema = json!({ "type": "array", "items": { "const": fixed } });
            match validate_json_schema(&schema, &json!([value])) {
                Ok(()) => true,
                Err(mismatch) => {
                    assert_eq!(
                        mismatch.reason(),
                        "Value is not the one the schema's const names"
                    );
                    false
                }
            }
        };
        assert!(equal(json!(1), json!(1)));
        assert!(equal(json!(1), json!(1.0)));
        assert!(equal(json!(-3), json!(-3.0)));
        assert!(equal(json!(0), json!(-0.0)));
        assert!(!equal(json!(1), json!(1.5)));
        assert!(!equal(json!(1), number("9007199254740993.0")));
        assert!(!equal(json!(1), json!("1")));

        assert!(equal(json!(u64::MAX), json!(u64::MAX)));
        assert!(!equal(json!(u64::MAX), json!(u64::MAX - 1)));
        assert!(equal(json!(i64::MIN), json!(i64::MIN)));
        assert!(!equal(json!(i64::MIN), json!(i64::MIN + 1)));
        assert!(equal(
            json!(9_007_199_254_740_993_u64),
            json!(9_007_199_254_740_993_u64)
        ));

        assert!(equal(
            json!(9_007_199_254_740_991_u64),
            json!(9_007_199_254_740_991.0)
        ));
        assert!(equal(
            json!(-9_007_199_254_740_991_i64),
            json!(-9_007_199_254_740_991.0)
        ));
        for (literal, float) in [
            (
                json!(9_007_199_254_740_992_u64),
                json!(9_007_199_254_740_992.0),
            ),
            (
                json!(-9_007_199_254_740_992_i64),
                json!(-9_007_199_254_740_992.0),
            ),
            (
                json!(9_007_199_254_740_994_u64),
                json!(9_007_199_254_740_994.0),
            ),
            (json!(i64::MIN), json!(-9_223_372_036_854_775_808.0)),
            (
                json!(9_007_199_254_740_993_u64),
                number("9007199254740993.0"),
            ),
            (
                json!(-9_007_199_254_740_993_i64),
                number("-9007199254740993.0"),
            ),
            (json!(u64::MAX), number("18446744073709551615.0")),
            (json!(u64::MAX), number("18446744073709551617")),
        ] {
            assert!(!equal(literal, float.clone()), "{float}");
        }

        let float = Number::from_f64(0.1).expect("finite");
        assert!(!same_number(&float, &float));
    }

    fn number(text: &str) -> Value {
        let number: Value = serde_json::from_str(text).expect("a number");
        assert!(number.is_f64(), "{text} parses to a float");
        number
    }

    #[test]
    fn an_enum_or_a_const_holding_a_number_but_a_64_bit_integer_refuses_the_schema() {
        for literal in [
            json!(0.1),
            json!(1.0),
            json!(-0.0),
            number("1e2"),
            number("18446744073709551616"),
            number("-9223372036854775809"),
            json!([1, [0.1], 1]),
            json!({ "a": { "b": 0.1 }, "c": null }),
        ] {
            refused_wherever(
                &json!({ "const": literal.clone() }),
                "Schema keyword 'const' may hold a number only as a 64-bit integer",
            );
            refused_wherever(
                &json!({ "enum": ["a", literal, "b"] }),
                "Schema keyword 'enum' may hold a number only as a 64-bit integer",
            );
        }
        for literal in [
            json!(0),
            json!(u64::MAX),
            json!(i64::MIN),
            json!({ "a": [1, "0.1", null] }),
        ] {
            let node = json!({ "const": literal.clone(), "enum": [literal] });
            assert_eq!(
                is_valid_schema(&json!({ "type": "array", "items": node })),
                Ok(())
            );
        }

        let refusal = validate_json_schema(
            &json!({ "type": "number", "const": 0.1 }),
            &number("0.10000000000000001"),
        )
        .expect_err("a schema may not name 0.1");
        assert_eq!(
            refusal.reason(),
            "Schema keyword 'const' may hold a number only as a 64-bit integer, at #"
        );
    }

    #[test]
    fn each_value_a_literal_holds_is_charged_whatever_it_is_compared_with() {
        let items = 100_000;
        let literal = json!(vec![Value::Null; items]);
        for (keyword, held) in [("const", literal.clone()), ("enum", json!([literal]))] {
            let schema = json!({ "type": "array", "items": { "type": "any" }, keyword: held });
            assert!(validate_json_schema(&schema, &json!([])).is_err());
            assert!(
                spent::last() >= items as u64,
                "{keyword}: {} steps",
                spent::last()
            );
        }
    }

    #[test]
    fn any_of_admits_what_any_of_its_branches_admits() {
        let schema = json!({
            "type": "array",
            "items": {
                "anyOf": [
                    { "type": "string", "maxLength": 1 },
                    { "type": "integer", "minimum": 0 },
                    { "type": "object", "properties": { "a": { "type": "string", "pattern": "^x$" } }, "required": ["a"] },
                ],
            },
        });
        assert_eq!(
            validate_json_schema(&schema, &json!(["a", 3, { "a": "x" }])),
            Ok(())
        );
        for other in [json!("ab"), json!(-1), json!({ "a": "y" }), json!(true)] {
            let mismatch =
                validate_json_schema(&schema, &json!([other])).expect_err("no branch admits it");
            assert_eq!(mismatch.path(), ["0"]);
            assert_eq!(
                mismatch.reason(),
                "Value matches no branch of the schema's anyOf"
            );
        }

        let narrowed = json!({
            "type": "array",
            "items": { "type": "string", "anyOf": [{ "const": "a" }, { "const": "b" }] },
        });
        assert_eq!(validate_json_schema(&narrowed, &json!(["a", "b"])), Ok(()));
        assert!(validate_json_schema(&narrowed, &json!(["c"])).is_err());
    }

    #[test]
    fn an_input_offered_alternatives_is_unwrapped_once_for_all_of_them() {
        let signature = json!({
            "type": "object",
            "properties": {
                "inputs": {
                    "type": "object",
                    "properties": {
                        "amount": { "anyOf": [{ "type": "string" }, { "type": "integer" }] },
                    },
                },
            },
        });
        for recorded in [json!("1"), json!(1)] {
            assert_eq!(
                validate_rave_inputs(
                    &signature,
                    &json!({ "inputs": { "amount": { "data": recorded } } })
                ),
                Ok(())
            );
        }
        let mismatch = validate_rave_inputs(
            &signature,
            &json!({ "inputs": { "amount": { "data": { "data": "1" } } } }),
        )
        .expect_err("unwrapped once, an object is neither");
        assert_eq!(mismatch.path(), ["inputs", "amount"]);

        let listed = json!({
            "type": "object",
            "properties": {
                "consumed_inputs": {
                    "type": "object",
                    "properties": {
                        "paid": {
                            "anyOf": [
                                { "type": "array", "items": { "type": "integer" } },
                                { "type": "string" },
                            ],
                        },
                    },
                },
            },
        });
        assert_eq!(
            validate_rave_inputs(
                &listed,
                &json!({ "consumed_inputs": { "paid": [{ "data": 1 }, { "data": 2 }] } })
            ),
            Ok(())
        );
    }

    fn text_ending(len: usize, last: char) -> String {
        let mut text = "a".repeat(len - 1);
        text.push(last);
        text
    }

    #[test]
    fn comparing_with_an_enum_or_a_const_is_charged_by_the_size_of_what_it_compares() {
        let long = 200_000;
        let schema = json!({ "type": "string", "const": text_ending(long, 'a') });
        assert_eq!(
            validate_json_schema(&schema, &json!(text_ending(long, 'a'))),
            Ok(())
        );
        assert!(
            spent::last() >= (long / 2) as u64,
            "{} steps",
            spent::last()
        );

        let items = 100_000;
        let schema =
            json!({ "type": "array", "items": { "type": "any" }, "const": vec![0; items] });
        assert_eq!(
            validate_json_schema(&schema, &json!(vec![0.0; items])),
            Ok(())
        );
        assert!(spent::last() >= 2 * items as u64, "{} steps", spent::last());

        let long = 100_000;
        let members: Vec<String> = (0..MAX_ENUM_MEMBERS)
            .map(|_| text_ending(long, 'b'))
            .collect();
        let schema = json!({ "type": "string", "enum": members });
        assert!(is_over_budget(&validate_json_schema(
            &schema,
            &json!(text_ending(long, 'c'))
        )));
    }

    #[test]
    fn each_value_an_enum_is_compared_with_is_charged() {
        let members: Vec<usize> = (0..MAX_ENUM_MEMBERS).collect();
        let schema = json!({ "type": "array", "items": { "enum": members } });
        let last = json!(vec![MAX_ENUM_MEMBERS - 1; 1_000]);
        assert_eq!(validate_json_schema(&schema, &last), Ok(()));
        assert!(
            spent::last() >= (1_000 * MAX_ENUM_MEMBERS) as u64,
            "{} steps",
            spent::last()
        );
    }

    #[test]
    fn each_key_of_an_object_a_const_compares_is_charged() {
        let fixed: serde_json::Map<String, Value> =
            (0..1_000).map(|at| (format!("k{at}"), json!(at))).collect();
        let schema = json!({ "type": "array", "items": { "const": fixed.clone() } });
        let instance = json!(vec![Value::Object(fixed); 50]);
        assert_eq!(validate_json_schema(&schema, &instance), Ok(()));
        assert!(spent::last() >= 50 * 1_000 * 2, "{} steps", spent::last());
    }

    /// Printing a float can cost thousands of metered instructions, and an
    /// `anyOf` builds a refusal for every branch it tries.
    #[test]
    fn a_number_a_bound_refuses_is_not_written_into_the_refusal() {
        for (keyword, bound, value) in [
            (
                "maximum",
                json!(-1.7976931348623157e308),
                json!(1.7976931348623157e308),
            ),
            ("minimum", json!(1.7976931348623157e308), json!(5e-324)),
            ("multipleOf", json!(5e-324), json!(1.7976931348623157e308)),
        ] {
            let schema = json!({ "type": "number", keyword: bound });
            let mismatch = validate_json_schema(&schema, &value).expect_err("out of bounds");
            assert!(
                !mismatch.reason().chars().any(|c| c.is_ascii_digit()),
                "{keyword}: {}",
                mismatch.reason()
            );
        }
    }

    /// Array items tried against `depth` levels of `branches` branches, each
    /// ending in `string`, before a branch that admits an integer.
    fn failing_branches(depth: usize, branches: usize) -> Value {
        let mut failing = json!({ "type": "string" });
        for _ in 0..depth {
            failing = json!({ "anyOf": vec![failing; branches] });
        }
        json!({ "type": "array", "items": { "anyOf": [failing, { "type": "integer" }] } })
    }

    #[test]
    fn each_any_of_branch_a_value_is_tried_against_is_charged() {
        // The outer anyOf's two branches, and three levels under the first.
        let tried = 2 + 8 + 64 + 512;
        let schema = failing_branches(3, 8);
        assert_eq!(validate_json_schema(&schema, &json!(vec![1; 100])), Ok(()));
        assert!(spent::last() >= 100 * tried, "{} steps", spent::last());

        assert!(is_over_budget(&validate_json_schema(
            &schema,
            &json!(vec![1; 20_000])
        )));
    }
}
