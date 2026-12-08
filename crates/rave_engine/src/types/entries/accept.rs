use crate::types::entries::{find_interaction, TxSource};
use crate::types::{common::Payload, Ledger, LinkTypes, Transaction, TxTrait, UnitMap};
use hdk::prelude::*;

#[hdk_entry_helper]
#[derive(Clone, PartialEq, Eq)]
pub struct Accept {
    // this is similar to the Commitment entry
    pub commitment: ActionHash, // The commitment being accepted (required)
    pub accepted_amount: UnitMap, // The amount being accepted (both deductible and incoming)
    /// What this entry's own amount was charged. No `serde` default: an entry that
    /// defaulted to empty would be refused, not degraded.
    pub fee: UnitMap,
    pub counterparty: AgentPubKey,
    pub payload: Payload, // Optional note
    // Balance tracking using extended Ledger
    pub ledger: Ledger, // Complete ledger state at acceptance
    pub timestamp: Timestamp,
    pub global_definition: ActionHash, // this is the global definition use on execution for validation
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>, // this is the Lane definition use on execution for validation
}
crate::tx_wrapper!(AcceptWrapper, Accept, accepted_amount, from_accept);

impl AcceptWrapper {
    pub fn is_interacted_with<'a>(&self, agent_activity: &'a [Record]) -> Option<&'a Record> {
        find_interaction(agent_activity, &TxSource::Accept(self.id.clone().into()))
    }
}
impl TxTrait for Accept {
    /// Create the tag
    fn link_tag() -> LinkTag {
        /// A easy way to create the accept info tag
        const TAG: &[u8; 3] = b"n/a";
        LinkTag::new(*TAG)
    }
    fn link_type() -> LinkTypes {
        LinkTypes::AcceptNotification
    }
    fn counterparty(&self) -> ExternResult<AgentPubKey> {
        Ok(self.counterparty.clone())
    }
    fn amount(&self) -> ExternResult<UnitMap> {
        Ok(self.accepted_amount.clone())
    }
}

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct AcceptInput {
    pub commitment: ActionHashB64,
    pub note: Option<String>,
}
