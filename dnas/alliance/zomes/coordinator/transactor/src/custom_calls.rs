use hdk::prelude::*;
use serde_json::Value;
use transactor_integrity::prelude::*;

/// A trait that defines the `collect` method for executing Custom calls.
pub trait CustomCallTrait {
    fn collect(
        &self,
        smart_agreement_id: ActionHash,
        global_definition_id: ActionHash,
        lane_definitions: Vec<ActionHash>,
        strategy: GetStrategy,
    ) -> ExternResult<Value>;
}

/// Implements the `collect` method for the `CustomQuery` enum, handling different types of Custom calls
/// and converting their results to `serde_json::Value`.
///
/// Validation derives every one of these again from the author's chain, in
/// `CustomQuery::rederive_in_integrity`, and refuses a RAVE whose value
/// differs. Changing what a variant collects here without changing it there
/// makes honest RAVEs invalid, so the two move together.
impl CustomCallTrait for CustomQuery {
    fn collect(
        &self,
        smart_agreement_id: ActionHash,
        global_definition_id: ActionHash,
        lane_definitions: Vec<ActionHash>,
        strategy: GetStrategy,
    ) -> ExternResult<Value> {
        match self {
            CustomQuery::GetExecutorsParkedSpend => {
                let link_info = get_links_retried(
                    LinkQuery::try_new(
                        agent_info()?.agent_initial_pubkey,
                        LinkTypes::SendExecutorParkedLinkNotification,
                    )?,
                    strategy,
                )?;
                let entries = get_latest_records(link_info, GetOptions::default())?;

                let mut parked_spend_record: Vec<Record> = Vec::new();
                for latest_record in entries {
                    if let Some(link) = ParkedLink::from_action(latest_record.record.action())? {
                        if link.ea_id == smart_agreement_id {
                            parked_spend_record.push(latest_record.record);
                        }
                    }
                }

                Ok(serde_json::to_value(parked_spend_record).map_err(|e| {
                    wasm_error!("Error converting parked spend to value: {}", e.to_string())
                })?)
            }
            CustomQuery::GetCreditAdjustment => derive_credit_adjustment(
                &mut own_runs()?,
                &global_definition_id,
                &lane_definitions,
                &agent_info()?.agent_initial_pubkey.into(),
            ),
            CustomQuery::GetPreviousExecution => {
                derive_previous_execution(&mut own_runs()?, &smart_agreement_id)
            }
            CustomQuery::GetCarryForward(predecessor) => {
                derive_carry_forward(&mut own_runs()?, &smart_agreement_id, predecessor.as_ref())
            } // CustomQuery::GetPreviousSpendTxs => {
              //     let filter = QueryFilter::new()
              //         .include_entries(true)
              //         .action_type(ActionType::Create)
              //         // .entry_type(EntryTypesUnit::RAVE.try_into()?)
              //         .entry_type(EntryTypesUnit::Spend.try_into()?)
              //         .descending();
              //     let mut chain = query(filter)?;
              //     // get links
              //     let filter = QueryFilter::new()
              //         .include_entries(true)
              //         .action_type(ActionType::CreateLink)
              //         .descending();
              //     let chain_links = query(filter)?;
              //     chain.extend(chain_links);
              //     // count the number
              //     let count = chain.len();
              //     Ok(Value::Number(count.into()))
              // }
        }
    }
}

/// The caller's own runs, walked from its chain head the way validation walks
/// them from the action before the RAVE.
fn own_runs() -> ExternResult<Runs<OwnChain>> {
    Ok(Runs::new(ChainWalk::own()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::agent;
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use rave_engine::test_support::chain::{serve_own_chain, TestChain};

    fn agreement() -> ActionHash {
        ActionHash::from_raw_36(vec![5; 36])
    }

    /// The previous run read on a chain of `history` old actions, then a run of
    /// the agreement, then three actions that are not runs, and what reading it
    /// asked of the chain.
    fn previous_execution_after(history: usize) -> (Value, (usize, usize)) {
        let mut chain = TestChain::new(agent(1));
        chain.fill(history, Timestamp::from_micros(1));
        chain.push_entry::<RAVE>(
            Timestamp::from_micros(2),
            Entry::try_from(RAVE {
                code_template: ActionHash::from_raw_36(vec![3; 36]),
                smart_agreement: agreement(),
                required_inputs: Box::new(RAVEInput::new(
                    RAVEInputHandler::new(),
                    RAVEInputHandler::new(),
                )),
                output: Box::default(),
                global_definition: ActionHash::from_raw_36(vec![4; 36]),
                lane_definitions: vec![],
                executed_timestamp: Timestamp::from_micros(2),
            })
            .expect("encode the run"),
        );
        chain.fill(3, Timestamp::from_micros(3));
        let mut mock = MockHdkT::new();
        let reads = serve_own_chain(&mut mock, chain);
        set_hdk(mock);
        let previous =
            derive_previous_execution(&mut own_runs().expect("the chain head"), &agreement())
                .expect("the previous run");
        (previous, reads.queries())
    }

    /// Both histories fill the walk's first read, so a read that grew with the
    /// chain would read more records for the longer one.
    #[test]
    fn a_run_reads_its_previous_run_in_as_much_however_long_the_chain() {
        let (short, long) = (
            previous_execution_after(100),
            previous_execution_after(10_000),
        );
        assert_ne!(short.0, Value::Null, "the run is found");
        assert_ne!(long.0, Value::Null, "the run is found");
        assert_eq!(short.1, long.1);
        assert_eq!(short.1, (2, 65), "one batch of actions, and the run");
    }
}
