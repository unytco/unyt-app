use crate::types::entries::{find_interaction, TxSource};
use crate::types::{common::Payload, Ledger, LinkTypes, Transaction, TxTrait, UnitMap};
use hdk::prelude::*;

#[hdk_entry_helper]
#[derive(Clone, PartialEq, Eq)]
pub struct Commitment {
    pub proposal: Option<ActionHash>, // The proposal being agreed to
    pub committed_amount: UnitMap, // (if its a fee payment (i.e fees_owed is 0) then amount must equal prev fees_owed)
    /// What this entry's own amount was charged. No `serde` default: an entry that
    /// defaulted to empty would be refused, not degraded.
    pub fee: UnitMap,
    pub counterparty: AgentPubKey,
    pub payload: Payload, // Optional note
    // Balance tracking using extended Ledger
    pub ledger: Ledger, // Complete ledger state at agreement (validates commitment is maintained)
    pub timestamp: Timestamp,
    pub global_definition: ActionHash, // this is the global definition use on execution for validation
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>, // this is the Lane definition use on execution for validation
}

crate::tx_wrapper!(
    CommitmentWrapper,
    Commitment,
    committed_amount,
    from_commitment
);

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct CommitmentInput {
    pub counterparty: AgentPubKeyB64,
    pub amount: UnitMap,
    pub note: Option<String>,
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>,
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct CommitmentToProposalInput {
    pub proposal: ActionHashB64,
    pub note: Option<String>,
}

impl CommitmentWrapper {
    /// The record on `agent_activity` that answered this commitment, if any:
    /// its Accept or its Reject.
    pub fn is_interacted_with<'a>(&self, agent_activity: &'a [Record]) -> Option<&'a Record> {
        find_interaction(
            agent_activity,
            &TxSource::Commitment(self.id.clone().into()),
        )
    }
}
impl TxTrait for Commitment {
    /// Create the tag
    fn link_tag() -> LinkTag {
        /// A easy way to create the commitment info tag
        const TAG: &[u8; 14] = b"neg/commitment";
        LinkTag::new(*TAG)
    }
    fn link_type() -> LinkTypes {
        LinkTypes::CommitmentNotification
    }
    fn counterparty(&self) -> ExternResult<AgentPubKey> {
        Ok(self.counterparty.clone())
    }
    fn amount(&self) -> ExternResult<UnitMap> {
        Ok(self.committed_amount.clone())
    }
}
