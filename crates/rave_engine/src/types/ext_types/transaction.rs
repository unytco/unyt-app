use crate::types::*;
use hdi::prelude::*;
use hdk::prelude::Link;
use std::cmp::Reverse;
use std::str::FromStr;

/// Represents a transaction in the system that can be of various types (Spend, Invoice, Parked, etc.).
/// This type serves as a unified interface for handling different kinds of operations and their states.
///
/// The Transaction type encapsulates all necessary information about an operation including:
/// - Who initiated it (creator)
/// - Who is involved (spenders and receivers)
/// - What State the transaction is in
/// - Its current status and direction
/// - What actions are possible
/// - Specific details about the transaction type
///
/// This type is used throughout the system to represent and handle various operations
/// in a consistent way, regardless of their specific type or state.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct Transaction {
    /// Unique identifier for the transaction
    pub id: ActionHashB64,
    /// The type of transaction
    pub tx_type: TransactionType,
    /// Value involved in the transaction
    pub amount: UnitMap,
    /// What this transaction was charged, keyed by unit. Empty for every type that
    /// is never charged, such as a reject, a reclaim or a receipt.
    pub fee: UnitMap,
    /// List of other agents who are involved in this transaction
    pub counterparty: Vec<AgentPubKeyB64>,
    /// The specific history of the transaction
    pub history: Vec<Transaction>,
    /// Current status of the transaction
    // pub status: TransactionStatus,
    /// Direction of the transaction relative to the viewing agent
    // pub direction: TransactionDirection,
    /// When the transaction was created
    pub timestamp: Timestamp,
    /// The agent who created this transaction
    pub creator: AgentPubKeyB64,
    /// Detailed information specific to the transaction type
    pub details: TransactionDetails,
    // /// Actions that can be taken on this transaction
    // pub possible_action: TransactionPossibleActions,
}

/// Represents the different states of transactions that can exist in the system
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub enum TransactionType {
    Proposal,
    Commitment,
    Accept,
    Reject,
    Reclaim,
    Receipt,
    Parked,
    ParkedSpend,
    RAVE,
    GroupedParked,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum AgreementRequiredAction {
    /// Can accept a parked invoice that requires action
    AcceptPayingParkedInvoice,
    /// Can execute a parked transaction
    Execute,
    /// Can collect from a RAVE
    CollectFromRAVE,
    /// No actions available or needed
    None,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum TransactionDetails {
    Proposal {
        payload: Payload,
        ledger: Ledger,
        previous_proposal: Option<ActionHashB64>,
        global_definition: ActionHashB64,
        lane_definitions: Vec<ActionHashB64>,
    },
    Commitment {
        proposal_hash: Option<ActionHashB64>,
        payload: Payload,
        ledger: Ledger,
        global_definition: ActionHashB64,
        lane_definitions: Vec<ActionHashB64>,
    },
    // Currently called Accept
    Accept {
        payload: Payload,
        ledger: Ledger,
        global_definition: ActionHashB64,
        lane_definitions: Vec<ActionHashB64>,
    },
    Reject {
        rejected_hash: RejectHash,
        payload: Payload,
        ledger: Ledger,
    },
    Reclaim {
        reject: Reject,
        payload: Payload,
        ledger: Ledger,
    },
    Receipt {
        source: PaymentSource,
        payload: Payload,
        ledger: Ledger,
    },
    Parked {
        ea_id: ActionHashB64,
        smart_agreement_title: String,
        executor: AgentPubKeyB64,
        ct_role_id: String,
        role_display_name: String,
        attached_payload: serde_json::Value,
        consumed_link: bool,
    },
    ParkedSpend {
        is_parked_spend_credit: bool,
        ea_id: ActionHashB64,
        smart_agreement_title: String,
        spender: AgentPubKeyB64,
        executor: AgentPubKeyB64,
        ct_role_id: String,
        role_display_name: String,
        global_definition: ActionHashB64,
        lane_definitions: Vec<ActionHashB64>,
        new_balance: UnitMap,
        fees_owed: UnitMap,
        proposed_balance: UnitMap,
        attached_payload: serde_json::Value,
    },
    RAVE {
        total_amount: UnitMap,
        spenders: Vec<AgentPubKeyB64>,
        receivers: Vec<AgentPubKeyB64>,
        code_template: ActionHashB64,
        smart_agreement: ActionHashB64,
        smart_agreement_title: String,
        required_inputs: RAVEInput,
        output: RAVEOutput,
        global_definition: ActionHashB64,
        lane_definitions: Vec<ActionHashB64>,
        executed_timestamp: Timestamp,
        required_action: AgreementRequiredAction,
    },
    GroupedParked {
        attached_transactions: Vec<Transaction>,
        required_action: AgreementRequiredAction,
    },
}
impl Transaction {
    pub fn agents_to_notify(&self) -> Vec<AgentPubKey> {
        // We notify users that will also get a notificaiton links so that they can retirve
        // the notificaiton when the page refreshes or they were offline when the transaction was made
        match &self.details {
            TransactionDetails::Proposal { .. }
            | TransactionDetails::Commitment { .. }
            | TransactionDetails::Accept { .. }
            | TransactionDetails::Reject { .. }
            | TransactionDetails::Reclaim { .. }
            | TransactionDetails::Receipt { .. } => {
                // proposal is created by the counterparty so notity counterparty
                self.counterparty
                    .clone()
                    .into_iter()
                    .map(|c| c.into())
                    .collect()
            }
            TransactionDetails::ParkedSpend { executor, .. } => {
                // parked spend is created by the executor so notity spender
                vec![executor.clone().into()]
            }
            TransactionDetails::Parked {
                attached_payload, ..
            } => {
                // parked is created by the executor so notify receiver from payload
                if let Some(receiver_str) =
                    attached_payload.get("receiver").and_then(|v| v.as_str())
                {
                    if let Ok(receiver_key) = AgentPubKeyB64::from_str(receiver_str) {
                        vec![receiver_key.into()]
                    } else {
                        vec![]
                    }
                } else {
                    vec![]
                }
            }
            TransactionDetails::RAVE { receivers, .. } => {
                // rave is created by the spenders so notity receivers
                receivers.clone().iter().map(|r| r.clone().into()).collect()
            }
            _ => vec![],
        }
    }
}

/// Which transaction a record is comes from the entry-def slot its author
/// declared, not from which type its bytes happen to decode as. `ParkedLink`
/// occupies no entry-def slot because it is a `CreateLink`; its own declared
/// link type is what binds it, resolved by `ParkedLinkType::declared_by`.
impl TryFrom<&Record> for Transaction {
    type Error = WasmError;
    fn try_from(record: &Record) -> Result<Self, Self::Error> {
        if Proposal::is_declared_by(record.action()) {
            let proposal = Proposal::try_from(record)?;
            Self::from_proposal(
                record.action_address().clone().into(),
                record.action().author().clone().into(),
                &proposal,
            )
        } else if Commitment::is_declared_by(record.action()) {
            let commitment = Commitment::try_from(record)?;
            Self::from_commitment(
                record.action_address().clone().into(),
                record.action().author().clone().into(),
                &commitment,
            )
        } else if Accept::is_declared_by(record.action()) {
            let accept = Accept::try_from(record)?;
            Self::from_accept(
                record.action_address().clone().into(),
                record.action().author().clone().into(),
                &accept,
            )
        } else if Reject::is_declared_by(record.action()) {
            let reject = Reject::try_from(record)?;
            Self::from_reject(
                record.action_address().clone().into(),
                record.action().author().clone().into(),
                &reject,
            )
        } else if Reclaim::is_declared_by(record.action()) {
            let reclaim = Reclaim::try_from(record)?;
            Self::from_reclaim(
                record.action_address().clone().into(),
                record.action().author().clone().into(),
                &reclaim,
            )
        } else if Receipt::is_declared_by(record.action()) {
            let receipt = Receipt::try_from(record)?;
            Self::from_receipt(
                record.action_address().clone().into(),
                record.action().author().clone().into(),
                &receipt,
            )
        } else if let Some(parked) = ParkedLink::from_action(record.action())? {
            Self::from_parked(&parked, Some(record), None)
        } else if RAVE::is_declared_by(record.action()) {
            let rave = RAVE::try_from(record)?;
            Self::from_rave(
                record.action_address().clone().into(),
                record.action().author().clone().into(),
                record.action().timestamp(),
                &rave,
                None,
                AgreementRequiredAction::None,
            )
        } else {
            Err(wasm_error!("Not a type handled by the Transaction type"))
        }
    }
}

impl Transaction {
    pub fn from_proposal(
        action_hash: ActionHashB64,
        creator: AgentPubKeyB64,
        proposal: &Proposal,
        // record: &Record,
        // status: TransactionStatus,
    ) -> ExternResult<Self> {
        // let creator = record.action().author().clone().into();
        let counterparty = vec![proposal.counterparty.clone().into()];
        // let direction = match status {
        //     TransactionStatus::Actionable => TransactionDirection::Incoming,
        //     TransactionStatus::Pending => TransactionDirection::Outgoing,
        //     TransactionStatus::Completed => TransactionDirection::Outgoing, // should not be a reachable condition
        // };
        // let possible_action = match status {
        //     TransactionStatus::Actionable => TransactionPossibleActions::AcceptTx,
        //     TransactionStatus::Pending => TransactionPossibleActions::None,
        //     TransactionStatus::Completed => TransactionPossibleActions::None,
        // };
        let history = if let Some(previous_proposal_hash) = &proposal.previous_proposal_hash {
            let full_chain = ProposalHistory::get_full_chain_from_proposal(previous_proposal_hash)?;
            ProposalHistory::full_chain_into_transactions(full_chain)?
        } else {
            vec![]
        };

        Ok(Self {
            id: action_hash.clone(),
            tx_type: TransactionType::Proposal,
            amount: proposal.proposed_amount.clone(),
            fee: proposal.fee.clone(),
            counterparty,
            history,
            // status,
            // direction,
            timestamp: proposal.timestamp,
            creator,
            details: TransactionDetails::Proposal {
                payload: proposal.payload.clone(),
                ledger: proposal.ledger.clone(),
                previous_proposal: proposal.previous_proposal_hash.clone().map(|h| h.into()),
                global_definition: proposal.global_definition.clone().into(),
                lane_definitions: proposal
                    .lane_definitions
                    .clone()
                    .into_iter()
                    .map(|h| h.into())
                    .collect(),
            },
            // possible_action,
        })
    }

    pub fn from_commitment(
        action_hash: ActionHashB64,
        creator: AgentPubKeyB64,
        commitment: &Commitment,
        // record: &Record,
        // status: TransactionStatus,
    ) -> ExternResult<Self> {
        // let creator = record.action().author().clone().into();
        let counterparty = vec![commitment.counterparty.clone().into()];
        // let direction = match status {
        //     TransactionStatus::Actionable => TransactionDirection::Incoming,
        //     TransactionStatus::Pending => TransactionDirection::Outgoing,
        //     TransactionStatus::Completed => TransactionDirection::Unknown, // should not be a reachable condition
        // };
        // let possible_action = match status {
        //     TransactionStatus::Actionable => TransactionPossibleActions::AcceptTx,
        //     TransactionStatus::Pending => TransactionPossibleActions::None,
        //     TransactionStatus::Completed => TransactionPossibleActions::None,
        // };
        let history = if let Some(proposal_hash) = &commitment.proposal {
            let full_chain = ProposalHistory::get_full_chain_from_proposal(proposal_hash)?;
            ProposalHistory::full_chain_into_transactions(full_chain)?
        } else {
            // Direct commitment (no proposal) -- no negotiation history
            vec![]
        };
        Ok(Self {
            id: action_hash.clone(),
            tx_type: TransactionType::Commitment,
            amount: commitment.committed_amount.clone(),
            fee: commitment.fee.clone(),
            counterparty,
            history,
            // status,
            // direction,
            timestamp: commitment.timestamp,
            creator,
            details: TransactionDetails::Commitment {
                proposal_hash: commitment.proposal.clone().map(|h| h.into()),
                payload: commitment.payload.clone(),
                ledger: commitment.ledger.clone(),
                global_definition: commitment.global_definition.clone().into(),
                lane_definitions: commitment
                    .lane_definitions
                    .clone()
                    .into_iter()
                    .map(|h| h.into())
                    .collect(),
            },
            // possible_action,
        })
    }
    pub fn from_accept(
        action_hash: ActionHashB64,
        creator: AgentPubKeyB64,
        accept: &Accept,
        // record: &Record,
        // status: TransactionStatus,
    ) -> ExternResult<Self> {
        // let creator = record.action().author().clone().into();
        let counterparty = vec![accept.counterparty.clone().into()];
        // let direction = match status {
        //     TransactionStatus::Actionable => TransactionDirection::Incoming,
        //     TransactionStatus::Pending => TransactionDirection::Outgoing,
        //     TransactionStatus::Completed => TransactionDirection::Unknown, // should not be a reachable condition
        // };
        // let possible_action = match status {
        //     TransactionStatus::Actionable => TransactionPossibleActions::AcceptTx,
        //     TransactionStatus::Pending => TransactionPossibleActions::None,
        //     TransactionStatus::Completed => TransactionPossibleActions::None,
        // };
        let history = CommitmentHistory::get_history_from_commitment(&accept.commitment)?;
        let history = TxStateManager::Accept(history);

        Ok(Self {
            id: action_hash.clone(),
            tx_type: TransactionType::Accept,
            amount: accept.accepted_amount.clone(),
            fee: accept.fee.clone(),
            counterparty,
            history: history.into_transactions()?,
            // status,
            // direction,
            timestamp: accept.timestamp,
            creator,
            details: TransactionDetails::Accept {
                payload: accept.payload.clone(),
                ledger: accept.ledger.clone(),
                global_definition: accept.global_definition.clone().into(),
                lane_definitions: accept
                    .lane_definitions
                    .clone()
                    .into_iter()
                    .map(|h| h.into())
                    .collect(),
            },
            // possible_action,
        })
    }

    pub fn from_reject(
        action_hash: ActionHashB64,
        creator: AgentPubKeyB64,
        reject: &Reject,
        // record: &Record,
        // status: TransactionStatus,
    ) -> ExternResult<Self> {
        // let creator = record.action().author().clone().into();
        // let direction = match status {
        //     TransactionStatus::Actionable => TransactionDirection::Incoming,
        //     TransactionStatus::Pending => TransactionDirection::Outgoing,
        //     TransactionStatus::Completed => TransactionDirection::Unknown, // should not be a reachable condition
        // };
        // let possible_action = match status {
        //     TransactionStatus::Actionable => TransactionPossibleActions::AcceptTx,
        //     TransactionStatus::Pending => TransactionPossibleActions::None,
        //     TransactionStatus::Completed => TransactionPossibleActions::None,
        // };
        let history = match &reject.hash {
            RejectHash::Proposal(hash) => NegHistory::get_history_from_proposal(hash)?,
            RejectHash::Commitment(hash) => NegHistory::get_history_from_commitment(hash)?,
        };
        Ok(Self {
            id: action_hash.clone(),
            tx_type: TransactionType::Reject,
            amount: history.amount(),
            fee: UnitMap::new(),
            counterparty: vec![history.counterparty().into()],
            history: TxStateManager::Reject(history).into_transactions()?,
            // status,
            // direction,
            timestamp: reject.timestamp,
            creator,
            details: TransactionDetails::Reject {
                rejected_hash: reject.hash.clone(),
                payload: reject.payload.clone(),
                ledger: reject.ledger.clone(),
            },
            // possible_action,
        })
    }

    pub fn from_reclaim(
        action_hash: ActionHashB64,
        creator: AgentPubKeyB64,
        reclaim: &Reclaim,
        // record: &Record,
        // status: TransactionStatus,
    ) -> ExternResult<Self> {
        // let creator = record.action().author().clone().into();
        // let direction = match status {
        //     TransactionStatus::Actionable => TransactionDirection::Incoming,
        //     TransactionStatus::Pending => TransactionDirection::Outgoing,
        //     TransactionStatus::Completed => TransactionDirection::Unknown, // should not be a reachable condition
        // };
        // let possible_action = match status {
        //     TransactionStatus::Actionable => TransactionPossibleActions::AcceptTx,
        //     TransactionStatus::Pending => TransactionPossibleActions::None,
        //     TransactionStatus::Completed => TransactionPossibleActions::None,
        // };
        let (reject, reject_author) = Reject::must_get(&reclaim.rejection)?;
        let proposal_history = reject.get_history()?;
        let counterparty = match &proposal_history {
            NegHistory::Proposal(ph) => ph.current_proposal.data.counterparty.clone().into(),
            NegHistory::Commitment(ch) => ch.commitment.data.counterparty.clone().into(),
        };

        let mut history =
            TxStateManager::Reclaim((reclaim.rejection.clone(), proposal_history.clone()))
                .into_transactions()?;
        let reject_tx = Self::from_reject(
            reclaim.rejection.clone().into(),
            reject_author.into(),
            &reject,
        )?;
        history.push(reject_tx);
        history.sort_by_key(|tx| Reverse(tx.timestamp));

        Ok(Self {
            id: action_hash.clone(),
            tx_type: TransactionType::Reclaim,
            amount: proposal_history.amount(),
            fee: UnitMap::new(),
            counterparty: vec![counterparty],
            history,
            // status,
            // direction,
            timestamp: reclaim.timestamp,
            creator,
            details: TransactionDetails::Reclaim {
                reject,
                payload: reclaim.payload.clone(),
                ledger: reclaim.ledger.clone(),
            },
            // possible_action,
        })
    }

    pub fn from_receipt(
        action_hash: ActionHashB64,
        creator: AgentPubKeyB64,
        receipt: &Receipt,
        // record: &Record,
        // status: TransactionStatus,
    ) -> ExternResult<Self> {
        // let creator = record.action().author().clone().into();
        let counterparty = receipt.counterparty.clone();
        // let direction = match status {
        //     TransactionStatus::Actionable => TransactionDirection::Incoming,
        //     TransactionStatus::Pending => TransactionDirection::Outgoing,
        //     TransactionStatus::Completed => TransactionDirection::Unknown, // should not be a reachable condition
        // };
        // let possible_action = match status {
        //     TransactionStatus::Actionable => TransactionPossibleActions::AcceptTx,
        //     TransactionStatus::Pending => TransactionPossibleActions::None,
        //     TransactionStatus::Completed => TransactionPossibleActions::None,
        // };

        let history = match &receipt.source {
            PaymentSource::Accept(hash) => {
                TxStateManager::AcceptReceipt(AcceptHistory::get_history(&hash.clone().into())?)
            }
            PaymentSource::ExecutionInstance(hash) => TxStateManager::RAVEReceipt(
                ExecutionInstanceHistory::get_history(&hash.clone().into())?,
            ),
        };

        Ok(Self {
            id: action_hash.clone(),
            tx_type: TransactionType::Receipt,
            amount: receipt.receipt_amount.clone(),
            fee: UnitMap::new(),
            counterparty: counterparty.into_iter().map(|c| c.into()).collect(),
            history: history.into_transactions()?,
            // status,
            // direction,
            timestamp: receipt.timestamp,
            creator,
            details: TransactionDetails::Receipt {
                payload: receipt.payload.clone(),
                ledger: receipt.ledger.clone(),
                source: receipt.source.clone(),
            },
            // possible_action,
        })
    }

    pub fn from_parked(
        parked: &ParkedLink,
        record: Option<&Record>,
        link: Option<&Link>,
        // status: TransactionStatus,
    ) -> ExternResult<Self> {
        let creator: AgentPubKeyB64 = if let Some(record) = record {
            record.action().author().clone().into()
        } else if let Some(link) = link {
            link.author.clone().into()
        } else {
            crate::trace!("No record or link provided");
            return Err(wasm_error!("No record or link provided"));
        };
        let timestamp = if let Some(record) = record {
            record.action().timestamp()
        } else if let Some(link) = link {
            link.timestamp
        } else {
            crate::trace!("No record or link provided");
            return Err(wasm_error!("No record or link provided"));
        };
        let id = if let Some(record) = record {
            record.action_address().clone().into()
        } else if let Some(link) = link {
            link.create_link_hash.clone().into()
        } else {
            crate::trace!("No record or link provided");
            return Err(wasm_error!("No record or link provided"));
        };
        // let direction = match status {
        //     TransactionStatus::Actionable => TransactionDirection::Incoming,
        //     TransactionStatus::Pending => TransactionDirection::Outgoing,
        //     TransactionStatus::Completed => TransactionDirection::Outgoing, // should not be a reachable condition
        // };

        let smart_agreement = SmartAgreement::must_get(&parked.ea_id)?;

        let (tx_type, history, mut spenders, mut receivers, details) = if parked.tag_type_spend() {
            (
                TransactionType::ParkedSpend,
                TxStateManager::ParkedLink {
                    amount: parked.amount().unwrap_or_default(),
                    agreement: parked.ea_id.clone(),
                },
                vec![creator.clone()],
                vec![],
                TransactionDetails::ParkedSpend {
                    is_parked_spend_credit: parked.is_parked_spend_credit(),
                    ea_id: parked.ea_id.clone().into(),
                    smart_agreement_title: smart_agreement.clone().title,
                    spender: creator.clone(),
                    executor: parked.executor.clone().into(),
                    ct_role_id: parked.get_ct_role_id(),
                    role_display_name: smart_agreement
                        .roles
                        .iter()
                        .find(|r| r.ct_role_id == parked.get_ct_role_id())
                        .map(|r| r.display_name.clone())
                        .unwrap_or_default(),
                    global_definition: parked
                        .parked_link_type
                        .global_definition()
                        .map(|h| h.into())
                        .ok_or(wasm_error!("Global definition not found"))?,
                    lane_definitions: parked
                        .parked_link_type
                        .lane_definitions()
                        .into_iter()
                        .map(|h| h.into())
                        .collect(),
                    new_balance: parked.parked_link_type.new_balance().unwrap_or_default(),
                    fees_owed: parked.parked_link_type.fees_owed().unwrap_or_default(),
                    proposed_balance: parked
                        .parked_link_type
                        .proposed_balance()
                        .unwrap_or_default(),
                    attached_payload: parked.parked_link_type.payload(),
                },
            )
        } else {
            let smart_agreement = SmartAgreement::must_get(&parked.ea_id)?;
            (
                TransactionType::Parked,
                TxStateManager::ParkedLink {
                    amount: parked.amount().unwrap_or_default(),
                    agreement: parked.ea_id.clone(),
                },
                vec![],
                vec![],
                TransactionDetails::Parked {
                    ea_id: parked.ea_id.clone().into(),
                    smart_agreement_title: smart_agreement.clone().title,
                    executor: parked.executor.clone().into(),
                    ct_role_id: parked.get_ct_role_id(),
                    role_display_name: smart_agreement
                        .roles
                        .iter()
                        .find(|r| r.ct_role_id == parked.get_ct_role_id())
                        .map(|r| r.display_name.clone())
                        .unwrap_or_default(),
                    attached_payload: parked.parked_link_type.payload(),
                    consumed_link: parked.is_consumed_link(),
                },
            )
        };
        // let possible_action = match status {
        //     TransactionStatus::Actionable => match tx_state {
        //         TransactionState::Parked => TransactionPossibleActions::AcceptPayingParkedInvoice,
        //         TransactionState::ParkedSpend => TransactionPossibleActions::Execute,
        //         _ => unreachable!(),
        //     },
        //     TransactionStatus::Pending => TransactionPossibleActions::None,
        //     TransactionStatus::Completed => TransactionPossibleActions::None,
        // };
        // remove duplicates
        spenders.sort();
        spenders.dedup();
        // remove duplicates
        receivers.sort();
        receivers.dedup();
        let counterparty = spenders
            .clone()
            .into_iter()
            .chain(receivers.clone())
            .collect();
        Ok(Self {
            id,
            tx_type,
            amount: parked.amount().unwrap_or_default(),
            fee: parked.parked_link_type.fee().unwrap_or_default(),
            counterparty,
            history: history.into_transactions()?,
            // status,
            // direction,
            timestamp,
            creator,
            details,
            // possible_action,
        })
    }

    pub fn from_rave(
        action_hash: ActionHashB64,
        creator: AgentPubKeyB64,
        timestamp: Timestamp,
        rave: &RAVE,
        // record: &Record,
        // status: TransactionStatus,
        specific_receiver: Option<AgentPubKeyB64>,
        required_action: AgreementRequiredAction,
    ) -> ExternResult<Self> {
        // let direction = match status {
        //     TransactionStatus::Actionable => TransactionDirection::Incoming,
        //     TransactionStatus::Pending => TransactionDirection::Outgoing,
        //     TransactionStatus::Completed => TransactionDirection::Outgoing, // should not be a reachable condition
        // };
        // let possible_action = match status {
        //     TransactionStatus::Actionable => TransactionPossibleActions::CollectFromRAVE,
        //     TransactionStatus::Pending => TransactionPossibleActions::None,
        //     TransactionStatus::Completed => TransactionPossibleActions::None,
        // };
        let (amount, spenders) = if let Some(receiver) = specific_receiver {
            rave.get_amount(&receiver)?
        } else {
            (rave.get_total_amount()?, rave.get_all_spenders()?)
        };
        let counterparty = spenders
            .clone()
            .into_iter()
            .chain(rave.get_receivers())
            .collect();
        Ok(Self {
            id: action_hash.clone(),
            tx_type: TransactionType::RAVE,
            amount,
            fee: UnitMap::new(),
            counterparty,
            // status,
            // direction,
            timestamp,
            history: vec![],
            creator,
            details: TransactionDetails::RAVE {
                total_amount: rave.get_total_amount()?,
                spenders,
                receivers: rave.get_receivers(),
                code_template: rave.code_template.clone().into(),
                smart_agreement: rave.smart_agreement.clone().into(),
                smart_agreement_title: SmartAgreement::must_get(&rave.smart_agreement)?.title,
                required_inputs: *rave.required_inputs.clone(),
                output: *rave.output.clone(),
                global_definition: rave.global_definition.clone().into(),
                lane_definitions: rave
                    .lane_definitions
                    .clone()
                    .into_iter()
                    .map(|h| h.into())
                    .collect(),
                executed_timestamp: rave.executed_timestamp,
                required_action,
            },
            // possible_action,
        })
    }
    pub fn from_grouped_parked(
        grouped_parked: Vec<Transaction>,
        required_action: AgreementRequiredAction,
        // _possible_action: TransactionPossibleActions,
    ) -> ExternResult<Self> {
        if grouped_parked.is_empty() {
            return Err(wasm_error!("No grouped parked transactions"));
        }
        // get the ea_id from the first transaction
        let ea_id = if let TransactionDetails::Parked { ea_id, .. } = &grouped_parked[0].details {
            ea_id.clone()
        } else if let TransactionDetails::ParkedSpend { ea_id, .. } = &grouped_parked[0].details {
            ea_id.clone()
        } else {
            return Err(wasm_error!("First transaction is not a parked transaction"));
        };

        // sum the amount of the transactions parked and parked spend
        let total_amount = grouped_parked.iter().map(|t| t.amount.clone()).collect();
        let total_amount = UnitMap::sum_vec(total_amount)?;

        // flattern counterparty and remove duplicates
        let mut counterparty: Vec<AgentPubKeyB64> = grouped_parked
            .iter()
            .flat_map(|t| t.counterparty.clone())
            .collect();
        // remove duplicates
        counterparty.sort();
        counterparty.dedup();
        // get last timestamp from the transactions
        let timestamp = grouped_parked
            .iter()
            .map(|t| t.timestamp)
            .max()
            .unwrap_or(grouped_parked[0].timestamp);
        Ok(Self {
            id: ea_id,
            tx_type: TransactionType::GroupedParked,
            amount: total_amount.clone(),
            // A group is a container, not a charge: each parked spend inside it
            // states its own fee.
            fee: UnitMap::new(),
            counterparty,
            history: vec![],
            // status: TransactionStatus::Actionable,
            // direction: TransactionDirection::Incoming,
            timestamp,
            creator: grouped_parked[0].creator.clone(),
            details: TransactionDetails::GroupedParked {
                attached_transactions: grouped_parked,
                required_action,
                // invoiced_amount,
                // spent_amount,
            },
            // possible_action,
        })
    }
}
