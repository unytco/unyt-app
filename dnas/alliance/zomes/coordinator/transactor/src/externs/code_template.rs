use crate::entries::code_template::*;
use hdk::prelude::*;
use transactor_integrity::prelude::{get_entry_all_versions, *};

/// Post calls for code template
#[hdk_extern]
pub fn create_code_template(payload: CodeTemplate) -> ExternResult<ActionHashB64> {
    TagFilter::check(&payload.tags)?;
    handle_create_code_template(payload)
}

#[hdk_extern]
pub fn update_code_template(input: UpdateCodeTemplateInput) -> ExternResult<ActionHashB64> {
    TagFilter::check(&input.updated_code_template.tags)?;
    handle_update_code_template(input)
}

// get with tags
#[hdk_extern]
pub fn get_code_templates_by_folder(
    payload: ZomeFnInput<FolderType>,
) -> ExternResult<Vec<Vec<CodeTemplateExt>>> {
    let results = match payload.input {
        FolderType::Public => CodeTemplate::get_all_payloads(
            TagFilter::Public("".to_string()),
            payload.get_strategy(),
        )?,
        FolderType::System => CodeTemplate::get_all_payloads(
            TagFilter::System("".to_string()),
            payload.get_strategy(),
        )?,
        FolderType::Lane => {
            CodeTemplate::get_all_payloads(TagFilter::Lane("".to_string()), payload.get_strategy())?
        }
    };

    Ok(results
        .into_iter()
        .map(CodeTemplateExt::from_loaded_links)
        .collect())
}

// search with tags
/// Search for SmartAgreements by tag
/// returns a vector of vectors of SmartAgreements
/// the outer vector is the different unique SmartAgreement
/// the inner vector is the different versions of the specific SmartAgreement
/// if the tag is an empty string, it will return all the SmartAgreements for that type
#[hdk_extern]
pub fn search_code_template(
    payload: ZomeFnInput<TagFilter>,
) -> ExternResult<Vec<Vec<CodeTemplateExt>>> {
    let results = CodeTemplate::search_payloads(payload.input.clone(), payload.get_strategy())?;
    Ok(results
        .into_iter()
        .map(CodeTemplateExt::from_loaded_links)
        .collect())
}

// get by action hash
#[hdk_extern]
pub fn get_code_template(hash: ActionHash) -> ExternResult<CodeTemplateExt> {
    CodeTemplateExt::must_get(&hash)
}

#[derive(Serialize, Deserialize, Debug)]
pub struct CodeTemplateWithVersion {
    pub code_template: CodeTemplateExt,
    pub other_versions: Vec<CodeTemplateExt>,
}

#[hdk_extern]
pub fn get_code_template_all_versions(hash: ActionHash) -> ExternResult<CodeTemplateWithVersion> {
    let result = get_entry_all_versions(hash, CodeTemplateExt::must_get)?;
    Ok(CodeTemplateWithVersion {
        code_template: result.current_entry,
        other_versions: result.other_versions,
    })
}

/// Deprecating Soon: This wont return the tags use get_code_templates_by_tag instead
/// Note: this will not return the tags
#[hdk_extern]
pub fn get_code_templates_lib_all(_: ()) -> ExternResult<Vec<Vec<CodeTemplateExt>>> {
    handle_get_code_templates_lib_all()
}

/// Deprecating Soon: This wont return the tags use get_code_templates_by_tag instead
/// Get calls for code template
#[hdk_extern]
pub fn get_code_templates_lib(strategy: Option<GetStrategy>) -> ExternResult<Vec<CodeTemplateExt>> {
    handle_get_code_templates_lib(strategy.unwrap_or(GetStrategy::Network))
}

#[hdk_extern]
pub fn get_my_code_templates() -> ExternResult<Vec<Vec<CodeTemplateExt>>> {
    let author = agent_info()?.agent_initial_pubkey;
    handle_get_all_agents_code_templates(author)
}
