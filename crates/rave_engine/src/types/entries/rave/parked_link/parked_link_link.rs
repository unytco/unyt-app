use super::{LinkTypes, ParkedSpendData, UnitMap};
use crate::types::entries::PossibleParkedLinks;
use hdk::prelude::*;
use rmp_serde::decode;
use rmp_serde::encode;
use serde_json::Value;

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub enum ParkedLinkType {
    // the bool is used to indicate if the link is consumed
    ParkedData((ParkedData, bool)),
    // the spend link is alway a consumed link
    ParkedSpendBalance(ParkedSpendData),
    ParkedSpendCredit(ParkedSpendData),
}

impl ParkedLinkType {
    pub fn amount(&self) -> Option<UnitMap> {
        match self {
            ParkedLinkType::ParkedData((tag, _)) => tag.amount.clone(),
            ParkedLinkType::ParkedSpendBalance(tag) => Some(tag.amount.clone()),
            ParkedLinkType::ParkedSpendCredit(tag) => Some(tag.amount.clone()),
        }
    }
    pub fn ct_role_id(&self) -> String {
        match self {
            ParkedLinkType::ParkedData((tag, _)) => tag.ct_role_id.clone(),
            ParkedLinkType::ParkedSpendBalance(tag) => tag.ct_role_id.clone(),
            ParkedLinkType::ParkedSpendCredit(tag) => tag.ct_role_id.clone(),
        }
    }
    pub fn payload(&self) -> Value {
        match self {
            ParkedLinkType::ParkedData((tag, _)) => tag.payload.clone(),
            ParkedLinkType::ParkedSpendBalance(tag) => tag.payload.clone(),
            ParkedLinkType::ParkedSpendCredit(tag) => tag.payload.clone(),
        }
    }
    pub fn global_definition(&self) -> Option<ActionHash> {
        match self {
            ParkedLinkType::ParkedData((_, _)) => None,
            ParkedLinkType::ParkedSpendBalance(tag) => Some(tag.global_definition.clone()),
            ParkedLinkType::ParkedSpendCredit(tag) => Some(tag.global_definition.clone()),
        }
    }
    pub fn lane_definitions(&self) -> Vec<ActionHash> {
        match self {
            ParkedLinkType::ParkedData((_, _)) => vec![],
            ParkedLinkType::ParkedSpendBalance(tag) => tag.lane_definitions.clone(),
            ParkedLinkType::ParkedSpendCredit(tag) => tag.lane_definitions.clone(),
        }
    }
    pub fn new_balance(&self) -> Option<UnitMap> {
        match self {
            ParkedLinkType::ParkedData((_, _)) => None,
            ParkedLinkType::ParkedSpendBalance(tag) => Some(tag.new_balance.clone()),
            ParkedLinkType::ParkedSpendCredit(tag) => Some(tag.new_balance.clone()),
        }
    }
    pub fn fee(&self) -> Option<UnitMap> {
        match self {
            ParkedLinkType::ParkedData((_, _)) => None,
            ParkedLinkType::ParkedSpendBalance(tag) => Some(tag.fee.clone()),
            ParkedLinkType::ParkedSpendCredit(tag) => Some(tag.fee.clone()),
        }
    }
    pub fn fees_owed(&self) -> Option<UnitMap> {
        match self {
            ParkedLinkType::ParkedData((_, _)) => None,
            ParkedLinkType::ParkedSpendBalance(tag) => Some(tag.fees_owed.clone()),
            ParkedLinkType::ParkedSpendCredit(tag) => Some(tag.fees_owed.clone()),
        }
    }
    pub fn proposed_balance(&self) -> Option<UnitMap> {
        match self {
            ParkedLinkType::ParkedData((_, _)) => None,
            ParkedLinkType::ParkedSpendBalance(tag) => Some(tag.proposed_balance.clone()),
            ParkedLinkType::ParkedSpendCredit(tag) => Some(tag.proposed_balance.clone()),
        }
    }

    pub fn link_type(&self) -> LinkTypes {
        match self {
            ParkedLinkType::ParkedData((_, _)) => LinkTypes::ParkedData,
            ParkedLinkType::ParkedSpendBalance(_) => LinkTypes::ParkedSpendBalance,
            ParkedLinkType::ParkedSpendCredit(_) => LinkTypes::ParkedSpendCredit,
        }
    }
    pub fn link_tag(&self) -> ExternResult<LinkTag> {
        let payload = match self {
            ParkedLinkType::ParkedData(inner) => encode::to_vec(inner)
                .map_err(|e| wasm_error!(WasmErrorInner::Guest(e.to_string())))?,
            ParkedLinkType::ParkedSpendBalance(inner) => encode::to_vec(inner)
                .map_err(|e| wasm_error!(WasmErrorInner::Guest(e.to_string())))?,
            ParkedLinkType::ParkedSpendCredit(inner) => encode::to_vec(inner)
                .map_err(|e| wasm_error!(WasmErrorInner::Guest(e.to_string())))?,
        };
        Ok(LinkTag::new(payload))
    }
    pub fn from_create_link(link: &CreateLinkData) -> ExternResult<Self> {
        Self::inner_from_link(link.zome_index, link.link_type, link.tag.clone())
    }
    pub fn from_link(link: &Link) -> ExternResult<Self> {
        Self::inner_from_link(link.zome_index, link.link_type, link.tag.clone())
    }

    /// The parked link `link` creates, or `None` when its type is not a parked
    /// link's or its tag does not decode as that type's. Resolving the type asks
    /// the host, whose failure is an error, never a `None`, and so is a type out
    /// of range for its zome.
    pub fn declared_by(link: &CreateLinkData) -> ExternResult<Option<Self>> {
        Self::declared(link.zome_index, link.link_type, &link.tag)
    }

    pub(super) fn declared(
        zome_index: ZomeIndex,
        link_type: LinkType,
        tag: &LinkTag,
    ) -> ExternResult<Option<Self>> {
        let Some(link_type) = LinkTypes::from_type(zome_index, link_type)? else {
            return Ok(None);
        };
        Ok(Self::decode(link_type, tag).unwrap_or(None))
    }

    fn inner_from_link(
        zome_index: ZomeIndex,
        link_type: LinkType,
        tag: LinkTag,
    ) -> ExternResult<Self> {
        let resolved = LinkTypes::from_type(zome_index, link_type)?.ok_or_else(|| {
            wasm_error!(WasmErrorInner::Guest(format!(
                "Unknown ParkedLinkType: {}",
                *link_type
            )))
        })?;
        Self::decode(resolved, &tag)?.ok_or_else(|| {
            wasm_error!(WasmErrorInner::Guest(format!(
                "Unknown ParkedLinkType: {resolved:?}"
            )))
        })
    }

    /// `None` for a link type that is not a parked link's.
    fn decode(link_type: LinkTypes, tag: &LinkTag) -> ExternResult<Option<Self>> {
        let undecodable = |e: decode::Error| wasm_error!(WasmErrorInner::Guest(e.to_string()));
        Ok(Some(match link_type {
            LinkTypes::ParkedData => {
                ParkedLinkType::ParkedData(decode::from_slice(&tag.0).map_err(undecodable)?)
            }
            LinkTypes::ParkedSpendBalance => {
                ParkedLinkType::ParkedSpendBalance(decode::from_slice(&tag.0).map_err(undecodable)?)
            }
            LinkTypes::ParkedSpendCredit => {
                ParkedLinkType::ParkedSpendCredit(decode::from_slice(&tag.0).map_err(undecodable)?)
            }
            _ => return Ok(None),
        }))
    }
}

impl ParkedLinkType {
    pub fn is_consumed_link(&self) -> bool {
        self.kind().is_consumed()
    }

    pub fn kind(&self) -> PossibleParkedLinks {
        match self {
            ParkedLinkType::ParkedData((_, consumed)) => PossibleParkedLinks::ParkedData(*consumed),
            ParkedLinkType::ParkedSpendBalance(_) => PossibleParkedLinks::ParkedSpendBalance,
            ParkedLinkType::ParkedSpendCredit(_) => PossibleParkedLinks::ParkedSpendCredit,
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct ParkedData {
    pub ct_role_id: String,
    // optional since this tag can be used by any role
    // todo: do we need this?
    pub amount: Option<UnitMap>,
    pub payload: Value,
}
