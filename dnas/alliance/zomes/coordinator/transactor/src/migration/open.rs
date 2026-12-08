use crate::externs::progenitor_calls::global_definition::get_current_global_definition;
use hdk::prelude::*;
use rave_engine::info;
use transactor_integrity::prelude::{
    migration::{v0_2::*, MigrationError, OpeningStateSummary},
    *,
};

/// Apply a migration's opening summary during `init` when the install carried
/// one in the per-role `init_properties`, so the chain opens migrated with no
/// post-install zome call. A fresh, non-migrating install supplies no
/// init-properties and this is a no-op.
///
/// Every failure path returns `Err`, which fails `init`, so a migrating install
/// only comes up once its chain is open and migrated. The successor's
/// GlobalDefinition in particular must be in effect and must validate the
/// opening summary's notary signatures, so an install that runs before a
/// successor GD is in effect (not yet gossiped in, or not yet at its effective
/// date) fails here and is retried until one is.
pub fn apply_migration_init_properties() -> ExternResult<()> {
    // `None` => a normal, non-migrating install: nothing to apply.
    let Some(init_properties) = get_init_properties()? else {
        return Ok(());
    };

    let request = MigrationInitRequest::try_from(init_properties.0)
        .map_err(|e| wasm_error!("Failed to decode migration init_properties: {:?}", e))?;

    // Integrity refuses a second open; this only names the reason.
    if chain_already_migrated()? {
        return Err(wasm_error!(
            MigrationError::AlreadyMigrated.message("Chain has already been migrated")
        ));
    }

    // The successor's GlobalDefinition supplies the id stamped into the opening
    // summary; resolving it over the network also gates the migration on that GD
    // having synced. Its opening pair is what the OpeningStateSummary integrity
    // validator checks the notary signatures against at author time (which also
    // binds the payload's agent to this author), so no signature check is needed
    // here.
    let gd = get_current_global_definition(None).map_err(|e| {
        wasm_error!(
            "Could not resolve a successor GlobalDefinition at init ({:?}); a too-early install retries once one is in effect",
            e
        )
    })?;

    // open_chain anchors back to the source (predecessor) DNA — the chain we are
    // resuming from. The bound target is enforced at author time by the open
    // validator (single-landing), so nothing here re-checks it.
    let source_dna_hash = request.payload.source_dna_hash.clone();

    create_entry(&EntryTypes::OpeningStateSummary(OpeningStateSummary {
        payload: request.payload,
        close_action: request.close_action.clone(),
        notary_signatures: request.notary_signatures,
        global_definition: gd.id.into(),
    }))?;

    open_chain(MigrationTarget::Dna(source_dna_hash), request.close_action)?;

    info!("MIGRATION: Migration applied at init from init_properties | chain opened");
    Ok(())
}

/// Stable "has this agent migrated onto this DNA?" check. Encapsulates the
/// on-chain detail (today: an `OpeningStateSummary` exists on the chain) so the
/// UI asks the semantic question and the detection can change without a UI change.
#[hdk_extern]
pub fn verify_if_migrated() -> ExternResult<bool> {
    chain_already_migrated()
}

/// Has this agent already migrated onto this DNA? (An `OpeningStateSummary`
/// exists on the chain.) Shared by `verify_if_migrated` (the UI query) and the
/// `apply_migration_init_properties` single-open guard.
fn chain_already_migrated() -> ExternResult<bool> {
    let filter = QueryFilter::new()
        .action_type(ActionType::Create)
        .entry_type(EntryTypesUnit::OpeningStateSummary.try_into()?)
        .descending();
    Ok(!query(filter)?.is_empty())
}

/// The chain's opening summary, which a chain holds once, or `None` on a
/// chain that did not migrate.
pub fn opening_summary() -> ExternResult<Option<OpeningStateSummary>> {
    let filter = QueryFilter::new()
        .action_type(ActionType::Create)
        .entry_type(EntryTypesUnit::OpeningStateSummary.try_into()?)
        .include_entries(true)
        .descending();
    query(filter)?
        .first()
        .map(OpeningStateSummary::try_from)
        .transpose()
}

/// Read-only: the migrated agreement state this chain actually COMMITTED at
/// open (from its `OpeningStateSummary`), or `None` on a chain that did not
/// migrate. The headless-migrator's verify compares it against the
/// router-fetched close package — a genuine two-source cross-check; a count
/// taken from the fetched package alone compared a value against itself.
#[hdk_extern]
pub fn get_opened_agreement_state(_: ()) -> ExternResult<Option<OpenedAgreementState>> {
    let Some(summary) = opening_summary()? else {
        return Ok(None);
    };
    let mut agreement_hashes: Vec<ActionHash> = summary
        .payload
        .closing_state
        .agreement_carry_forward
        .iter()
        .map(|c| c.smart_agreement_hash.clone())
        .collect();
    agreement_hashes.sort();
    Ok(Some(OpenedAgreementState {
        agent_pubkey: summary.payload.agent_pubkey.clone(),
        source_dna_hash: summary.payload.source_dna_hash.clone(),
        target_dna_hash: summary.payload.target_dna_hash.clone(),
        agreement_hashes,
    }))
}
