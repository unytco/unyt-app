use crate::{entries::smart_agreement::*, state::status::is_fulfilled};
use hdk::prelude::*;
use rave_engine::{info, warn};
use transactor_integrity::prelude::{entries::*, get_entry_all_versions, *};

/// Create a new SmartAgreement for a specific code template
#[hdk_extern]
pub fn create_smart_agreement(payload: SmartAgreement) -> ExternResult<ActionHashB64> {
    info!(
        "AGREEMENT: Creating smart agreement | title={}",
        payload.title
    );
    let mut smart_agreement = payload;
    // Convert role names to lowercase in a single pass
    smart_agreement.roles.iter_mut().for_each(|role| {
        role.ct_role_id = role.ct_role_id.to_lowercase();
    });

    // Convert role names to lowercase in input rules in a single pass
    smart_agreement
        .input_rules
        .0
        .iter_mut()
        .for_each(|instruction| {
            if let Instruction::ProvidedBy(provided_by) = &mut instruction.instruction {
                provided_by.0 = provided_by.ct_role_id().to_lowercase();
            }
        });

    TagFilter::check(&smart_agreement.tags)?;

    // Move the SmartAgreement directly to avoid cloning
    handle_create_smart_agreement(smart_agreement)
}

#[hdk_extern]
pub fn update_smart_agreement(input: UpdateSmartAgreementInput) -> ExternResult<ActionHashB64> {
    TagFilter::check(&input.updated_smart_agreement.tags)?;
    handle_update_smart_agreement(input)
}

/// Search for SmartAgreements by tag
/// returns a vector of vectors of SmartAgreements
/// the outer vector is the different unique SmartAgreement
/// the inner vector is the different versions of the specific SmartAgreement
/// if the tag is an empty string, it will return all the SmartAgreements for that type
#[hdk_extern]
pub fn search_smart_agreement(
    payload: ZomeFnInput<TagFilter>,
) -> ExternResult<Vec<Vec<SmartAgreementExt>>> {
    let t0 = sys_time()?;
    info!(
        "AGREEMENT: Searching smart agreements | filter={:?}",
        payload.input
    );
    let results = SmartAgreement::search_payloads(payload.input.clone(), payload.get_strategy())?;
    let out: Vec<Vec<SmartAgreementExt>> = results
        .into_iter()
        .map(SmartAgreementExt::from_loaded_links)
        .collect();
    let elapsed_ms = (sys_time()?.as_micros() - t0.as_micros()) / 1000;
    info!(
        "AGREEMENT: Smart agreements search completed | results={} elapsed_ms={}",
        out.len(),
        elapsed_ms
    );
    Ok(out)
}

#[hdk_extern]
pub fn get_all_smart_agreements(
    payload: ZomeFnInput<FolderType>,
) -> ExternResult<Vec<Vec<SmartAgreementExt>>> {
    let t0 = sys_time()?;
    info!(
        "AGREEMENT: Fetching all smart agreements | folder={:?}",
        payload.input
    );
    let results = match payload.input {
        FolderType::Public => SmartAgreement::get_all_payloads(
            TagFilter::Public("".to_string()),
            payload.get_strategy(),
        )?,
        FolderType::System => SmartAgreement::get_all_payloads(
            TagFilter::System("".to_string()),
            payload.get_strategy(),
        )?,
        FolderType::Lane => SmartAgreement::get_all_payloads(
            TagFilter::Lane("".to_string()),
            payload.get_strategy(),
        )?,
    };
    let sa: Vec<Vec<SmartAgreementExt>> = results
        .into_iter()
        .map(SmartAgreementExt::from_loaded_links)
        .collect();
    // check if fulfilled
    let results: Vec<Vec<SmartAgreementExt>> = sa
        .into_iter()
        .map(|sa| {
            sa.into_iter()
                .map(|mut sa| {
                    if let Ok((is_fulfilled, _)) =
                        is_fulfilled(&sa.id.clone().into(), sa.clone().into())
                    {
                        if is_fulfilled {
                            sa.flag_as_fulfilled();
                        }
                    }
                    sa
                })
                .collect()
        })
        .collect();
    let elapsed_ms = (sys_time()?.as_micros() - t0.as_micros()) / 1000;
    info!(
        "AGREEMENT: All smart agreements fetched | count={} elapsed_ms={}",
        results.len(),
        elapsed_ms
    );
    Ok(results)
}

// This endpoint will not return the tags
#[hdk_extern]
pub fn get_smart_agreement(hash: ActionHash) -> ExternResult<SmartAgreementExt> {
    let (smart_agreement, record) = SmartAgreement::must_get_with_record(&hash)?;
    Ok(SmartAgreementExt::from(
        smart_agreement,
        hash,
        record.action().timestamp(),
        record.action().author().clone().into(),
    ))
}

/// Get all the SmartAgreements for the current agent
#[hdk_extern]
pub fn get_all_my_smart_agreements() -> ExternResult<Vec<Vec<SmartAgreementExt>>> {
    let author = agent_info()?.agent_initial_pubkey;
    handle_get_all_agents_smart_agreements(author)
}

/// Get all the SmartAgreements for a specific code template
#[hdk_extern]
pub fn get_smart_agreements_for_code_template(
    code_template_hash: ActionHash,
) -> ExternResult<Vec<SmartAgreementExt>> {
    handle_get_smart_agreements_for_code_template(code_template_hash, GetStrategy::Network)
}

/// Get the code template that is used to derive a specific SmartAgreement
#[hdk_extern]
pub fn get_code_template_for_smart_agreements(
    smart_agreement_hash: ActionHash,
) -> ExternResult<CodeTemplateExt> {
    handle_get_code_template_for_smart_agreements(smart_agreement_hash)
}

/// Get all versions of a SmartAgreement by following the update chain
/// both backwards (older versions) and forwards (newer versions)
#[hdk_extern]
pub fn get_smart_agreement_all_versions(
    hash: ActionHash,
) -> ExternResult<SmartAgreementWithVersion> {
    let result = get_entry_all_versions(hash.clone(), SmartAgreementExt::must_get)?;
    Ok(SmartAgreementWithVersion {
        smart_agreement: result.current_entry,
        other_versions: result.other_versions,
    })
}

/// Get every smart agreement in the requested folder together with its full version history.
/// Folder is a `String` (`"System"`/`"Lane"`/`"Public"`, case-sensitive) to match the wire
/// shape the gateway already emits; unknown values yield a `wasm_error`. Each agreement appears
/// once, with its version chain in the `SmartAgreementWithVersion` struct.
#[hdk_extern]
pub fn get_smart_agreements_with_versions(
    input: GetSmartAgreementsWithVersionsInput,
) -> ExternResult<Vec<SmartAgreementWithVersion>> {
    let folder = match input.folder.as_str() {
        "Public" => FolderType::Public,
        "System" => FolderType::System,
        "Lane" => FolderType::Lane,
        other => {
            return Err(wasm_error!(format!(
                "get_smart_agreements_with_versions: unknown folder `{other}` \
                 (expected one of `Public`, `System`, `Lane`)"
            )));
        }
    };
    let strategy = input.get_strategy.unwrap_or(GetStrategy::Network);

    // Reuse the same per-folder lookup the existing
    // `get_all_smart_agreements` extern uses, so the contract
    // (group ordering, fulfilled-flag handling, etc.) matches.
    let payloads = match folder {
        FolderType::Public => {
            SmartAgreement::get_all_payloads(TagFilter::Public("".to_string()), strategy)?
        }
        FolderType::System => {
            SmartAgreement::get_all_payloads(TagFilter::System("".to_string()), strategy)?
        }
        FolderType::Lane => {
            SmartAgreement::get_all_payloads(TagFilter::Lane("".to_string()), strategy)?
        }
    };
    let groups: Vec<Vec<SmartAgreementExt>> = payloads
        .into_iter()
        .map(SmartAgreementExt::from_loaded_links)
        .collect();

    let mut out = Vec::new();
    for group in groups {
        for mut sa in group {
            // make this extern's output the same as the dashboard's (per-row)
            if let Ok((fulfilled, _)) = is_fulfilled(&sa.id.clone().into(), sa.clone().into()) {
                if fulfilled {
                    sa.flag_as_fulfilled();
                }
            }

            // Resolve the version chain via the same helper
            // `get_smart_agreement_all_versions` uses internally
            match get_entry_all_versions(sa.id.clone().into(), SmartAgreementExt::must_get) {
                Ok(version_result) => {
                    out.push(SmartAgreementWithVersion {
                        smart_agreement: version_result.current_entry,
                        other_versions: version_result.other_versions,
                    });
                }
                Err(e) => {
                    warn!(
                        "get_smart_agreements_with_versions: skipping {} ({}): {}",
                        sa.id, sa.title, e
                    );
                    // Fall back to a single-version entry so the
                    // dashboard still shows the agreement card,
                    // just without a usable revision-index badge.
                    out.push(SmartAgreementWithVersion {
                        smart_agreement: sa,
                        other_versions: vec![],
                    });
                }
            }
        }
    }

    Ok(out)
}

/// Returns a bundle of a smart agreement with its version history and its raves.
#[hdk_extern]
pub fn get_agreement_bundle(
    options: GetAgreementBundleOptions,
) -> ExternResult<SmartAgreementBundle> {
    let _strategy = options.get_strategy.unwrap_or(GetStrategy::Network);

    // Resolve the version chain. `get_entry_all_versions` accepts
    // any hash in the chain (head or otherwise) and returns the
    // current head + other_versions. The returned head and
    // other_versions go straight into the bundle.
    let version_result =
        get_entry_all_versions(options.agreement_hash.clone(), SmartAgreementExt::must_get)?;
    let agreement = version_result.current_entry;
    let versions = version_result.other_versions;

    // Raves: union across the head + every other version,
    // deduplicated by `Transaction.id` (the rave's ActionHash).
    let raves = if options.include_raves {
        let mut seen: std::collections::BTreeSet<ActionHashB64> = std::collections::BTreeSet::new();
        let mut union: Vec<Transaction> = Vec::new();
        // Build the set of hashes to walk through. We push the head id
        // first so its raves sort the earliest in the union.
        // `Transaction.id` is an `ActionHashB64`, so we dedup on it
        let mut hashes_to_check: Vec<ActionHash> = vec![agreement.id.clone().into()];
        for v in &versions {
            hashes_to_check.push(v.id.clone().into());
        }
        for h in hashes_to_check {
            let txs = crate::externs::rave::get_raves_for_smart_agreement(h)?;
            for tx in txs {
                if seen.insert(tx.id.clone()) {
                    union.push(tx);
                }
            }
        }
        union.sort_by_key(|tx| std::cmp::Reverse(tx.timestamp));
        union
    } else {
        Vec::new()
    };

    // Template & template versions. The agreement may have no
    // resolvable template on legacy data — that's `None`, not an
    // error.
    let (template, template_versions) = if options.include_template {
        match crate::entries::smart_agreement::handle_get_code_template_for_smart_agreements(
            options.agreement_hash.clone(),
        ) {
            Ok(t) => {
                // Walk the template's version chain via the same
                // helper `get_code_template_all_versions` uses.
                let tid: ActionHash = t.id.clone().into();
                match get_entry_all_versions(tid, CodeTemplateExt::must_get) {
                    Ok(tv) => (Some(tv.current_entry), tv.other_versions),
                    Err(e) => {
                        warn!("get_agreement_bundle: template version walk failed: {}", e);
                        (Some(t), Vec::new())
                    }
                }
            }
            Err(e) => {
                warn!("get_agreement_bundle: no template resolvable: {e}");
                (None, Vec::new())
            }
        }
    } else {
        (None, Vec::new())
    };

    // The strategy only influences inner reads via the helpers; `get_entry_all_versions` takes no
    // strategy (it uses must_get), so `_strategy` is a placeholder until the helpers gain one.
    Ok(SmartAgreementBundle {
        agreement: Some(agreement),
        versions,
        raves,
        template,
        template_versions,
    })
}
