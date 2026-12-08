use crate::entries::rave::{get_parked_links_to_me, parked_link_standing};
use hdk::prelude::*;
use serde_json::Value;
use transactor_integrity::prelude::*;

#[hdk_extern]
pub fn create_parked_spend(data: CreateParkedSpendInput) -> ExternResult<ActionHashB64> {
    crate::entries::rave::parked_spend::handle_create_parked_spend(
        data.ea_id,
        data.executor,
        data.ct_role_id,
        data.amount,
        data.spender_payload,
        data.lane_definitions,
        GetStrategy::Local,
    )
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub struct AcceptPayingInvoices {
    pub payload: Vec<Transaction>,
    pub spender_payload: Value,
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>,
}

/// This is the same as the create_parked_spend but does not need to reverse the amount because the appropriate amount would be set by the parked links
/// This is in response to a ParkedLink
/// here we are expecting the PI to handle the sign of the amount for the service units
#[hdk_extern]
pub fn accept_paying_parked_invoice(payload: AcceptPayingInvoices) -> ExternResult<()> {
    crate::entries::rave::parked_spend::handle_accept_paying(
        payload.payload,
        payload.spender_payload,
        payload.lane_definitions.into_iter().collect(),
        GetStrategy::Local,
    )
}

/// Gets all the parked links that were initialized and an execution request was created
/// Here you (i.e. the agent making this call) is expected to be the executor
/// Note you cannot execute it before the spender has created the ParkedSpend link (zome_call: create_parked_spend)
///
/// To execute this parked link you need to call the zome_call: `execute`
#[hdk_extern]
pub fn get_requests_to_execute_agreements(
    payload: ZomeFnInput<Vec<Link>>,
) -> ExternResult<Vec<Transaction>> {
    crate::entries::rave::parked_spend::handle_get_requests_to_execute_agreements(
        payload.clone().into(),
        payload.input,
    )
}

// This will return the links that are created to the agreement for you as the executor
#[hdk_extern]
pub fn get_parked_links_by_ea(ea_id: ActionHash) -> ExternResult<Vec<Transaction>> {
    Ok(get_parked_links_to_me(ea_id)?
        .iter()
        .filter_map(|(parked, link)| Transaction::from_parked(parked, None, Some(link)).ok())
        .collect())
}

/// Used by the bridge's coupon signers to check a withdrawal on their own node before they sign.
#[hdk_extern]
pub fn get_parked_link_standing(link: ActionHash) -> ExternResult<ParkedLinkStanding> {
    parked_link_standing(link)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{entry_record, parked_link_record, transactor_zome_info};
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use serde_json::json;
    use std::collections::HashSet;
    use std::sync::{Arc, Mutex};

    /// The link `parked` is, as `get_links` returns it from its agreement.
    fn as_link(parked: &Record) -> Link {
        let ActionData::CreateLink(create) = &parked.action().data else {
            unreachable!("a parked link record is a CreateLink")
        };
        Link {
            author: parked.action().author().clone(),
            base: create.base_address.clone(),
            target: create.target_address.clone(),
            timestamp: parked.action().timestamp(),
            zome_index: create.zome_index,
            link_type: create.link_type,
            tag: create.tag.clone(),
            create_link_hash: parked.action_address().clone(),
        }
    }

    /// The notification `parked`'s author sends the executor, as it parks it.
    fn notification_of(parked: &Record) -> Link {
        let link = as_link(parked);
        let notification = LinkTypes::iter()
            .position(|link_type| link_type == LinkTypes::SendExecutorParkedLinkNotification)
            .expect("a LinkTypes variant");
        Link {
            base: link.target,
            target: parked.action_address().clone().into(),
            link_type: LinkType(notification as u8),
            tag: LinkTag(
                ActionHash::try_from(link.base.clone())
                    .unwrap()
                    .get_raw_39()
                    .to_vec(),
            ),
            ..link
        }
    }

    #[test]
    fn notifications_repeating_one_agreement_load_its_links_once() {
        // `parked_link_record` parks on this agreement, to this executor.
        let agreement = ActionHash::from_raw_36(vec![1; 36]);
        let executor = AgentPubKey::from_raw_36(vec![2; 36]);

        let template = ActionHash::from_raw_36(vec![4; 36]);
        let parked: Vec<Record> = (10..13)
            .map(|payer| {
                parked_link_record(
                    &AgentPubKey::from_raw_36(vec![payer; 36]),
                    &ParkedLinkType::ParkedData((
                        ParkedData {
                            ct_role_id: "payer".to_string(),
                            amount: None,
                            payload: Value::Null,
                        },
                        false,
                    )),
                )
            })
            .collect();
        let smart_agreement = entry_record(
            &executor,
            SmartAgreement {
                title: String::new(),
                version: serde_json::from_value(json!("0.0.0")).unwrap(),
                code_template_id: template.clone(),
                input_rules: InputRules(vec![]),
                roles: vec![],
                executor_rules: ExecutorRules::Any,
                tags: vec![],
                permissions: PermissionSpace::default(),
            },
        );
        let code_template = entry_record(
            &executor,
            CodeTemplate {
                version: serde_json::from_value(json!("0.0.0")).unwrap(),
                title: String::new(),
                execution_engine: ExecutionEngine::Rhai,
                execution_code: vec![],
                agreement_definition_input: AgreementDefInput(json!({})),
                runtime_input_signature: json!({}),
                output_signature: json!({}),
                one_time_run: false,
                aggregate_execution: false,
                tags: vec![],
                permissions: PermissionSpace::default(),
            },
        );

        let mut mock = MockHdkT::new();
        mock.expect_zome_info()
            .returning(|_| Ok(transactor_zome_info()));
        let whoami = executor.clone();
        mock.expect_agent_info().returning(move |_| {
            Ok(AgentInfo::new(
                whoami.clone(),
                (
                    ActionHash::from_raw_36(vec![9; 36]),
                    3,
                    Timestamp::from_micros(0),
                ),
            ))
        });
        mock.expect_must_get_valid_record().returning(move |input| {
            Ok(if input.0 == template {
                code_template.clone()
            } else {
                smart_agreement.clone()
            })
        });
        let stored = parked.clone();
        mock.expect_get_details().returning(move |inputs| {
            Ok(inputs
                .iter()
                .map(|input| {
                    stored
                        .iter()
                        .find(|record| {
                            AnyDhtHash::from(record.action_address().clone()) == input.any_dht_hash
                        })
                        .map(|record| {
                            Details::Record(RecordDetails {
                                record: record.clone(),
                                validation_status: ValidationStatus::Valid,
                                deletes: vec![],
                                updates: vec![],
                            })
                        })
                })
                .collect())
        });
        let links: Vec<Link> = parked.iter().map(as_link).collect();
        let link_reads = Arc::new(Mutex::new(Vec::new()));
        let reads = link_reads.clone();
        mock.expect_get_links().returning(move |queries| {
            Ok(queries
                .into_iter()
                .map(|query| {
                    let found = links
                        .iter()
                        .filter(|link| {
                            link.base == query.base_address
                                && query.link_type.contains(&link.zome_index, &link.link_type)
                        })
                        .cloned()
                        .collect();
                    reads
                        .lock()
                        .unwrap()
                        .push((query.base_address, query.link_type));
                    found
                })
                .collect())
        });
        set_hdk(mock);

        let requests = get_requests_to_execute_agreements(ZomeFnInput {
            input: parked.iter().map(notification_of).collect(),
            local: false,
        })
        .expect("the requests to execute are listed");

        let link_reads = link_reads.lock().unwrap();
        let distinct: HashSet<_> = link_reads.iter().collect();
        assert!(!link_reads.is_empty(), "the agreement's links are read");
        assert_eq!(
            distinct.len(),
            link_reads.len(),
            "each of the agreement's link types is read once, however many notifications name it"
        );
        assert_eq!(requests.len(), 1, "one request per agreement");
        assert_eq!(requests[0].id, agreement.into());
        let TransactionDetails::GroupedParked {
            attached_transactions,
            ..
        } = &requests[0].details
        else {
            panic!("a request to execute groups its agreement's parked links");
        };
        assert_eq!(attached_transactions.len(), parked.len());
    }
}
