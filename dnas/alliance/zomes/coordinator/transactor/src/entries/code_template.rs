use crate::utils::retag;
use hdk::prelude::*;
use transactor_integrity::prelude::*;

pub fn handle_create_code_template(code_template: CodeTemplate) -> ExternResult<ActionHashB64> {
    let code_template_hash = create_entry(&EntryTypes::CodeTemplate(code_template.clone()))?;
    let title_tag = Path::from(&code_template.title).make_tag()?;

    // Create links efficiently
    let lib_path = CODE_TEMPLATE_LIB_PATH.path_entry_hash()?;
    let my_agent = agent_info()?.agent_initial_pubkey;

    // todo: possibly remove since we implemented tags
    create_link(
        lib_path,
        code_template_hash.clone(),
        LinkTypes::AllCodeTemplates,
        title_tag.clone(),
    )?;

    create_link(
        my_agent,
        code_template_hash.clone(),
        LinkTypes::AllMyCodeTemplates,
        title_tag,
    )?;

    // create the tag for the CodeTemplate
    for filter in code_template.tags.clone() {
        code_template.create_tag(filter, code_template_hash.clone())?;
    }

    Ok(code_template_hash.into())
}

pub fn handle_get_code_templates_lib(strategy: GetStrategy) -> ExternResult<Vec<CodeTemplateExt>> {
    // the get_links and load_type automatically gets the latest version of the entry
    let values = get_links_and_load_type::<CodeTemplate>(
        LinkQuery::try_new(
            CODE_TEMPLATE_LIB_PATH.path_entry_hash()?,
            LinkTypes::AllCodeTemplates,
        )?,
        strategy,
    )?;

    Ok(values
        .into_iter()
        .map(|l| CodeTemplateExt::from(l.entry, l.record.action_address().clone(), l.record))
        .collect())
}

pub fn handle_get_code_templates_lib_all() -> ExternResult<Vec<Vec<CodeTemplateExt>>> {
    // the get_links and load_type automatically gets the latest version of the entry
    let values =
        get_links_and_load_type_all_versions::<CodeTemplate>(vec![GetLinksInputBuilder::try_new(
            CODE_TEMPLATE_LIB_PATH.path_entry_hash()?,
            LinkTypes::AllCodeTemplates,
        )?
        .build()])?;

    Ok(values
        .into_iter()
        .map(CodeTemplateExt::from_loaded_links)
        .collect())
}

pub fn handle_get_all_agents_code_templates(
    author: AgentPubKey,
) -> ExternResult<Vec<Vec<CodeTemplateExt>>> {
    let values =
        get_links_and_load_type_all_versions::<CodeTemplate>(vec![GetLinksInputBuilder::try_new(
            author,
            LinkTypes::AllMyCodeTemplates,
        )?
        .build()])?;

    Ok(values
        .into_iter()
        .map(CodeTemplateExt::from_loaded_links)
        .collect())
}

pub fn handle_update_code_template(input: UpdateCodeTemplateInput) -> ExternResult<ActionHashB64> {
    // Fetched before the update: `update_entry` reads the previous record locally only, and an
    // editor who is not its author holds nothing until this network read lands it in the cache.
    let pct = CodeTemplate::must_get(&input.previous_code_template_hash)?;

    let updated_code_template_hash = update_entry(
        input.previous_code_template_hash.clone(),
        &input.updated_code_template,
    )?;

    retag(
        &pct,
        &input.previous_code_template_hash,
        &pct.tags,
        &input.updated_code_template.tags,
    )?;

    Ok(updated_code_template_hash.into())
}
