use crate::types::entries::DeclaredEntryType;
use crate::types::{
    common::Payload, Commitment, Ledger, LinkTypes, NegHistory, Proposal, TxTrait, UnitMap,
};
use hdk::prelude::*;

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct RejectInput {
    pub proposal: ActionHashB64,
    pub note: Option<String>,
}

#[hdk_entry_helper]
#[derive(Clone, PartialEq, Eq)]
pub struct Reject {
    pub hash: RejectHash, // The proposal being rejected
    pub payload: Payload, // Optional reason/note
    pub timestamp: Timestamp,
    // Always present - represents ledger state at rejection
    pub ledger: Ledger, // Ledger state after rejection
}
#[derive(Serialize, Deserialize, Debug, SerializedBytes, Clone, PartialEq, Eq)]
pub enum RejectHash {
    Proposal(ActionHash),
    Commitment(ActionHash),
}

impl RejectHash {
    pub fn hash(&self) -> ActionHash {
        match self {
            Self::Proposal(hash) | Self::Commitment(hash) => hash.clone(),
        }
    }
}

impl Reject {
    pub fn get_history(&self) -> ExternResult<NegHistory> {
        // check if you can get a proposal history from the proposal hash
        match &self.hash {
            RejectHash::Proposal(hash) => NegHistory::get_history_from_proposal(hash),
            RejectHash::Commitment(hash) => NegHistory::get_history_from_commitment(hash),
        }
    }
}
impl TxTrait for Reject {
    fn link_tag() -> LinkTag {
        /// A easy way to create the reject info tag
        const TAG: &[u8; 4] = b"t/rj";
        LinkTag::new(*TAG)
    }
    fn link_type() -> LinkTypes {
        LinkTypes::RejectNotification
    }
    fn counterparty(&self) -> ExternResult<AgentPubKey> {
        let counterparty = match &self.hash {
            RejectHash::Proposal(hash) => Proposal::must_get(hash)?.1,
            RejectHash::Commitment(hash) => Commitment::must_get(hash)?.1,
        };
        Ok(counterparty)
    }
    fn amount(&self) -> ExternResult<UnitMap> {
        match &self.hash {
            RejectHash::Proposal(hash) => {
                let (proposal, _) = Proposal::must_get(hash)?;
                proposal.amount()
            }
            RejectHash::Commitment(hash) => {
                let (commitment, _) = Commitment::must_get(hash)?;
                commitment.amount()
            }
        }
    }
}

// Reject doesn't have an amount field, so we'll create a custom wrapper
// But we can still use the macro pattern for consistency
#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq, Eq)]
pub struct RejectWrapper {
    pub id: ActionHashB64,
    pub author: AgentPubKeyB64,
    pub timestamp: Timestamp,
    pub data: Reject,
}

impl RejectWrapper {
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        let entry = Reject::must_get_record(hash)?;
        let reject = Reject::try_from(entry.clone())?;
        Ok(Self {
            id: entry.action_address().clone().into(),
            author: entry.action().author().clone().into(),
            timestamp: entry.action().timestamp(),
            data: reject,
        })
    }
}

impl TryFrom<&Record> for RejectWrapper {
    type Error = WasmError;
    fn try_from(record: &Record) -> Result<Self, Self::Error> {
        Reject::ensure_declared_by(record)?;
        let reject = Reject::try_from(record.clone())?;
        Ok(Self {
            id: record.action_address().clone().into(),
            author: record.action().author().clone().into(),
            timestamp: record.action().timestamp(),
            data: reject,
        })
    }
}

#[cfg(test)]
mod tx_propagation_tests {
    //! Phase 1 regression: `Reject::amount` and `Reject::counterparty` must
    //! propagate a failed fetch from the underlying `must_get_*` host
    //! call instead of swallowing it (the previous implementation defaulted
    //! to `UnitMap::new()` on error). With the Phase 1 fix, the error
    //! variant flows verbatim out through `?`.

    use super::*;
    use crate::test_errors::host_short_circuit;
    use crate::types::common::Payload;
    use crate::types::Ledger;
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;

    fn dummy_reject(hash: ActionHash) -> Reject {
        Reject {
            hash: RejectHash::Proposal(hash),
            payload: Payload::default(),
            timestamp: Timestamp::from_micros(0),
            ledger: Ledger::empty(),
        }
    }

    #[test]
    fn amount_propagates_host_short_circuit() {
        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record()
            .returning(|_| Err(host_short_circuit()));
        set_hdk(mock);

        let reject = dummy_reject(ActionHash::from_raw_36(vec![1; 36]));
        match reject.amount() {
            Err(e) => assert!(
                matches!(e.error, WasmErrorInner::HostShortCircuit(_)),
                "expected the short circuit verbatim, got {:?}",
                e
            ),
            other => panic!("expected Err(HostShortCircuit), got {:?}", other),
        }
    }

    #[test]
    fn counterparty_propagates_host_short_circuit() {
        let mut mock = MockHdkT::new();
        mock.expect_must_get_valid_record()
            .returning(|_| Err(host_short_circuit()));
        set_hdk(mock);

        let reject = dummy_reject(ActionHash::from_raw_36(vec![2; 36]));
        match reject.counterparty() {
            Err(e) => assert!(
                matches!(e.error, WasmErrorInner::HostShortCircuit(_)),
                "expected the short circuit verbatim, got {:?}",
                e
            ),
            other => panic!("expected Err(HostShortCircuit), got {:?}", other),
        }
    }
}
