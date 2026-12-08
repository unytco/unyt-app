use hdi::prelude::*;
use rave_engine::prelude::json_schema_validator;
use rave_engine::types::DocDef;

/// Refuses a content schema no data blob can be checked against.
pub fn validate_create_doc_def(
    doc_def: DocDef,
    _action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    let checked = doc_def
        .decode_content_schema()
        .and_then(|schema| json_schema_validator::is_valid_schema(&schema));
    Ok(match checked {
        Ok(()) => ValidateCallbackResult::Valid,
        Err(e) => ValidateCallbackResult::Invalid(bounded_format!(
            "DocDef content schema is not a valid JSON Schema: {e}"
        )),
    })
}
