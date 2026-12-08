use crate::custom_calls::CustomCallTrait;
use crate::utils::retag;
use hdk::prelude::*;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use transactor_integrity::prelude::*;

pub trait ExecuteTrait: Sized {
    fn collect_input(
        &self,
        smart_agreement_id: ActionHash,
        executor_inputs: Value,
        all_parked_links: Vec<(ParkedLink, Link)>,
        global_definition_id: ActionHash,
        lane_definitions: Vec<ActionHash>,
        strategy: GetStrategy,
    ) -> ExternResult<RAVEInput>;
}

impl ExecuteTrait for SmartAgreement {
    fn collect_input(
        &self,
        smart_agreement_id: ActionHash,
        executor_inputs: Value,
        all_parked_links: Vec<(ParkedLink, Link)>,
        global_definition_id: ActionHash,
        lane_definitions: Vec<ActionHash>,
        strategy: GetStrategy,
    ) -> ExternResult<RAVEInput> {
        // Pre-allocate map with capacity
        let mut consumed_inputs: RAVEInputHandler = RAVEInputHandler::new();
        let mut other_inputs: RAVEInputHandler = RAVEInputHandler::new();
        let sa = SmartAgreement::must_get(&smart_agreement_id)?;

        // Process inputs in a single pass
        for input in &self.input_rules.0 {
            match &input.instruction {
                Instruction::Fixed(v) => {
                    other_inputs.insert(
                        input.name.clone(),
                        RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
                            data: Box::new(v.clone()),
                            link_hash: None,
                        }),
                    );
                }
                Instruction::ExecutorProvided => {
                    // Insert only when the executor actually provided it. A missing
                    // input is simply left out of the assembled inputs; whether that
                    // is allowed is decided by the input signature's `required`
                    // (enforced by Rule 2 in `validate_create_rave`). A
                    // required-but-omitted input fails schema validation there; an
                    // optional one flows through absent and the agreement script
                    // defaults it.
                    if let Some(value) = executor_inputs.get(&input.name).cloned() {
                        other_inputs.insert(
                            input.name.clone(),
                            RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
                                data: Box::new(value),
                                link_hash: None,
                            }),
                        );
                    }
                }
                // Read together below, under one budget.
                Instruction::Query(_) => {}
                // Attached below, once the `ProvidedBy` inputs have named their links.
                Instruction::ExecutorProvidedPerLink => {}
                Instruction::Custom(custom) => {
                    let result = custom.collect(
                        smart_agreement_id.clone(),
                        global_definition_id.clone(),
                        lane_definitions.clone().into_iter().collect(),
                        strategy,
                    )?;
                    other_inputs.insert(
                        input.name.clone(),
                        RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
                            data: Box::new(result),
                            link_hash: None,
                        }),
                    );
                }
                Instruction::ProvidedBy(provided_by) => {
                    let (code_template, _) = self.get_code_template()?;
                    let payload = if code_template.aggregate_execution {
                        // Filter and collect in a single pass
                        let inputs: Vec<RAVEInputStdPayloadInner> = all_parked_links
                            .iter()
                            .filter(|(link, _)| {
                                link.parked_link_type.ct_role_id().as_str()
                                    == provided_by.ct_role_id()
                            })
                            .filter_map(|(link, _)| {
                                if let Ok(input) = link.get_input_for_key(&input.name) {
                                    Some(RAVEInputStdPayloadInner {
                                        data: Box::new(input),
                                        link_hash: Some(link.id.clone()),
                                    })
                                } else {
                                    None
                                }
                            })
                            .collect();
                        RAVEInputStdPayload::Vec(inputs)
                    } else {
                        // Find latest link in a single pass
                        let latest_link = all_parked_links
                            .iter()
                            .filter(|(link, _)| {
                                link.parked_link_type.ct_role_id().as_str()
                                    == provided_by.ct_role_id()
                            })
                            .max_by_key(|(_, link)| link.timestamp)
                            .ok_or_else(|| {
                                wasm_error!(
                                    "No parked link found for role '{}' that has provided '{}'",
                                    provided_by.ct_role_id(),
                                    input.name
                                )
                            })?;
                        RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
                            data: Box::new(latest_link.0.get_input_for_key(&input.name)?),
                            link_hash: Some(latest_link.0.id.clone()),
                        })
                    };
                    if sa.is_consumed_link(provided_by)? {
                        consumed_inputs.insert(input.name.clone(), payload);
                    } else {
                        other_inputs.insert(input.name.clone(), payload);
                    }
                }
            };
        }
        for (name, result) in self.input_rules.query_inputs_in_coordinator()? {
            other_inputs.insert(
                name,
                RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
                    data: Box::new(result),
                    link_hash: None,
                }),
            );
        }
        let consumed = consumed_links(&all_parked_links, &consumed_inputs, &other_inputs);
        for rule in &self.input_rules.0 {
            if rule.instruction != Instruction::ExecutorProvidedPerLink {
                continue;
            }
            if let Some(provided) = executor_inputs.get(&rule.name) {
                other_inputs.insert(
                    rule.name.clone(),
                    per_link(&rule.name, provided, &consumed)?,
                );
            }
        }
        Ok(RAVEInput::new(consumed_inputs, other_inputs))
    }
}

/// The links among `links` the RAVE consumes, as Rule 5b counts them: one filed in `consumed`,
/// or a consumable one in `other`.
fn consumed_links<'l>(
    links: &'l [(ParkedLink, Link)],
    consumed: &RAVEInputHandler,
    other: &RAVEInputHandler,
) -> Vec<&'l ActionHashB64> {
    let filed_consumed: BTreeSet<ActionHashB64> = consumed.get_link_hashes().into_iter().collect();
    let read: BTreeSet<ActionHashB64> = other.get_link_hashes().into_iter().collect();
    links
        .iter()
        .map(|(link, _)| link)
        .filter(|link| {
            filed_consumed.contains(&link.id)
                || (link.is_consumed_link() && read.contains(&link.id))
        })
        .map(|link| &link.id)
        .collect()
}

/// The value `provided` keys for each of `links`. Any other key is dropped rather than refused:
/// `run_rave` collects again from the same executor inputs, without the links the script rejected.
fn per_link(
    name: &str,
    provided: &Value,
    links: &[&ActionHashB64],
) -> ExternResult<RAVEInputStdPayload> {
    let by_link = provided.as_object().ok_or_else(|| {
        wasm_error!(
            "The executor input {} is not an object keyed by link action hash",
            name
        )
    })?;
    let mut values = BTreeMap::new();
    for (key, value) in by_link {
        let link = parse_hash::<hash_type::Action>(key).map_err(|e| {
            wasm_error!(
                "The executor input {} keys a value by {}, which is not an action hash: {}",
                name,
                key,
                e
            )
        })?;
        values.insert(ActionHashB64::from(link), value);
    }
    Ok(RAVEInputStdPayload::Vec(
        links
            .iter()
            .filter_map(|link| {
                values.get(*link).map(|value| RAVEInputStdPayloadInner {
                    data: Box::new((*value).clone()),
                    link_hash: Some((*link).clone()),
                })
            })
            .collect(),
    ))
}

pub fn handle_create_smart_agreement(
    smart_agreement: SmartAgreement,
) -> ExternResult<ActionHashB64> {
    let smart_agreement_hash = create_entry(&EntryTypes::SmartAgreement(smart_agreement.clone()))?;

    create_link(
        smart_agreement.clone().code_template_id,
        smart_agreement_hash.clone(),
        LinkTypes::CodeTemplateToSmartAgreements,
        (),
    )?;

    create_link(
        agent_info()?.agent_initial_pubkey,
        smart_agreement_hash.clone(),
        LinkTypes::AllMySmartAgreements,
        (),
    )?;

    // create the tag for the SmartAgreement
    for filter in smart_agreement.tags.clone() {
        smart_agreement.create_tag(filter, smart_agreement_hash.clone())?;
    }

    Ok(smart_agreement_hash.into())
}

pub fn handle_update_smart_agreement(
    input: UpdateSmartAgreementInput,
) -> ExternResult<ActionHashB64> {
    // Fetched before the update: `update_entry` reads the previous record locally only, and an
    // editor who is not its author holds nothing until this network read lands it in the cache.
    let psa = SmartAgreement::must_get(&input.previous_smart_agreement_hash)?;

    let updated_smart_agreement_hash = update_entry(
        input.previous_smart_agreement_hash.clone(),
        &input.updated_smart_agreement,
    )?;

    retag(
        &psa,
        &input.previous_smart_agreement_hash,
        &psa.tags,
        &input.updated_smart_agreement.tags,
    )?;

    Ok(updated_smart_agreement_hash.into())
}

pub fn handle_get_all_agents_smart_agreements(
    author: AgentPubKey,
) -> ExternResult<Vec<Vec<SmartAgreementExt>>> {
    let values = get_links_and_load_type_all_versions::<SmartAgreement>(vec![
        GetLinksInputBuilder::try_new(author, LinkTypes::AllMySmartAgreements)?.build(),
    ])?;

    Ok(values
        .into_iter()
        .map(SmartAgreementExt::from_loaded_links)
        .collect())
}

pub fn handle_get_smart_agreements_for_code_template(
    code_template_hash: ActionHash,
    strategy: GetStrategy,
) -> ExternResult<Vec<SmartAgreementExt>> {
    let values = get_links_and_load_type::<SmartAgreement>(
        LinkQuery::try_new(code_template_hash, LinkTypes::CodeTemplateToSmartAgreements)?,
        strategy,
    )?;

    // Pre-allocate with capacity
    let mut agreements = Vec::with_capacity(values.len());

    // Process in a single pass
    for loaded_links in values {
        agreements.push(SmartAgreementExt::from(
            loaded_links.entry,
            loaded_links.record.action_address().clone(),
            loaded_links.record.signed_action().action().timestamp(),
            loaded_links
                .record
                .signed_action()
                .action()
                .author()
                .clone()
                .into(),
        ));
    }

    Ok(agreements)
}

pub fn handle_get_code_template_for_smart_agreements(
    smart_agreement_hash: ActionHash,
) -> ExternResult<CodeTemplateExt> {
    let smart_agreement = SmartAgreement::must_get(&smart_agreement_hash)?;
    let (code_template, record) = smart_agreement.get_code_template()?;
    Ok(CodeTemplateExt::from(
        code_template,
        smart_agreement.code_template_id,
        record,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{agent, entry_record};
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use serde_json::json;

    fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_32(vec![seed; 32])
    }

    fn key(seed: u8) -> String {
        ActionHashB64::from(hash(seed)).to_string()
    }

    fn template_id() -> ActionHash {
        hash(2)
    }

    fn rule(name: &str, instruction: Instruction) -> DataFetchInstruction {
        DataFetchInstruction {
            name: name.to_string(),
            instruction,
        }
    }

    fn agreement() -> SmartAgreement {
        SmartAgreement {
            title: String::new(),
            version: serde_json::from_value(json!("0.0.0")).unwrap(),
            code_template_id: template_id(),
            input_rules: InputRules(vec![
                rule(
                    "withdrawal",
                    Instruction::ProvidedBy(ProvidedBy("withdrawer".to_string())),
                ),
                rule(
                    "address",
                    Instruction::ProvidedBy(ProvidedBy("withdrawer".to_string())),
                ),
                rule(
                    "note",
                    Instruction::ProvidedBy(ProvidedBy("reader".to_string())),
                ),
                rule("coupons", Instruction::ExecutorProvidedPerLink),
            ]),
            roles: vec![],
            executor_rules: ExecutorRules::Any,
            tags: vec![],
            permissions: PermissionSpace::default(),
        }
    }

    fn serve_agreement(aggregate_execution: bool) {
        let role = |id: &str, consumed: bool| json!({ "const": { "id": id, "parked_link_type": { "ParkedData": consumed } } });
        let template = entry_record(
            &agent(1),
            CodeTemplate {
                version: serde_json::from_value(json!("0.0.0")).unwrap(),
                title: String::new(),
                execution_engine: ExecutionEngine::Rhai,
                execution_code: vec![],
                agreement_definition_input: AgreementDefInput(json!({
                    "properties": { "expected_roles": { "items": [
                        role("withdrawer", true),
                        role("reader", false),
                    ] } }
                })),
                runtime_input_signature: json!({}),
                output_signature: json!({}),
                one_time_run: false,
                aggregate_execution,
                tags: vec![],
                permissions: PermissionSpace::default(),
            },
        );
        let agreement = entry_record(&agent(1), agreement());
        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record().returning(move |input| {
            Ok(if input.0 == template_id() {
                template.clone()
            } else {
                agreement.clone()
            })
        });
        set_hdk(mock);
    }

    fn parked(seed: u8, role: &str, consumed: bool, at: i64) -> (ParkedLink, Link) {
        let parked = ParkedLink {
            id: hash(seed).into(),
            timestamp: Timestamp::from_micros(at),
            ea_id: hash(1),
            executor: agent(3),
            creator: agent(4),
            parked_link_type: ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: role.to_string(),
                    amount: None,
                    payload: json!({ "withdrawal": seed, "address": seed, "note": seed }),
                },
                consumed,
            )),
        };
        let link = Link {
            author: parked.creator.clone(),
            base: parked.ea_id.clone().into(),
            target: parked.executor.clone().into(),
            timestamp: parked.timestamp,
            zome_index: ZomeIndex(0),
            link_type: LinkType(0),
            tag: LinkTag::new([]),
            create_link_hash: hash(seed),
        };
        (parked, link)
    }

    fn withdrawal(seed: u8) -> (ParkedLink, Link) {
        parked(seed, "withdrawer", true, 0)
    }

    fn note(seed: u8) -> (ParkedLink, Link) {
        parked(seed, "reader", false, 0)
    }

    fn collect(executor_inputs: Value, links: &[(ParkedLink, Link)]) -> ExternResult<RAVEInput> {
        agreement().collect_input(
            hash(1),
            executor_inputs,
            links.to_vec(),
            hash(5),
            vec![],
            GetStrategy::Local,
        )
    }

    fn coupons(inputs: &RAVEInput) -> Option<&Value> {
        inputs.recorded_input("coupons")
    }

    fn recorded_links(inputs: &RAVEInput) -> BTreeSet<ActionHashB64> {
        let mut links = inputs.get_consumed_inputs().unwrap().get_link_hashes();
        links.extend(inputs.get_inputs().unwrap().get_link_hashes());
        links.into_iter().collect()
    }

    #[test]
    fn a_run_records_the_value_of_each_link_it_consumes_and_no_other() {
        serve_agreement(true);
        let provided = json!({ "coupons": {
            key(10): "c10", key(11): "c11", key(12): "c12", key(13): "c13", key(14): "c14",
        } });
        let consumable_note = parked(13, "reader", true, 0);

        let handed = collect(
            provided.clone(),
            &[
                withdrawal(10),
                withdrawal(11),
                note(12),
                consumable_note.clone(),
            ],
        )
        .expect("the run collects its inputs");
        assert_eq!(
            coupons(&handed),
            Some(&json!([
                { "data": "c10", "link_hash": key(10) },
                { "data": "c11", "link_hash": key(11) },
                { "data": "c13", "link_hash": key(13) },
            ]))
        );

        let used = collect(provided, &[withdrawal(10), note(12)]).expect("the run records");
        assert_eq!(
            coupons(&used),
            Some(&json!([{ "data": "c10", "link_hash": key(10) }]))
        );
    }

    #[test]
    fn a_per_link_input_with_no_value_is_an_empty_list_and_an_omitted_one_is_absent() {
        serve_agreement(true);
        for provided in [json!({}), json!({ key(12): "c12", key(99): "c99" })] {
            let inputs = collect(json!({ "coupons": provided }), &[withdrawal(10), note(12)])
                .expect("the run collects its inputs");
            assert_eq!(coupons(&inputs), Some(&json!([])), "{provided}");
        }

        let inputs =
            collect(json!({}), &[withdrawal(10), note(12)]).expect("the run collects its inputs");
        assert_eq!(coupons(&inputs), None);
    }

    /// An agreement that is not aggregate records only the latest link of each role.
    #[test]
    fn a_per_link_value_never_makes_a_run_record_a_link() {
        serve_agreement(false);
        let links = [
            parked(10, "withdrawer", true, 1),
            parked(11, "withdrawer", true, 2),
            note(12),
        ];

        let with = collect(
            json!({ "coupons": { key(10): "c10", key(11): "c11" } }),
            &links,
        )
        .expect("the run collects its inputs");
        let without = collect(json!({}), &links).expect("the run collects its inputs");

        assert_eq!(
            coupons(&with),
            Some(&json!([{ "data": "c11", "link_hash": key(11) }]))
        );
        assert_eq!(recorded_links(&with), recorded_links(&without));
        assert_eq!(
            recorded_links(&with),
            BTreeSet::from([hash(11).into(), hash(12).into()])
        );
    }

    #[test]
    fn a_key_that_is_not_an_action_hash_fails_the_run() {
        serve_agreement(true);
        let mut moved = key(10);
        let last = if moved.ends_with('A') { "B" } else { "A" };
        moved.replace_range(moved.len() - 1.., last);
        for refused in [
            "junk".to_string(),
            moved,
            EntryHashB64::from(EntryHash::from_raw_32(vec![10; 32])).to_string(),
            AgentPubKeyB64::from(AgentPubKey::from_raw_32(vec![10; 32])).to_string(),
        ] {
            let error = collect(
                json!({ "coupons": { key(10): "c10", refused.clone(): "c" } }),
                &[withdrawal(10)],
            )
            .expect_err(&refused)
            .to_string();
            assert!(error.contains("not an action hash"), "{refused}: {error}");
        }

        for provided in [json!([key(10)]), json!("c10")] {
            let error = collect(json!({ "coupons": provided }), &[withdrawal(10)])
                .expect_err("not an object")
                .to_string();
            assert!(error.contains("not an object keyed by"), "{error}");
        }
    }
}
