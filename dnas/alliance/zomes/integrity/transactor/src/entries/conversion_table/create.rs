use hdi::prelude::*;
use rave_engine::types::{ConversionTable, GlobalDefinition};

/// The window check is what stops an oracle rotated out: the definition that
/// named it still does.
pub fn validate_create_conversion_table(
    entry: ConversionTable,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    let global_def = GlobalDefinition::must_get(&entry.global_definition)?;

    let pricing_oracle = match &global_def.oracles.pricing_oracle {
        Some(pk) => pk,
        _ => {
            return Ok(ValidateCallbackResult::Invalid(
                "No pricing oracle set in global definition".to_string(),
            ))
        }
    };

    if action.author() != pricing_oracle {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Only the pricing oracle: {:?} can create conversion tables",
            pricing_oracle
        )));
    }

    if let Err(e) = global_def.is_valid_timestamp(&action.into()) {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "ConversionTable cites global definition {}, which is not in effect: {e}",
            entry.global_definition
        )));
    }

    Ok(ValidateCallbackResult::Valid)
}
