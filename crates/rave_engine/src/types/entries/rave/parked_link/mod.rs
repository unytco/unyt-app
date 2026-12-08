pub mod parked_spend_data;
use crate::types::{LinkTypes, Transaction, TransactionDetails, UnitMap};
use hdk::prelude::*;
pub use parked_spend_data::*;
use serde_json::Value;
mod parked_link_link;
pub use parked_link_link::*;

/// This is the input for creating a parked link
/// This is used to create a parked link from the transactor
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct CreateParkedLinkInput {
    pub ea_id: ActionHash,             // base
    pub executor: Option<AgentPubKey>, // target
    pub parked_link_type: ParkedLinkType,
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct ParkedLink {
    pub id: ActionHashB64,     // action hash of the link
    pub timestamp: Timestamp,  // timestamp of the link
    pub ea_id: ActionHash,     // base
    pub executor: AgentPubKey, // target
    pub creator: AgentPubKey,  // link author
    pub parked_link_type: ParkedLinkType,
}

impl TryFrom<Transaction> for ParkedLink {
    type Error = WasmError;

    fn try_from(value: Transaction) -> Result<Self, Self::Error> {
        match value.details {
            TransactionDetails::Parked {
                ea_id,
                smart_agreement_title: _,
                executor,
                ct_role_id,
                role_display_name: _,
                attached_payload,
                consumed_link,
            } => Ok(ParkedLink {
                id: value.id,
                timestamp: value.timestamp,
                ea_id: ea_id.into(),
                executor: executor.into(),
                creator: value.creator.into(),
                parked_link_type: ParkedLinkType::ParkedData((
                    ParkedData {
                        ct_role_id,
                        amount: Some(value.amount),
                        payload: attached_payload.clone(),
                    },
                    consumed_link,
                )),
            }),
            TransactionDetails::ParkedSpend {
                is_parked_spend_credit,
                ea_id,
                smart_agreement_title: _,
                spender: _,
                executor,
                ct_role_id,
                role_display_name: _,
                global_definition,
                lane_definitions,
                new_balance,
                proposed_balance,
                fees_owed,
                attached_payload,
            } => {
                let details = ParkedSpendData {
                    ct_role_id,
                    amount: value.amount,
                    fee: value.fee,
                    payload: attached_payload,
                    global_definition: global_definition.into(),
                    lane_definitions: lane_definitions.into_iter().map(|h| h.into()).collect(),
                    new_balance,
                    carry_forward_units: crate::types::CarryForwardUnits::new(),
                    proposed_balance,
                    fees_owed,
                };
                Ok(ParkedLink {
                    id: value.id,
                    timestamp: value.timestamp,
                    ea_id: ea_id.into(),
                    executor: executor.into(),
                    creator: value.creator.into(),
                    parked_link_type: if is_parked_spend_credit {
                        ParkedLinkType::ParkedSpendCredit(details)
                    } else {
                        ParkedLinkType::ParkedSpendBalance(details)
                    },
                })
            }

            _ => Err(wasm_error!("Cannot convert Transaction to ParkedLink")),
        }
    }
}

impl ParkedLink {
    pub fn is_consumed_link(&self) -> bool {
        self.parked_link_type.is_consumed_link()
    }
    pub fn tag_type_spend(&self) -> bool {
        matches!(
            self.parked_link_type,
            ParkedLinkType::ParkedSpendBalance(_) | ParkedLinkType::ParkedSpendCredit(_)
        )
    }
    pub fn is_parked_spend_credit(&self) -> bool {
        matches!(self.parked_link_type, ParkedLinkType::ParkedSpendCredit(_))
    }
    pub fn amount(&self) -> Option<UnitMap> {
        match &self.parked_link_type {
            ParkedLinkType::ParkedData((tag, _)) => tag.amount.clone(),
            ParkedLinkType::ParkedSpendBalance(tag) => Some(tag.amount.clone()),
            ParkedLinkType::ParkedSpendCredit(tag) => Some(tag.amount.clone()),
        }
    }
    /// gets the ParkedInvoice base on the known hash
    pub fn must_get(hash: &ActionHash) -> ExternResult<Self> {
        let entry = hdi::prelude::must_get_valid_record(hash.to_owned())?;
        Self::try_from(&entry)
    }
    pub fn must_get_with_record(hash: &ActionHash) -> ExternResult<(Self, Record)> {
        let record = hdi::prelude::must_get_valid_record(hash.to_owned())?;
        Ok((Self::try_from(&record)?, record))
    }
    pub fn link_type(&self) -> LinkTypes {
        match self.parked_link_type {
            ParkedLinkType::ParkedData((_, _)) => LinkTypes::ParkedData,
            ParkedLinkType::ParkedSpendBalance(_) => LinkTypes::ParkedSpendBalance,
            ParkedLinkType::ParkedSpendCredit(_) => LinkTypes::ParkedSpendCredit,
        }
    }
    pub fn get_ct_role_id(&self) -> String {
        match &self.parked_link_type {
            ParkedLinkType::ParkedData((tag, _)) => tag.ct_role_id.clone(),
            ParkedLinkType::ParkedSpendBalance(tag) => tag.ct_role_id.clone(),
            ParkedLinkType::ParkedSpendCredit(tag) => tag.ct_role_id.clone(),
        }
    }

    pub fn is_parked_data_link(&self) -> bool {
        matches!(self.parked_link_type, ParkedLinkType::ParkedData((_, _)))
    }
    pub fn is_parked_spend_balance_link(&self) -> bool {
        matches!(self.parked_link_type, ParkedLinkType::ParkedSpendBalance(_))
    }
    pub fn is_parked_spend_credit_link(&self) -> bool {
        matches!(self.parked_link_type, ParkedLinkType::ParkedSpendCredit(_))
    }
    pub fn filter_by_role(parked_links: &Vec<(Self, Link)>, ct_role_id: &str) -> Vec<(Self, Link)> {
        let mut filtered_parked_links = Vec::new();
        for link in parked_links {
            let (parked_link, _) = link;
            if parked_link.get_ct_role_id() == ct_role_id {
                filtered_parked_links.push(link.clone());
            }
        }
        filtered_parked_links
    }
    /// The payload is author supplied and the derived names are legitimate
    /// input names, so answering from the payload first would let it shadow the
    /// amount, balances and definition the link itself carries.
    pub fn get_input_for_key(&self, key: &str) -> ExternResult<Value> {
        let from_payload = |payload: &Value| {
            payload
                .get(key)
                .cloned()
                .ok_or_else(|| wasm_error!(bounded_format!("Key not found in payload: '{key}'")))
        };
        match &self.parked_link_type {
            ParkedLinkType::ParkedData((tag, _)) => {
                if key == format!("{}_allocations_invoice", self.get_ct_role_id()) {
                    Ok(serde_json::json!({
                        "amount": tag.amount.clone().unwrap_or_else(UnitMap::new),
                        "source": self.id.clone().to_string(),
                    }))
                } else if key == "amount" {
                    Ok(tag.amount.clone().unwrap_or_else(UnitMap::new).to_value())
                } else {
                    from_payload(&tag.payload)
                }
            }
            ParkedLinkType::ParkedSpendBalance(tag) | ParkedLinkType::ParkedSpendCredit(tag) => {
                if key == format!("{}_allocations", self.get_ct_role_id()) {
                    Ok(serde_json::json!({
                        "amount": tag.amount,
                        "source": self.id.clone().to_string(),
                    }))
                } else if key == "amount" {
                    Ok(tag.amount.to_value())
                } else if key == "new_balance" {
                    Ok(tag.new_balance.to_value())
                } else if key == "fees_owed" {
                    Ok(tag.fees_owed.to_value())
                } else if key == "global_definition" {
                    Ok(tag.global_definition.to_string().into())
                } else {
                    from_payload(&tag.payload)
                }
            }
        }
    }
}

impl TryFrom<&Record> for ParkedLink {
    type Error = WasmError;
    fn try_from(record: &Record) -> Result<Self, Self::Error> {
        Self::try_from(record.action())
    }
}

impl TryFrom<Record> for ParkedLink {
    type Error = WasmError;
    fn try_from(record: Record) -> Result<Self, Self::Error> {
        Self::try_from(&record)
    }
}

impl ParkedLink {
    /// The parked link `action` creates, or `None` when it creates none. Both
    /// halves of the action are read: the link fields from
    /// `ActionData::CreateLink`, `timestamp` and `author` from the header, and
    /// the id from the hash of the whole action. Resolving the link type asks
    /// the host, whose failure is an error, never a `None`, and so is a type
    /// out of range for its zome.
    pub fn from_action(action: &Action) -> ExternResult<Option<Self>> {
        let ActionData::CreateLink(create_link) = &action.data else {
            return Ok(None);
        };
        let Some(parked_link_type) = ParkedLinkType::declared_by(create_link)? else {
            return Ok(None);
        };
        let (Ok(ea_id), Ok(executor)) = (
            ActionHash::try_from(create_link.base_address.clone()),
            AgentPubKey::try_from(create_link.target_address.clone()),
        ) else {
            return Ok(None);
        };
        Ok(Some(Self {
            id: hash_action(action.clone())?.into(),
            timestamp: action.timestamp(),
            ea_id,
            executor,
            creator: action.author().clone(),
            parked_link_type,
        }))
    }

    /// The parked link `link` is, or `None` when it is none. Resolving the link
    /// type asks the host, whose failure is an error, never a `None`, and so is
    /// a type out of range for its zome.
    pub fn from_link(link: &Link) -> ExternResult<Option<Self>> {
        let Some(parked_link_type) =
            ParkedLinkType::declared(link.zome_index, link.link_type, &link.tag)?
        else {
            return Ok(None);
        };
        let (Ok(ea_id), Ok(executor)) = (
            ActionHash::try_from(link.base.clone()),
            AgentPubKey::try_from(link.target.clone()),
        ) else {
            return Ok(None);
        };
        Ok(Some(Self {
            id: link.create_link_hash.clone().into(),
            timestamp: link.timestamp,
            ea_id,
            executor,
            creator: link.author.clone(),
            parked_link_type,
        }))
    }
}

fn not_parked() -> WasmError {
    wasm_error!(WasmErrorInner::Guest(
        "Link is not of type ParkedLink".to_string()
    ))
}

impl TryFrom<&Action> for ParkedLink {
    type Error = WasmError;
    fn try_from(action: &Action) -> Result<Self, Self::Error> {
        Self::from_action(action)?.ok_or_else(not_parked)
    }
}

impl TryFrom<&Link> for ParkedLink {
    type Error = WasmError;
    fn try_from(link: &Link) -> Result<Self, Self::Error> {
        Self::from_link(link)?.ok_or_else(not_parked)
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub enum ParkedLinkStanding {
    Parked(Box<Transaction>),
    Unparked,
    NotAParkedLink,
    NotHeld,
}

#[cfg(test)]
mod try_from_action_tests {
    //! `ea_id` and `executor` both come from same-typed link fields, so transposing
    //! them still compiles — the fixtures use distinct sentinel hashes so that the
    //! swap fails here.

    use super::*;
    use ::hdk::hdk::set_hdk;
    use ::hdk::prelude::MockHdkT;

    const LINK_TYPE_COUNT: u8 = LinkTypes::len();

    /// A link carries its type's positional ordinal on the wire; `LinkTypes::iter()`
    /// yields the variants in declaration order.
    fn parked_data_link_index() -> u8 {
        LinkTypes::iter()
            .position(|lt| lt == LinkTypes::ParkedData)
            .expect("ParkedData is a LinkTypes variant") as u8
    }

    /// `LinkTypes::from_type` resolves the scoped link type via `zome_info`, so a
    /// unit test has to supply one covering the whole enum.
    fn set_zome_info() {
        let zome_types = ScopedZomeTypesSet {
            entries: ScopedZomeTypes(vec![]),
            links: ScopedZomeTypes(vec![(
                ZomeIndex(0),
                (0..LINK_TYPE_COUNT).map(LinkType).collect::<Vec<_>>(),
            )]),
        };
        let mut mock = MockHdkT::new();
        mock.expect_zome_info().returning(move |_| {
            Ok(ZomeInfo {
                name: "test".to_string().into(),
                id: 0u8.into(),
                properties: SerializedBytes::default(),
                entry_defs: EntryDefs(Default::default()),
                extern_fns: Default::default(),
                zome_types: zome_types.clone(),
            })
        });
        set_hdk(mock);
    }

    fn parked_data_type() -> ParkedLinkType {
        ParkedLinkType::ParkedData((
            ParkedData {
                ct_role_id: "role".to_string(),
                amount: None,
                payload: serde_json::Value::Null,
            },
            false,
        ))
    }

    fn create_link_action(author: AgentPubKey, timestamp: Timestamp, tag: LinkTag) -> Action {
        Action {
            header: ActionHeader {
                author,
                timestamp,
                action_seq: 3,
                prev_action: Some(ActionHash::from_raw_36(vec![9; 36])),
            },
            data: ActionData::CreateLink(CreateLinkData {
                base_address: ActionHash::from_raw_36(vec![1; 36]).into(),
                target_address: AgentPubKey::from_raw_36(vec![2; 36]).into(),
                zome_index: ZomeIndex(0),
                link_type: LinkType(parked_data_link_index()),
                tag,
            }),
        }
    }

    #[test]
    fn maps_header_fields_from_header_and_link_fields_from_data() {
        set_zome_info();
        let author = AgentPubKey::from_raw_36(vec![7; 36]);
        let timestamp = Timestamp::from_micros(1_234);
        let action = create_link_action(
            author.clone(),
            timestamp,
            parked_data_type().link_tag().expect("encode tag"),
        );

        let parked = ParkedLink::try_from(&action).expect("valid ParkedLink");

        assert_eq!(parked.creator, author, "creator must come from the header");
        assert_eq!(
            parked.timestamp, timestamp,
            "timestamp must come from the header"
        );
        // The link's base is the agreement, its target the executor.
        assert_eq!(parked.ea_id, ActionHash::from_raw_36(vec![1; 36]));
        assert_eq!(parked.executor, AgentPubKey::from_raw_36(vec![2; 36]));
        assert_eq!(
            ActionHash::from(parked.id),
            hash_action(action.clone()).expect("hash action")
        );
        assert_eq!(parked.parked_link_type, parked_data_type());
    }

    fn zome_info_fails() {
        let mut mock = MockHdkT::new();
        mock.expect_zome_info()
            .returning(|_| Err(crate::test_errors::host_error()));
        set_hdk(mock);
    }

    fn assert_host_error<T: std::fmt::Debug>(result: ExternResult<T>) {
        let error = result.expect_err("the link type could not be resolved");
        assert!(
            crate::prelude::is_deferrable_host_error(&error),
            "a host failure must stay a host error, got {error:?}"
        );
    }

    /// A host that cannot resolve the link type has not said the action is not
    /// a parked link, so the caller retries rather than reaching a verdict.
    #[test]
    fn a_host_that_cannot_resolve_the_link_type_is_a_host_error() {
        zome_info_fails();
        let action = create_link_action(
            AgentPubKey::from_raw_36(vec![7; 36]),
            Timestamp::from_micros(0),
            parked_data_type().link_tag().expect("encode tag"),
        );
        let link = Link {
            author: action.author().clone(),
            base: ActionHash::from_raw_36(vec![1; 36]).into(),
            target: AgentPubKey::from_raw_36(vec![2; 36]).into(),
            timestamp: action.timestamp(),
            zome_index: ZomeIndex(0),
            link_type: LinkType(parked_data_link_index()),
            tag: parked_data_type().link_tag().expect("encode tag"),
            create_link_hash: ActionHash::from_raw_36(vec![3; 36]),
        };
        let record = Record::new(
            SignedActionHashed::with_presigned(
                ActionHashed::from_content_sync(action.clone()),
                Signature([0; 64]),
            ),
            RecordEntry::NA,
        );

        assert_host_error(ParkedLink::try_from(&action));
        assert_host_error(ParkedLink::try_from(&link));
        assert_host_error(ParkedLink::from_action(&action));
        assert_host_error(ParkedLink::from_link(&link));
        assert_host_error(crate::types::Ledger::calculate_from(&[record]));
    }

    #[test]
    fn rejects_a_non_create_link_action() {
        set_zome_info();
        let action = Action {
            header: ActionHeader {
                author: AgentPubKey::from_raw_36(vec![7; 36]),
                timestamp: Timestamp::from_micros(0),
                action_seq: 1,
                prev_action: Some(ActionHash::from_raw_36(vec![0; 36])),
            },
            data: ActionData::Create(CreateData {
                entry_type: EntryType::AgentPubKey,
                entry_hash: EntryHash::from_raw_36(vec![0; 36]),
            }),
        };

        assert!(ParkedLink::try_from(&action).is_err());
    }

    #[test]
    fn rejects_a_create_link_whose_tag_is_not_a_parked_link() {
        set_zome_info();
        let action = create_link_action(
            AgentPubKey::from_raw_36(vec![7; 36]),
            Timestamp::from_micros(0),
            LinkTag(vec![0xff; 4]),
        );

        assert!(ParkedLink::try_from(&action).is_err());
    }
}
