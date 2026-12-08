use super::FEE_COLLECTION_ROLE;
use crate::entries::definition_lineage::{validate_one_in_force, SecondLineage};
use crate::entries::lane_definition::create::unlisted_adjustment_oracle;
use crate::utils::progenitor_gate;
use hdi::prelude::*;
use rave_engine::prelude::invalid_or_host_error;
use rave_engine::types::{
    CodeTemplate, ExecutorRules, GlobalDefinition, PossibleParkedLinks, SmartAgreement,
    TransactionFeeCompute, UnitDefinition, UnitFee, UnytType,
};
use std::collections::BTreeSet;
use zfuel::fuel::ZFuel;

pub fn validate_global_definition(
    global_definition: GlobalDefinition,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    // Rule 1: created by progenitor
    match progenitor_gate(action.author())? {
        ValidateCallbackResult::Valid => {}
        other => return Ok(other),
    }

    // Rule 2: Expiry date cannot be in the past
    if global_definition.lane_def.expiration_date <= action.timestamp() {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Global definition expiry date {:?} cannot be in the past, authored time: {:?}",
            global_definition.lane_def.expiration_date,
            action.timestamp()
        )));
    }

    // Rule 3: Check that the effective start date is before the expiry date
    if global_definition.lane_def.effective_start_date >= global_definition.lane_def.expiration_date
    {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Global definition effective start date {:?} cannot be after the expiry date {:?}",
            global_definition.lane_def.effective_start_date,
            global_definition.lane_def.expiration_date
        )));
    }

    // Rule 4: Migration pairs must be coherent — a misconfigured pair would
    // either strand every close/open (threshold unreachable) or read as
    // half-enabled. Checked at create AND update (updates route here), so a
    // bad rotation cannot be committed.
    if let Err(e) = validate_migration_pair(
        "closing",
        &global_definition.migration.closing_notaries,
        global_definition.migration.closing_threshold,
    ) {
        return Ok(ValidateCallbackResult::Invalid(e));
    }
    // Each accepted predecessor's opening pair must be coherent, and the
    // predecessor DNAs must be distinct (a duplicate would silently shadow one).
    let mut seen_pred: BTreeSet<&DnaHash> = BTreeSet::new();
    for pred in &global_definition.migration.opening_predecessors {
        if !seen_pred.insert(&pred.dna_hash) {
            return Ok(ValidateCallbackResult::Invalid(format!(
                "Duplicate opening predecessor DNA {:?}",
                pred.dna_hash
            )));
        }
        if let Err(e) = validate_migration_pair("opening", &pred.notaries, pred.threshold) {
            return Ok(ValidateCallbackResult::Invalid(e));
        }
    }

    // Upgrade targets: distinct, and never this DNA (a close cannot bind to the
    // DNA it is leaving).
    let this_dna = dna_info()?.hash;
    let mut seen_target: BTreeSet<&DnaHash> = BTreeSet::new();
    for target in &global_definition.migration.upgrade_targets {
        if *target == this_dna {
            return Ok(ValidateCallbackResult::Invalid(
                "upgrade_targets must not include this DNA".to_string(),
            ));
        }
        if !seen_target.insert(target) {
            return Ok(ValidateCallbackResult::Invalid(format!(
                "Duplicate upgrade target {:?}",
                target
            )));
        }
    }

    match validate_unit_fees(
        &global_definition
            .system_rave_agreements
            .compute_transaction_fee
            .unit_fees,
    ) {
        Ok(Some(reason)) => return Ok(ValidateCallbackResult::Invalid(reason)),
        Ok(None) => {}
        Err(e) => return invalid_or_host_error(e),
    }

    match validate_fee_collection_agreement(
        &global_definition
            .system_rave_agreements
            .compute_transaction_fee,
    ) {
        Ok(Some(reason)) => return Ok(ValidateCallbackResult::Invalid(reason)),
        Ok(None) => {}
        Err(e) => return invalid_or_host_error(e),
    }

    match unlisted_adjustment_oracle(&global_definition.lane_def) {
        Ok(Some(reason)) => return Ok(ValidateCallbackResult::Invalid(reason)),
        Ok(None) => {}
        Err(e) => return invalid_or_host_error(e),
    }

    // Rule 5: Only one definition is in force at any instant. Last, because it
    // is the only rule here that walks the chain. A network holds one global
    // definition, so a second lineage is refused right here.
    validate_one_in_force::<GlobalDefinition>(
        &action,
        global_definition.lane_def.effective_start_date,
        SecondLineage::Here,
    )
}

fn validate_unit_fees(unit_fees: &[UnitFee]) -> ExternResult<Option<String>> {
    let mut seen_index: BTreeSet<u8> = BTreeSet::new();
    let mut seen_definition: BTreeSet<&ActionHashB64> = BTreeSet::new();
    for fee in unit_fees {
        if !seen_index.insert(fee.unit_index) {
            return Ok(Some(format!(
                "Duplicate transaction fee for unit index {}",
                fee.unit_index
            )));
        }
        // A unit gets its own UnitDefinition entry, so two indexes sharing a hash
        // is always a mistake.
        if !seen_definition.insert(&fee.unit_definition) {
            return Ok(Some(format!(
                "Duplicate transaction fee unit definition {:?}",
                fee.unit_definition
            )));
        }

        let unit_definition = UnitDefinition::must_get(&fee.unit_definition.clone().into())?;
        if !matches!(unit_definition.unit_type, UnytType::MonetaryUnit(_)) {
            return Ok(Some(format!(
                "Transaction fee for unit index {} ({}) is not a monetary unit; a percentage of a rating or a measurement is meaningless",
                fee.unit_index, unit_definition.unit_symbol
            )));
        }

        // A percent deserialized off the wire never meets `Fraction::new`, and
        // `ZFuel * Fraction` rounds on the sign of the remainder: -1/-100 is 1% by
        // value yet charges a negative fee on any spend with a remainder.
        let numerator = fee.spender_pay_percent.numerator as i128;
        let denominator = fee.spender_pay_percent.denominator as i128;
        if denominator <= 0 {
            return Ok(Some(format!(
                "Transaction fee for unit index {} must have a positive denominator, got {}/{}",
                fee.unit_index, numerator, denominator
            )));
        }
        if numerator < 0 || numerator > denominator {
            return Ok(Some(format!(
                "Transaction fee for unit index {} must be between nothing and the whole amount, got {}/{}",
                fee.unit_index, numerator, denominator
            )));
        }

        if fee.fee_cap.is_some_and(|cap| cap < ZFuel::zero()) {
            return Ok(Some(format!(
                "Transaction fee cap for unit index {} is negative",
                fee.unit_index
            )));
        }
        if fee.fee_trigger < ZFuel::zero() {
            return Ok(Some(format!(
                "Transaction fee trigger for unit index {} is negative",
                fee.unit_index
            )));
        }

        let mut seen_agent: BTreeSet<&AgentPubKeyB64> = BTreeSet::new();
        for agent in &fee.exempt_agents {
            if !seen_agent.insert(agent) {
                return Ok(Some(format!(
                    "Duplicate exempt agent {:?} for unit index {}",
                    agent, fee.unit_index
                )));
            }
        }
    }
    Ok(None)
}

/// The agreement is read on every charged transaction, so a hash resolving to no
/// agreement stops every spend rather than only the collection.
fn validate_fee_collection_agreement(
    fee_compute: &TransactionFeeCompute,
) -> ExternResult<Option<String>> {
    if fee_compute.unit_fees.is_empty() {
        return Ok(None);
    }
    let fee_collection = SmartAgreement::must_get(&fee_compute.agreement.clone().into())?;
    if !matches!(
        fee_collection.executor_rules,
        ExecutorRules::AuthorizedExecutor(_)
    ) {
        return Ok(Some(format!(
            "The fee collection agreement {:?} names no authorized executor, so nothing could collect what the fees accrue",
            fee_compute.agreement
        )));
    }
    // A parked link must be the kind its role declares, and an executor whose
    // template declares roles loads only the kinds they name. A template that
    // declares none loads every kind.
    let code_template = CodeTemplate::must_get(&fee_collection.code_template_id)?;
    if code_template
        .agreement_definition_input
        .get_expected_roles()
        .is_none()
    {
        return Ok(None);
    }
    match code_template.role_link_type(FEE_COLLECTION_ROLE) {
        Some(PossibleParkedLinks::ParkedSpendCredit) => Ok(None),
        declared => Ok(Some(format!(
            "The fee collection code template of {:?} declares its {} role {:?}, so a collection parked as ParkedSpendCredit would be refused or never loaded",
            fee_compute.agreement, FEE_COLLECTION_ROLE, declared
        ))),
    }
}

/// One direction's notary list/threshold invariants: threshold ≤ list length;
/// a non-empty list requires threshold ≥ 1; an empty list requires threshold 0
/// (the direction is then disabled — validators reject rather than pass); and
/// every key is distinct.
fn validate_migration_pair(
    direction: &str,
    notaries: &[hdi::prelude::AgentPubKey],
    threshold: u32,
) -> Result<(), String> {
    if threshold as usize > notaries.len() {
        return Err(format!(
            "Migration {direction} threshold {threshold} exceeds its notary list size {}",
            notaries.len()
        ));
    }
    if !notaries.is_empty() && threshold == 0 {
        return Err(format!(
            "Migration {direction} notary list has {} entries but a zero threshold; \
             a non-empty list requires a threshold of at least 1",
            notaries.len()
        ));
    }
    // A duplicate key inflates the list length without adding a distinct
    // signer. `verify_notary_threshold` counts distinct signers only, so a list
    // like [A, A, B] with threshold 3 passes the length check yet can never be
    // satisfied — every close/open on that direction would be stranded until
    // the progenitor rotates the GD. Reject duplicates so a passing list is
    // always satisfiable.
    let mut seen: BTreeSet<&hdi::prelude::AgentPubKey> = BTreeSet::new();
    for notary in notaries {
        if !seen.insert(notary) {
            return Err(format!(
                "Migration {direction} notary list contains a duplicate key {notary:?}; \
                 every notary must be distinct so the distinct-signer count can reach \
                 the threshold"
            ));
        }
    }
    Ok(())
}
