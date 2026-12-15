# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- With the `hot-exit` feature, `reserve::allowance` counts the HF an agent can swap back for HOT, `reserve::ApprovedList` reads and writes the agreements it counts, and `ReserveUnits::fixed_in`, `reserve::input_rule` and `reserve::fixed_value` read an agreement's input rules.

## [0.16.0] - 2026-10-27

### Added

- **Breaking: `Instruction::ExecutorProvidedPerLink`, the executor's value for each link a RAVE consumes.** `SmartAgreement::validate_input_rules` refuses one that is not a list naming a link for each value, or that sits in `consumed_inputs`.
- `RAVEInput::recorded_consumed_input`.

## [0.15.0] - 2026-10-20

### Added

- `ParkedLinkStanding`, which the `get_parked_link_standing` extern returns.

## [0.14.0] - 2026-10-15

### Changed

- Built against Holochain 0.7.1 (`hdi` 0.8.1, `hdk` 0.7.1).
- **Breaking: `GlobalDefinition` and `GlobalDefinitionExt` drop `hf_swapper`, `HfSwapper` is gone, and `hf_swap::HfSwap` is `reserve::ReserveUnits`, without `swaps_a_unit_for_itself`.**
- **Breaking: `CommonSpecialAgents` carries `reserver`, and `derive_credit_adjustment` counts a lane's adjustment for its reserver as for its bridging agent.**
- **Breaking: a value `types::bounded_value` decodes is refused once its keys compare more than `MAX_KEY_BYTES_COMPARED` bytes, and a run past that budget is refused.** `deserialize_map` takes keys that are `AsRef<str>`.
- **Breaking: `helper_fn::get_agent_app_entries_activity`, `read_chain_records`, `commit_idempotent`, `create_idempotent_link` and `local_source_chain` are gone.** A chain is read through `ChainWalk`.
- **Breaking: every transaction entry's `is_source_used` is gone.** `tx_source::answer_on` and `reverted_before` read a source's answer and an item's earlier credit back from a walk.
- **Breaking: `RAVE::get_all_rave`, `RAVE::predecessor_of` and `OpeningStateSummary::get_open_state` are gone.** `CustomInputContext`, the `derive_*` functions and `SmartAgreement::validate_input_rules` take a `Runs`, and `v0_2::expected_agreement_carry_forward` takes what `carry_forward_of` gives for the newest run of each agreement.
- **Breaking: `check_cool_down_period` reads its author's chain back only to the first record leaving a balance before its period, and is charged for the batches it reads.** It answers `false` for a chain its walk refuses.

### Added

- `bounded_value::under_one_budget`, which charges every value decoded inside it to one budget.
- `ChainWalk`, `AuthorsChain`, `ChainSource`, `Activity` and `OwnChain`, which read an author's chain newest first, a batch at a time, and `Runs`, `Ledger::on_chain`, `Ledger::may_carry` and `OpeningStateSummary::on_chain`, which read from one.
- `v0_2::carry_forward_of`, `v0_2::SummaryTx::append`, and `helper_fn::is_app_entry_or_link`, now public.
- `test-utils` adds `test_support::chain`: a `TestChain` a mocked host serves as Holochain does, counting its reads.
- `GlobalDefinition::unit_recovery`, a `UnitRecovery` naming the network's recovery agent and the agreement it runs.
- `get_commitment` and `find_accept_or_reject_before_close`, the script functions a recovery agreement proves a commitment stranded through.
- `derive_credit_adjustment` counts the unit recovery agent's latest recovery run, and `Ledger` charges that agent no transaction fee.
- `check_key_is_hash_of_record` and `check_key_is_not_a_public_key`, the script functions a recovery agreement proves a counterparty no private key matches through.
- `test-utils` adds `test_support::evidence`: a victim's commitment to a counterparty whose chain is closed.
- `ChainStanding` and `RecoveredCommitment`, which the `get_chain_standing` and `get_recovered_commitments` externs return.
- `is_before`, which orders two times a script reads, `seconds_before`, which gives the time a number of seconds before one, and `find_run_citing`, which finds the run of an agreement citing a commitment.
- `LaneDefinition::runs_credit_limit_adjustment` and `RAVEInput::recorded_action_hash`.

## [0.13.0] - 2026-10-03

### Changed

- **Breaking: `execute_in_coordinator` and `execute_in_integrity` are gone from `HdiCall` and `MustGetSelfActivity`.** `InputRules::query_inputs_in_coordinator` and `query_inputs_in_integrity` read an agreement's `Query` inputs together, under a host call and memory budget as large as a run's.
- **Breaking: `MustGetSelfActivity` has no `include_cached_entries`**, and no query walk carries cached entries.
- **Breaking: `TransformInput` keeps once, in the walk's order, an action any of its `hdk_queries` keeps.**
- **Breaking: `SmartAgreement::validate_inputs_rules` refuses a `Query` rule whose walk takes no actions, runs more than `MAX_HDK_QUERIES` queries, or names more than `MAX_QUERY_TYPES` entry or action types in one**, through `InputRules::check_query_bounds` and `HdiCall::exceeds_bounds`.
- **Breaking: `json_schema_validator::is_valid_schema` refuses a node under `properties` or `items` that names no `type` but holds `properties`, `required`, `items`, `minItems`, `maxItems`, `uniqueItems`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum` or `multipleOf`**, and so does every check against a schema holding one.
- **Breaking: `json_schema_validator` checks `additionalProperties`, `enum`, `const` and `anyOf`, and refuses a schema holding an unknown keyword, a keyword on a type that does not read it, a node that is not an object, a keyword value of the wrong shape, an `enum` past 256 values, an `enum` or `const` holding a float such as `1.0` or an integer past 64 bits, or an `anyOf` past 8 schemas**, at `is_valid_schema` and at every check, naming the node as a JSON Pointer after `#`.
- **Breaking: a number refused by `minimum`, `maximum` or `multipleOf` is refused without the number or the bound in the message.**
- **Breaking: an entry type, document schema or data blob holding an object of more than 2048 keys fails to decode.**
- `json_schema_validator` charges each key it looks up by the keys of the object it looks in.

### Added

- `EARole::is_listed`: whether a role is qualified by a list of agents.
- `CodeTemplate::computed_values_schema`: the schema a RAVE's `computed_values` are checked against, which an output signature declares under its `properties`.
- The `test-utils` feature's `prelude::CountingAllocator`: a test binary installs it as its global allocator to count what a run holds.
- `helper_fn::read_source_activity`, which defers a validation until a consumed action's activity op is held.
- `types::bounded_value`, which decodes a JSON value whose objects hold at most 2048 keys each, and a `HashMap` of at most 2048 entries.
- `RAVE::sources_for_receiver`: each source of a receiver's allocations, once.

### Removed

- **Breaking: `json_schema_validator::get_keys`.**

## [0.12.0] - 2026-09-29

### Changed

- **Breaking: `CommonRAVEAgreements::credit_limit_adjustment` is `Option<ActionHashB64>`**, so a lane, the global definition's own included, may name none, and `LaneDefinition::is_credit_limit_adjustment` then matches no agreement.
- **Breaking: `GlobalDefinition` and its create input carry `hf_swapper: Option<HfSwapper>`**, the agent the network names as its HF swapper and the swap it makes; a stored definition without it reads as `None`.
- **Breaking: `BridgingAgentInitiateDepositInput` is gone**, with the coordinator's `blockchain_bridging_agent_initiate_deposit` it served: the HOT bridge orchestrator runs a deposit's steps itself.
- **Breaking: the migration wire is `v0_2`, and `v0_1` is gone.** Notaries attest a close only after it: `CloseAttestation { payload, close_action }` is what they sign, `OpeningStateSummary` carries `close_action`, `ClosingStateSummary` and `CommittedClose` carry no signatures, and `CloseRequest` is gone. `SignRequest`/`SignClosingResponse` become `CloseCheckRequest`/`CloseCheckResponse` (a verdict, no signature), and `ReadCloseResponse` becomes `AttestCloseResponse`, whose `Attested` carries one notary's signature. `AgreementCarryForward` and `SummaryState` drop their `serde` defaults, and `credit_limit` is encoded when absent.
- **Breaking: `GlobalDefinition::is_credit_check_agreement` matches only `compute_credit_limit`**, and `LaneDefinition::is_credit_check_agreement` is `is_credit_limit_adjustment`.
- **Breaking: `RAVE` and `TransactionDetails::RAVE` carry `executed_timestamp`**, the time its script ran, which validation replays it at. It is required, with no `serde` default.
- **Breaking: `RhaiEngine::with_config` returns `Self`** (was `ExternResult<Self>`), since nothing in building an engine can fail.
- **Breaking: `RhaiEngineConfig` has no `enable_sandbox` or `use_holochain_time`**, nor their builders `with_enable_sandbox` and `with_use_holochain_time`. Neither changed what a script may do: every limit applies regardless.
- **Breaking: `prelude::resource_monitor` is gone**, and `ResourceMonitor` and `TimeProvider` with it. The monitor counted operations and stopped nothing; rhai enforces `max_operations` itself.
- **Breaking: a script that calls `eval` or `curry` fails to compile, or at run time when it names them through `Fn`, and rhai is built with `no_closure`**, so an anonymous function cannot capture.
- **Breaking: a run holding more than `MAX_RUN_BYTES` fails**, not counting what the host call memo keeps under its own cap, and an array's `pad` copies under that budget.
- **Breaking: in a wasm32 build this crate's counting allocator is the global allocator**, so a wasm that links it cannot declare its own.
- **Breaking: every chain walk is charged per `WALK_ACTIONS_PER_CHARGE` actions from its chain's start to its link and per `ENTRY_BYTES_PER_CHARGE` of entries, its first charge covering both**, and is refused as it reads once the run passes its host call or memory budget.
- **Breaking: a record read is charged one per `ENTRY_BYTES_PER_CHARGE` of its entry, at least one**, so reading a large data blob over and over is refused by what it decodes.
- **Breaking: a run refused for its host call budget is refused every charge after**, so a script whose `sort` comparator drops the error reads and walks no further.
- **Breaking: `SmartAgreement::validate_input_rules` reads a derived input from `inputs` alone and accepts it only as `{"data": <value>}`**, compared on the recorded JSON rather than a parse of it, so a list, a `link_hash` or any other key beside `data` is Invalid.
- `RAVEInput::get` and `RAVEInputHandler::get` are deprecated: either can answer a shape the script never saw. Use `RAVEInput::recorded_input`, `get_inputs` or `get_consumed_inputs`, or read a `RAVEInputHandler`'s map.
- **Breaking: `RAVEInputHandler` is `TryFrom<&Value>`, and `Value` is `From<&RAVEInput>`**, so converting no longer copies the value first.
- **Breaking: `SmartAgreement::validate_input_rules` takes `(&RAVE, &Action, &[Record])`** and parses neither map: the caller parses both before any rule runs.
- **Breaking: `json_schema_validator::validate_json_schema` returns a `SchemaMismatch`** (was `String`): the path of property names and array positions to the value that failed, and why, quoting the value only when it is a number.
- **Breaking: `json_schema_validator::validate_json_schema` unwraps nothing.** It read `{"data": <value>}` in place of any object holding `data`, at any depth; a RAVE's inputs are checked with `validate_rave_inputs`.
- **Breaking: a schema check spends from a fixed budget of steps and fails past it**, and `is_valid_schema` holds every node under `properties` and `items` to the bounds, not only the root: it refuses one nested past 64 levels, a type it does not know, a `type` that is neither a name nor a list, a type list that is empty, holds anything but type names or names more than eight, a pattern over 1024 bytes, compiling past 256 KiB, ignoring case, asserting an ASCII word boundary's absence or half of one, or not compiling at all, and more than 64 distinct patterns.
- **Breaking: a schema's `integer` admits only a number with no fractional part**, so `1.5` is refused and `1.0` is admitted.
- `MustGetSelfActivity::execute_in_integrity` refuses a walk that holds the author's `CloseChain`.
- **Breaking: `helper_fn::inner_get_agent_app_entries_activity` is `helper_fn::read_chain_records`**, which returns the records alone.
- **Breaking: `Ledger::calculate_from` returns `ExternResult<Ledger>`**, the host's error when it cannot resolve the type of a link on the chain, rather than reading that record as carrying no ledger.
- **Breaking: `ParkedLink::try_from` on an action or a link returns the host's error when it cannot resolve the link type**, rather than "not a parked link".
- **Breaking: `ParkedLink::get_all_links_for` and `Ledger::get` are gone.** Nothing called either.

### Added

- `json_schema_validator::validate_rave_inputs`: a RAVE's inputs against its input signature, each input read as the value it records under `data`.
- `json_schema_validator::SchemaMismatch::is_over_budget`: whether the check ran out of steps rather than finding a mismatch.
- `helper_fn::walk_authors_chain`: a walk of an author's chain for a validator, which refuses the action when it holds a `CloseChain`.
- `helper_fn::read_chain`: a walk of any agent's chain for code that only reads it, which reads a `CloseChain` like any other action.
- `ParkedLink::from_action`, `ParkedLink::from_link` and `ParkedLinkType::declared_by`: the parked link an action or link is, `None` when it is none, and an error when the host cannot resolve the link type or the type is out of range for its zome.
- `Ledger::on_record`: the ledger one record carries, and an error when the host cannot resolve its link type.
- `RAVEInput::recorded_input`: the JSON `inputs` records under a name, which is what the script is handed.
- `types::entries::derived_as_recorded`: the one shape a value validation derives may be recorded in.
- `RAVEInput::recorded_inputs`: the `inputs` map borrowed, or `None` when what the RAVE records is not a map.
- `Value` is `From<RAVEInputStdPayloadInner>`: one entry as the RAVE records it.
- `prelude::host_calls::WALK_ACTIONS_PER_CHARGE`: 64, the actions up to a walk's link that one charge covers.
- `prelude::host_calls::ENTRY_BYTES_PER_CHARGE`: 64 KiB, the entry bytes a record read or a chain walk fetches for one charge.
- `prelude::MAX_RUN_BYTES`: the most a run may hold beside what the host call memo keeps under its own cap, 32 MiB, and `prelude::error::RhaiError::MemoryLimitExceeded`, what a run over it fails with.
- `bounded_format!`: a message cut to its first `bounded::MAX_DETAIL_BYTES`, 4 KiB, and marked `…` where cut; and `trace!`, `debug!`, `info!`, `warn!` and `error!`, which log `UY: ` and such a message.
- The `test-utils` feature's `bounded::test_utils::stops_at_the_cut`: whether a log macro stops formatting at the cut.
- `DocDef::decode_content_schema`: the schema a data blob made against the definition is checked against, and an error when its bytes do not decode.
- `AgreementDefInput::undeclared_role`: the first of an agreement's roles the template's role list leaves off, and `None` when every role is on it or the template has no role list.

## [0.11.0] - 2026-09-10

### Changed

- **Breaking: `AgreementCarryForward` carries the `credit_limit` its latest RAVE emitted**, so an accumulated credit limit survives a DNA migration the way `carryover` already does. It is skipped on the wire when absent, so every `v0_1` payload the freeze already records still encodes to the same bytes.
- **Breaking: `Proposal`, `Commitment`, `Accept` and `ParkedSpendData` carry the fee they were charged**, a required `UnitMap` with no `serde` default, and `Transaction` carries it out to a client beside `amount`. `TxStateManager::update_ledger` returns a `LedgerUpdateInput` holding that fee beside the ledger it produced, so every writer stamps the computation the ledger was built from rather than pricing the transaction again, and `TxProcessor` refuses a stated fee that is not the one it recomputes.

## [0.10.0] - 2026-08-18

### Changed

- **Breaking: a network's transaction fee is stated per unit.** `TransactionFeeCompute.fee_trigger` / `fee_percentage` are replaced by `unit_fees: Vec<UnitFee>`, one entry per unit the network charges on: that unit's definition and index, the percent the spender pays as a `Fraction`, an optional per-transaction cap, the accumulated amount at which collection fires, and the agents exempt from it. An empty list is a network that charges nothing, and `GlobalDefinition::get_fee_percentage` goes with the field it read.
- **Breaking: `Ledger.fees_owed` is a `UnitMap`** (was `ZFuel`), so what is owed is carried in the unit it was charged in; `Ledger::update_ledger_with_fees` takes the `UnitMap` paid.
- **Breaking: `Ledger::calculate_fee` is no longer public.** It now charges per unit against a `FeePayer`, the new enum naming who a transaction's fee falls on: the spender, or nobody when the spend is itself a fee collection.
- **Breaking: `UnitMap::remove_zero_amounts` takes no argument.** Its `skip_base_unit` flag had no caller that set it.
- **Breaking: `InitializeGlobalDefinition.new_unit_definitions` is a `Vec<NewUnit>`** (was `Vec<UnitDefinition>`): a unit to create, and the `FeeTerms` to charge on it. The write turns each into a `UnitFee` and appends it to the definition's own `unit_fees`, which is how a fee reaches a unit that has no address until the write creates it; the definition's own fees still name their units by hash, so they reach any unit the network holds, a lane's included. `From<UnitDefinition>` states a unit charging nothing, and `UnitDefinition::base_unit()` names the unit a network starts with when a write names none of its own.

## [0.9.0] - 2026-08-04

### Changed

- **Breaking — built against Holochain 0.7** (`hdi` 0.8, `hdk` 0.7, `zfuel` 0.9), whose `Action` is a `header: ActionHeader` + `data: ActionData` struct rather than an enum of per-variant structs. The signatures below follow from that.
- **Breaking — `TryFrom<&CreateLink> for ParkedLink` → `TryFrom<&Action>`.** The action-type check moves inside the conversion; all three outcomes are unchanged.
- **Breaking — `ParkedLinkType::from_create_link` takes `&CreateLinkData`** (was `&CreateLink`).
- **Breaking — `get_agent_app_entries_activity` / `inner_get_agent_app_entries_activity` return `Vec<AgentActivity>`** (was `Vec<RegisterAgentActivity>`). This crate's own `ReturnType::RegisterAgentActivity` is unrelated and unchanged.
- **The action JSON reaching Rhai nests its header** — an author moves from the top level to `header.author`, entry fields under `data`. No template in the shipped library reads action JSON.

## [0.8.0] - 2026-07-06

### Removed

- **Breaking — `UnitMap::first_conserved_violation`.** Superseded within 0.7.0 by the inline per-component conservation scan; nothing calls it.

### Changed

- `consume_allocations` cover pass reads each allocation's amount without cloning its nested maps — internal, behaviour unchanged.

## [0.7.0] - 2026-07-06

### Changed

- **Breaking — `RAVEOutput.locked_amount` → `locked`.** The unused stub field is renamed and now carries conserved funds an agreement holds across executions (the locked-funds primitive); the RAVE validator reads and conserves it.
- **Breaking — `RAVE::get_latest_rave` return type.** Now `Option<(ActionHash, Self)>` (was `Option<Self>`), threading the RAVE's action hash so a lock-funded allocation can name the previous execution as its source. `GetPreviousExecution` / `GetCarryForward` return `{ id, output }`.
- RAVE conservation generalizes to a running lock balance — `paid + newly_locked == parked + previously_locked` per conserved unit, where `previously_locked` is the immediately-preceding RAVE's `locked` — so a held lock is conserved and cannot be dropped. A transient unresolved-dependency while resolving a lock source now defers for retry rather than collapsing to an invalid verdict. `AgreementCarryForward` gains `locked`, so a held balance is **preserved** across a DNA version migration (recovered via `GetCarryForward`). Re-establishing or spending that migrated lock on the successor chain — anchoring it to the local opening summary as the first run's conservation baseline and lock source — is not yet wired; until then the migrated lock is carried for audit and a locking agreement's first post-migration execution is refused rather than mis-settled.
- **Breaking — `UnitMap` diff API.** `UnitMap::check_unit_index_that_are_not_the_same` is renamed to `differing_unit_indexes` and now diffs amounts symmetrically over the union of both maps' indexes (a missing index counts as zero) rather than walking only `self`'s indexes — so it reports every index whose amount differs on either side.
- **Breaking — unit-definition resolution.** `UnitMap::get_unit_definition` now takes `lane_id: &[ActionHash]` (was `Vec<ActionHash>`), and the redundant `get_unit_definition_inner` is removed (callers use `get_unit_definition`).
- `resolve_source_spender` resolves a lock source's spender in a single record fetch instead of two — internal, behavior unchanged.
- `RAVE::get_receivers` / `RAVEOutput::get_receivers` skip name-only (empty-`amounts`) allocations — their receiver isn't notified or awaited as a collector (zero-valued entries stay collectable).
- **Breaking — `RAVE::get_all_rave` now returns `Vec<(action_seq, ActionHash, RAVE)>`.** It threads each RAVE's sequence and action hash so the validator resolves a RAVE's predecessor from the already-fetched records (the pure `predecessor_of`), walking the author's chain once instead of twice.

### Added

- `migration::v0_1::OpenedAgreementState` — wire type for the `get_opened_agreement_state` extern (migration identity + sorted carried-agreement hashes).
- `UnitMap::negative_unit_indexes()` — indexes with a negative amount, for the conservation per-component scan.
- `UnitMap::is_empty()` — true when the map has no entries (a name-only allocation).
- Rhai host fn `to_num(value)` — reads an authored numeric field as a number or numeric string, refusing anything else loudly; `parse_float` stays for engine-shaped string reads.
- Rhai host fn `consume_allocations(allocations, unit_index, needed)` — greedy multi-source draw with exact ZFuel arithmetic, returning `#{ covered, sources }`.
- `UnitMap::get_unit_definitions(indexes, global, lanes)` — resolves unit definitions for an explicit index list (shared core of the existing `get_unit_definition`), so a caller holding only an index set need not build a `UnitMap`.
- `UnitMap::first_conserved_violation(defs)` — returns the first index in the resolved definitions whose unit is conserved (first-law), for the RAVE conservation check.

## [0.6.0] - 2026-06-29

### Added

- `migration::MigrationError` — a typed enum (under `types::entries::migration`,
  re-exported as `types::migration::MigrationError`) for the alliance DNA's
  migration validators. Each variant carries a stable `code()` and renders via
  `message(detail)` as `[MIGERR:<CODE>] <detail>`, so a downstream consumer can
  classify a failure by its code instead of matching English prose.
  `from_code` / `from_rendered` recover the variant — the latter from anywhere
  inside a conductor-wrapped error string. The validators' human-readable detail
  is preserved verbatim after the tag.

## [0.5.0] - 2026-06-22

### Changed

- **Breaking — direct-skip migration wire surface.** `MigrationConfig` replaces
  `opening_notaries` / `opening_threshold` with `opening_predecessors:
  Vec<PredecessorTrust>` (one entry per accepted predecessor DNA whose closes
  may open here) and adds `upgrade_targets: Vec<DnaHash>` (the successors a
  close may bind to). `SummaryStatePayload.dna_hash` → `source_dna_hash`, plus a
  new `target_dna_hash` — single-landing, so a close opens on exactly one
  successor. `GlobalDefinition.migration` is now `#[serde(default)]` and
  `InitializeGlobalDefinition` gains a top-level
  `migration: Option<MigrationConfig>` override; the GD-write extern reads that
  override and ignores the nested field, so a non-wizard write preserves the
  existing config instead of resetting it.

### Added

- `PredecessorTrust` — one accepted predecessor's opening trust (`dna_hash` +
  `notaries` + `threshold`), looked up at open by the close's
  `source_dna_hash`.

## [0.4.0] - 2026-06-11

### Changed

- **Breaking — close-time M-of-N notarisation wire surface.**
  `SummaryStatePayload.last_action` → `chain_top` (the staleness pin the
  notaries sign over); `OpeningStateSummary.signature` →
  `notary_signatures: Vec<NotarySignature>`; `MigrationConfig` replaces
  `notary_agents` / `freshness_window_secs` with `closing_notaries` /
  `closing_threshold` / `opening_notaries` / `opening_threshold`;
  `MigrationInitRequest` now carries `notary_signatures` + `close_action`.

### Added

- `migration::close::ClosingStateSummary` — the close entry now carries the
  collected signatures and the authorising GD reference (structural twin of
  `OpeningStateSummary` on purpose).
- Close-time wire types under `migration::v0_1`: `NotarySignature`,
  `PrepareCloseResponse`, `SignRequest`, `SignClosingResponse`,
  `CloseRequest`, `CommittedClose`, `ReadCloseResponse`.

### Removed

- `NotaryReadRequest` / `NotaryReadResponse` (the post-close sign path,
  published in 0.3.5) — superseded by the close-time flow; the notary daemon
  consumes `ReadCloseResponse` from this release instead.

## [0.3.5] - 2026-06-08

### Added

- Migration notary types `NotaryReadRequest` / `NotaryReadResponse` under
  `types::entries::migration::v0_1`, consumed by the migration-service notary
  daemon. The published 0.3.4 predates these types (the branch had reused 0.3.4
  for them) — 0.3.5 is the first release that carries them, so the daemon can
  depend on the published crate instead of a git pin.

### Changed

- Drop the unused `structopt` dependency; add the `repository` manifest field.
