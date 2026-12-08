use super::ADJUSTMENT_ORACLE_ROLE;
use crate::entries::definition_lineage::{validate_one_in_force, SecondLineage};
use crate::utils::progenitor_gate;
use hdi::prelude::*;
use rave_engine::prelude::invalid_or_host_error;
use rave_engine::types::{LaneDefinition, SmartAgreement};

pub fn validate_lane_definition(
    lane_definition: LaneDefinition,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    // Rule 1: created by progenitor
    match progenitor_gate(action.author())? {
        ValidateCallbackResult::Valid => {}
        other => return Ok(other),
    }

    // Rule 2: Expiry date cannot be in the past
    if lane_definition.expiration_date <= action.timestamp() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Lane expiry date {:?} cannot be in the past, authored time: {:?}",
            lane_definition.expiration_date,
            action.timestamp()
        )));
    }

    // Rule 3: Verify the effective start date is before the expiry date
    if lane_definition.effective_start_date >= lane_definition.expiration_date {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Lane effective start date {:?} cannot be after the expiry date {:?}",
            lane_definition.effective_start_date, lane_definition.expiration_date
        )));
    }

    // Rule 4: A credit limit adjustment lists the agents its oracle role admits
    match unlisted_adjustment_oracle(&lane_definition) {
        Ok(Some(reason)) => return Ok(ValidateCallbackResult::Invalid(reason)),
        Ok(None) => {}
        Err(e) => return invalid_or_host_error(e),
    }

    // Rule 5: A replacement tiles the lineage it replaces. Which lane this one
    // belongs to is on the link that files it and not in the entry, so a second
    // lineage is refused there.
    validate_one_in_force::<LaneDefinition>(
        &action,
        lane_definition.effective_start_date,
        SecondLineage::OnItsLink,
    )
}

/// Why the credit limit adjustment `lane` names does not list the agents its
/// oracle role admits, if it does not: a bridge raises credit on every proof
/// parked to that agreement, whoever parked it.
pub(crate) fn unlisted_adjustment_oracle(lane: &LaneDefinition) -> ExternResult<Option<String>> {
    let Some(adjustment) = &lane.rave_agreements.credit_limit_adjustment else {
        return Ok(None);
    };
    let agreement = SmartAgreement::must_get(&adjustment.clone().into())?;
    let unlisted = agreement
        .roles
        .iter()
        .any(|role| role.ct_role_id == ADJUSTMENT_ORACLE_ROLE && !role.is_listed());
    Ok(unlisted.then(|| {
        format!(
            "The credit limit adjustment {adjustment} does not list the agents its {ADJUSTMENT_ORACLE_ROLE} role admits"
        )
    }))
}
