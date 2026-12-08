use super::handle_create_parked_link;
use crate::entries::assert_not_warranted;
use crate::entries::fees::check_and_drop_off_fees;
use crate::entries::rave::get_parked_links_to_me;
use crate::externs::credit_limit::auto_credit_runner;
use crate::externs::lane_calls::get_lane_definitions_for_unique_indices;
use crate::externs::progenitor_calls::global_definition::get_current_global_definition;
use crate::state::ledger::LedgerCoordinatorFn;
use crate::utils::{get_links_and_load_parked_links, load_parked_links};
use hdk::prelude::*;
use rave_engine::{debug, trace};
use serde_json::Value;
use transactor_integrity::prelude::ParkedSpendData;
use transactor_integrity::prelude::*;

pub fn handle_accept_paying(
    links: Vec<Transaction>,
    spender_payload: Value,
    lane_definitions: Vec<ActionHash>,
    strategy: GetStrategy,
) -> ExternResult<()> {
    let (invoices, total_amount) = invoices_to_pay(&links)?;
    for invoice in &invoices {
        assert_not_warranted(&invoice.creator)?;
    }
    let invoice = invoices[0].clone();

    let (target, _) = handle_parked_spend_transaction_processor(
        invoice.ea_id.clone(),
        "spender".to_string(),
        Some(invoice.executor.clone()),
        total_amount,
        spender_payload,
        lane_definitions,
        strategy,
    )?;

    clean_up_after_spend(links, invoice.executor, target, invoice.ea_id, strategy)?;

    Ok(())
}

/// The invoices `links` pays, as stored, and the total paid.
fn invoices_to_pay(links: &[Transaction]) -> ExternResult<(Vec<ParkedLink>, UnitMap)> {
    // Every invoice paid for has its notification removed, so one that is not a
    // parked link refuses the payment rather than being dropped from it.
    let sent = links
        .iter()
        .map(|tx| ParkedLink::try_from(tx.clone()).map_err(|_| not_an_invoice(&tx.id)))
        .collect::<ExternResult<Vec<ParkedLink>>>()?;
    let stored = stored_invoices(&sent)?;
    let found: Vec<(&ParkedLink, &ParkedLink)> = sent
        .iter()
        .zip(&stored)
        .filter_map(|(copy, invoice)| Some((copy, invoice.as_ref()?)))
        .collect();
    for &(copy, invoice) in &found {
        if let Some(field) = differing_field(copy, invoice) {
            return Err(wasm_error!(WasmErrorInner::Guest(format!(
                "Invoice {} names a different {field} than the one its author set",
                copy.id
            ))));
        }
        let first = found[0].1;
        if let Some(field) = differing_field(first, invoice) {
            return Err(wasm_error!(WasmErrorInner::Guest(format!(
                "Invoices {} and {} name different {field}s, so they cannot be paid together",
                first.id, invoice.id
            ))));
        }
    }
    // A refusal is final, so it is given ahead of an invoice still on its way.
    if let Some((missing, _)) = sent
        .iter()
        .zip(&stored)
        .find(|(_, invoice)| invoice.is_none())
    {
        return Err(not_found_yet(&missing.id));
    }
    if found.is_empty() {
        return Err(wasm_error!(WasmErrorInner::Guest(
            "Choose at least one invoice to pay".to_string()
        )));
    }
    // The amount is the payer's by design and is not compared with the stored
    // invoice: an agreement may let its payer pay other than the invoiced amount.
    let total = UnitMap::sum_vec(links.iter().map(|tx| tx.amount.clone()).collect())?;
    Ok((
        found
            .into_iter()
            .map(|(_, invoice)| invoice.clone())
            .collect(),
        total,
    ))
}

/// Each invoice `sent` names as its author stored it, or `None` while this node
/// cannot see it yet.
fn stored_invoices(sent: &[ParkedLink]) -> ExternResult<Vec<Option<ParkedLink>>> {
    let reads = sent
        .iter()
        .map(|invoice| {
            GetInput::new(
                ActionHash::from(invoice.id.clone()).into(),
                GetOptions::network(),
            )
        })
        .collect();
    sent.iter()
        .zip(get_batched(reads)?)
        .map(|(invoice, record)| {
            let Some(record) = record else {
                return Ok(None);
            };
            match ParkedLink::from_action(record.action())? {
                Some(stored) if stored.is_parked_data_link() => Ok(Some(stored)),
                _ => Err(not_an_invoice(&invoice.id)),
            }
        })
        .collect()
}

fn not_an_invoice(id: &ActionHashB64) -> WasmError {
    wasm_error!(WasmErrorInner::Guest(format!(
        "{id} is not an invoice, so it cannot be paid"
    )))
}

/// Keeps Holochain's wording for a missing record, which the UI's
/// `retryOnDHTPropagation` retries on.
fn not_found_yet(id: &ActionHashB64) -> WasmError {
    wasm_error!(WasmErrorInner::Host(format!(
        "Invoice not found yet: a mandatory record is missing, dht hash: {id}"
    )))
}

fn differing_field(a: &ParkedLink, b: &ParkedLink) -> Option<&'static str> {
    if a.ea_id != b.ea_id {
        Some("agreement")
    } else if a.executor != b.executor {
        Some("executor")
    } else {
        None
    }
}

pub fn handle_create_parked_spend(
    ea_id: ActionHash,
    executor: Option<AgentPubKey>,
    ct_role_id: Option<String>,
    total_amount: UnitMap,
    spender_payload: Value,
    lane_definitions: Vec<ActionHash>,
    strategy: GetStrategy,
) -> ExternResult<ActionHashB64> {
    let lane_definitions = if lane_definitions.is_empty() {
        let unique_indices = total_amount.get_unit_indexes();
        get_lane_definitions_for_unique_indices(unique_indices)?
    } else {
        lane_definitions.clone()
    };
    let (parked_link_id, executor) = handle_parked_spend_transaction_processor(
        ea_id.clone(),
        ct_role_id.unwrap_or("spender".to_string()),
        executor.clone(),
        total_amount,
        spender_payload,
        lane_definitions,
        strategy,
    )?;
    // clean up after spend
    // remove the notification links
    clean_up_after_spend(vec![], executor, parked_link_id.clone(), ea_id, strategy)?;
    debug!("Completed creating parked spend");
    Ok(parked_link_id.clone().into())
}
// similar to the handle_common_transaction_processor but for parked spend
pub fn handle_parked_spend_transaction_processor(
    ea_id: ActionHash,
    ct_role_id: String,
    executor: Option<AgentPubKey>,
    amount: UnitMap,
    spender_payload: Value,
    lane_definitions: Vec<ActionHash>,
    strategy: GetStrategy,
) -> ExternResult<(ActionHash, AgentPubKey)> {
    // should not let you create a parked spend with a negative amount
    let mut amount = amount.clone();

    // get the global definition
    let global_definition = get_current_global_definition(Some(strategy))?;
    // debug!("Global definition: {:?}", global_definition);
    amount.normalize_precision(&global_definition, &lane_definitions)?;
    // debug!("Normalized precision for amount: {:?}", amount);
    let (ledger, mut update) = Ledger::coordinate_update_ledger(
        &TxStateManager::ParkedLink {
            amount: amount.clone(),
            agreement: ea_id.clone(),
        },
        &lane_definitions,
        &global_definition,
    )?;
    // Fee-collection
    if check_and_drop_off_fees(&ledger.fees_owed, strategy)? {
        // get new ledger since the ledger state is possibly changed
        (_, update) = Ledger::coordinate_update_ledger(
            &TxStateManager::ParkedLink {
                amount: amount.clone(),
                agreement: ea_id.clone(),
            },
            &lane_definitions,
            &global_definition,
        )?;
    }

    // we are forcing a credit run, here the credit limit agreement is executed
    auto_credit_runner(
        &TxStateManager::ParkedLink {
            amount: amount.clone(),
            agreement: ea_id.clone(),
        },
        &amount,
        lane_definitions.clone(),
        &global_definition,
    )?;
    let parked_spend_data = ParkedSpendData {
        ct_role_id: ct_role_id.clone(),
        amount: amount.clone(),
        fee: update.fee,
        new_balance: update.ledger.balance,
        carry_forward_units: update.ledger.carry_forward_units,
        fees_owed: update.ledger.fees_owed,
        proposed_balance: update.ledger.proposed_balance,
        global_definition: global_definition.id.clone().into(),
        lane_definitions,
        payload: spender_payload,
    };
    // todo: get the code template and check what type of link the spender is ment to create?
    let (ct, _) = CodeTemplate::get_from_smart_agreement(&ea_id)?;
    let parked_link_type = match ct.role_link_type(&ct_role_id) {
        Some(PossibleParkedLinks::ParkedSpendBalance) => {
            ParkedLinkType::ParkedSpendBalance(parked_spend_data)
        }
        Some(PossibleParkedLinks::ParkedSpendCredit) => {
            ParkedLinkType::ParkedSpendCredit(parked_spend_data)
        }
        Some(PossibleParkedLinks::ParkedData(_)) => {
            return Err(wasm_error!(
                "{} is only expected to create a park data and not a spend on this SmartAgreement",
                ct_role_id
            ));
        }
        _ => {
            return Err(wasm_error!(
                "{} is not expected to create a parked spend on this SmartAgreement",
                ct_role_id
            ))
        }
    };
    // continue with the parked spend creation
    let parked_link = CreateParkedLinkInput {
        ea_id,    // this will be the same
        executor, // this will be the same
        parked_link_type,
    };

    handle_create_parked_link(parked_link)
}

/// park a spend to the fee collection agent
pub fn park_spend_for_fee_collection(
    global_definition_id: ActionHashB64,
    fee_collection_rave_hash: ActionHashB64,
    strategy: GetStrategy,
) -> ExternResult<()> {
    let executor =
        match SmartAgreement::must_get(&fee_collection_rave_hash.clone().into())?.executor_rules {
            ExecutorRules::AuthorizedExecutor(executor) => executor,
            ExecutorRules::Any => {
                return Err(wasm_error!(WasmErrorInner::Guest(
                    "No executors available for fee collection! Please contact support".into()
                )))
            }
        };

    // update the ledger with the fee payment
    let ledger = Ledger::my_state()?;
    let amount_dropping_off = ledger.fees_owed.clone();
    let new_ledger = ledger.update_ledger_with_fees(&amount_dropping_off)?;
    let parked_link = CreateParkedLinkInput {
        ea_id: fee_collection_rave_hash.clone().into(), // this will be the same
        executor: Some(executor.clone().into()),        // this will be the same
        parked_link_type: ParkedLinkType::ParkedSpendCredit(ParkedSpendData {
            ct_role_id: FEE_COLLECTION_ROLE.to_string(),
            amount: amount_dropping_off,
            // A fee on paying fees is infinite regress, so a collection is charged nothing.
            fee: UnitMap::new(),
            new_balance: new_ledger.balance,
            carry_forward_units: new_ledger.carry_forward_units,
            fees_owed: new_ledger.fees_owed,
            proposed_balance: new_ledger.proposed_balance,
            global_definition: global_definition_id.clone().into(),
            lane_definitions: vec![],
            payload: Value::Null,
        }),
    };
    let (target, _) = handle_create_parked_link(parked_link)?;
    // clean up after spend
    // here we are just creating a notification for the executor which may not be needed in the future
    clean_up_after_spend(
        vec![],
        executor.into(),
        target,
        fee_collection_rave_hash.into(),
        strategy,
    )?;

    Ok(())
}

fn clean_up_after_spend(
    links: Vec<Transaction>,
    executor: AgentPubKey,
    new_link: ActionHash,
    ea_id: ActionHash,
    _strategy: GetStrategy,
) -> ExternResult<()> {
    for pi in links.clone() {
        remove_link(
            LinkQuery::try_new(
                agent_info()?.agent_initial_pubkey,
                LinkTypes::SendSpenderParkedInvoiceNotification,
            )?,
            GetStrategy::Local,
            pi.id.clone().into(),
        )?;
    }

    // ? Future we may have different way of notifying users ?
    // This is the easiest way to leave a notification
    // create a notification for the executor and the parked_spend
    create_link(
        executor,
        new_link.clone(),
        LinkTypes::SendExecutorParkedLinkNotification,
        LinkTag(ea_id.get_raw_39().to_vec()),
    )?;
    Ok(())
}

/// get the links that are request to execute
pub fn handle_get_requests_to_execute_agreements(
    strategy: GetStrategy,
    links: Vec<Link>,
) -> ExternResult<Vec<Transaction>> {
    let values = if !links.is_empty() {
        load_parked_links(links, strategy)?
    } else {
        get_links_and_load_parked_links(
            LinkQuery::try_new(
                agent_info()?.agent_initial_pubkey,
                LinkTypes::SendExecutorParkedLinkNotification,
            )?,
            strategy,
        )?
    };

    trace!("Requests to spend count: {}", values.len());

    let all_ea_ids = values
        .iter()
        .map(|(pi, _, _)| pi.ea_id.clone())
        .collect::<BTreeSet<_>>();

    let mut list_of_links_for_each_ea: Vec<Vec<Transaction>> = vec![];

    for ea_id in all_ea_ids {
        let txs = get_parked_links_to_me(ea_id)?
            .iter()
            .filter_map(|(pi, link)| Transaction::from_parked(pi, None, Some(link)).ok())
            .collect();
        list_of_links_for_each_ea.push(txs);
    }

    let execution_requests: Vec<Transaction> = list_of_links_for_each_ea
        .into_iter()
        .filter_map(|links| {
            Transaction::from_grouped_parked(links, AgreementRequiredAction::Execute).ok()
        })
        .collect();

    Ok(execution_requests)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        agent, host_with_forker, parked_link_record_on, record_of, transactor_zome_info,
    };
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;

    fn agreement(seed: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![seed; 36])
    }

    fn units(amount: &str) -> UnitMap {
        UnitMap::from(vec![(0, amount)])
    }

    fn stored_link(ea: u8, executor: u8, parked: ParkedLinkType) -> Record {
        parked_link_record_on(&agent(9), agreement(ea), agent(executor), &parked)
    }

    fn invoice(ea: u8, executor: u8, invoiced: &str) -> Record {
        invoice_by(9, ea, executor, invoiced)
    }

    fn invoice_by(author: u8, ea: u8, executor: u8, invoiced: &str) -> Record {
        parked_link_record_on(
            &agent(author),
            agreement(ea),
            agent(executor),
            &ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: "invoicer".to_string(),
                    amount: Some(units(invoiced)),
                    payload: Value::Null,
                },
                false,
            )),
        )
    }

    /// The client's copy of `invoice`, with the agreement, executor and amount
    /// the client claims.
    fn copy(invoice: &Record, ea: u8, executor: u8, amount: &str) -> Transaction {
        Transaction {
            id: invoice.action_address().clone().into(),
            tx_type: TransactionType::Parked,
            amount: units(amount),
            fee: UnitMap::new(),
            counterparty: vec![],
            history: vec![],
            timestamp: Timestamp::from_micros(0),
            creator: agent(9).into(),
            details: TransactionDetails::Parked {
                ea_id: agreement(ea).into(),
                smart_agreement_title: String::new(),
                executor: agent(executor).into(),
                ct_role_id: "invoicer".to_string(),
                role_display_name: String::new(),
                attached_payload: Value::Null,
                consumed_link: false,
            },
        }
    }

    fn spend(ea: u8, executor: u8) -> Record {
        stored_link(
            ea,
            executor,
            ParkedLinkType::ParkedSpendBalance(ParkedSpendData {
                ct_role_id: "spender".to_string(),
                amount: units("5"),
                fee: UnitMap::new(),
                payload: Value::Null,
                global_definition: agreement(4),
                lane_definitions: vec![],
                new_balance: UnitMap::new(),
                carry_forward_units: CarryForwardUnits::new(),
                fees_owed: UnitMap::new(),
                proposed_balance: UnitMap::new(),
            }),
        )
    }

    fn host_holding(records: Vec<Record>) {
        set_hdk(holding(records));
    }

    fn holding(records: Vec<Record>) -> MockHdkT {
        let mut mock = MockHdkT::new();
        mock.expect_zome_info()
            .returning(|_| Ok(transactor_zome_info()));
        mock.expect_get().returning(move |reads| {
            Ok(reads
                .iter()
                .map(|read| {
                    assert_eq!(read.get_options.strategy(), GetStrategy::Network);
                    records
                        .iter()
                        .find(|record| {
                            AnyDhtHash::from(record.action_address().clone()) == read.any_dht_hash
                        })
                        .cloned()
                })
                .collect())
        });
        mock
    }

    /// The mock host answers nothing a spend needs, so parking one panics.
    fn paying(links: &[Transaction]) -> WasmError {
        handle_accept_paying(links.to_vec(), Value::Null, vec![], GetStrategy::Local)
            .expect_err("the payment is refused")
    }

    fn refusal(links: &[Transaction]) -> String {
        match paying(links).error {
            WasmErrorInner::Guest(message) => message,
            other => panic!("a refusal is the guest's verdict, got {other:?}"),
        }
    }

    fn id(record: &Record) -> ActionHashB64 {
        record.action_address().clone().into()
    }

    #[test]
    fn a_copy_naming_another_agreement_is_refused_naming_the_invoice() {
        let (first, second) = (invoice(1, 2, "5"), invoice(1, 2, "7"));
        host_holding(vec![first.clone(), second.clone()]);

        assert_eq!(
            refusal(&[copy(&first, 1, 2, "5"), copy(&second, 3, 2, "7")]),
            format!(
                "Invoice {} names a different agreement than the one its author set",
                id(&second)
            )
        );
    }

    #[test]
    fn a_copy_naming_another_executor_is_refused_naming_the_invoice() {
        let invoice = invoice(1, 2, "5");
        host_holding(vec![invoice.clone()]);

        assert_eq!(
            refusal(&[copy(&invoice, 1, 3, "5")]),
            format!(
                "Invoice {} names a different executor than the one its author set",
                id(&invoice)
            )
        );
    }

    #[test]
    fn invoices_on_two_agreements_are_refused_together() {
        let (first, second) = (invoice(1, 2, "5"), invoice(3, 2, "5"));
        host_holding(vec![first.clone(), second.clone()]);

        assert_eq!(
            refusal(&[copy(&first, 1, 2, "5"), copy(&second, 3, 2, "5")]),
            format!(
                "Invoices {} and {} name different agreements, so they cannot be paid together",
                id(&first),
                id(&second)
            )
        );
    }

    #[test]
    fn invoices_to_two_executors_are_refused_together() {
        let (first, second) = (invoice(1, 2, "5"), invoice(1, 3, "5"));
        host_holding(vec![first.clone(), second.clone()]);

        assert_eq!(
            refusal(&[copy(&first, 1, 2, "5"), copy(&second, 1, 3, "5")]),
            format!(
                "Invoices {} and {} name different executors, so they cannot be paid together",
                id(&first),
                id(&second)
            )
        );
    }

    #[test]
    fn a_parked_spend_is_not_an_invoice() {
        let spend = spend(1, 2);
        host_holding(vec![spend.clone()]);

        assert_eq!(
            refusal(&[copy(&spend, 1, 2, "5")]),
            format!("{} is not an invoice, so it cannot be paid", id(&spend))
        );
    }

    #[test]
    fn a_record_that_is_no_parked_link_is_not_an_invoice() {
        let init = record_of(
            &agent(9),
            ActionData::InitZomesComplete(InitZomesCompleteData {}),
        );
        host_holding(vec![init.clone()]);

        assert_eq!(
            refusal(&[copy(&init, 1, 2, "5")]),
            format!("{} is not an invoice, so it cannot be paid", id(&init))
        );
    }

    #[test]
    fn a_copy_sent_as_no_parked_link_is_not_an_invoice() {
        let invoice = invoice(1, 2, "5");
        host_holding(vec![invoice.clone()]);
        let group = Transaction {
            tx_type: TransactionType::GroupedParked,
            details: TransactionDetails::GroupedParked {
                attached_transactions: vec![copy(&invoice, 1, 2, "5")],
                required_action: AgreementRequiredAction::AcceptPayingParkedInvoice,
            },
            ..copy(&invoice, 1, 2, "5")
        };

        assert_eq!(
            refusal(&[group]),
            format!("{} is not an invoice, so it cannot be paid", id(&invoice))
        );
    }

    #[test]
    fn nothing_to_pay_is_refused() {
        host_holding(vec![]);

        assert_eq!(refusal(&[]), "Choose at least one invoice to pay");
    }

    #[test]
    fn an_invoice_not_found_yet_is_an_error_the_ui_retries() {
        let (found, not_yet) = (invoice(1, 2, "5"), invoice(1, 2, "7"));
        host_holding(vec![found.clone()]);

        let error = paying(&[copy(&found, 1, 2, "5"), copy(&not_yet, 1, 2, "7")]);

        assert!(is_deferrable_host_error(&error), "{error:?}");
        let WasmErrorInner::Host(message) = error.error else {
            unreachable!("a deferrable error here is a host error")
        };
        assert!(
            message.contains(&format!(
                "a mandatory record is missing, dht hash: {}",
                id(&not_yet)
            )),
            "{message}"
        );
    }

    #[test]
    fn an_invoice_not_found_yet_does_not_hide_a_refusal() {
        let (not_yet, found) = (invoice(1, 2, "7"), invoice(1, 2, "5"));
        host_holding(vec![found.clone()]);

        assert_eq!(
            refusal(&[copy(&not_yet, 1, 2, "7"), copy(&found, 3, 2, "5")]),
            format!(
                "Invoice {} names a different agreement than the one its author set",
                id(&found)
            )
        );
    }

    #[test]
    fn an_invoice_not_found_yet_does_not_hide_one_that_is_no_invoice() {
        let (not_yet, spend) = (invoice(1, 2, "7"), spend(1, 2));
        host_holding(vec![spend.clone()]);

        assert_eq!(
            refusal(&[copy(&not_yet, 1, 2, "7"), copy(&spend, 1, 2, "5")]),
            format!("{} is not an invoice, so it cannot be paid", id(&spend))
        );
    }

    #[test]
    fn a_matching_batch_pays_its_agreement_and_executor_the_amounts_as_sent() {
        let (first, second) = (invoice(1, 2, "5"), invoice(1, 2, "7"));
        host_holding(vec![first.clone(), second.clone()]);

        let (invoices, total) =
            invoices_to_pay(&[copy(&first, 1, 2, "1"), copy(&second, 1, 2, "2")])
                .expect("both copies match their invoices");

        assert_eq!(invoices.len(), 2);
        assert_eq!(invoices[0].ea_id, agreement(1));
        assert_eq!(invoices[0].executor, agent(2));
        assert_eq!(total, units("3"));
    }

    #[test]
    fn invoices_are_not_paid_when_any_was_written_by_a_forked_agent() {
        let (honest, forked) = (invoice(1, 2, "5"), invoice_by(8, 1, 2, "7"));
        let mut mock = holding(vec![honest.clone(), forked.clone()]);
        host_with_forker(&mut mock, &agent(8));
        set_hdk(mock);

        let refused = paying(&[copy(&honest, 1, 2, "5"), copy(&forked, 1, 2, "7")]);

        assert!(format!("{refused:?}").contains("carries a ChainFork warrant"));
    }
}
