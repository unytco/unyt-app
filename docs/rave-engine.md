# RAVE Engine

**RAVE** stands for **Record of Agreement Verifiably Executed**. It is the mechanism by which unyt supports programmable, multi-party transactions. Instead of a simple two-party send/receive, a RAVE executes arbitrary logic (written in Rhai) against a set of inputs from multiple participants and produces a verifiable, reproducible output that the integrity zome can independently validate.

The `rave_engine` crate (`crates/rave_engine/`) provides the types, Rhai execution sandbox, and JSON Schema validation used by the transactor zome.

---

## Core Concepts

### Code Template

A Code Template defines the logic of an agreement. It has four parts:

1. **Agreement Definition Input** -- a JSON Schema that UIs use to render forms when creating a Smart Agreement from this template. Defines roles (`expected_roles`), optional API calls, and any template-specific properties.
2. **Runtime Input Schema** -- a JSON Schema defining what inputs the execution code expects at runtime.
3. **Execution Code** -- Rhai source code (stored as MessagePack-encoded bytes). Takes collected inputs, transforms them, and produces a `RAVEOutput`.
4. **Output Schema** -- a JSON Schema defining the expected structure of the execution output.

Code Templates are immutable once created. Only the progenitor can create system templates (prefixed with `__system_` or `__lane_`).

### Smart Agreement

A Smart Agreement references a Code Template and adds:

- **Executor Rules** -- who can execute: `Any` (anyone) or `AuthorizedExecutor` (specific agent)
- **Input Rules** -- how the executor collects inputs at runtime (instructions for each input field)
- **Roles** -- what parked link types each participant uses (`ParkedSpendBalance`, `ParkedSpendCredit`, `ParkedData`)

### RAVE Entry

The committed record of a single execution. Contains references to the Code Template and Smart Agreement, the `RAVEInput` that was collected, the `RAVEOutput` that was produced, and references to the global definition and lane definitions in scope.

---

## Execution Pipeline

```mermaid
sequenceDiagram
    participant Executor
    participant Coord as Coordinator Zome
    participant Engine as Rhai Engine
    participant Integrity as Integrity Zome

    Executor->>Coord: execute_rave(ea_id, executor_inputs, links)
    Coord->>Coord: Load SmartAgreement and CodeTemplate
    Coord->>Coord: Fetch parked links for this EA
    Coord->>Coord: smart_agreement.collect_input()
    Coord->>Engine: execute(inputs, code, preset_vars)
    Engine-->>Coord: RhaiEngineOutput
    Coord->>Coord: Filter rejected and redacted links
    Coord->>Coord: Re-collect inputs with filtered links
    Coord->>Coord: Build RAVE entry
    Coord->>Integrity: Commit RAVE (validated on commit)
    Coord->>Coord: Create receiver notification links
    Coord->>Coord: Delete consumed parked links
    Coord->>Coord: Delete redacted links
    Coord->>Coord: Link RAVE to SmartAgreement for tracking
```

Step by step:

1. The executor calls `execute_rave` with the Smart Agreement hash, any executor-provided inputs, and optionally a filtered set of parked link transactions.
2. The coordinator loads the Smart Agreement and its Code Template.
3. The parked links to the Smart Agreement that name this agent as executor are fetched (filtered by link type based on the template's expected roles).
4. `smart_agreement.collect_input()` assembles the JSON input tree from parked link data, executor inputs, and agreement properties. An aggregate template reads every link of a role; any other reads only the latest, and the rest stay parked for a later run. A run may record at most 256 consumed links.
5. The Rhai engine executes the code with the collected inputs and preset variables.
6. If the script returns `rejected_links` or `redacted_links`, those are filtered out and inputs are re-collected with the remaining links. On a template that is not aggregate, that leaves the role with no link, so the run fails; the executor passes `links` to leave such a link out.
7. A `RAVE` entry is built and committed to the source chain. The integrity zome validates it by re-running the same inputs through the same code and checking that the output matches.
8. Notification links are created for each receiver. The consumed links the RAVE records and the redacted links are deleted.

---

## Input and Output

### RAVEInput

The input passed to the Rhai engine is split into two categories:

- **`consumed_inputs`** -- inputs from parked links that will be deleted after execution. Each entry has a `data` field (the payload) and a `link_hash` (the parked link action hash). In Rhai code, access as `consumed_inputs.field_name.data` or `consumed_inputs.field_name.link_hash`.
- **`inputs`** -- non-consumed inputs (executor-provided values, agreement properties). Access as `inputs.field_name.data`.

Every input a RAVE records is one the Smart Agreement's input rules declare. A RAVE recording any other is refused, so a RAVE that validates handed its script only inputs its agreement declares.

### RAVEOutput

The Rhai script must return a map with an `output` key containing a `RAVEOutput` structure. All fields are optional:

| Field | Type | Purpose |
|-------|------|---------|
| `unyt_allocation` | `Vec<Allocation>` | Per-receiver fund transfers. Each allocation has `receiver` (agent key), `amounts` (unit map), and `sources` (action hashes of the parked spends being consumed) |
| `credit_limit` | `UnitMap` | From the credit limit agreement: the agent's limit. From a lane's credit limit adjustment: that lane's adjustment, which a credit limit agreement reading `GetCreditAdjustment` folds into its next run |
| `locked` | `UnitMap` | Conserved funds the agreement **holds** across executions instead of paying out — carried forward and auto-applied on the next run (the locked-funds primitive), returnable via an agreement's `unlock` input |
| `carryover` | `Value` | Arbitrary data carried forward to the next execution of this agreement |
| `computed_values` | `Value` | Arbitrary computed data returned by the script |

The script can also return `rejected_links` and `redacted_links` at the top level (alongside `output`). Rejected links are excluded from inputs but left intact. Redacted links are excluded and deleted. Either list may only name links the script was handed, the ones its inputs record; one naming any other link fails the execution before anything is committed or deleted.

---

## Rhai Sandbox

The Rhai engine runs in a sandboxed environment with these defaults:

| Setting | Default | Purpose |
|---------|---------|---------|
| `max_operations` | 100,000 | Limits total operations to prevent runaway scripts |
| `max_recursion_depth` | 32 | Limits expression nesting depth |
| `max_script_size` | 1 MB | Limits both input size and code size |
| `max_modules` | 0 | No external module imports allowed |
| `max_string_size` | 1 MB | Limits string allocation |
| `max_array_size` | 1,024 | Elements in one array or BLOB, counting nested values |
| `max_map_size` | 2,048 | Properties in one object map, counting nested values |
| `max_call_levels` | 16 | Levels of script function calls |

A script nests at most 2,048 levels deep, since each level costs an element or a property. A value nested more than 64 levels deep fails where it converts between the script and JSON, and `sleep` fails on call: on wasm32 the standard one panics, and a panic inside validation is a trap the network retries rather than a verdict.

`eval` is disabled, so a script cannot build and run source of its own. It is no escape from the limits above, but a template that assembles its own code cannot be reviewed by reading it.

### Preset Variables

These are injected into the Rhai scope automatically and available to every script:

- `ea_id` -- the Smart Agreement action hash (as string)
- `executor_pub_key` -- the executing agent's public key (as string)
- `executed_timestamp` -- the Holochain system time at execution (as string)

### Registered Helper Functions

The engine registers a fixed set of helper functions that scripts can call:

- **Numbers and units:** `parse_float`, `to_num`, `add_fuel`, `sub_fuel`, `add_units`, `sub_units`, `is_greater_than_eq`, `extract_indexes`, `consume_allocations`
- **Data:** `parse_record_to_parked_amount_and_source`, `acceding_sort_allocation`, `get_data_blob`, `get_spend_links_author`
- **Cryptographic:** `hdi_verify_signature`, `hdi_verify_record_signature`
- **Time:** `check_cool_down_period`

Every function under **Data**, **Cryptographic** and **Time** calls the host and counts against `host_calls::MAX_HOST_CALLS`, 1,024 a run, as does each record or chain it reads, by its size. A read naming a record or chain the run already read is answered from the first or charged again. A run past the budget is refused, and a script can no more catch that than it can catch the operation limit.

Full API documentation: [docs.rs/rave_engine](https://docs.rs/rave_engine/latest/rave_engine/rhai_engine/rhai_functions/prelude/index.html)

---

## JSON Schema Validation

The integrity zome checks a RAVE's inputs against the Code Template's Runtime Input Schema, each input as the value it records under `data`, and a list input entry by entry. It checks the output's `computed_values`, when it has them, against the `computed_values` schema the Output Schema lists under its `properties`, and checks nothing of them when it lists none; Rule 1's replay binds the whole output to the script either way.

A check has a fixed budget of work, and what exceeds it is invalid. A schema's `type` names one of `object`, `array`, `string`, `integer`, `number`, `boolean`, `null` and `any`, or, below the root, lists one to eight of them. Every node is an object holding only `type` and these keywords, each in the shape the check reads it:

- by type: `properties`, `required` and `additionalProperties` (a schema, or a boolean) on an object; `items` (one schema), `minItems`, `maxItems` and `uniqueItems` on an array; `minLength`, `maxLength` and `pattern` on a string; `minimum`, `maximum` and `multipleOf` on a number;
- on a value of any type: `enum` (one to 256 values), `const`, and `anyOf` (one to eight schemas);
- describing a node, and checking nothing: `title`, `description` and `$comment`.

A schema may nest 64 levels and hold 64 distinct patterns of at most 1024 bytes each, none of which may ignore case or assert an ASCII word boundary's absence. A keyword checked by type sits only on a node naming a type that reads it, and `any` reads none. `enum` and `const` compare an object whatever order its keys are in. A number among their values must be a 64-bit integer, so `1.0`, `-0.0` and `1e2` refuse the schema, and a number checked against one matches when it is that integer or a whole float below 2^53 equal to it; a whole float at or above 2^53 matches nothing. A schema that does not fit refuses whatever is checked against it, naming the node as a JSON Pointer fragment such as `#/properties/inputs`, and a code template whose input or output signature does not fit, or a document definition whose content schema does not, is refused when it is written.

An `integer` is a number with no fractional part however it is written, so `1.0` is one and `1.5` is not.

Every JSON object an entry holds, at any depth, has at most 2,048 keys, the most a script map holds, and the keys of all of them decode within one fixed budget of work. An entry past either fails to decode, and so is invalid. A run's reads share one such budget and its output has another, and a run past either is invalid whatever the script does with the failed read.

---

## Validation Guarantees

Validation is split between the coordinator and integrity zomes:

### Coordinator (before/during commit)

- Inputs match constraints and queries set in the Smart Agreement
- Executor is authorized per the agreement's executor rules

### Integrity (on validation)

- **Input schema**: the inputs match the Code Template's input schema, and each is one the agreement declares
- **Reproducibility**: the same inputs, when passed through the same code, must produce the exact same output. This is the core guarantee: any validating node can re-execute and verify.
- **Fund conservation**: for each conserved unit, what `unyt_allocation` assigns plus the `locked` the run carries out equals the consumed sources plus the lock it carried in, no allocation assigns a negative amount of one, and `locked` holds no negative amount

---

## System Templates

The progenitor creates these system-level Code Templates that power core economic features:

- `__system_transaction_fee_collector` -- collects accumulated transaction fees (see [fee_collection.md](./architecture/2_fee_collection.md))
- `__system_credit_limit_computation` -- computes agent credit limits (see [credit_limits.md](./architecture/3_credit_limits.md))
- `__lane_redeem_units` -- redeems lane units to external currency
- `__lane_purchase_units` -- purchases lane units with proof of deposit
- `__lane_proof_of_service` -- validates external service delivery

---

## Further Reading

- [Smart Agreement Rules](../smart_agreement_library/docs/smart_agreement_rules.md) -- detailed rules for writing Rhai code templates and agreements
- [Contributing to the Smart Agreement Library](../smart_agreement_library/CONTRIBUTING.md) -- structure and requirements for new templates
- [Zome Workflows](./zome-workflows.md) -- how RAVE fits into the broader transaction flow
