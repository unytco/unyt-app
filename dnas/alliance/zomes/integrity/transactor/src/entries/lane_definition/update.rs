use hdi::prelude::*;
use rave_engine::types::LaneDefinition;

pub fn validate_lane_definition(
    lane_definition: LaneDefinition,
    action: TypedAction<EntryCreationData>,
    original_create_action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    // see that the author is the same as the original author
    if action.author() != original_create_action.author() {
        return Ok(ValidateCallbackResult::Invalid(
            "Lane definition can only be updated by the same agent".to_string(),
        ));
    }

    super::create::validate_lane_definition(lane_definition, action)
}
