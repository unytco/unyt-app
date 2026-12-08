use super::Transactor;
use crate::CommonOpts;
use anyhow::{bail, Context, Result};
use ham::Ham;
use holochain_types::dna::{ActionHashB64, AgentPubKey, AgentPubKeyB64};
use holochain_types::prelude::{GetStrategy, Link};
use rave_engine::types::entries::{
    GlobalDefinitionExt, RAVEExecuteInputs, ReceiptInput, TransactionFeeCompute,
};
use rave_engine::types::{Transaction, TransactionDetails, ZomeFnInput};
use serde::de::IgnoredAny;
use serde_json::json;

/// The transactor zome's `MAX_CONSUMED_LINKS`: it refuses an `execute_rave` consuming more links.
const MAX_CONSUMED_LINKS: usize = 256;

pub async fn collect_fees(value: CommonOpts) -> Result<()> {
    collect_fees_inner(&Ham::connect(value.ham_config()?).await?).await
}

async fn collect_fees_inner(agent: &impl Transactor) -> Result<()> {
    let me: AgentPubKey = agent.call("whoami", ()).await?;
    let receiver: AgentPubKeyB64 = me.into();
    let global: GlobalDefinitionExt = agent.call("get_current_global_definition", ()).await?;
    let fees = &global.system_rave_agreements.compute_transaction_fee;

    // If execution fails, the acceptance still runs but the error is returned afterwards
    let executed = execute_parked_fees(agent, &receiver, &global.id, fees).await;
    let accepted = accept_collected_fees(agent, fees).await;
    executed.and(accepted)
}

async fn execute_parked_fees(
    agent: &impl Transactor,
    receiver: &AgentPubKeyB64,
    global_definition: &ActionHashB64,
    fees: &TransactionFeeCompute,
) -> Result<()> {
    let requests: Vec<Transaction> = agent
        .call(
            "get_requests_to_execute_agreements",
            ZomeFnInput::<Vec<Link>>::new(vec![], Some(false)),
        )
        .await?;
    let (mut fee_requests, others): (Vec<_>, Vec<_>) = requests
        .into_iter()
        .partition(|request| fees.is_collection_agreement(&request.id.clone().into()));
    for Transaction { id, .. } in others {
        println!("Skipped agreement {id}: not the fee-collection agreement");
    }
    let Some(Transaction { id, details, .. }) = fee_requests.pop() else {
        println!("No parked fees found");
        return Ok(());
    };
    let TransactionDetails::GroupedParked {
        attached_transactions: links,
        ..
    } = details
    else {
        bail!("The fee-collection request {id} is not GroupedParked");
    };

    let batches = links.chunks(MAX_CONSUMED_LINKS);
    let count = batches.len();
    let mut result: Result<()> = Ok(());
    for (index, batch) in batches.enumerate() {
        let run = format!("agreement {id} on batch {} of {count}", index + 1);
        let payload = RAVEExecuteInputs {
            executor_inputs: json!({ "receiver": receiver.to_string() }),
            ea_id: id.clone().into(),
            links: batch.to_vec(),
            global_definition: global_definition.clone().into(),
            lane_definitions: vec![],
            strategy: GetStrategy::Network,
        };
        match agent.call::<_, IgnoredAny>("execute_rave", payload).await {
            Ok(_) => println!("Executed {run}"),
            Err(e) => {
                eprintln!("Failed to execute {run}: {e:#}");
                result = Err(e).context(format!("failed to execute {run}"));
            }
        }
    }

    result
}

async fn accept_collected_fees(
    agent: &impl Transactor,
    fees: &TransactionFeeCompute,
) -> Result<()> {
    let incoming: Vec<Transaction> = agent
        .call(
            "get_incoming_raves",
            ZomeFnInput::<Vec<Link>>::new(vec![], Some(false)),
        )
        .await?;
    let (collected, others): (Vec<_>, Vec<_>) = incoming.into_iter().partition(|rave| {
        matches!(&rave.details, TransactionDetails::RAVE { smart_agreement, .. }
            if fees.is_collection_agreement(&smart_agreement.clone().into()))
    });
    for Transaction { id, .. } in others {
        println!("Skipped RAVE {id}: not a fee collection");
    }
    if collected.is_empty() {
        println!("Nothing to accept");
    }
    let mut result: Result<()> = Ok(());
    for rave in collected {
        let payload = ReceiptInput {
            hash: rave.id.clone(),
            note: None,
        };
        match agent
            .call::<_, IgnoredAny>("create_receipt_from_rave", payload)
            .await
        {
            Ok(_) => println!("Accepted RAVE {}", rave.id),
            Err(e) => {
                eprintln!("RAVE {} failed to accept: {e:#}", rave.id);
                result = Err(e).context(format!("RAVE {} failed to accept", rave.id));
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use holochain_types::dna::ActionHash;
    use holochain_types::prelude::Timestamp;
    use rave_engine::types::{
        AgreementRequiredAction, Ledger, Payload, RAVEInput, RAVEInputHandler, RAVEOutput,
        TransactionType, UnitMap,
    };
    use serde::de::DeserializeOwned;
    use serde::Serialize;
    use std::cell::RefCell;
    use std::fmt::Debug;

    fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_32(vec![seed; 32])
    }

    fn agent(seed: u8) -> AgentPubKeyB64 {
        AgentPubKey::from_raw_32(vec![seed; 32]).into()
    }

    /// The agreement the fake's GlobalDefinition names as the fee-collection one.
    const FEE_AGREEMENT: u8 = 99;

    fn transaction(id: u8, tx_type: TransactionType, details: TransactionDetails) -> Transaction {
        Transaction {
            id: hash(id).into(),
            tx_type,
            amount: UnitMap::new(),
            fee: UnitMap::new(),
            counterparty: vec![],
            history: vec![],
            timestamp: Timestamp::from_micros(0),
            creator: agent(1),
            details,
        }
    }

    /// Request to execute the agreement with ID `ea_id`, `links` is its own attached parked spends.
    fn parked(ea_id: u8, links: Vec<Transaction>) -> Transaction {
        let details = TransactionDetails::GroupedParked {
            attached_transactions: links,
            required_action: AgreementRequiredAction::Execute,
        };
        transaction(ea_id, TransactionType::GroupedParked, details)
    }

    /// A parked notification whose only field this module reads is `id`.
    fn stub(id: u8) -> Transaction {
        let details = TransactionDetails::Commitment {
            proposal_hash: None,
            payload: Payload::None,
            ledger: Ledger::empty(),
            global_definition: hash(0).into(),
            lane_definitions: vec![],
        };
        transaction(id, TransactionType::Commitment, details)
    }

    fn rave(id: u8, agreement: u8) -> Transaction {
        let details = TransactionDetails::RAVE {
            total_amount: UnitMap::new(),
            spenders: vec![],
            receivers: vec![],
            code_template: hash(0).into(),
            smart_agreement: hash(agreement).into(),
            smart_agreement_title: String::new(),
            required_inputs: RAVEInput::new(RAVEInputHandler::new(), RAVEInputHandler::new()),
            output: RAVEOutput::default(),
            global_definition: hash(0).into(),
            lane_definitions: vec![],
            executed_timestamp: Timestamp::from_micros(0),
            required_action: AgreementRequiredAction::None,
        };
        transaction(id, TransactionType::RAVE, details)
    }

    struct Fake {
        receiver: AgentPubKeyB64,
        global: ActionHash,
        requests: Vec<Transaction>,
        incoming: Vec<Transaction>,
        failing: Vec<ActionHashB64>,
        executed: RefCell<Vec<ActionHashB64>>,
        executed_links: RefCell<Vec<Vec<ActionHashB64>>>,
        accepted: RefCell<Vec<ActionHashB64>>,
    }

    impl Fake {
        fn record(&self, log: &RefCell<Vec<ActionHashB64>>, id: ActionHashB64) -> Result<()> {
            log.borrow_mut().push(id.clone());
            if self.failing.contains(&id) {
                anyhow::bail!("{id} failed");
            }
            Ok(())
        }
    }

    impl Transactor for Fake {
        async fn call<I, O>(&self, fn_name: &str, input: I) -> Result<O>
        where
            I: Serialize + Debug,
            O: DeserializeOwned,
        {
            let value = match fn_name {
                "whoami" => {
                    let key: AgentPubKey = self.receiver.clone().into();
                    serde_json::to_value(key)?
                }
                "get_current_global_definition" => {
                    let mut global = crate::actions::extend_windows::tests::global(
                        Timestamp::from_micros(0),
                        Timestamp::from_micros(i64::MAX),
                    );
                    global.id = self.global.clone().into();
                    global
                        .system_rave_agreements
                        .compute_transaction_fee
                        .agreement = hash(FEE_AGREEMENT).into();
                    serde_json::to_value(global)?
                }
                "get_requests_to_execute_agreements" => serde_json::to_value(&self.requests)?,
                "get_incoming_raves" => serde_json::to_value(&self.incoming)?,
                "execute_rave" => {
                    let payload: RAVEExecuteInputs =
                        serde_json::from_value(serde_json::to_value(&input)?)?;
                    self.executed_links
                        .borrow_mut()
                        .push(payload.links.iter().map(|t| t.id.clone()).collect());
                    self.record(&self.executed, payload.ea_id.into())?;
                    serde_json::Value::Null
                }
                "create_receipt_from_rave" => {
                    let payload: ReceiptInput =
                        serde_json::from_value(serde_json::to_value(&input)?)?;
                    self.record(&self.accepted, payload.hash)?;
                    serde_json::Value::Null
                }
                other => panic!("{other} is not served"),
            };
            Ok(serde_json::from_value(value)?)
        }
    }

    fn fake(requests: Vec<Transaction>, incoming: Vec<Transaction>) -> Fake {
        Fake {
            receiver: agent(9),
            global: hash(50),
            requests,
            incoming,
            failing: vec![],
            executed: RefCell::default(),
            executed_links: RefCell::default(),
            accepted: RefCell::default(),
        }
    }

    fn ids(transactions: &[u8]) -> Vec<ActionHashB64> {
        transactions.iter().map(|id| hash(*id).into()).collect()
    }

    #[tokio::test]
    async fn collecting_nothing_executes_and_accepts_nothing() {
        let agent = fake(vec![], vec![]);
        collect_fees_inner(&agent)
            .await
            .expect("collecting nothing succeeds");
        assert!(agent.executed.take().is_empty());
        assert!(agent.accepted.take().is_empty());
    }

    #[tokio::test]
    async fn the_fee_collection_request_is_executed_then_only_fee_collection_raves_are_accepted() {
        let agent = fake(
            vec![parked(FEE_AGREEMENT, vec![stub(10)])],
            vec![rave(3, FEE_AGREEMENT), rave(4, 77)],
        );
        collect_fees_inner(&agent)
            .await
            .expect("the collection succeeds");
        assert_eq!(agent.executed.take(), ids(&[FEE_AGREEMENT]));
        assert_eq!(agent.accepted.take(), ids(&[3]));
    }

    #[tokio::test]
    async fn only_the_fee_collection_request_is_executed_with_its_own_links() {
        let agent = fake(
            vec![
                parked(FEE_AGREEMENT, vec![stub(10), stub(11)]),
                parked(77, vec![stub(20)]),
            ],
            vec![],
        );
        collect_fees_inner(&agent)
            .await
            .expect("the collection succeeds");
        assert_eq!(agent.executed.take(), ids(&[FEE_AGREEMENT]));
        assert_eq!(agent.executed_links.take(), vec![ids(&[10, 11])]);
    }

    #[tokio::test]
    async fn parked_fees_past_the_link_cap_are_executed_in_batches_that_are_each_tried() {
        let mut agent = fake(vec![parked(FEE_AGREEMENT, vec![stub(10); 257])], vec![]);
        agent.failing = ids(&[FEE_AGREEMENT]);
        assert!(collect_fees_inner(&agent).await.is_err());
        let batches: Vec<usize> = agent.executed_links.take().iter().map(Vec::len).collect();
        assert_eq!(batches, vec![256, 1]);
    }

    #[tokio::test]
    async fn a_failed_execution_does_not_stop_the_accept_phase_but_fails_the_run() {
        let mut agent = fake(
            vec![parked(FEE_AGREEMENT, vec![stub(10)])],
            vec![rave(3, FEE_AGREEMENT)],
        );
        agent.failing = ids(&[FEE_AGREEMENT]);
        assert!(
            collect_fees_inner(&agent).await.is_err(),
            "a failure still fails the run, even though the accept phase still ran"
        );
        assert_eq!(agent.executed.take(), ids(&[FEE_AGREEMENT]));
        assert_eq!(agent.accepted.take(), ids(&[3]));
    }

    #[tokio::test]
    async fn a_failed_accept_does_not_stop_the_rest_but_fails_the_run() {
        let mut agent = fake(vec![], vec![rave(3, FEE_AGREEMENT), rave(4, FEE_AGREEMENT)]);
        agent.failing = ids(&[3]);
        assert!(
            collect_fees_inner(&agent).await.is_err(),
            "a failure still fails the run, even though every item was tried"
        );
        assert_eq!(agent.accepted.take(), ids(&[3, 4]));
    }
}
