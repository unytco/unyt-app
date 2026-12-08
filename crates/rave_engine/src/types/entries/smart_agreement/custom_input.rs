//! What a `Custom` input's value is, in one place.
//!
//! The executor's coordinator produces each value and writes it into the RAVE
//! it commits. That coordinator sits outside the DNA hash, so any agent can
//! replace it and write whatever value it likes: the value in the RAVE is a
//! claim, not a derivation, and the code template's input signature constrains
//! only its shape. Validation therefore derives each value again and refuses a
//! RAVE whose recorded value differs.
//!
//! Two derivations that disagree would invalidate every honest RAVE on the
//! network, so there are not two. The functions here are the whole derivation;
//! each caller supplies only what its own zome can read. The coordinator walks
//! the author's chain with `query` and takes its identity from `agent_info`;
//! validation walks the same chain through agent activity, and takes the author
//! from the action being validated. That substitution is the only difference
//! between them.

use super::rules::CustomQuery;
use crate::helper_fn::ChainSource;
use crate::types::entries::migration::open::OpeningStateSummary;
use crate::types::entries::{GlobalDefinition, LaneDefinition, RAVEOutput, Runs};
use crate::utils::deterministic_error;
use hdi::prelude::*;
use serde_json::{json, Value};
use std::collections::BTreeSet;

/// Everything a `Custom` rule is re-derived from inside validation: all of it
/// either named by the RAVE or reachable from the action that commits it, and
/// none of it supplied by the executor as a value.
pub struct CustomInputContext<'a, S> {
    /// The action committing the RAVE. Its author is the executor whose chain
    /// the coordinator derived from, standing in for `agent_info()`.
    pub action: &'a Action,
    pub smart_agreement_id: &'a ActionHash,
    pub global_definition: &'a ActionHash,
    pub lane_definitions: &'a [ActionHash],
    /// The author's runs below this action. The walk `validate_create_rave`
    /// already reads, not a second one.
    pub runs: &'a mut Runs<S>,
}

/// What validation can say about one `Custom` input.
pub enum CustomInputCheck {
    /// The value validation derived for itself. The RAVE's own has to equal it.
    Derived(Value),
    /// The variant integrity cannot derive, carrying the reason it does not
    /// have to. See [`CustomQuery::GetExecutorsParkedSpend`]'s arm.
    Exempt,
}

impl CustomQuery {
    /// Derive this rule's value the way validation can, from the author's chain
    /// and the definitions the RAVE names.
    ///
    /// An `Err` is a fetch this node could not complete, which the caller
    /// propagates so the conductor retries. A value that differs from the one
    /// the RAVE carries is the caller's `Invalid`.
    pub fn rederive_in_integrity<S: ChainSource>(
        &self,
        ctx: &mut CustomInputContext<S>,
    ) -> ExternResult<CustomInputCheck> {
        match self {
            // Exempt, and the only one. It reads `get_links`, which integrity
            // cannot call, so there is nothing deterministic to derive it from.
            // It does not need deriving: a parked spend reaches an output only
            // through a source Rules 6 and 7 resolve with `ParkedLink::must_get`
            // and sum against the allocation, so an inflated value here buys
            // nothing that conservation does not already refuse. Its only user
            // is the example template `test_verify_signatures`, which nothing
            // deployed references.
            //
            // The gap that leaves open, deliberately: conservation constrains
            // amounts, so a script reading this value into `carryover` or
            // `computed_values` would carry a forged one. Publishing a template
            // that does needs this exemption revisited.
            CustomQuery::GetExecutorsParkedSpend => Ok(CustomInputCheck::Exempt),
            CustomQuery::GetCreditAdjustment => {
                Ok(CustomInputCheck::Derived(derive_credit_adjustment(
                    ctx.runs,
                    ctx.global_definition,
                    ctx.lane_definitions,
                    &ctx.action.author().clone().into(),
                )?))
            }
            CustomQuery::GetPreviousExecution => Ok(CustomInputCheck::Derived(
                derive_previous_execution(ctx.runs, ctx.smart_agreement_id)?,
            )),
            CustomQuery::GetCarryForward(predecessor) => Ok(CustomInputCheck::Derived(
                derive_carry_forward(ctx.runs, ctx.smart_agreement_id, predecessor.as_ref())?,
            )),
        }
    }
}

/// The order of the runs is part of the value. Each run counts once:
/// `lane_definitions` is the executor's to write, so a lane named twice would
/// otherwise count its adjustment twice.
pub fn derive_credit_adjustment<S: ChainSource>(
    runs: &mut Runs<S>,
    global_definition: &ActionHash,
    lane_definitions: &[ActionHash],
    author: &AgentPubKeyB64,
) -> ExternResult<Value> {
    let global = GlobalDefinition::must_get(global_definition)?;
    let recovery = global
        .unit_recovery
        .filter(|recovery| recovery.agent == *author);
    let mut lanes = vec![global.lane_def];
    for hash in lane_definitions {
        lanes.push(LaneDefinition::must_get(hash)?);
    }

    let mut counted: BTreeSet<ActionHash> = BTreeSet::new();
    let mut values: Vec<Value> = Vec::new();
    for lane in lanes {
        if !lane.runs_credit_limit_adjustment(author) {
            continue;
        }
        let Some(adjustment) = lane.rave_agreements.credit_limit_adjustment else {
            continue;
        };
        if let Some((id, rave)) = runs.latest(&adjustment.into())? {
            if counted.insert(id) {
                values.push(serde_json::to_value(rave).map_err(|e| {
                    deterministic_error!("Error converting values to value: {}", e)
                })?);
            }
        }
    }
    if let Some(recovery) = recovery {
        if let Some((id, rave)) = runs.latest(&recovery.agreement.into())? {
            if counted.insert(id) {
                values.push(json!({ "output": { "credit_limit": rave.output.credit_limit } }));
            }
        }
    }
    Ok(Value::Array(values))
}

/// The latest run of `ea_id` among `runs`, in the shape a template reads it:
/// `id` names it as a lock source, `output` carries its result.
pub fn derive_previous_execution<S: ChainSource>(
    runs: &mut Runs<S>,
    ea_id: &ActionHash,
) -> ExternResult<Value> {
    Ok(match runs.latest(ea_id)? {
        Some((id, rave)) => json!({
            "id": ActionHashB64::from(id),
            "output": rave.output,
        }),
        None => Value::Null,
    })
}

/// The author's own last run wins; failing that, the carry a migration left for
/// `predecessor` in this chain's opening summary. A brand-new agreement with no
/// old-DNA lineage names no predecessor and carries nothing.
pub fn derive_carry_forward<S: ChainSource>(
    runs: &mut Runs<S>,
    ea_id: &ActionHash,
    predecessor: Option<&ActionHash>,
) -> ExternResult<Value> {
    let local = derive_previous_execution(runs, ea_id)?;
    if local != Value::Null {
        return Ok(local);
    }
    let Some(predecessor) = predecessor else {
        return Ok(Value::Null);
    };
    let migrated = OpeningStateSummary::on_chain(runs.walk())?.and_then(|open| {
        open.payload
            .closing_state
            .agreement_carry_forward
            .into_iter()
            .find(|acf| acf.smart_agreement_hash == *predecessor)
    });
    let Some(acf) = migrated else {
        return Ok(Value::Null);
    };
    // Rebuild the previous-execution `output` so templates read
    // `previous_execution.output.<field>` exactly as for a normal RAVE. Unlike
    // the local branch there is no top-level `id`: a freshly migrated chain has
    // no predecessor RAVE to name, so a template cannot yet name a carried
    // `locked` balance as an allocation source. The lock is preserved here for
    // audit and carry, but spending it on the new chain is not wired. See the
    // locked-carryforward spec's migration-boundary note.
    let output = RAVEOutput {
        unyt_allocation: None,
        credit_limit: acf.credit_limit,
        locked: acf.locked,
        carryover: Some(acf.carryover),
        computed_values: None,
    };
    Ok(json!({ "output": output }))
}
