use hdk::prelude::*;
use rave_engine::{trace, warn};
use transactor_integrity::prelude::{AgreementRequiredAction, Transaction, TransactionType, RAVE};

#[hdk_extern(infallible)]
pub fn post_commit(committed_actions: Vec<SignedActionHashed>) {
    trace!("***Triggered Post Commit***");

    if let Ok(records) = committed(&committed_actions).inspect_err(|e| {
        warn!(
            "SIGNAL: Failed to read the committed records | error={:?}",
            e
        );
    }) {
        for record in records {
            if let Ok(tx) = Transaction::try_from(&record) {
                let agents = tx.agents_to_notify();
                if tx.tx_type == TransactionType::RAVE {
                    if let Ok(rave) = RAVE::try_from(&record) {
                        for agent in agents {
                            if let Ok(per_receiver_tx) = Transaction::from_rave(
                                record.action_address().clone().into(),
                                record.action().author().clone().into(),
                                record.action().timestamp(),
                                &rave,
                                Some(agent.clone().into()),
                                AgreementRequiredAction::CollectFromRAVE,
                            ) {
                                send_signal(
                                    SignalPayload::Tx(Box::new(per_receiver_tx)),
                                    vec![agent],
                                )
                                .unwrap_or_else(|e| {
                                    warn!("SIGNAL: Failed to send RAVE signal | error={:?}", e);
                                });
                            }
                        }
                    }
                } else {
                    send_signal(SignalPayload::Tx(Box::new(tx.clone())), agents).unwrap_or_else(
                        |e| {
                            warn!("SIGNAL: Failed to send transaction signal | error={:?}", e);
                        },
                    );
                }
            }
        }
    }
}

/// The records of `actions`, read from the span of the chain they were
/// committed to.
fn committed(actions: &[SignedActionHashed]) -> ExternResult<Vec<Record>> {
    let seqs = actions.iter().map(|action| action.action().action_seq());
    let (Some(low), Some(high)) = (seqs.clone().min(), seqs.max()) else {
        return Ok(Vec::new());
    };
    let span = ChainQueryFilter::new()
        .sequence_range(ChainQueryFilterRange::ActionSeqRange(low, high))
        .include_entries(true);
    Ok(query(span)?
        .into_iter()
        .filter(|record| {
            actions
                .iter()
                .any(|action| action.action_address() == record.action_address())
        })
        .collect())
}

#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone)]
#[serde(tag = "signal_name", content = "signal_payload")]
pub enum SignalPayload {
    Tx(Box<Transaction>),
}

pub fn send_signal(payload: SignalPayload, to: Vec<AgentPubKey>) -> ExternResult<()> {
    trace!(
        "Sending remote signal for transaction {:?} to agent {:?}",
        payload,
        to
    );
    if let Ok(payload) = ExternIO::encode(payload) {
        send_remote_signal(payload, to)
    } else {
        Err(wasm_error!("Failed to encode signal payload"))
    }
}
#[hdk_extern]
fn recv_remote_signal(signal: ExternIO) -> ExternResult<()> {
    if let Ok(sig) = signal.decode::<SignalPayload>() {
        trace!("***Received remote signal for transaction {:?}***", sig);
        signal_listener(sig)
    } else {
        Err(wasm_error!("Failed to decode signal payload"))
    }
}

fn signal_listener(action: SignalPayload) -> ExternResult<()> {
    // debug!("Received remote signal for {:?}", action);
    match action {
        SignalPayload::Tx(tx) => {
            emit_signal(tx)?;
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::agent;
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use rave_engine::test_support::chain::{serve_own_chain, TestChain};

    /// What a commit of two actions on top of `history` old ones reads back.
    fn committed_after(history: usize) -> (usize, (usize, usize)) {
        let mut chain = TestChain::new(agent(1));
        chain.fill(history, Timestamp::from_micros(1));
        chain.fill(2, Timestamp::from_micros(2));
        let actions: Vec<SignedActionHashed> = chain.records()[chain.len() - 2..]
            .iter()
            .map(|record| record.signed_action().clone())
            .collect();
        let mut mock = MockHdkT::new();
        let reads = serve_own_chain(&mut mock, chain);
        set_hdk(mock);
        let records = committed(&actions).expect("the committed records");
        (records.len(), reads.queries())
    }

    #[test]
    fn post_commit_reads_only_what_was_committed() {
        assert_eq!(committed_after(10), (2, (1, 2)));
        assert_eq!(committed_after(10_000), (2, (1, 2)));
    }
}
