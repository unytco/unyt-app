use crate::utils::created_by_progenitor;
use hdi::prelude::*;
use rave_engine::prelude::invalid_or_host_error;
use rave_engine::types::LaneBasicProperties;

pub fn validate_lane_basic_properties(
    _lane_basic_properties: LaneBasicProperties,
    action: TypedAction<EntryCreationData>,
    original_lane_basic_properties: LaneBasicProperties,
) -> ExternResult<ValidateCallbackResult> {
    // The list read here is the one on the version being updated, which is what
    // makes editorship self-governing and a removal reversible. That is
    // deliberate, and `LaneBasicProperties` records what it assumes.
    // Option 1: created by progenitor
    match created_by_progenitor(action.author()) {
        Ok(true) => return Ok(ValidateCallbackResult::Valid),
        Ok(false) => {}
        Err(e) => return invalid_or_host_error(e),
    }

    // Option 2: The lane editor should be in the previous entry
    let lane_editors: Vec<AgentPubKey> = original_lane_basic_properties
        .lane_editors
        .iter()
        .map(|agent| agent.clone().into())
        .collect::<Vec<AgentPubKey>>();
    if !lane_editors.contains(action.author()) {
        return Ok(ValidateCallbackResult::Invalid(
            "The Lane Basic Properties can only be updated by the lane editor or progenitor"
                .to_string(),
        ));
    }

    Ok(ValidateCallbackResult::Valid)
}
