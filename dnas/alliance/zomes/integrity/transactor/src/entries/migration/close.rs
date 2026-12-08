use hdi::prelude::*;
use rave_engine::helper_fn::{is_app_entry_or_link, AuthorsChain, ChainSource};
use rave_engine::types::{
    migration::{
        close::ClosingStateSummary,
        v0_2::{
            carry_forward_of, expected_agreement_carry_forward, AgreementCarryForward, SummaryState,
        },
        MigrationError, OpeningStateSummary,
    },
    *,
};
use std::collections::HashSet;

pub fn validate_migration_close(
    entry: ClosingStateSummary,
    action: TypedAction<EntryCreationData>,
) -> ExternResult<ValidateCallbackResult> {
    if !matches!(action.data, EntryCreationData::Create(_)) {
        return Err(wasm_error!(MigrationError::ClosingSummaryUpdateForbidden
            .message("ClosingStateSummary update is not allowed")));
    }

    // Bind the payload to this commit: its agent is the author and its DNA is
    // this DNA, so an attested payload cannot be replayed by another agent or
    // onto another network.
    if &entry.payload.agent_pubkey != action.author() {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::CloseAuthorMismatch
                .message("ClosingStateSummary author does not match the payload's agent"),
        ));
    }
    if entry.payload.source_dna_hash != dna_info()?.hash {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::CloseSourceDnaMismatch
                .message("ClosingStateSummary payload names a different source DNA"),
        ));
    }

    // The summary must land directly on the chain top it was prepared at, so
    // its recompute and the notaries' pre-close check describe the same chain.
    // A `None` prev_action is a genesis action, which can never carry a
    // ClosingStateSummary: it fails the pin like any other mismatch.
    if action.prev_action() != Some(&entry.payload.chain_top) {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::StaleClose.message(format!(
                "Stale close: the chain moved since the close was prepared \
                 (prepared chain top {:?}, actual previous action {:?}). Re-prepare.",
                entry.payload.chain_top,
                action
                    .prev_action()
                    .map(|h| h.to_string())
                    .unwrap_or_else(|| "none (genesis action)".to_string())
            )),
        ));
    }

    // The referenced GD must be in effect for this action, and must name the
    // notaries who attest the close.
    let gd = GlobalDefinition::must_get(&entry.global_definition)?;
    let action: Action = action.into();
    // Out-of-window is terminal: `is_valid_timestamp` is a pure comparison of
    // the action timestamp against the GD's window, so its `Err` is always the
    // deterministic out-of-window case.
    if gd.is_valid_timestamp(&action).is_err() {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::GlobalDefinitionOutOfWindow.message(
                "the referenced GlobalDefinition is outside its validity window \
                 — not yet effective or expired — so the close is refused",
            ),
        ));
    }
    // The close may only bind to a progenitor-approved successor. The notaries'
    // own target check runs in their coordinator, which is not a rule, so this
    // is the only binding enforcement.
    if !gd
        .migration
        .upgrade_targets
        .contains(&entry.payload.target_dna_hash)
    {
        return Ok(ValidateCallbackResult::Invalid(
            MigrationError::CloseTargetNotUpgradeTarget
                .message("Close target is not in this DNA's upgrade_targets"),
        ));
    }
    if let Some(disabled) = super::refuse_if_disabled(
        &gd.migration.closing_notaries,
        gd.migration.closing_threshold,
    ) {
        return Ok(disabled);
    }

    // Full recompute of the committed close state from the agent's own chain.
    if let Err(refusal) = verify_close_on_chain(
        &entry.payload.closing_state,
        &mut Runs::new(AuthorsChain::below(&action).in_one_read()),
    )? {
        return Ok(ValidateCallbackResult::Invalid(refusal));
    }

    Ok(ValidateCallbackResult::Valid)
}

/// Recompute the close the chain `runs` walks leads to and require `state` to
/// match it, the refusal as the inner result. Of `summary_tx` it requires only
/// that every hash listed is an entry or link on the chain. The close validator
/// (every peer) and the notary's pre-close check (the coordinator's
/// `notary_check_closing_summary`) share it, so they can never drift. An error
/// reading the chain is the outer error, never a mismatch.
///
/// It reads the chain to its start: `summary_tx` lists every transaction on it
/// and the carry-forward section every agreement the author ran. It reads the
/// actions of all of it, but the records only of the newest carrier of the
/// ledger, the opening summary, and the runs.
pub fn verify_close_on_chain<S: ChainSource>(
    state: &SummaryState,
    runs: &mut Runs<S>,
) -> ExternResult<Result<(), String>> {
    let ledger = Ledger::on_chain(runs.walk())?;
    let listed: HashSet<&ActionHash> = summary_tx_fields(&state.summary_tx)
        .iter()
        .flat_map(|(_, hashes)| hashes.iter())
        .collect();
    let mut on_chain = HashSet::new();
    let mut at = 0;
    while let Some(action) = runs.walk().action(at)? {
        let (hash, action) = (action.action_address(), action.action());
        if ClosingStateSummary::is_declared_by(action) {
            return Ok(Err(
                MigrationError::SecondClosingSummary.message("a chain holds one closing summary")
            ));
        }
        if listed.contains(hash) && is_app_entry_or_link(action) {
            on_chain.insert(hash.clone());
        }
        at += 1;
    }
    let open_state = OpeningStateSummary::on_chain(runs.walk())?;
    let newest_runs = runs.latest_of_each()?;
    Ok(
        verify_close_summary(state, open_state, &ledger, &on_chain, newest_runs)
            .map_err(|e| MigrationError::CloseSummaryMismatch.message(e)),
    )
}

fn verify_close_summary(
    state: &SummaryState,
    open_state: Option<OpeningStateSummary>,
    ledger: &Ledger,
    on_chain: &HashSet<ActionHash>,
    newest_runs: Vec<(ActionHash, RAVE)>,
) -> Result<(), String> {
    // Validate opening_balance
    let (expected_opening_balance, expected_opening_cfu) = match &open_state {
        Some(os) => (
            os.payload.closing_state.opening_balance.clone(),
            os.payload.closing_state.opening_carry_forward_units.clone(),
        ),
        None => (UnitMap::new(), CarryForwardUnits::new()),
    };

    if state.opening_balance != expected_opening_balance {
        return Err(bounded_format!(
            "Invalid ClosingStateSummary: opening balance mismatch. Expected: {:?}, Got: {:?}",
            expected_opening_balance,
            state.opening_balance
        ));
    }

    if state.opening_carry_forward_units != expected_opening_cfu {
        return Err(bounded_format!(
            "Invalid ClosingStateSummary: opening carry forward units mismatch. Expected: {:?}, Got: {:?}",
            expected_opening_cfu,
            state.opening_carry_forward_units
        ));
    }

    // Validate closing balance and carry forward units against ledger
    if ledger.balance != state.closing_balance {
        return Err(bounded_format!(
            "Closing balance mismatch. Expected: {:?}, Got: {:?}",
            ledger.balance,
            state.closing_balance
        ));
    }

    if ledger.carry_forward_units != state.closing_carry_forward_units {
        return Err(bounded_format!(
            "Closing carry forward units mismatch. Expected: {:?}, Got: {:?}",
            ledger.carry_forward_units,
            state.closing_carry_forward_units
        ));
    }

    // Fees must be cleared before migrating. The coordinator's
    // `generate_migration_close_state` refuses to build a close while
    // `fees_owed != 0`, but that gate is client-side — a hand-crafted
    // `ClosingStateSummary` could bypass it. Every peer re-enforces it here
    // against the recomputed ledger, because `fees_owed` is not carried in
    // `SummaryState`: without this check an agent could migrate away from an
    // outstanding fee obligation (the new chain opens fresh, so the open-side
    // freshness check does not catch it).
    if !ledger.fees_owed.is_zero() {
        return Err(bounded_format!(
            "Fees still owed at close: {:?}. Drop off fees before migrating.",
            ledger.fees_owed
        ));
    }

    validate_summary_tx_refs(&state.summary_tx, on_chain)?;

    // Recompute the per-agreement carry-forward section from the same walk and
    // require exact equality: every stateful latest RAVE present, none forged,
    // mislabeled, or dropped.
    super::validate_carry_forward_structure(&state.agreement_carry_forward)?;
    let expected = expected_agreement_carry_forward(
        newest_runs
            .into_iter()
            .map(|(run, rave)| carry_forward_of(run, rave)),
    );
    let mut committed = state.agreement_carry_forward.clone();
    committed.sort_by(|a, b| a.smart_agreement_hash.cmp(&b.smart_agreement_hash));
    if committed != expected {
        return Err(format!(
            "Agreement carry-forward does not match chain: {}",
            describe_carry_forward_mismatch(&expected, &committed)
        ));
    }

    Ok(())
}

/// Pinpoint the first way a committed carry-forward section diverges from the
/// chain-recomputed one. Both slices must already be sorted by
/// `smart_agreement_hash`. Names the offending agreement so a rejected close is
/// diagnosable instead of reporting only entry counts.
fn describe_carry_forward_mismatch(
    expected: &[AgreementCarryForward],
    committed: &[AgreementCarryForward],
) -> String {
    let mut e = expected.iter().peekable();
    let mut c = committed.iter().peekable();
    loop {
        match (e.peek(), c.peek()) {
            (Some(ex), Some(co)) => match ex.smart_agreement_hash.cmp(&co.smart_agreement_hash) {
                std::cmp::Ordering::Equal => {
                    if ex != co {
                        return format!(
                            "carryover/locked/credit-limit/last-execution differs for agreement {:?}",
                            ex.smart_agreement_hash
                        );
                    }
                    e.next();
                    c.next();
                }
                std::cmp::Ordering::Less => {
                    return format!(
                        "agreement {:?} carries state on the chain but is absent from the close summary",
                        ex.smart_agreement_hash
                    )
                }
                std::cmp::Ordering::Greater => {
                    return format!(
                        "close summary carries agreement {:?} with no matching chain RAVE",
                        co.smart_agreement_hash
                    )
                }
            },
            (Some(ex), None) => {
                return format!(
                    "agreement {:?} carries state on the chain but is absent from the close summary",
                    ex.smart_agreement_hash
                )
            }
            (None, Some(co)) => {
                return format!(
                    "close summary carries agreement {:?} with no matching chain RAVE",
                    co.smart_agreement_hash
                )
            }
            (None, None) => return "sections are equal".to_string(),
        }
    }
}

fn summary_tx_fields(summary_tx: &migration::v0_2::SummaryTx) -> [(&str, &[ActionHash]); 7] {
    [
        ("proposals", &summary_tx.proposals),
        ("commitments", &summary_tx.commitments),
        ("accepts", &summary_tx.accepts),
        ("receipts", &summary_tx.receipts),
        ("rejects", &summary_tx.rejects),
        ("reclaims", &summary_tx.reclaims),
        ("spend_links", &summary_tx.spend_links),
    ]
}

fn validate_summary_tx_refs(
    summary_tx: &migration::v0_2::SummaryTx,
    chain_hashes: &HashSet<ActionHash>,
) -> Result<(), String> {
    for (name, hashes) in summary_tx_fields(summary_tx) {
        for hash in hashes {
            if !chain_hashes.contains(hash) {
                return Err(format!(
                    "SummaryTx {name} contains action hash not found on agent chain: {:?}",
                    hash
                ));
            }
        }
    }
    Ok(())
}
