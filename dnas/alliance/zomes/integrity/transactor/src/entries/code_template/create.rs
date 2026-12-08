use crate::permission_space::PermissionSpaceTrait;
use crate::utils::verdict_from;
use hdi::prelude::*;
use rave_engine::prelude::*;
use rave_engine::types::CodeTemplate;

pub fn validate_create_code_template(
    action: TypedAction<EntryCreationData>,
    code_template: CodeTemplate,
) -> ExternResult<ValidateCallbackResult> {
    // Rule 1:
    // Validate that valid JSON Schemas have been used
    // check runtime_input_signature, output_signature are valid JSONSchemas
    if let Err(e) = json_schema_validator::is_valid_schema(&code_template.runtime_input_signature) {
        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
            "Input signature is not a valid JSON Schema: {e}"
        )));
    }
    if let Err(e) = json_schema_validator::is_valid_schema(&code_template.output_signature) {
        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
            "Output signature is not a valid JSON Schema: {e}"
        )));
    }
    // `validate_create_rave` checks a RAVE's `computed_values` against this
    // node as a root, which the check above does not hold it to.
    if let Some(computed_values) =
        CodeTemplate::computed_values_schema(&code_template.output_signature)
    {
        if let Err(e) = json_schema_validator::is_valid_schema(computed_values) {
            return Ok(ValidateCallbackResult::Invalid(bounded_format!(
                "Output signature's computed_values is not a valid JSON Schema: {e}"
            )));
        }
    }

    // Rule 2: Validate the permissions
    verdict_from(
        code_template.permissions.check_create(&action),
        "Code template has invalid permissions set",
    )
}
