use hdi::prelude::*;
use rave_engine::helper_fn::{read_source_activity, AuthorsChain};
use rave_engine::prelude::*;
use rave_engine::types::*;
use rave_engine::{debug, trace, warn};
use std::collections::{BTreeMap, BTreeSet};
use zfuel::fuel::ZFuel;

pub fn validate_create_rave(action: Action, rave: RAVE) -> ExternResult<ValidateCallbackResult> {
    let smart_agreement: SmartAgreement = SmartAgreement::must_get(&rave.smart_agreement)?;
    let code_template: CodeTemplate = CodeTemplate::must_get(&rave.code_template)?;

    if smart_agreement.code_template_id != rave.code_template {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "RAVE names code template {}, but its smart agreement {} names code template {}",
            rave.code_template, rave.smart_agreement, smart_agreement.code_template_id
        )));
    }

    if let Some(refusal) = recorded_outside_the_tolerance(&action, &rave) {
        return Ok(ValidateCallbackResult::Invalid(refusal));
    }

    // `RAVEInputHandler` is all or nothing, so reading an unparseable map as an
    // empty one lets one junk entry switch off every rule that walks these
    // inputs, from inside the very entry they validate. Ahead of every one of
    // them, so no rule below can read a map that did not parse.
    let consumed_inputs = match rave.required_inputs.get_consumed_inputs() {
        Ok(consumed_inputs) => consumed_inputs,
        Err(e) => return rave_engine::prelude::invalid_or_host_error(e),
    };
    let other_inputs = match rave.required_inputs.get_inputs() {
        Ok(other_inputs) => other_inputs,
        Err(e) => return rave_engine::prelude::invalid_or_host_error(e),
    };

    // Every definition a RAVE names is authority its author claims, so each one
    // has to be in effect when the RAVE is committed, whatever its template.
    // Checked here rather than in `derive_credit_adjustment`, which reads the
    // same definitions, so the coordinator does not have to reproduce a
    // timestamp comparison to agree with it.
    if let Err(e) = GlobalDefinition::must_get(&rave.global_definition)?.is_valid_timestamp(&action)
    {
        // The app matches this refusal's text to fetch the definition in
        // effect and run again, so it comes ahead of every template rule.
        return Ok(ValidateCallbackResult::Invalid(format!(
            "RAVE names global definition {}, which is not in effect: {e}",
            rave.global_definition
        )));
    }
    for lane_definition in &rave.lane_definitions {
        if let Err(e) = LaneDefinition::must_get(lane_definition)?.is_valid_timestamp(&action) {
            return Ok(ValidateCallbackResult::Invalid(format!(
                "RAVE names lane definition {lane_definition}, which is not in effect: {e}"
            )));
        }
    }

    // Validate system raves.
    if let Err(e) = validate_system_rave(&code_template, &rave) {
        return rave_engine::prelude::invalid_or_host_error(e);
    }

    // Validate lane raves
    if let Err(e) = validate_lane_rave(&code_template, &rave) {
        return rave_engine::prelude::invalid_or_host_error(e);
    }
    // validate execution rules
    {
        // - appropriate executor?
        if let ExecutorRules::AuthorizedExecutor(executor) = &smart_agreement.executor_rules {
            if action.author().clone() != executor.clone().into() {
                return Ok(ValidateCallbackResult::Invalid(
                    "RAVE executor does not match authorized executor".to_string(),
                ));
            }
        }
    }

    // Locking needs a single, known executor so a lock has exactly one successor
    // (see `Runs::latest`); reject `locked` emitted under `Any`.
    if rave.output.locked.is_some() && matches!(smart_agreement.executor_rules, ExecutorRules::Any)
    {
        return Ok(ValidateCallbackResult::Invalid(
            "An agreement that emits `locked` must use AuthorizedExecutor".to_string(),
        ));
    }

    // The one walk of the author's chain, read as far back as the rules below
    // ask: Rules 4 to 7 read the runs on it, and `validate_input_rules`
    // re-derives every `Custom` input from it, including ones keyed on another
    // agreement.
    let mut runs = Runs::new(AuthorsChain::below(&action));

    if let Some(refusal) = recorded_before_previous_action(&rave, runs.walk())? {
        return Ok(ValidateCallbackResult::Invalid(refusal));
    }

    let preset_variables = PresetVariables {
        ea_id: rave.smart_agreement.clone(),
        executor: action.author().clone(),
        executed_timestamp: rave.executed_timestamp,
    };

    // Rules 1 and 2 read the inputs as one value and no rule below them does,
    // so the scope that holds it ends where they do.
    {
        let engine_input: serde_json::Value = rave.required_inputs.as_ref().into();

        // Rule 1:
        // - Outputs must be reproduced exactly when the same inputs are passed into the SmartAgreement
        // Check by executing the RAVE
        match code_template.execution_engine {
            ExecutionEngine::Rhai => {
                let rhai_engine = {
                    let engine = RhaiEngine::new();

                    // A script that cannot run is a deterministic rejection, but a
                    // host fetch its host functions could not complete is not: the
                    // engine re-raises that verbatim, and `invalid_or_host_error`
                    // is what tells the two apart.
                    match engine.execute(
                        &engine_input,
                        code_template.execution_code,
                        Some(preset_variables),
                    ) {
                        Ok(output) => output,
                        Err(e) => return rave_engine::prelude::invalid_or_host_error(e),
                    }
                };
                // check that the rejected_links are empty, since it should have been removed from the initial inputs
                if !rhai_engine.rejected_links.is_empty() {
                    return Ok(ValidateCallbackResult::Invalid(
                        "RAVE rejected_links are not empty".to_string(),
                    ));
                }
                // check that the redacted_links are empty, since it should have been removed from the initial inputs
                if !rhai_engine.redacted_links.is_empty() {
                    return Ok(ValidateCallbackResult::Invalid(
                        "RAVE redacted_links are not empty".to_string(),
                    ));
                }

                if *rave.output != rhai_engine.output {
                    return Ok(ValidateCallbackResult::Invalid(
                        "RAVE output does not match expected output".to_string(),
                    ));
                }
            }
        }

        // Rule 2: Validate Inputs
        // Inputs must match JSON_Schema input signature of the Code_Template
        if let Err(mismatch) = json_schema_validator::validate_rave_inputs(
            &code_template.runtime_input_signature,
            &engine_input,
        ) {
            warn!(
                "VALIDATION: RAVE input schema validation failed | {}",
                mismatch
            );
            return Ok(ValidateCallbackResult::Invalid(input_refusal(&mismatch)));
        }
    }
    {
        // when validating inputs we want to have special validations for
        // - the HDK instruction inputs?
        //
        // get the input instruction from the SmartAgreement

        // `validate_input_rules` can return either an `Err` (host I/O or other
        // failure) or `Ok(Invalid(...))` (deterministic mismatch). Both cases
        // were previously dropped or collapsed to `Invalid`; handle them
        // explicitly so host short-circuits propagate and `Ok(Invalid)` is
        // not silently ignored.
        match smart_agreement.validate_input_rules(&rave, &action, &mut runs) {
            Ok(ValidateCallbackResult::Valid) => {}
            Ok(other) => return Ok(other),
            Err(e) => return rave_engine::prelude::invalid_or_host_error(e),
        }
    }

    // Rule 3: computed values, when present, match the schema the output
    // signature declares.
    if let (Some(computed_values), Some(schema)) = (
        &rave.output.computed_values,
        CodeTemplate::computed_values_schema(&code_template.output_signature),
    ) {
        if let Err(mismatch) = json_schema_validator::validate_json_schema(schema, computed_values)
        {
            return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                "RAVE computed_values do not match the output signature: {mismatch}"
            )));
        }
    }

    //  collect the parked_spends from the output of the rave
    let list_of_sources = rave.output.get_unique_sources();
    // The immediately preceding run of this agreement: the one Rule 4 refuses
    // a second run after, and the lock baseline Rules 6 and 7 read.
    let predecessor = runs.latest(&rave.smart_agreement)?;

    // Rule 4: one run rule
    if code_template.one_time_run && predecessor.is_some() {
        return Ok(ValidateCallbackResult::Invalid(
            "RAVE smart_agreement is already executed".to_string(),
        ));
    }

    // Rule 5b: bind every input a `ProvidedBy` rule claims, in both maps: one the
    // code template does not mark consumed lands in `inputs`, which
    // `validate_input_rules` passes over. An input no rule claims is refused.
    let mut consumed_links: ConsumedLinks = Vec::new();
    for (map, inputs) in [
        (RAVEInputMap::Consumed, &consumed_inputs),
        (RAVEInputMap::Other, &other_inputs),
    ] {
        match validate_input_bindings(
            &smart_agreement,
            &rave.smart_agreement,
            inputs,
            map,
            &action,
        )? {
            Ok(links) => consumed_links.extend(links),
            Err(invalid) => return Ok(invalid),
        }
    }
    if let Err(invalid) =
        validate_per_link_bindings(&smart_agreement, &other_inputs, &consumed_links)
    {
        return Ok(invalid);
    }

    // Rule 6: each output source is either a live parked spend (newly-parked
    // input) or the immediately-preceding RAVE — the only non-parked source a
    // lock-funded allocation may name (its parked link is gone once consumed).
    // The lock *amount* is the running balance, resolved from the predecessor in
    // Rule 7 regardless of whether it is named here.
    let (all_spend_amounts, parked_spends) = match resolve_spend_amounts(
        &list_of_sources,
        &predecessor,
        &action,
        &rave.smart_agreement,
    )? {
        Ok(resolved) => resolved,
        Err(invalid) => return Ok(invalid),
    };
    trace!("all_spend_amounts: {:?}", all_spend_amounts);

    // Rule 5: no earlier run of the agreement bound a link this run consumes or
    // spent a source it spends. Each earlier run is at least as late as what it
    // bound and spent, so the walk stops at the oldest of this run's.
    if let Some(since) = consumed_links
        .iter()
        .chain(&parked_spends)
        .map(|spent| spent.parked_at)
        .min()
    {
        let earlier = runs.since(&rave.smart_agreement, since)?;
        let consumed_hashes: Vec<ActionHashB64> = consumed_links
            .iter()
            .map(|spent| spent.link.clone())
            .collect();
        if consumed_again(&consumed_hashes, &earlier) {
            return Ok(ValidateCallbackResult::Invalid(
                "RAVE uses a consumed input that is already used in an older rave".to_string(),
            ));
        }
        let previously_used_spend_links: Vec<ActionHashB64> = earlier
            .iter()
            .flat_map(|(_, earlier)| earlier.output.get_unique_sources())
            .collect();
        if list_of_sources
            .iter()
            .any(|s| previously_used_spend_links.contains(s))
        {
            return Ok(ValidateCallbackResult::Invalid(
                "RAVE uses a spend link that is already used in an older rave".to_string(),
            ));
        }
    }

    match validate_gated_allocations(
        &all_spend_amounts,
        &rave.global_definition,
        &rave.lane_definitions,
        &rave.output,
    )? {
        ValidateCallbackResult::Valid => {}
        other => return Ok(other),
    }

    // Rule 7: first law with the lock, which is a running balance. This run
    // inherits the predecessor's `locked` as its opening lock (locked_in) and
    // must conserve it: inputs = newly-parked + locked_in; outputs = transferred
    // allocation + new lock-out. Only conserved units are constrained
    // (`validate_rave_conservation`); computed unconditionally so a pure hold
    // (locked, no allocation) is still checked and a carried lock can't be dropped.
    let locked_in = predecessor
        .as_ref()
        .and_then(|(_, pred)| pred.output.locked.clone());
    let (inputs, outputs) =
        match rave_conservation_totals(all_spend_amounts, locked_in, &rave.output)? {
            Ok(totals) => totals,
            Err(invalid) => return Ok(invalid),
        };
    match validate_rave_conservation(
        &inputs,
        &Some(outputs),
        &rave.global_definition,
        &rave.lane_definitions,
        &rave.output,
    )? {
        ValidateCallbackResult::Valid => {}
        other => return Ok(other),
    }

    // Rule 8: credit comes from the credit check, which agents run for
    // themselves; from a lane's adjustment, run by that lane's bridging agent or
    // reserver for its own units, a shared one counting for any lane naming its
    // author, and base units on the global lane's alone; or from the unit
    // recovery agreement, run by its agent alone, in any unit.
    let agreement: ActionHashB64 = rave.smart_agreement.clone().into();
    let global_definition = GlobalDefinition::must_get(&rave.global_definition)?;
    let recovery = global_definition
        .unit_recovery
        .as_ref()
        .filter(|recovery| recovery.agreement == agreement);
    if let Some(recovery) = recovery {
        if AgentPubKeyB64::from(action.author().clone()) != recovery.agent {
            return Ok(ValidateCallbackResult::Invalid(format!(
                "Only the recovery agent {} runs the unit recovery agreement",
                recovery.agent
            )));
        }
    } else if let Some(credit_limit) = rave.output.credit_limit.clone() {
        trace!("Credit Check on RAVE {:?}", code_template.title);
        if !global_definition.is_credit_check_agreement(&agreement) {
            let mut refusal = "The RAVE smart_agreement is not a enforced credit check agreement";
            let mut accepted = false;
            let global_lane = Ok((true, global_definition.lane_def));
            let cited = rave
                .lane_definitions
                .iter()
                .map(|hash| LaneDefinition::must_get(hash).map(|lane| (false, lane)));
            for lane in std::iter::once(global_lane).chain(cited) {
                let (is_global_lane, lane) = lane?;
                if !lane.is_credit_limit_adjustment(&agreement) {
                    continue;
                }
                match adjustment_refusal(&lane, action.author(), &credit_limit, is_global_lane) {
                    None => {
                        accepted = true;
                        break;
                    }
                    Some(reason) => refusal = reason,
                }
            }
            if !accepted {
                return Ok(ValidateCallbackResult::Invalid(refusal.to_string()));
            }
        }

        trace!("Credit output check passed");
    }

    // Last, so no refusal above waits on these reads.
    let consumed_sources: BTreeMap<ActionHashB64, AgentPubKey> = consumed_links
        .into_iter()
        .chain(parked_spends)
        .map(|spent| (spent.link, spent.creator))
        .collect();
    for (source, author) in consumed_sources {
        read_source_activity(author, source.into())?;
    }

    // ? Funds output by the agreement (assigned by agent), must match number of funds in inputs to agreement
    debug!(
        "Creating RAVE for ({:?}) passed validation",
        code_template.title
    );
    Ok(ValidateCallbackResult::Valid)
}

/// Rule 2's refusal names the input the schema refused, as the map it sits in
/// and its name, and whether the check ran out of steps there, and nothing
/// else. The rest goes to the log line, bounded.
fn input_refusal(mismatch: &json_schema_validator::SchemaMismatch) -> String {
    let (inputs, verb) = match mismatch.path() {
        [] => ("RAVE inputs".to_string(), "do not match"),
        [map] => (format!("RAVE input {map}"), "does not match"),
        [map, name, ..] => (format!("RAVE input {map}.{name}"), "does not match"),
    };
    if mismatch.is_over_budget() {
        format!("{inputs} ran the input signature check past its budget")
    } else {
        format!("{inputs} {verb} expected input signature")
    }
}

/// The time a RAVE records its script having run at, which Rule 1 seeds the
/// replay from, against its own action. Its author chooses the value and
/// `check_cool_down_period` rebuilds a balance as of it, so later than the
/// action reaches a balance holding money received since the run, which is the
/// drain the cool-down exists to refuse.
fn recorded_outside_the_tolerance(action: &Action, rave: &RAVE) -> Option<String> {
    let recorded = rave.executed_timestamp;
    let assigned = action.timestamp();
    if recorded > assigned {
        return Some(format!(
            "RAVE records having run at {recorded}, later than its action timestamp {assigned}"
        ));
    }
    let tolerated = match assigned - EXECUTED_TIMESTAMP_TOLERANCE {
        Ok(tolerated) => tolerated,
        Err(e) => {
            return Some(format!(
                "RAVE action timestamp {assigned} leaves no room for the execution tolerance: {e}"
            ))
        }
    };
    (recorded < tolerated).then(|| {
        format!(
            "RAVE records having run at {recorded}, more than {}s before its action timestamp {assigned}",
            EXECUTED_TIMESTAMP_TOLERANCE.as_secs()
        )
    })
}

/// The same value against the author's own previous action, which sys
/// validation already holds this action at or after, so it is a floor the
/// author cannot move.
///
/// It binds the author's chain and only that. Where the author is also the
/// agent whose ledger `check_cool_down_period` rebuilds, that is the whole
/// bound: a ledger is derived from its owner's chain, so any balance they
/// gained is an action of theirs and is itself the floor. Where it is not, as
/// in every shipped bridging agreement (the rule reads the parked link's
/// creator, the withdrawer, while the RAVE's author is the bridging agent),
/// this floor does not reach the chain being read and the tolerance is all that
/// is left. That residue is open.
///
/// The walk's first action is the one before this RAVE. A RAVE always follows
/// an action, so a walk holding none is refused rather than run unfloored,
/// because the alternative is a bound that switches itself off.
fn recorded_before_previous_action(
    rave: &RAVE,
    walk: &mut AuthorsChain,
) -> ExternResult<Option<String>> {
    let recorded = rave.executed_timestamp;
    let Some(previous) = walk.action(0)? else {
        return Ok(Some(
            "RAVE cannot be placed in time: its author's chain walk reached no previous action"
                .to_string(),
        ));
    };
    let floor = previous.action().timestamp();
    Ok((recorded < floor).then(|| {
        format!(
            "RAVE records having run at {recorded}, earlier than its author's previous action at {floor}"
        )
    }))
}

/// `consumed_inputs` is `ProvidedBy` by construction, so an entry there under
/// any other rule is a self-authored value passed off as parked. `inputs` is
/// mixed, so an entry there under another rule names no link to bind and is
/// passed over, and one under no rule at all is refused: the script reads it
/// all the same, and nothing else would constrain it.
#[derive(Clone, Copy)]
pub enum RAVEInputMap {
    Consumed,
    Other,
}

impl RAVEInputMap {
    fn label(self) -> &'static str {
        match self {
            RAVEInputMap::Consumed => "consumed input",
            RAVEInputMap::Other => "input",
        }
    }
}

/// A link a RAVE consumes or a parked spend it spends: the link, the agent who
/// parked it, and when.
#[derive(Debug, Clone, PartialEq)]
pub struct Spent {
    pub link: ActionHashB64,
    pub creator: AgentPubKey,
    pub parked_at: Timestamp,
}

/// Each link a RAVE consumes, or each parked spend it spends.
pub type ConsumedLinks = Vec<Spent>;

/// The refusal of a RAVE that binds or spends a link parked after it ran. Rule
/// 5 stops its walk for earlier runs at the oldest link a run consumes, which
/// holds only while every run is at least as late as each link it names.
fn parked_after_the_run(parked_at: Timestamp, run: &Action) -> Option<String> {
    (parked_at > run.timestamp()).then(|| {
        format!(
            "RAVE at {} names a link parked after it, at {parked_at}",
            run.timestamp()
        )
    })
}

/// Rule 5b: bind every input a `ProvidedBy` rule claims to the parked link it
/// names, and refuse an input no rule claims. The executor authors both the
/// value and the `link_hash` beside it, so an unbound one is a fabricated one.
/// A link is consumed when its own flag says so or the executor files it in the
/// consumed map; a consumed link must be parked to `executor`, appears once in
/// an input's list, and is returned with its creator for Rule 5's replay check
/// and the source read. One link may feed several inputs. A link parked after
/// the RAVE ran is refused.
///
/// Does not constrain an absent entry, or an aggregate list that is empty or
/// short, since integrity cannot enumerate the DHT's parked links; nor which of
/// a role's links is named, since "latest" is not deterministic here.
///
/// `must_get_valid_record` is called directly rather than through
/// `ParkedLink::must_get`, so cascade failures arriving as `WasmErrorInner::Host`
/// rather than `HostShortCircuit` propagate for retry instead of warranting an
/// honest executor. The two `Invalid` collapses under that `?` read only the
/// record it returned, so they must not be "fixed" into `?` themselves.
pub fn validate_input_bindings(
    smart_agreement: &SmartAgreement,
    ea_id: &ActionHash,
    inputs: &RAVEInputHandler,
    map: RAVEInputMap,
    run: &Action,
) -> ExternResult<Result<ConsumedLinks, ValidateCallbackResult>> {
    let executor = run.author();
    let invalid = |message: String| -> ExternResult<Result<ConsumedLinks, ValidateCallbackResult>> {
        Ok(Err(ValidateCallbackResult::Invalid(message)))
    };
    let label = map.label();
    let mut consumed_links = Vec::new();
    for (name, payload) in inputs.0.iter() {
        let rule = smart_agreement
            .input_rules
            .0
            .iter()
            .find(|r| &r.name == name);
        let Some(DataFetchInstruction {
            instruction: Instruction::ProvidedBy(provided_by),
            ..
        }) = rule
        else {
            match (map, rule) {
                (RAVEInputMap::Consumed, _) => {
                    return invalid(bounded_format!(
                        "RAVE consumed input has no ProvidedBy rule in the SmartAgreement: {name}"
                    ))
                }
                (RAVEInputMap::Other, None) => {
                    return invalid(bounded_format!(
                        "RAVE input has no rule in the SmartAgreement: {name}"
                    ))
                }
                (RAVEInputMap::Other, Some(_)) => continue,
            }
        };
        let mut consumed_here: Vec<&ActionHashB64> = Vec::new();
        for inner in payload.inners() {
            let Some(link_hash) = &inner.link_hash else {
                return invalid(bounded_format!("RAVE {label} names no parked link: {name}"));
            };
            let record = must_get_valid_record(link_hash.clone().into())?;
            let Some(parked_link) = ParkedLink::from_action(record.action())? else {
                return invalid(bounded_format!(
                    "RAVE {label} names {link_hash}, which is not a parked link: {name}"
                ));
            };
            if let Some(refusal) = parked_after_the_run(parked_link.timestamp, run) {
                return invalid(bounded_format!("{refusal}: {name}"));
            }
            if parked_link.is_consumed_link() || matches!(map, RAVEInputMap::Consumed) {
                if parked_link.executor != *executor {
                    return invalid(bounded_format!(
                        "RAVE {label} consumes a link parked to another executor: {name}"
                    ));
                }
                if consumed_here.contains(&link_hash) {
                    return invalid(bounded_format!(
                        "RAVE {label} consumes one link twice: {name}"
                    ));
                }
                consumed_here.push(link_hash);
                consumed_links.push(Spent {
                    link: link_hash.clone(),
                    creator: parked_link.creator.clone(),
                    parked_at: parked_link.timestamp,
                });
            }
            if parked_link.ea_id != *ea_id {
                return invalid(bounded_format!(
                    "RAVE {label} names a parked link on another agreement: {name}"
                ));
            }
            if parked_link.get_ct_role_id() != provided_by.ct_role_id() {
                return invalid(bounded_format!(
                    "RAVE {label} names a parked link for another role: {name}, for role {}, not {}",
                    parked_link.get_ct_role_id(),
                    provided_by.ct_role_id()
                ));
            }
            match parked_link.get_input_for_key(name) {
                Ok(provided) if provided == *inner.data => {}
                Ok(_) => {
                    return invalid(bounded_format!(
                        "RAVE {label} does not match what its parked link provides: {name}"
                    ))
                }
                Err(e) => {
                    return invalid(bounded_format!(
                        "RAVE {label} is not a value its parked link provides: {name}: {e}"
                    ))
                }
            }
        }
    }
    Ok(Ok(consumed_links))
}

/// Rule 5b for an input the executor provides per link.
pub fn validate_per_link_bindings(
    smart_agreement: &SmartAgreement,
    inputs: &RAVEInputHandler,
    consumed_links: &[Spent],
) -> Result<(), ValidateCallbackResult> {
    let invalid = |message: String| Err(ValidateCallbackResult::Invalid(message));
    let consumed: BTreeSet<&ActionHashB64> =
        consumed_links.iter().map(|spent| &spent.link).collect();
    for rule in &smart_agreement.input_rules.0 {
        if rule.instruction != Instruction::ExecutorProvidedPerLink {
            continue;
        }
        let name = &rule.name;
        let Some(payload) = inputs.0.get(name) else {
            continue;
        };
        let mut named = BTreeSet::new();
        for inner in payload.inners() {
            let Some(link_hash) = &inner.link_hash else {
                return invalid(bounded_format!("RAVE input names no parked link: {name}"));
            };
            if !consumed.contains(link_hash) {
                return invalid(bounded_format!(
                    "RAVE input holds a value for a link it does not consume: {name}"
                ));
            }
            if !named.insert(link_hash) {
                return invalid(bounded_format!("RAVE input names one link twice: {name}"));
            }
        }
    }
    Ok(())
}

/// Rule 5: a consumed link is used once, so none in `consumed_links` may sit in
/// either map of an earlier RAVE on the agreement.
///
/// Lenient over the author's own prior RAVEs: this scan walks the validated
/// action's own chain, so strictness would deadlock an agent behind a single bad
/// entry in its own history forever. Forward of the strict parse in
/// `validate_create_rave` no new RAVE can reach a chain with an unparseable map;
/// ones predating that gate are not covered.
pub fn consumed_again(consumed_links: &[ActionHashB64], earlier: &[(ActionHash, RAVE)]) -> bool {
    earlier.iter().any(|(_, rave)| {
        let inputs = &rave.required_inputs;
        [
            inputs.get_consumed_inputs().unwrap_or_default(),
            inputs.get_inputs().unwrap_or_default(),
        ]
        .iter()
        .flat_map(|map| map.get_link_hashes())
        .any(|bound| consumed_links.contains(&bound))
    })
}

/// Rule 6: resolve each named allocation source to its parked-spend amount; a
/// parked spend must be parked to `run`'s author, on the agreement `ea_id` the
/// RAVE runs, before it ran. A source that is not a live
/// parked spend is accepted only when it is the immediately-preceding RAVE, the one non-parked source a lock-funded
/// allocation may name, its parked link gone once consumed. A fetch that could
/// not complete propagates for retry (`Err`) rather than collapsing into an
/// Invalid verdict; a genuine non-parked, non-predecessor source is
/// `Ok(Err(Invalid))`. Each parked spend comes back with its creator too.
pub fn resolve_spend_amounts(
    list_of_sources: &[ActionHashB64],
    predecessor: &Option<(ActionHash, RAVE)>,
    run: &Action,
    ea_id: &ActionHash,
) -> ExternResult<Result<(Vec<UnitMap>, ConsumedLinks), ValidateCallbackResult>> {
    let executor = run.author();
    let mut all_spend_amounts: Vec<UnitMap> = vec![];
    let mut parked_spends: ConsumedLinks = vec![];
    for source in list_of_sources {
        let hash: ActionHash = source.clone().into();
        match ParkedLink::must_get(&hash) {
            Ok(parked_spend) if parked_spend.executor != *executor => {
                return Ok(Err(ValidateCallbackResult::Invalid(
                    "Listed source is parked to another executor".to_string(),
                )))
            }
            Ok(parked_spend) if parked_spend.ea_id != *ea_id => {
                return Ok(Err(ValidateCallbackResult::Invalid(
                    "Listed source is parked on another agreement".to_string(),
                )))
            }
            Ok(parked_spend) => match parked_spend.parked_link_type {
                ParkedLinkType::ParkedSpendCredit(tag)
                | ParkedLinkType::ParkedSpendBalance(tag) => {
                    if let Some(refusal) = parked_after_the_run(parked_spend.timestamp, run) {
                        return Ok(Err(ValidateCallbackResult::Invalid(refusal)));
                    }
                    all_spend_amounts.push(tag.amount);
                    parked_spends.push(Spent {
                        link: source.clone(),
                        creator: parked_spend.creator,
                        parked_at: parked_spend.timestamp,
                    });
                }
                _ => {
                    return Ok(Err(ValidateCallbackResult::Invalid(
                        "Listed source is not a ParkedSpend".to_string(),
                    )))
                }
            },
            // A source's record this node has not fetched yet must defer for
            // retry. Collapsing it into the not-a-parked-link path below would
            // wrongly invalidate a valid lock source.
            Err(e) if is_deferrable_host_error(&e) => return Err(e),
            Err(_) => {
                let is_predecessor =
                    matches!(predecessor, Some((pred_hash, _)) if *pred_hash == hash);
                if !is_predecessor {
                    return Ok(Err(ValidateCallbackResult::Invalid(
                        "Lock source is not the immediately-preceding RAVE".to_string(),
                    )));
                }
            }
        }
    }
    Ok(Ok((all_spend_amounts, parked_spends)))
}

/// Rule 6b: a gated unit enters circulation only by parking, where its issuer
/// is checked, so each positive gated value a receiver collects has to equal
/// one parked source's value of that unit, and each source funds one value. A
/// receipt collects the sum of its receiver's allocations, so they are summed
/// here the same way. Matching reads no definition, so it runs first, and an
/// output its sources fund whole reads nothing.
pub fn validate_gated_allocations(
    parked: &[UnitMap],
    global_definition: &ActionHash,
    lane_definitions: &[ActionHash],
    output: &RAVEOutput,
) -> ExternResult<ValidateCallbackResult> {
    let mut by_receiver: BTreeMap<&AgentPubKeyB64, Vec<UnitMap>> = BTreeMap::new();
    for allocation in output.unyt_allocation.iter().flatten() {
        by_receiver
            .entry(&allocation.receiver)
            .or_default()
            .push(allocation.amounts.clone());
    }
    let mut collected = Vec::with_capacity(by_receiver.len());
    for amounts in by_receiver.into_values() {
        match UnitMap::sum_vec(amounts) {
            Ok(total) => collected.push(total),
            Err(e) => return rave_engine::prelude::invalid_or_host_error(e),
        }
    }
    let mut sources: Vec<(&String, &ZFuel)> = parked.iter().flat_map(UnitMap::iter).collect();
    let mut unfunded: Vec<(&String, &ZFuel)> = Vec::new();
    for allocated in collected
        .iter()
        .flat_map(UnitMap::iter)
        .filter(|(_, value)| **value > ZFuel::zero())
    {
        match sources.iter().position(|source| *source == allocated) {
            Some(funding) => {
                sources.swap_remove(funding);
            }
            None => unfunded.push(allocated),
        }
    }
    if unfunded.is_empty() {
        return Ok(ValidateCallbackResult::Valid);
    }
    let global_definition = GlobalDefinitionExt::must_get(global_definition)?;
    let issuers = UnitMap::unit_issuers(&global_definition, lane_definitions)?;
    unfunded.retain(|(index, _)| issuers.contains_key(*index));
    let listed: Vec<String> = unfunded
        .iter()
        .map(|(index, _)| (*index).clone())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    let unit_def_map =
        match UnitMap::get_unit_definitions(&listed, &global_definition, lane_definitions) {
            Ok(map) => map,
            Err(e) => return rave_engine::prelude::invalid_or_host_error(e),
        };
    match unfunded
        .into_iter()
        .find(|(index, _)| {
            unit_def_map
                .get(*index)
                .is_none_or(|def| def.unit_type.is_gateable())
        })
    {
        Some((index, value)) => Ok(ValidateCallbackResult::Invalid(bounded_format!(
            "RAVE allocates {value} of gated unit {index} without a parked source of exactly that value"
        ))),
        None => Ok(ValidateCallbackResult::Valid),
    }
}

/// Rule 7's two sides: inputs are the newly-parked spends plus the lock this
/// run inherits, outputs are the allocation total plus the lock going out.
///
/// A side that will not sum is a verdict, never a default. `ZFuel` refuses a
/// sum past its precision's cap, and reading that refusal as an empty `UnitMap`
/// leaves `differing_unit_indexes` empty: conservation compares empty to empty,
/// returns `Valid` before resolving a single unit definition, and two
/// individually-legal allocations mint whatever their sum overflows past.
///
/// Shaped like [`resolve_spend_amounts`], so a failure that turns out to be a
/// fetch this node could not complete defers (`Err`) instead of warranting the
/// executor for arithmetic it never got to do.
pub fn rave_conservation_totals(
    all_spend_amounts: Vec<UnitMap>,
    locked_in: Option<UnitMap>,
    output: &RAVEOutput,
) -> ExternResult<Result<(UnitMap, UnitMap), ValidateCallbackResult>> {
    fn unsummable<T>(
        side: &str,
        error: WasmError,
    ) -> ExternResult<Result<T, ValidateCallbackResult>> {
        let verdict = match rave_engine::prelude::invalid_or_host_error(error)? {
            ValidateCallbackResult::Invalid(why) => ValidateCallbackResult::Invalid(format!(
                "RAVE conservation cannot be checked: the {side} do not sum: {why}"
            )),
            other => other,
        };
        Ok(Err(verdict))
    }
    let inputs = match UnitMap::sum_vec(all_spend_amounts.into_iter().chain(locked_in).collect()) {
        Ok(inputs) => inputs,
        Err(e) => return unsummable("inputs", e),
    };
    let mut outputs = match output.get_total_amount() {
        Ok(outputs) => outputs,
        Err(e) => return unsummable("outputs", e),
    };
    if let Some(lock_out) = &output.locked {
        if let Err(e) = outputs.add(lock_out.clone()) {
            return unsummable("outputs", e);
        }
    }
    Ok(Ok((inputs, outputs)))
}

/// Rule 7 conservation check, given the parked-spend and transferred-output
/// totals. A summed mismatch is only invalid when a *conserved* (first-law)
/// unit differs — non-conserved unit types may differ freely. An empty
/// amount-diff means every unit's summed amount is equal: the totals differ
/// only by a phantom zero-amount entry, which conservation does not constrain
/// (the zero-amount validity invariant is enforced separately by the ledger's
/// unit checks).
///
/// Sums alone cannot see a *masked pair*: `+150` to one receiver and `−50` to
/// another nets to `+100`, so a conserved unit funded by 100 never shows up as
/// differing while 50 was minted. Conservation therefore also rejects any
/// negative conserved COMPONENT in an allocation, and any negative `locked`
/// component outright — a held balance below zero is meaningless and is the
/// same mask through the lock face. Conserved-ness resolves from the RAVE's
/// referenced GD + lanes, which their own validators pin to the progenitor,
/// so an author cannot supply definitions that launder the mint; an
/// unresolvable index fails closed exactly like a differing one.
pub fn validate_rave_conservation(
    total_parked: &UnitMap,
    transferred_total: &Option<UnitMap>,
    global_definition: &ActionHash,
    lane_definitions: &[ActionHash],
    output: &RAVEOutput,
) -> ExternResult<ValidateCallbackResult> {
    if let Some(locked) = &output.locked {
        if locked.is_negative() {
            return Ok(ValidateCallbackResult::Invalid(
                "RAVE conservation violated: `locked` carries a negative amount".to_string(),
            ));
        }
    }

    let differing = total_parked.differing_unit_indexes(transferred_total)?;
    trace!("Differing unit indexes: {:?}", differing);

    let negative_components: Vec<String> = output
        .unyt_allocation
        .as_ref()
        .map(|allocs| {
            allocs
                .iter()
                .flat_map(|a| a.amounts.negative_unit_indexes())
                .collect::<std::collections::BTreeSet<String>>()
                .into_iter()
                .collect()
        })
        .unwrap_or_default();

    if differing.is_empty() && negative_components.is_empty() {
        return Ok(ValidateCallbackResult::Valid);
    }

    // Resolve definitions for exactly the constrained indexes (differing sums
    // plus negative components), which may include indexes present only in
    // the transferred output. A missing definition is a deterministic
    // Invalid, not a host error, so route it through `invalid_or_host_error`
    // instead of letting `?` surface it as Err.
    let mut to_resolve = differing.clone();
    to_resolve.extend(negative_components.iter().cloned());
    to_resolve.sort();
    to_resolve.dedup();
    let unit_def_map = match UnitMap::get_unit_definitions(
        &to_resolve,
        &GlobalDefinitionExt::must_get(global_definition)?,
        lane_definitions,
    ) {
        Ok(map) => map,
        Err(e) => return rave_engine::prelude::invalid_or_host_error(e),
    };
    // A resolved map missing an index it was asked for cannot happen today
    // (resolution errors instead) — treat it as conserved so the branch stays
    // fail-closed if that ever changes.
    let is_conserved = |index: &String| {
        unit_def_map
            .get(index)
            .map(|def| def.unit_type.first_law_of_thermodynamics())
            .unwrap_or(true)
    };
    if let Some(index) = differing.iter().find(|index| is_conserved(index)) {
        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
            "RAVE conservation violated: the first law of thermodynamics is not followed for the unit index: {index}"
        )));
    }
    if let Some(index) = negative_components.iter().find(|index| is_conserved(index)) {
        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
            "RAVE conservation violated: an allocation carries a negative amount of conserved unit {index}: a signed pair cannot mask a mint"
        )));
    }
    Ok(ValidateCallbackResult::Valid)
}

fn validate_system_rave(code_template: &CodeTemplate, rave: &RAVE) -> ExternResult<()> {
    if code_template.permissions.is_global() {
        let global_definition: GlobalDefinition =
            GlobalDefinition::must_get(&rave.global_definition)?;
        if !global_definition.is_enforced_agreement(&rave.smart_agreement.clone().into()) {
            return Err(wasm_error!(bounded_format!(
                "The smart agreement is not enforced by the global definition: {:?}",
                code_template.title
            )));
        }
        Ok(())
    } else {
        // validate the rave as a normal rave
        Ok(())
    }
}

fn validate_lane_rave(code_template: &CodeTemplate, rave: &RAVE) -> ExternResult<()> {
    // check that the rave is enforced by one of the lane definitions
    let mut is_enforced = false;
    if code_template.permissions.is_lane() {
        // this would mean that the rave should be a lane rave
        for lane_definition in &rave.lane_definitions {
            // Windowed ahead of this, for every named lane rather than only the
            // ones read before the enforcing one.
            let lane_definition: LaneDefinition = LaneDefinition::must_get(lane_definition)?;
            if lane_definition.is_enforced_agreement(&rave.smart_agreement.clone().into()) {
                is_enforced = true;
                break;
            }
        }
        if !is_enforced {
            return Err(wasm_error!(bounded_format!(
                "The smart agreement is not currently enforced by a provided lane definition: {:?}",
                code_template.title
            )));
        }
        Ok(())
    } else {
        // validate the rave as a normal rave
        Ok(())
    }
}

fn adjustment_refusal(
    lane: &LaneDefinition,
    author: &AgentPubKey,
    credit_limit: &UnitMap,
    is_global_lane: bool,
) -> Option<&'static str> {
    if !lane.runs_credit_limit_adjustment(&author.clone().into()) {
        return Some(
            "Only the lane's Bridging Agent or Reserver can run the Credit Limit Adjustment EA",
        );
    }
    if !is_global_lane && credit_limit.contains_base_unit() {
        return Some("A named lane's Credit Limit Adjustment cannot raise base unit credit");
    }
    let foreign_unit = credit_limit.get_service_units().into_iter().any(|unit| {
        !lane
            .service_units
            .0
            .iter()
            .any(|(lane_unit, _)| *lane_unit == unit)
    });
    foreign_unit.then_some(
        "Trying to adjust a credit limit for a service unit that is not part of the lane",
    )
}
