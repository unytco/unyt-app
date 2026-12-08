use hdi::prelude::*;
use rave_engine::helper_fn::{ChainSource, ChainWalk};
use rave_engine::types::*;
use rave_engine::{trace, warn};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use zfuel::fuel::ZFuel;

#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
pub struct TxProcessor {
    pub state: TxStateManager,
    pub amount: UnitMap, // Positive/negative values indicate bidirectional flow
    /// The fee the entry states it was charged, checked against this peer's own
    /// recomputation the way `amount` is.
    pub fee: UnitMap,
    // pub counterparty: AgentPubKey, // The other agent in the negotiation
    pub payload: Payload, // Optional note/JSON/YAML
    pub timestamp: Timestamp,
    // pub previous_proposal: Option<ActionHash>, // Reference to previous proposal if counter-offer
    // Balance tracking using extended Ledger
    pub ledger: Ledger, // Complete ledger state after this proposal (includes proposed_balance)
    pub global_definition: ActionHash, // For fee calculation and validation
    #[serde(default)]
    pub lane_definitions: Vec<ActionHash>, // For credit checks
    pub executor: Option<AgentPubKey>, // For fee collection
}

impl TryFrom<&TypedAction<CreateLinkData>> for TxProcessor {
    type Error = WasmError;

    fn try_from(create_link: &TypedAction<CreateLinkData>) -> Result<Self, Self::Error> {
        if let Some(ParkedLinkType::ParkedSpendCredit(tag))
        | Some(ParkedLinkType::ParkedSpendBalance(tag)) =
            ParkedLinkType::declared_by(create_link)?
        {
            return Ok(Self {
                state: TxStateManager::ParkedLink {
                    amount: tag.amount.clone(),
                    // The link's base is the agreement it is parked against.
                    agreement: ActionHash::try_from(create_link.base_address.clone())
                        .map_err(|e| wasm_error!(e))?,
                },
                timestamp: create_link.timestamp(),
                ledger: Ledger {
                    balance: tag.new_balance,
                    carry_forward_units: tag.carry_forward_units,
                    fees_owed: tag.fees_owed,
                    proposed_balance: tag.proposed_balance,
                },
                executor: Some(
                    AgentPubKey::try_from(create_link.target_address.clone())
                        .map_err(|e| wasm_error!(e))?,
                ),
                amount: tag.amount,
                fee: tag.fee,
                payload: Payload::None,
                global_definition: tag.global_definition,
                lane_definitions: tag.lane_definitions,
            });
        }

        Err(wasm_error!(WasmErrorInner::Guest(
            "Link is not a valid ParkedLink with ParkedSpendData".to_string()
        )))
    }
}

impl TryFrom<Proposal> for TxProcessor {
    type Error = WasmError;
    fn try_from(p: Proposal) -> Result<Self, Self::Error> {
        let amount = p.amount()?;
        match &p.previous_proposal_hash {
            Some(pph) => {
                let history = ProposalHistory::get_history_from_proposal(pph)?;
                Ok(Self {
                    state: TxStateManager::CounterProposal(amount.clone(), history),
                    amount,
                    fee: p.fee.clone(),
                    // counterparty: p.counterparty,
                    payload: p.payload.clone(),
                    timestamp: p.timestamp,
                    // previous_proposal: Some(pph.clone()),
                    ledger: p.ledger.clone(),
                    global_definition: p.global_definition.clone(),
                    lane_definitions: p.lane_definitions.clone(),
                    executor: None,
                })
            }
            _ => Ok(Self {
                state: TxStateManager::InitialProposal(amount.clone()),
                amount,
                fee: p.fee,
                // counterparty: p.counterparty,
                payload: p.payload,
                timestamp: p.timestamp,
                // previous_proposal: None,
                ledger: p.ledger,
                global_definition: p.global_definition,
                lane_definitions: p.lane_definitions,
                executor: None,
            }),
        }
    }
}
impl TryFrom<Commitment> for TxProcessor {
    type Error = WasmError;
    fn try_from(c: Commitment) -> Result<Self, Self::Error> {
        let amount = c.amount()?;
        let history = if let Some(proposal) = &c.proposal {
            let history = ProposalHistory::get_history_from_proposal(proposal)?;
            CH::CommitmentToProposal(history)
        } else {
            CH::DirectCommitment(amount.clone())
        };
        // we are committing the the previous proposal,
        // so if we are putting it through the same processor we need
        // to inverse the signs because we need to process the amount we see it as
        Ok(Self {
            state: TxStateManager::Commitment(history),
            amount,
            fee: c.fee,
            // counterparty: c.counterparty,
            payload: c.payload,
            timestamp: c.timestamp,
            // previous_proposal: c.proposal,
            ledger: c.ledger,
            global_definition: c.global_definition,
            lane_definitions: c.lane_definitions,
            executor: None,
        })
    }
}

impl TryFrom<Accept> for TxProcessor {
    type Error = WasmError;
    fn try_from(n: Accept) -> Result<Self, Self::Error> {
        // Accept always requires a commitment
        let history = NegHistory::get_history_from_commitment(&n.commitment)?;
        let commitment_history = if let NegHistory::Commitment(c) = history {
            c
        } else {
            return Err(wasm_error!("Accept requires a Commitment history"));
        };
        // The amount should match the commitment amount (already processed)
        let amount = n.amount()?;
        Ok(Self {
            state: TxStateManager::Accept(commitment_history),
            amount,
            fee: n.fee,
            // counterparty: n.counterparty,
            payload: n.payload,
            timestamp: n.timestamp,
            // previous_proposal: Some(n.commitment),
            ledger: n.ledger,
            global_definition: n.global_definition,
            lane_definitions: n.lane_definitions,
            executor: None,
        })
    }
}

impl TryFrom<Reclaim> for TxProcessor {
    type Error = WasmError;
    fn try_from(r: Reclaim) -> Result<Self, Self::Error> {
        let (reject, _) = Reject::must_get(&r.rejection)?;
        let history = reject.get_history()?;
        let (_, amount, _, _, global_definition, lane_definitions) = history.possible_reclaim();
        // get counterparty
        Ok(Self {
            state: TxStateManager::Reclaim((r.rejection, history)),
            amount: amount.clone(),
            fee: UnitMap::new(),
            // counterparty: counterparty,
            payload: r.payload,
            timestamp: r.timestamp,
            // previous_proposal,
            ledger: r.ledger,
            global_definition,
            lane_definitions,
            executor: None,
        })
    }
}

impl TryFrom<Reject> for TxProcessor {
    type Error = WasmError;
    fn try_from(r: Reject) -> Result<Self, Self::Error> {
        let history = r.get_history()?;
        let reverting_proposal = history.reverting_proposal_for_reject();
        // get my original proposal
        let (amount, _, global_definition, lane_definitions) =
            if let Some(ppp) = &reverting_proposal {
                (
                    ppp.amount().clone(),
                    ppp.data.counterparty.clone(),
                    ppp.data.global_definition.clone(),
                    ppp.data.lane_definitions.clone(),
                )
            } else {
                (
                    UnitMap::new(),
                    history.counterparty().clone(),
                    history.global_definition().clone(),
                    history.lane_definitions().clone(),
                )
            };
        // get counterparty
        Ok(Self {
            state: TxStateManager::Reject(history),
            amount: amount.clone(),
            fee: UnitMap::new(),
            // counterparty: counterparty,
            payload: r.payload,
            timestamp: r.timestamp,
            // previous_proposal: previous_proposal.map(|p| p.into()),
            ledger: r.ledger,
            global_definition,
            lane_definitions,
            executor: None,
        })
    }
}

impl TryFrom<Receipt> for TxProcessor {
    type Error = WasmError;
    fn try_from(c: Receipt) -> Result<Self, Self::Error> {
        // Receipt always requires a accept
        let (state, global_definition, lane_definitions) = match &c.source {
            PaymentSource::Accept(h) => {
                let history = AcceptHistory::get_history(&h.clone().into())?;
                (
                    TxStateManager::AcceptReceipt(history.clone()),
                    history.accept.data.global_definition.clone(),
                    history.accept.data.lane_definitions.clone(),
                )
            }
            PaymentSource::ExecutionInstance(h) => {
                let history = ExecutionInstanceHistory::get_history(&h.clone().into())?;
                (
                    TxStateManager::RAVEReceipt(history.clone()),
                    history.rave.data.global_definition.clone(),
                    history.rave.data.lane_definitions.clone(),
                )
            }
        };
        // The amount should match the inverted accept amount (already processed)
        let amount = c.amount().clone();
        // since this agent is filing a receipt for the accept they can use the same global definition and lane definitions as the accept
        Ok(Self {
            state,
            amount,
            fee: UnitMap::new(),
            // counterparty: c.counterparty,
            payload: c.payload,
            timestamp: c.timestamp,
            // previous_proposal: Some(c.accept),
            ledger: c.ledger,
            global_definition,
            lane_definitions,
            executor: None,
        })
    }
}

impl TxProcessor {
    pub fn validate_ledger<S: ChainSource>(
        &self,
        chain: &mut ChainWalk<S>,
        action: Action,
        spend_from_balance: bool,
    ) -> ExternResult<()> {
        trace!("**Validating ledger for {:?}**", self.state);
        let previous_ledger = Ledger::on_chain(chain)?;

        if self.ledger.fees_owed.is_zero() && !previous_ledger.fees_owed.is_zero() {
            self.validate_fee_collection(&action, previous_ledger)
        } else {
            let global_definition = GlobalDefinitionExt::must_get(&self.global_definition)?;
            let fee_compute = &global_definition
                .system_rave_agreements
                .compute_transaction_fee;
            // Rejects, reclaims and receipts neither spend nor collect: gating them
            // on the trigger would wedge any agent owing fees, and gating them on
            // the window would wedge any negotiation a definition expired under.
            if self.state.requires_fee_drop_off() {
                global_definition.lane_def.is_valid_timestamp(&action)?;
                for lane_definition in &self.lane_definitions {
                    LaneDefinition::must_get(lane_definition)?.is_valid_timestamp(&action)?;
                }
                if fee_compute.is_collection_due(&previous_ledger.fees_owed) {
                    return Err(wasm_error!(bounded_format!(
                        "Fees owed previously have reached the fee trigger on unit(s) {:?}: {:?}, See that you pay the fees before creating the spend",
                        fee_compute.units_at_trigger(&previous_ledger.fees_owed),
                        previous_ledger.fees_owed
                    )));
                }
            }
            trace!("Validate ledger: Previous ledger: {:?}", previous_ledger);
            trace!("Validate ledger: Amount: {:?}", self.amount);
            let LedgerUpdateInput {
                amount,
                ledger: expected_ledger,
                unit_definitions: unit_def_map,
                fee,
            } = self.state.update_ledger(
                action.author().clone(),
                &previous_ledger,
                &self.lane_definitions,
                &global_definition,
            )?;

            if amount != self.amount {
                return Err(wasm_error!(bounded_format!(
                    "Amount mismatch: expected amount: {:?}, actual amount: {:?}",
                    amount,
                    self.amount,
                )));
            }

            if fee != self.fee {
                return Err(wasm_error!(bounded_format!(
                    "Fee mismatch: expected fee: {:?}, actual fee: {:?}",
                    fee,
                    self.fee,
                )));
            }

            if self.state.is_negotiated_flow() {
                amount.disallow_rated_and_nameable_units(&unit_def_map)?;
            }

            if matches!(self.state, TxStateManager::ParkedLink { .. }) {
                amount.validate_unit_issuers(
                    &action.author().clone().into(),
                    &UnitMap::unit_issuers(&global_definition, &self.lane_definitions)?,
                    &unit_def_map,
                )?;
            }

            trace!("Validate ledger: New ledger: {:?}", self.ledger);
            trace!("Validate ledger: Expected ledger: {:?}", expected_ledger);
            if self.amount.should_run_credit_check(
                &expected_ledger,
                &previous_ledger,
                &unit_def_map,
            ) {
                if spend_from_balance {
                    return Err(wasm_error!(bounded_format!(
                        "cannot transfer from credit, you can only transfer if you have a positive balance of units; Your trying to transfer {:?}",
                        self.amount,
                    )));
                }
                // trace!("Validate ledger: Credit check");
                self.check_credit_limit(chain, &action, &expected_ledger, &unit_def_map)?;
            }
            if expected_ledger == self.ledger {
                Ok(())
            } else {
                Err(wasm_error!(bounded_format!(
                    "The ledger created does not match the ledger its history leads to: expected_ledger: {:?}, new_ledger: {:?}",
                    expected_ledger,
                    self.ledger,
                )))
            }
        }
    }
    fn validate_fee_collection(
        &self,
        action: &Action,
        previous_ledger: Ledger,
    ) -> ExternResult<()> {
        let TxStateManager::ParkedLink { agreement, .. } = &self.state else {
            return Err(wasm_error!(
                "FeeError: what is owed is only cleared by a spend parked against the fee collection agreement"
            ));
        };

        let global_definition: GlobalDefinition =
            GlobalDefinition::must_get(&self.global_definition)?;

        let fee_compute = &global_definition
            .system_rave_agreements
            .compute_transaction_fee;

        if !fee_compute.is_collection_agreement(agreement) {
            return Err(wasm_error!(
                "FeeError: The spend is parked against {:?}, not the fee collection agreement {:?}",
                agreement,
                fee_compute.agreement,
            ));
        }

        global_definition.is_valid_timestamp(action)?;

        if self.amount != previous_ledger.fees_owed {
            return Err(wasm_error!(bounded_format!(
                "FeeError: The total amount dropped off is not equal to the fees that was owed: {:?} against {:?}",
                self.amount,
                previous_ledger.fees_owed,
            )));
        }
        // This branch never reaches the recomputation the other one compares against,
        // so the one fee a collection can state is none.
        if !self.fee.is_empty() {
            return Err(wasm_error!(bounded_format!(
                "FeeError: a collection is charged nothing, but states a fee of {:?}",
                self.fee,
            )));
        }
        // The balance was already reduced when the fee was charged, so a collection
        // that moves it is moving money nothing accounted for.
        let expected_ledger = previous_ledger.update_ledger_with_fees(&self.amount)?;
        if expected_ledger != self.ledger {
            return Err(wasm_error!(bounded_format!(
                "FeeError: a collection clears what is owed and changes nothing else: expected_ledger: {:?}, new_ledger: {:?}",
                expected_ledger,
                self.ledger,
            )));
        }
        let fee_agreement = SmartAgreement::must_get(&fee_compute.agreement.clone().into())?;

        match fee_agreement.executor_rules {
            ExecutorRules::AuthorizedExecutor(authorized_executor) => {
                if let Some(executor) = self.executor.clone() {
                    if authorized_executor != executor.into() {
                        return Err(wasm_error!(
                            "The executor is not the fee collection agreement's authorized executor"
                        ));
                    }
                } else {
                    return Err(wasm_error!(
                        "Something went wrong! The executor is not found in the fee collection"
                    ));
                }
            }
            ExecutorRules::Any => {}
        }

        Ok(())
    }
    fn check_credit_limit<S: ChainSource>(
        &self,
        chain: &mut ChainWalk<S>,
        action: &Action,
        expected_ledger: &Ledger,
        unit_def_map: &BTreeMap<String, UnitDefinition>,
    ) -> ExternResult<()> {
        let credit_limit = self.retrieve_credit_limit(chain)?;
        // The credit limit is positive and a spent-past balance is negative, so the
        // limit is passed when the two sum below zero.
        trace!(
            "Credit Limit for agent{}: {:?}, expected_ledger: {:?}",
            action.author(),
            credit_limit,
            expected_ledger
        );
        // check every key across balance and proposed_balance, and use net balance
        // so this stays consistent with credit-check trigger logic.
        let mut keys = expected_ledger.balance.get_unit_indexes();
        keys.extend(expected_ledger.proposed_balance.get_unit_indexes());
        keys.sort();
        keys.dedup();

        for key in keys {
            let balance_value = expected_ledger.balance.get_safe(&key);
            let proposed_value = expected_ledger.proposed_balance.get_safe(&key);
            // proposal only track debit and so it would be a negative value
            // so we need to add(not subtract) the two values to get the net value
            let net_value = (balance_value + proposed_value)?;

            if net_value < ZFuel::zero() {
                if let Some(credit_limit_value) = credit_limit.get(&key) {
                    if (credit_limit_value + net_value)? < ZFuel::zero() {
                        warn!("CREDIT: Spend exceeds credit limit | key={} credit_limit={:?} net_value={:?} expected_net={:?}",
                            key, credit_limit, net_value, credit_limit_value + net_value);
                        return Err(wasm_error!(bounded_format!(
                            "Spend created for key {key} exceeds credit limit: {credit_limit:?}"
                        )));
                    }
                } else {
                    // if its undefined we check the unit type and see if the type required a credit limit
                    if let Some(unit_def) = unit_def_map.get(&key) {
                        // check if unit type requires a credit limit
                        if unit_def.unit_type.first_law_of_thermodynamics() {
                            return Err(wasm_error!(bounded_format!(
                                "Credit limit required for {} ({}). Contact support if you expect to have credit limit for this unit({:?}).",
                                unit_def.unit_name,
                                unit_def.unit_symbol,
                                key,
                            )));
                        }
                    } else {
                        // this is not a problem since the credit limit is not enforced for this unit
                    }
                }
            }
        }
        Ok(())
    }

    /// The credit limit output by the newest RAVE on the author's chain, which
    /// must be a run of the credit limit agreement named by the global
    /// definition the spend itself cites, over the same lanes.
    fn retrieve_credit_limit<S: ChainSource>(
        &self,
        chain: &mut ChainWalk<S>,
    ) -> ExternResult<UnitMap> {
        // A spend after the newest RAVE used its limit, so the next spend into
        // credit needs a fresh run.
        let mut at = 0;
        let rave = loop {
            let Some(action) = chain.action(at)? else {
                return Err(wasm_error!(
                    "Credit check failed - no credit check RAVEs executed"
                ));
            };
            let action = action.action();
            if RAVE::is_declared_by(action) {
                if let Ok(rave) = RAVE::try_from(&chain.record(at)?) {
                    break rave;
                }
            } else if Commitment::is_declared_by(action) {
                return Err(wasm_error!(
                    "Credit check failed - unable to find a credit check RAVE after previous spend"
                ));
            } else if Accept::is_declared_by(action) {
                return Err(wasm_error!(
                    "Credit check failed - unable to find a credit check RAVE after previous accept"
                ));
            } else if ParkedLink::from_action(action)?.is_some_and(|link| link.tag_type_spend()) {
                return Err(wasm_error!(
                    "Credit check failed - unable to find a credit check RAVE after previous spend link"
                ));
            }
            at += 1;
        };
        let not_a_credit_check = || {
            wasm_error!("Credit check failed - the previous rave executed should be a credit check")
        };
        let credit_limit = rave.get_credit_limit().ok_or_else(not_a_credit_check)?;

        // A limit granted under other terms does not back this spend. The check
        // has to have run under the definition the spend is priced under, and
        // over the lanes it names, or it is a limit for some other trade. It
        // also retires a check whose definition has expired: the spend's own is
        // in window, so a check citing it is too.
        if rave.global_definition != self.global_definition {
            return Err(wasm_error!(
                "Credit check failed - the check ran under definition {:?}, the spend cites {:?}",
                rave.global_definition,
                self.global_definition,
            ));
        }
        // As sets: the order a client lists lanes in is its own.
        let checked: BTreeSet<&ActionHash> = rave.lane_definitions.iter().collect();
        let spent: BTreeSet<&ActionHash> = self.lane_definitions.iter().collect();
        if checked != spent {
            return Err(wasm_error!(bounded_format!(
                "Credit check failed - the check ran over lanes {:?}, the spend cites {:?}",
                rave.lane_definitions,
                self.lane_definitions,
            )));
        }

        // A lane's credit limit adjustment outputs a credit limit too; it reaches
        // a spend only folded into a run of the credit limit agreement.
        let agreement: ActionHashB64 = rave.smart_agreement.clone().into();
        if !GlobalDefinition::must_get(&self.global_definition)?
            .is_credit_check_agreement(&agreement)
        {
            return Err(not_a_credit_check());
        }
        Ok(credit_limit)
    }
}
