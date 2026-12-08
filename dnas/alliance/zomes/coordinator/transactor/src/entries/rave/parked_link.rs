use crate::utils::{get_links_and_load_parked_links, load_parked_links};
use hdk::prelude::*;
use rave_engine::trace;
use std::collections::HashMap;
use transactor_integrity::prelude::*;

pub fn handle_create_parked_link(
    data: CreateParkedLinkInput,
) -> ExternResult<(ActionHash, AgentPubKey)> {
    let agreement = SmartAgreement::must_get(&data.ea_id)?;
    let executor_rules = agreement.executor_rules;
    let executor: AgentPubKey =
        if let ExecutorRules::AuthorizedExecutor(auth_executor) = executor_rules {
            if let Some(executor) = data.executor {
                if executor != auth_executor.clone().into() {
                    return Err(wasm_error!(
                        "Executor does not match the authorized executor"
                    ));
                }
            }
            auth_executor.into()
        } else if let Some(executor) = data.executor {
            executor
        } else {
            return Err(wasm_error!(
                "Executor is required to park a link for this agreement"
            ));
        };
    // A closed executor never runs the link, and a forked one can allocate it twice.
    crate::entries::assert_agent_active(&executor)?;

    let pi = create_link(
        data.ea_id.clone(),
        AgentPubKey::from(executor.clone()),
        data.parked_link_type.link_type(),
        data.parked_link_type.link_tag()?,
    )?;

    // ? future we may have different way of notifying users ?
    // This is the easiest way to leave a notification
    // create a notification for the spender and the parked_invoice
    //todo: need to update the way notifications are sent: it should be to anyone declared in the EA
    if let ParkedLinkType::ParkedData(_) = &data.parked_link_type {
        let ea = SmartAgreement::must_get(&data.ea_id)?;
        let roles = ea.roles;
        for role in roles {
            // todo: update to notify all current
            if role.ct_role_id.to_lowercase() == "spender" {
                if let RoleQualification::Authorized(spenders) = role.qualification {
                    for spender in spenders {
                        create_link(
                            AgentPubKey::from(spender),
                            pi.clone(),
                            LinkTypes::SendSpenderParkedInvoiceNotification,
                            (),
                        )?;
                    }
                }
            }
        }
    }

    Ok((pi, executor))
}

pub fn handle_get_sorted_requests_to_spend(
    strategy: GetStrategy,
    links: Vec<Link>,
) -> ExternResult<Vec<Transaction>> {
    let all_requests = handle_get_requests_to_spend(strategy, links)?;

    // Use a HashMap to group by smart_agreement first
    let mut grouped_by_agreement: HashMap<ActionHash, Vec<Transaction>> = HashMap::new();
    for request in all_requests {
        let ea_id = match &request.details {
            TransactionDetails::ParkedSpend { ea_id, .. } => ea_id.clone().into(),
            TransactionDetails::Parked { ea_id, .. } => ea_id.clone().into(),
            _ => continue, // Skip other transaction types
        };
        grouped_by_agreement.entry(ea_id).or_default().push(request);
    }

    // For each agreement group, further group by executor
    let mut result: Vec<Vec<Transaction>> = Vec::new();
    for (_agreement_hash, requests) in grouped_by_agreement {
        // Group by executor within this agreement group
        let mut grouped_by_executor: HashMap<AgentPubKey, Vec<Transaction>> = HashMap::new();
        for request in requests {
            let executor = match &request.details {
                TransactionDetails::ParkedSpend { executor, .. } => executor.clone().into(),
                TransactionDetails::Parked { executor, .. } => executor.clone().into(),
                _ => continue, // Skip other transaction types
            };
            grouped_by_executor
                .entry(executor)
                .or_default()
                .push(request);
        }

        // Add each executor group to the result
        result.extend(grouped_by_executor.into_values());
    }

    // convert Vec or transaciion to GroupedParked
    let grouped_parked: Vec<Transaction> = result
        .into_iter()
        .filter_map(|transactions| {
            Transaction::from_grouped_parked(
                transactions,
                AgreementRequiredAction::AcceptPayingParkedInvoice,
                // TransactionPossibleActions::AcceptPayingParkedInvoice,
            )
            .ok()
        })
        .collect();
    trace!("Sorted requests to spend count: {}", grouped_parked.len());
    Ok(grouped_parked)
}

fn handle_get_requests_to_spend(
    strategy: GetStrategy,
    links: Vec<Link>,
) -> ExternResult<Vec<Transaction>> {
    let values = if !links.is_empty() {
        load_parked_links(links, strategy)?
    } else {
        get_links_and_load_parked_links(
            LinkQuery::try_new(
                agent_info()?.agent_initial_pubkey,
                LinkTypes::SendSpenderParkedInvoiceNotification,
            )?,
            strategy,
        )?
    };
    trace!("Requests to spend count: {}", values.len());
    Ok(values
        .iter()
        .filter_map(|(pi, record, _)| Transaction::from_parked(pi, Some(record), None).ok())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{agent, entry_record, host_with_forker, transactor_zome_info};
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use rave_engine::types::entries::utils::default_version;
    use serde_json::Value;

    fn agreement(executor_rules: ExecutorRules) -> Record {
        entry_record(
            &agent(5),
            SmartAgreement {
                title: String::new(),
                version: default_version(),
                code_template_id: ActionHash::from_raw_36(vec![6; 36]),
                input_rules: InputRules(vec![]),
                roles: vec![],
                executor_rules,
                tags: vec![],
                permissions: PermissionSpace::default(),
            },
        )
    }

    /// An agreement stores its executor's key, so its checksum must hold.
    fn forker() -> AgentPubKey {
        AgentPubKey::from_raw_32(vec![1; 32])
    }

    /// The host answers nothing a link needs past the executor check, so parking one panics.
    fn parking_to(executor_rules: ExecutorRules, executor: Option<AgentPubKey>) -> String {
        let agreement = agreement(executor_rules);
        let mut mock = MockHdkT::new();
        mock.expect_zome_info()
            .returning(|_| Ok(transactor_zome_info()));
        mock.expect_must_get_valid_record()
            .returning(move |_| Ok(agreement.clone()));
        host_with_forker(&mut mock, &forker());
        set_hdk(mock);
        let refused = handle_create_parked_link(CreateParkedLinkInput {
            ea_id: ActionHash::from_raw_36(vec![7; 36]),
            executor,
            parked_link_type: ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: "invoicer".to_string(),
                    amount: None,
                    payload: Value::Null,
                },
                false,
            )),
        });
        format!("{:?}", refused.expect_err("parking is refused"))
    }

    #[test]
    fn a_link_is_not_parked_to_a_forked_executor_whoever_names_it() {
        let by_agreement = ExecutorRules::AuthorizedExecutor(forker().into());
        for refusal in [
            parking_to(by_agreement, None),
            parking_to(ExecutorRules::Any, Some(forker())),
        ] {
            assert!(refusal.contains("carries a ChainFork warrant"), "{refusal}");
        }
    }
}
