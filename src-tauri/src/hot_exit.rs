use holochain::prelude::{ActionHash, AgentPubKey, CellId, SignedActionHashed};
use rave_engine::reserve::{allowance, input_rule, ApprovedList, Counted, ReserveUnits};
use rave_engine::types::entries::{DataBlobExt, GlobalDefinitionExt, SmartAgreementExt};
use rave_engine::types::ext_types::{AgentSlice, GetAgentSummaryInput};
use rave_engine::types::{
    History, Pagination, PaymentSource, RejectHash, Transaction, TransactionDetails, ZomeFnInput,
};
use serde::Serialize;
use tauri::WebviewWindow;

use crate::account_check::calls::{call, ZomeCaller};
use crate::account_check::RuntimeCaller;

const HISTORY_PAGE: u32 = 50;

#[derive(Serialize, Debug, PartialEq)]
pub struct HotExitAllowance {
    allowance: String,
    reserve: String,
}

/// What the agent of `installed_app_id`, the network the calling window has open, can swap
/// back for HOT. `None` where the network offers no HOT exit.
#[tauri::command]
pub async fn hot_exit_allowance(
    webview: WebviewWindow,
    installed_app_id: String,
) -> Result<Option<HotExitAllowance>, String> {
    if crate::runtime::mock::is_mock_runtime() {
        return Ok(None);
    }
    let (runtime, cell_id) = crate::vouchers::window_network(&webview, &installed_app_id).await?;
    allowance_of(&RuntimeCaller::new(runtime, installed_app_id), &cell_id).await
}

async fn allowance_of(
    caller: &impl ZomeCaller,
    cell_id: &CellId,
) -> Result<Option<HotExitAllowance>, String> {
    let global: GlobalDefinitionExt =
        call(caller, cell_id, "get_current_global_definition", ()).await?;
    let lane = &global.lane_def;
    let (Some(reserver), Some(adjustment)) = (
        &lane.special_agents.reserver,
        &lane.rave_agreements.credit_limit_adjustment,
    ) else {
        return Ok(None);
    };
    let adjustment: SmartAgreementExt = call(
        caller,
        cell_id,
        "get_smart_agreement",
        ActionHash::from(adjustment.clone()),
    )
    .await?;
    // Only a template whose `reserve` lowers the total for a swap out takes
    // `opening_credit_limit`.
    if input_rule(&adjustment, "opening_credit_limit").is_none() {
        return Ok(None);
    }
    let units = ReserveUnits::fixed_in(&adjustment)
        .map_err(|e| format!("Reading the credit limit adjustment: {e}"))?;

    let written: SignedActionHashed = call(
        caller,
        cell_id,
        "hdk_must_get_action",
        ActionHash::from(global.id.clone()),
    )
    .await?;
    let found: Vec<Vec<DataBlobExt>> = call(
        caller,
        cell_id,
        "search_data_blob",
        ZomeFnInput::new(ApprovedList::tag(), None),
    )
    .await?;
    let Some((_, list)) = ApprovedList::newest(found, &written.action().author().clone().into())
        .map_err(|e| format!("The HOT exit list does not read: {e}"))?
    else {
        return Ok(None);
    };

    let reserver = AgentPubKey::from(reserver.pub_key.clone());
    let allowed = allowance(
        &units,
        cell_id.agent_pubkey(),
        &reserver,
        &list,
        &whole_chain(caller, cell_id).await?,
    )
    .map_err(|e| format!("Counting the HOT exit allowance: {e:?}"))?;
    let summary: AgentSlice = call(
        caller,
        cell_id,
        "get_agent_summary",
        GetAgentSummaryInput {
            agent: reserver,
            get_strategy: None,
        },
    )
    .await?;
    summary
        .action_seq
        .ok_or("The HOT reserver's chain does not read")?;
    let reserve = summary
        .balance
        .get(&units.debit_unit_index)
        .map_or_else(|| "0".to_string(), |hot| hot.to_string());
    Ok(Some(HotExitAllowance {
        allowance: allowed.swappable.to_string(),
        reserve,
    }))
}

async fn whole_chain(caller: &impl ZomeCaller, cell_id: &CellId) -> Result<Vec<Counted>, String> {
    let mut chain = Vec::new();
    let mut high_boundary = None;
    loop {
        let page: History = call(
            caller,
            cell_id,
            "get_history",
            Pagination {
                high_boundary,
                per_page: HISTORY_PAGE,
            },
        )
        .await?;
        chain.extend(page.items.iter().filter_map(counted));
        if page.end_of_chain {
            return Ok(chain);
        }
        high_boundary = Some(page.low_boundary);
    }
}

fn counted(item: &Transaction) -> Option<Counted> {
    match &item.details {
        // A receipt of a run carries the run as its history.
        TransactionDetails::Receipt {
            source: PaymentSource::ExecutionInstance(_),
            ..
        } => item.history.iter().find_map(|run| match &run.details {
            TransactionDetails::RAVE {
                smart_agreement, ..
            } => Some(Counted::RunReceipt {
                agreement: smart_agreement.clone().into(),
                funders: item.counterparty.iter().cloned().map(Into::into).collect(),
                amount: item.amount.clone(),
            }),
            _ => None,
        }),
        TransactionDetails::Commitment { .. } => Some(Counted::Commitment {
            id: item.id.clone().into(),
            counterparty: item.counterparty.first()?.clone().into(),
            amount: item.amount.clone(),
        }),
        TransactionDetails::Reclaim { reject, .. } => match &reject.hash {
            RejectHash::Commitment(commitment) => Some(Counted::Reclaim {
                commitment: commitment.clone(),
            }),
            RejectHash::Proposal(_) => None,
        },
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use holochain::prelude::{DnaHash, ExternIO, Timestamp, ZomeCallParams};
    use rave_engine::test_support::chain::TestChain;
    use rave_engine::test_support::evidence::agent;
    use rave_engine::types::entries::global::global_definition::fixture::global_definition_ext;
    use rave_engine::types::entries::{AddressBook, DataFetchInstruction, InputRules, Instruction};
    use rave_engine::types::{
        AgreementRequiredAction, ExecutorRules, Ledger, Payload, PermissionSpace, RAVEInput,
        RAVEInputHandler, RAVEOutput, Reject, TransactionType, UnitMap,
    };
    use serde_json::json;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_32(vec![seed; 32])
    }

    const PROGENITOR: u8 = 1;
    const RESERVER: u8 = 5;
    const ME: u8 = 7;

    struct Zome(Mutex<VecDeque<(&'static str, ExternIO)>>);

    impl ZomeCaller for Zome {
        async fn call(&self, params: ZomeCallParams) -> Result<ExternIO, String> {
            let (fn_name, answer) = self.0.lock().unwrap().pop_front().ok_or("no answer left")?;
            assert_eq!(params.fn_name.0, fn_name);
            Ok(answer)
        }
    }

    fn encoded(value: impl serde::Serialize + std::fmt::Debug) -> ExternIO {
        ExternIO::encode(value).unwrap()
    }

    fn global(reserver: Option<u8>) -> GlobalDefinitionExt {
        let mut global = global_definition_ext(vec![]);
        global.lane_def.special_agents.reserver = reserver.map(|seed| AddressBook {
            pub_key: agent(seed).into(),
            address_book_data: serde_json::Value::Null,
        });
        global
    }

    fn adjustment(rules: &[&str]) -> SmartAgreementExt {
        let fixed = |name: &str| {
            let value = match name {
                "reserve_units" => json!({ "debit_unit_index": "1", "credit_unit_index": "0" }),
                _ => json!({}),
            };
            DataFetchInstruction {
                name: name.to_string(),
                instruction: Instruction::Fixed(value),
            }
        };
        SmartAgreementExt {
            id: hash(41).into(),
            author: agent(PROGENITOR).into(),
            fulfilled: false,
            title: String::new(),
            version: semver::Version::new(0, 0, 0),
            code_template_id: hash(42).into(),
            input_rules: InputRules(rules.iter().map(|name| fixed(name)).collect()),
            roles: vec![],
            executor_rules: ExecutorRules::Any,
            published_at: Timestamp::from_micros(0),
            tags: vec![],
            permissions: PermissionSpace::Global(None),
        }
    }

    fn version(author: u8, agreements: &[u8]) -> DataBlobExt {
        let list = ApprovedList {
            agreements: agreements.iter().map(|seed| hash(*seed).into()).collect(),
        };
        DataBlobExt::from(
            list.blob().unwrap(),
            hash(70 + author),
            Timestamp::from_micros(1),
            agent(author).into(),
        )
    }

    fn item(id: u8, amount: Vec<(u32, &str)>, details: TransactionDetails) -> Transaction {
        Transaction {
            id: hash(id).into(),
            tx_type: TransactionType::Receipt,
            amount: UnitMap::from(amount),
            fee: UnitMap::new(),
            counterparty: vec![],
            history: vec![],
            timestamp: Timestamp::from_micros(0),
            creator: agent(ME).into(),
            details,
        }
    }

    fn run_receipt(id: u8, agreement: u8, funder: u8, hf: &str) -> Transaction {
        let run = item(
            id + 100,
            vec![],
            TransactionDetails::RAVE {
                total_amount: UnitMap::new(),
                spenders: vec![],
                receivers: vec![],
                code_template: hash(42).into(),
                smart_agreement: hash(agreement).into(),
                smart_agreement_title: String::new(),
                required_inputs: RAVEInput::new(RAVEInputHandler::new(), RAVEInputHandler::new()),
                output: RAVEOutput::default(),
                global_definition: hash(200).into(),
                lane_definitions: vec![],
                executed_timestamp: Timestamp::from_micros(0),
                required_action: AgreementRequiredAction::None,
            },
        );
        Transaction {
            counterparty: vec![agent(funder).into()],
            history: vec![run],
            ..item(
                id,
                vec![(0, hf)],
                TransactionDetails::Receipt {
                    source: PaymentSource::ExecutionInstance(hash(id + 100).into()),
                    payload: Payload::None,
                    ledger: Ledger::empty(),
                },
            )
        }
    }

    fn swap_out(id: u8, hf: &str) -> Transaction {
        let paid = format!("-{hf}");
        Transaction {
            counterparty: vec![agent(RESERVER).into()],
            ..item(
                id,
                vec![(0, paid.as_str()), (1, hf)],
                TransactionDetails::Commitment {
                    proposal_hash: None,
                    payload: Payload::None,
                    ledger: Ledger::empty(),
                    global_definition: hash(200).into(),
                    lane_definitions: vec![],
                },
            )
        }
    }

    fn reclaim(id: u8, commitment: u8) -> Transaction {
        item(
            id,
            vec![],
            TransactionDetails::Reclaim {
                reject: Reject {
                    hash: RejectHash::Commitment(hash(commitment)),
                    payload: Payload::None,
                    timestamp: Timestamp::from_micros(0),
                    ledger: Ledger::empty(),
                },
                payload: Payload::None,
                ledger: Ledger::empty(),
            },
        )
    }

    fn page(items: Vec<Transaction>, end_of_chain: bool) -> ExternIO {
        encoded(History {
            items,
            low_boundary: 10,
            end_of_chain,
        })
    }

    async fn allowance_on(
        answers: Vec<(&'static str, ExternIO)>,
    ) -> Result<Option<HotExitAllowance>, String> {
        let cell_id = CellId::new(DnaHash::from_raw_32(vec![3; 32]), agent(ME));
        allowance_of(&Zome(Mutex::new(answers.into())), &cell_id).await
    }

    #[tokio::test]
    async fn the_allowance_counts_the_whole_chain_is_null_without_a_reserver_an_opening_total_or_a_list_and_fails_on_an_unread_reserve(
    ) {
        let the_definition = || {
            (
                "get_current_global_definition",
                encoded(global(Some(RESERVER))),
            )
        };
        let opening = || {
            (
                "get_smart_agreement",
                encoded(adjustment(&["reserve_units", "opening_credit_limit"])),
            )
        };
        let progenitor_wrote_it = || {
            let written = TestChain::new(agent(PROGENITOR));
            (
                "hdk_must_get_action",
                encoded(written.top().signed_action()),
            )
        };
        let found = |versions: Vec<DataBlobExt>| ("search_data_blob", encoded(vec![versions]));

        assert_eq!(
            allowance_on(vec![(
                "get_current_global_definition",
                encoded(global(None))
            )])
            .await,
            Ok(None)
        );
        assert_eq!(
            allowance_on(vec![
                the_definition(),
                (
                    "get_smart_agreement",
                    encoded(adjustment(&["reserve_units"]))
                ),
            ])
            .await,
            Ok(None)
        );
        assert_eq!(
            allowance_on(vec![
                the_definition(),
                opening(),
                progenitor_wrote_it(),
                found(vec![version(9, &[50])]),
            ])
            .await,
            Ok(None)
        );

        let reading = |action_seq| {
            vec![
                the_definition(),
                opening(),
                progenitor_wrote_it(),
                found(vec![version(PROGENITOR, &[50])]),
                (
                    "get_history",
                    page(
                        vec![
                            run_receipt(1, 50, PROGENITOR, "7"),
                            run_receipt(2, 50, ME, "100"),
                        ],
                        false,
                    ),
                ),
                (
                    "get_history",
                    page(
                        vec![swap_out(3, "2"), swap_out(4, "1"), reclaim(5, 4)],
                        true,
                    ),
                ),
                (
                    "get_agent_summary",
                    encoded(AgentSlice {
                        action_seq,
                        is_warranted: false,
                        is_chain_closed: false,
                        balance: UnitMap::from(vec![(1, "40"), (0, "-40")]),
                    }),
                ),
            ]
        };
        assert_eq!(
            allowance_on(reading(Some(9))).await,
            Ok(Some(HotExitAllowance {
                allowance: "5".to_string(),
                reserve: "40".to_string(),
            }))
        );
        assert!(allowance_on(reading(None)).await.is_err());
    }
}
