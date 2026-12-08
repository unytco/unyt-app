use crate::utils::progenitor_gate;
use hdi::prelude::*;
use rave_engine::types::LaneBasicProperties;

pub fn validate_lane_basic_properties(
    _lane_basic_properties: LaneBasicProperties,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    // Rule 1: created by progenitor
    // Note:the lane editor will be authorized to update this entry
    progenitor_gate(action.author())
}
