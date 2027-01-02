use super::Transactor;
use anyhow::{anyhow, Result};
use holochain_types::dna::{ActionHash, AgentPubKey};
use holochain_types::prelude::{Action, Record, SignedActionHashed};
use rave_engine::reserve::Counted;
use rave_engine::types::entries::DeclaredEntryType;
use rave_engine::types::{Commitment, PaymentSource, Receipt, Reclaim, Reject, RejectHash, RAVE};
use std::fmt::Debug;

/// The author of `commitment`, and what the allowance counts below it on that
/// author's chain, read down to the first action.
pub(super) async fn counted_below(
    agent: &impl Transactor,
    commitment: &ActionHash,
) -> Result<(AgentPubKey, Vec<Counted>)> {
    let committed = action(agent, commitment).await?;
    let mut counted = Vec::new();
    let mut below = committed.prev_action().cloned();
    while let Some(hash) = below {
        let action = action(agent, &hash).await?;
        if let Some(found) = count(agent, hash, &action).await? {
            counted.push(found);
        }
        below = action.prev_action().cloned();
    }
    Ok((committed.author().clone(), counted))
}

async fn action(agent: &impl Transactor, hash: &ActionHash) -> Result<Action> {
    let signed: SignedActionHashed = agent.call("hdk_must_get_action", hash.clone()).await?;
    Ok(signed.action().clone())
}

async fn entry<T>(agent: &impl Transactor, hash: &ActionHash) -> Result<T>
where
    T: DeclaredEntryType + TryFrom<Record>,
    T::Error: Debug,
{
    let record: Record = agent
        .call("hdk_must_get_valid_record", hash.clone())
        .await?;
    T::ensure_declared_by(&record).map_err(|e| anyhow!("{e:?}"))?;
    T::try_from(record).map_err(|e| anyhow!("reading {hash}: {e:?}"))
}

async fn count(
    agent: &impl Transactor,
    hash: ActionHash,
    action: &Action,
) -> Result<Option<Counted>> {
    if Commitment::is_declared_by(action) {
        let commitment: Commitment = entry(agent, &hash).await?;
        return Ok(Some(Counted::Commitment {
            id: hash,
            counterparty: commitment.counterparty,
            amount: commitment.committed_amount,
        }));
    }
    if Receipt::is_declared_by(action) {
        let receipt: Receipt = entry(agent, &hash).await?;
        let PaymentSource::ExecutionInstance(run) = receipt.source else {
            return Ok(None);
        };
        let run: RAVE = entry(agent, &run.into()).await?;
        return Ok(Some(Counted::RunReceipt {
            agreement: run.smart_agreement,
            funders: receipt.counterparty,
            amount: receipt.receipt_amount,
        }));
    }
    if Reclaim::is_declared_by(action) {
        let reclaim: Reclaim = entry(agent, &hash).await?;
        let reject: Reject = entry(agent, &reclaim.rejection).await?;
        return Ok(match reject.hash {
            RejectHash::Commitment(commitment) => Some(Counted::Reclaim { commitment }),
            RejectHash::Proposal(_) => None,
        });
    }
    Ok(None)
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::tests::{agent, at, created_after, hash, reserver};
    use super::*;
    use anyhow::Context;
    use holochain_types::prelude::{Entry, ExternIO, RecordEntry};
    use rave_engine::reserve::ApprovedList;
    use rave_engine::types::entries::DataBlobExt;
    use rave_engine::types::{Ledger, Payload, RAVEInput, RAVEInputHandler, RAVEOutput, UnitMap};
    use serde::de::DeserializeOwned;
    use serde::Serialize;
    use std::cell::RefCell;
    use std::collections::HashMap;

    /// Serves records, actions and the list's blob, failing a blob read made as
    /// the first call.
    #[derive(Default)]
    pub(crate) struct Reads {
        pub(crate) records: HashMap<ActionHash, Record>,
        pub(crate) list: ApprovedList,
        pub(crate) asked: RefCell<Vec<(String, ActionHash)>>,
    }

    impl Transactor for Reads {
        async fn call<I, O>(&self, fn_name: &str, input: I) -> Result<O>
        where
            I: Serialize + Debug,
            O: DeserializeOwned,
        {
            let hash: ActionHash = ExternIO::encode(input)?.decode()?;
            let asked = self.asked.borrow().len();
            self.asked
                .borrow_mut()
                .push((fn_name.to_string(), hash.clone()));
            let record = || self.records.get(&hash).context("no such record");
            let output = match fn_name {
                "hdk_must_get_action" => ExternIO::encode(record()?.signed_action()),
                "hdk_must_get_valid_record" => ExternIO::encode(record()?),
                "get_data_blob" if asked == 0 => anyhow::bail!("not gossiped yet"),
                "get_data_blob" => {
                    ExternIO::encode(DataBlobExt::from(self.list.blob()?, hash, at(0), agent(1)))
                }
                other => panic!("{other} is not served"),
            }?;
            Ok(rmp_serde::from_slice(&output.0)?)
        }
    }

    #[tokio::test]
    async fn the_author_chain_counts_run_receipts_commitments_and_reclaims_reading_only_those_as_records(
    ) {
        let mut records = HashMap::new();
        let mut keep = |record: Record| {
            let hash = record.action_address().clone();
            records.insert(hash.clone(), record);
            hash
        };
        let present = |entry: Entry| RecordEntry::Present(entry);
        let run = keep(created_after(
            None,
            RAVE::ENTRY_DEF_INDEX.0,
            at(1),
            present(
                Entry::try_from(RAVE {
                    code_template: hash(41),
                    smart_agreement: hash(50),
                    required_inputs: Box::new(RAVEInput::new(
                        RAVEInputHandler::new(),
                        RAVEInputHandler::new(),
                    )),
                    output: Box::new(RAVEOutput::default()),
                    global_definition: hash(42),
                    lane_definitions: vec![],
                    executed_timestamp: at(1),
                })
                .unwrap(),
            ),
        ));
        let receipt = |source, hf: &str| {
            present(
                Entry::try_from(Receipt {
                    source,
                    receipt_amount: UnitMap::from(vec![(0, hf)]),
                    counterparty: vec![agent(2).into()],
                    payload: Payload::None,
                    ledger: Ledger::empty(),
                    timestamp: at(2),
                })
                .unwrap(),
            )
        };
        let commitment = |hf: &str| {
            let paid = format!("-{hf}");
            present(
                Entry::try_from(Commitment {
                    proposal: None,
                    committed_amount: UnitMap::from(vec![(0, paid.as_str()), (1, hf)]),
                    fee: UnitMap::new(),
                    counterparty: reserver(),
                    payload: Payload::None,
                    ledger: Ledger::empty(),
                    timestamp: at(3),
                    global_definition: hash(42),
                    lane_definitions: vec![],
                })
                .unwrap(),
            )
        };

        let unrelated = keep(created_after(None, 0, at(1), RecordEntry::NA));
        let paid = keep(created_after(
            Some(unrelated.clone()),
            Receipt::ENTRY_DEF_INDEX.0,
            at(2),
            receipt(PaymentSource::ExecutionInstance(run.clone().into()), "4"),
        ));
        let accepted = keep(created_after(
            Some(paid.clone()),
            Receipt::ENTRY_DEF_INDEX.0,
            at(2),
            receipt(PaymentSource::Accept(hash(60).into()), "9"),
        ));
        let rejected = keep(created_after(
            Some(accepted.clone()),
            Commitment::ENTRY_DEF_INDEX.0,
            at(3),
            commitment("1"),
        ));
        let reject = keep(created_after(
            None,
            Reject::ENTRY_DEF_INDEX.0,
            at(4),
            present(
                Entry::try_from(Reject {
                    hash: RejectHash::Commitment(rejected.clone()),
                    payload: Payload::None,
                    timestamp: at(4),
                    ledger: Ledger::empty(),
                })
                .unwrap(),
            ),
        ));
        let reclaimed = keep(created_after(
            Some(rejected.clone()),
            Reclaim::ENTRY_DEF_INDEX.0,
            at(5),
            present(
                Entry::try_from(Reclaim {
                    rejection: reject.clone(),
                    payload: Payload::None,
                    timestamp: at(5),
                    ledger: Ledger::empty(),
                })
                .unwrap(),
            ),
        ));
        let deciding = keep(created_after(
            Some(reclaimed.clone()),
            Commitment::ENTRY_DEF_INDEX.0,
            at(6),
            commitment("2"),
        ));
        let reads = Reads {
            records,
            ..Reads::default()
        };

        assert_eq!(
            counted_below(&reads, &deciding).await.unwrap(),
            (
                agent(1).into(),
                vec![
                    Counted::Reclaim {
                        commitment: rejected.clone()
                    },
                    Counted::Commitment {
                        id: rejected.clone(),
                        counterparty: reserver(),
                        amount: UnitMap::from(vec![(0, "-1"), (1, "1")]),
                    },
                    Counted::RunReceipt {
                        agreement: hash(50),
                        funders: vec![agent(2).into()],
                        amount: UnitMap::from(vec![(0, "4")]),
                    },
                ]
            )
        );
        let read_as_records: Vec<ActionHash> = reads
            .asked
            .take()
            .into_iter()
            .filter(|(call, _)| call == "hdk_must_get_valid_record")
            .map(|(_, hash)| hash)
            .collect();
        assert_eq!(
            read_as_records,
            vec![reclaimed, reject, rejected, accepted, paid, run]
        );
    }
}
