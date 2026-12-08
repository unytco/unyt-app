use crate::types::entries::{find_interaction, TxSource};
use crate::types::{common::Payload, units::UnitMap, Ledger, LinkTypes, Transaction, TxTrait};
use hdk::prelude::*;

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct ProposalInput {
    pub counterparty: AgentPubKeyB64,
    pub amount: UnitMap,
    pub note: Option<String>,
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>,
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct CounterProposalInput {
    pub previous_proposal: ActionHashB64,
    pub amount: UnitMap,
    pub note: Option<String>,
}

#[hdk_entry_helper]
#[derive(Clone, PartialEq, Eq)]
pub struct Proposal {
    pub proposed_amount: UnitMap, // Positive/negative values indicate bidirectional flow
    pub counterparty: AgentPubKey, // The other agent in the negotiation
    pub payload: Payload,         // Optional note/JSON/YAML
    pub timestamp: Timestamp,
    pub previous_proposal_hash: Option<ActionHash>, // Reference to previous proposal if counter-offer
    // Balance tracking using extended Ledger
    pub ledger: Ledger, // Complete ledger state after this proposal (includes proposed_balance)
    /// What this entry's own amount was charged. No `serde` default: an entry that
    /// defaulted to empty would be refused, not degraded.
    pub fee: UnitMap,
    pub global_definition: ActionHash, // For fee calculation and validation
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>, // For credit checks
}
crate::tx_wrapper!(ProposalWrapper, Proposal, proposed_amount, from_proposal);

impl TxTrait for Proposal {
    /// Create the tag
    fn link_tag() -> LinkTag {
        /// A easy way to create the proposal info tag
        const TAG: &[u8; 3] = b"b/p";
        LinkTag::new(*TAG)
    }
    fn link_type() -> LinkTypes {
        LinkTypes::ProposalNotification
    }
    fn counterparty(&self) -> ExternResult<AgentPubKey> {
        Ok(self.counterparty.clone())
    }
    fn amount(&self) -> ExternResult<UnitMap> {
        Ok(self.proposed_amount.clone())
    }
}

impl ProposalWrapper {
    /// The record on `agent_activity` that answered this proposal, if any: the
    /// commitment to it, the counter-proposal over it, or its Reject.
    pub fn is_interacted_with<'a>(&self, agent_activity: &'a [Record]) -> Option<&'a Record> {
        find_interaction(agent_activity, &TxSource::Proposal(self.id.clone().into()))
    }
}
