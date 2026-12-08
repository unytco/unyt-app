use crate::entries::proven_forks;
use crate::externs::progenitor_calls::global_units::{
    get_latest_unit_definition, handle_add_global_units,
};
use hdk::prelude::*;
use rave_engine::info;
use std::collections::{BTreeMap, BTreeSet};
use transactor_integrity::prelude::*;

/// This can only be used by the progenitor of the system
#[hdk_extern]
fn initialize_global_definition(payload: InitializeGlobalDefinition) -> ExternResult<ActionHash> {
    info!(
        "GLOBAL_DEF: Initializing global definition | units_count={}",
        payload.new_unit_definitions.len()
    );
    // The newest, not the one in force: a write replaces the newest of the
    // lineage, and an edit made while another is already pending would otherwise
    // branch it. "Nothing found" here also covers "could not be read":
    // `get_details` drops a link whose record it cannot fetch rather than
    // failing, so a partial or failed read is indistinguishable from an empty
    // one and routes to create.
    let current = latest_global_definition_opt(None)?;

    let held = if payload.new_unit_definitions.is_empty() {
        Vec::new()
    } else {
        symbols_held(current.as_ref())?
    };

    let mut service_units = BTreeMap::new();
    let mut created_fees = Vec::new();
    let mut created_symbols: Vec<String> = Vec::new();
    for NewUnit { definition, fee } in payload.new_unit_definitions {
        if let Some((index, _)) = held
            .iter()
            .find(|(_, symbol)| *symbol == definition.unit_symbol)
        {
            return Err(wasm_error!(
                "the global definition already holds {} at index {}: charge or update that unit \
                 rather than adding a second one of the same symbol",
                definition.unit_symbol,
                index
            ));
        }
        if created_symbols.contains(&definition.unit_symbol) {
            return Err(wasm_error!(
                "this write names {} twice, and a definition holds one unit per symbol",
                definition.unit_symbol
            ));
        }
        created_symbols.push(definition.unit_symbol.clone());
        let (unit_index, action_hash) = handle_add_global_units(definition)?;
        if let Some(terms) = fee {
            created_fees.push(terms.on_unit(unit_index, action_hash.clone()));
        }
        if service_units
            .insert(unit_index.to_string(), action_hash)
            .is_some()
        {
            return Err(wasm_error!(
                "the unit registry gave two of this write's units the index {}",
                unit_index
            ));
        }
    }

    let mut global_definition = payload.global_definition;
    global_definition
        .system_rave_agreements
        .compute_transaction_fee
        .unit_fees
        .extend(created_fees);

    // Migration trust is written only through the top-level override. A nested value
    // is legitimate only when it is the empty default, the unchanged current config,
    // or exactly the override being applied; anything else is the wrong channel, and
    // dropping it silently would lose the caller's config.
    let nested = &global_definition.migration;
    let nested_is_legitimate = *nested == MigrationConfig::default()
        || Some(nested) == payload.migration.as_ref()
        || current.as_ref().is_some_and(|old| *nested == old.migration);
    if !nested_is_legitimate {
        return Err(wasm_error!(
            "GlobalDefinition migration config is written only through the top-level `migration` override; `global_definition.migration` is ignored — pass the override, and leave the nested field as the config you read (or default)"
        ));
    }

    if let Some(old) = current {
        return update_global_definition(
            old,
            global_definition,
            payload.migration,
            UnitIndexMap(service_units),
        );
    }

    if service_units.is_empty() {
        let (unit_index, action_hash) = handle_add_global_units(UnitDefinition::base_unit())?;
        service_units.insert(unit_index.to_string(), action_hash);
    }

    global_definition.lane_def.service_units = UnitIndexMap(service_units);
    // The explicit override only, so a fresh create with no override starts from
    // the empty default and a non-wizard write can never set migration trust.
    global_definition.migration = payload.migration.unwrap_or_default();
    let action_hash = create_entry(EntryTypes::GlobalDefinition(global_definition))?;
    let system_anchor = AlliancePaths::new()
        .global_rave_agreements
        .path_entry_hash()?;
    create_link(
        system_anchor,
        action_hash.clone(),
        LinkTypes::SystemAnchor,
        "global_definition",
    )?;
    info!(
        "GLOBAL_DEF: Global definition initialized successfully | hash={:?}",
        action_hash
    );
    Ok(action_hash)
}

/// A unit the DHT cannot answer for stops the write: read as a symbol the
/// definition does not hold, it would let a second unit of that symbol in.
fn symbols_held(current: Option<&GlobalDefinitionExt>) -> ExternResult<Vec<(String, String)>> {
    let Some(current) = current else {
        return Ok(Vec::new());
    };
    current
        .lane_def
        .service_units
        .0
        .iter()
        .map(|(index, unit)| {
            let definition = get_latest_unit_definition(&unit.clone().into()).map_err(|e| {
                wasm_error!(
                    "the unit at index {} could not be read, so this write cannot be checked for \
                     a unit the definition already holds: {:?}",
                    index,
                    e
                )
            })?;
            Ok((index.clone(), definition.unit_symbol))
        })
        .collect()
}

/// This can only be used by the progenitor of the system
/// and the System Anchors
fn update_global_definition(
    old: GlobalDefinitionExt,
    mut pre_global_definition: GlobalDefinition,
    migration: Option<MigrationConfig>,
    service_units: UnitIndexMap,
) -> ExternResult<ActionHash> {
    super::place_after(
        old.lane_def.expiration_date,
        &mut pre_global_definition.lane_def,
    )?;

    let mut latest_service_units = old.lane_def.service_units;
    latest_service_units.0.extend(service_units.0);
    pre_global_definition.lane_def.service_units = latest_service_units;

    // The prior trust carries forward unless this write explicitly overrides it:
    // only the progenitor migration wizard sets the override, and every other
    // GD-write leaves it None.
    pre_global_definition.migration = migration.unwrap_or(old.migration);

    update_entry(
        old.id.into(),
        EntryTypes::GlobalDefinition(pre_global_definition),
    )
}

/// Every lineage the system anchor answers for, as the record of its newest
/// version, newest write first.
fn global_definition_records(get_strategy: GetStrategy) -> ExternResult<Vec<Record>> {
    let system_anchor = AlliancePaths::new()
        .global_rave_agreements
        .path_entry_hash()?;
    let mut values = get_links_and_load_type::<GlobalDefinition>(
        LinkQuery::try_new(system_anchor, LinkTypes::SystemAnchor)?,
        get_strategy,
    )?;
    values.sort_by_key(|loaded| std::cmp::Reverse(loaded.record.action().timestamp()));
    Ok(values.into_iter().map(|loaded| loaded.record).collect())
}

fn global_definition_ext(record: Record) -> ExternResult<GlobalDefinitionExt> {
    let id: ActionHashB64 = record.action_address().clone().into();
    Ok(GlobalDefinitionExt::from((
        id,
        GlobalDefinition::try_from(record)?,
    )))
}

/// The newest definition, whether or not it is in force yet. A write replaces
/// this one; a spend wants [`current_global_definition_opt`] instead.
pub fn latest_global_definition_opt(
    get_strategy: Option<GetStrategy>,
) -> ExternResult<Option<GlobalDefinitionExt>> {
    let get_strategy = get_strategy.unwrap_or(GetStrategy::Network);
    global_definition_records(get_strategy)?
        .into_iter()
        .next()
        .map(global_definition_ext)
        .transpose()
}

/// `None` when nothing answers for a definition: an empty anchor, a record the DHT
/// answers as absent, or nothing at its effective date yet.
pub fn current_global_definition_opt(
    get_strategy: Option<GetStrategy>,
) -> ExternResult<Option<GlobalDefinitionExt>> {
    let t0 = sys_time()?;
    let get_strategy = get_strategy.unwrap_or(GetStrategy::Network);
    info!(
        "GLOBAL_DEF: Retrieving current global definition | strategy={:?}",
        get_strategy
    );
    let current_timestamp = sys_time()?;

    let mut gd = None;
    for latest in global_definition_records(get_strategy)? {
        let in_force = super::version_in_force(latest, get_strategy, |record| {
            Ok(GlobalDefinition::try_from(record.clone())?
                .lane_def
                .effective_start_date
                <= current_timestamp)
        })?;
        if let Some(record) = in_force {
            gd = Some(global_definition_ext(record)?);
            break;
        }
    }
    if let Some(gd) = &gd {
        let elapsed_ms = (sys_time()?.as_micros() - t0.as_micros()) / 1000;
        info!("GLOBAL_DEF: Global definition retrieved successfully | id={:?} effective_start={:?} elapsed_ms={}",
            gd.id,
            gd.lane_def.effective_start_date,
            elapsed_ms
        );
    }
    Ok(gd)
}

/// The definition a write replaces and an editor builds on: the newest, pending
/// or not. A spend wants [`get_current_global_definition`], which is a different
/// entry whenever an edit is waiting for the boundary.
#[hdk_extern]
pub fn get_latest_global_definition(
    get_strategy: Option<GetStrategy>,
) -> ExternResult<GlobalDefinitionExt> {
    latest_global_definition_opt(get_strategy)?
        .ok_or_else(|| wasm_error!("No Global Definition found"))
}

#[hdk_extern]
pub fn get_current_global_definition(
    get_strategy: Option<GetStrategy>,
) -> ExternResult<GlobalDefinitionExt> {
    // The absence message is a wire contract: the migration-service TooEarly
    // classifier and the app's too-early-install retry both key on it.
    current_global_definition_opt(get_strategy)?
        .ok_or_else(|| wasm_error!("No Global Definition found for current timestamp"))
}

/// Any read it cannot complete fails the whole list: a missing row would let a
/// commitment be paid twice.
#[hdk_extern]
pub fn get_recovered_commitments(_: ()) -> ExternResult<Vec<RecoveredCommitment>> {
    let mut recoveries: Vec<UnitRecovery> = Vec::new();
    for definition in every_global_definition()? {
        if let Some(recovery) = definition.unit_recovery {
            if !recoveries.contains(&recovery) {
                recoveries.push(recovery);
            }
        }
    }
    let mut recovered = Vec::new();
    for recovery in &recoveries {
        recovered.extend(recovered_by(recovery)?);
    }
    Ok(recovered)
}

/// Read forward from the anchor's links, since [`global_definition_records`]
/// drops a version it cannot fetch.
fn every_global_definition() -> ExternResult<Vec<GlobalDefinition>> {
    let anchor = AlliancePaths::new()
        .global_rave_agreements
        .path_entry_hash()?;
    let links = get_links_retried(
        LinkQuery::try_new(anchor, LinkTypes::SystemAnchor)?,
        GetStrategy::Network,
    )?;
    // Where this node is no authority, Holochain reports another author's
    // rejected link or update as valid, so only the progenitor's are read.
    let progenitor = AllianceDnaProps::new()?.progenitor_pubkey;
    let by_progenitor = |author: &AgentPubKey| progenitor.as_ref().is_none_or(|p| p == author);
    let mut unread = Vec::new();
    for link in links {
        if by_progenitor(&link.author) {
            unread.push(link.target.clone().into_action_hash().ok_or_else(|| {
                wasm_error!("The anchor links {}, which is no definition", link.target)
            })?);
        }
    }
    let mut read = BTreeSet::new();
    let mut versions = Vec::new();
    while let Some(hash) = unread.pop() {
        if !read.insert(hash.clone()) {
            continue;
        }
        let Some(Details::Record(details)) = get_details_one(hash.clone(), GetOptions::network())?
        else {
            return Err(wasm_error!(
                "The global definition version {} cannot be read",
                hash
            ));
        };
        GlobalDefinition::ensure_declared_by(&details.record)?;
        for update in &details.updates {
            if by_progenitor(update.action().author()) {
                unread.push(update.action_address().clone());
            }
        }
        versions.push(GlobalDefinition::try_from(details.record)?);
    }
    // Every network holds a definition, so none means this node saw none.
    if versions.is_empty() {
        return Err(wasm_error!(
            "No global definition is visible from this node"
        ));
    }
    Ok(versions)
}

fn recovered_by(recovery: &UnitRecovery) -> ExternResult<Vec<RecoveredCommitment>> {
    let agent = AgentPubKey::from(recovery.agent.clone());
    let activity = get_agent_activity(
        agent.clone(),
        ChainQueryFilter::new(),
        ActivityRequest::Status,
        GetOptions::network(),
    )?;
    if proven_forks(&agent, &activity.warrants).next().is_some() {
        return Err(wasm_error!(
            "The recovery agent {}'s chain is forked",
            recovery.agent
        ));
    }
    let head = match activity.status {
        ChainStatus::Valid(head) | ChainStatus::Closed(head) => head,
        // No chain the network has seen means no run.
        ChainStatus::Empty => return Ok(Vec::new()),
        status => {
            return Err(wasm_error!(
                "The recovery agent {}'s chain cannot be read: {status:?}",
                recovery.agent
            ))
        }
    };
    let top = must_get_action(head.hash)?;
    if *top.action().author() != agent || top.action().action_seq() != head.action_seq {
        return Err(wasm_error!(
            "The head served for {} is not its action at {}",
            recovery.agent,
            head.action_seq
        ));
    }
    let Some((run, rave)) =
        Runs::new(AuthorsChain::reading_from(&top)).latest(&recovery.agreement.clone().into())?
    else {
        return Ok(Vec::new());
    };
    let recovered = rave
        .output
        .carryover
        .as_ref()
        .and_then(|carryover| carryover.get("recovered"))
        .and_then(|recovered| recovered.as_object())
        .filter(|recovered| !recovered.is_empty())
        .ok_or_else(|| wasm_error!("The recovery run {} holds no recovered set", run))?;
    recovered
        .iter()
        .map(|(commitment, method)| {
            Ok(RecoveredCommitment {
                commitment: parse_hash::<hash_type::Action>(commitment)
                    .map_err(|e| {
                        wasm_error!("The recovery run {} names {}: {}", run, commitment, e)
                    })?
                    .into(),
                method: method
                    .as_str()
                    .ok_or_else(|| {
                        wasm_error!(
                            "The recovery run {} names no method for {}",
                            run,
                            commitment
                        )
                    })?
                    .to_string(),
                agent: recovery.agent.clone(),
                agreement: recovery.agreement.clone(),
                run: run.clone().into(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use rave_engine::test_support::chain::{serve_chains, TestChain};
    use rave_engine::types::entries::global::global_definition::fixture::global_definition_ext;
    use serde_json::json;

    fn naming(agent: u8, agreement: u8) -> UnitRecovery {
        UnitRecovery {
            agent: AgentPubKey::from_raw_32(vec![agent; 32]).into(),
            agreement: ActionHash::from_raw_32(vec![agreement; 32]).into(),
        }
    }

    const PROGENITOR: u8 = 1;

    fn definition_naming(naming: &Option<UnitRecovery>) -> Entry {
        let mut definition = GlobalDefinition::from(global_definition_ext(vec![]));
        definition.unit_recovery = naming.clone();
        Entry::try_from(definition).expect("a definition")
    }

    fn update_of(
        chain: &mut TestChain,
        replaced: &Record,
        naming: &Option<UnitRecovery>,
    ) -> Record {
        let entry = definition_naming(naming);
        let (entry_type, original_entry_address) = replaced
            .action()
            .entry_data()
            .map(|(hash, entry_type)| (entry_type.clone(), hash.clone()))
            .expect("a definition entry");
        chain.push(
            Timestamp::from_micros(chain.len() as i64),
            ActionData::Update(UpdateData {
                original_action_address: replaced.action_address().clone(),
                original_entry_address,
                entry_type,
                entry_hash: EntryHash::with_data_sync(&entry),
            }),
            RecordEntry::Present(entry),
        )
    }

    fn lineage(author: u8, namings: &[Option<UnitRecovery>]) -> Vec<Record> {
        let mut chain = TestChain::new(AgentPubKey::from_raw_32(vec![author; 32]));
        let mut versions = vec![chain.push_entry::<GlobalDefinition>(
            Timestamp::from_micros(1),
            definition_naming(&namings[0]),
        )];
        for naming in &namings[1..] {
            let version = update_of(&mut chain, versions.last().expect("a version"), naming);
            versions.push(version);
        }
        versions
    }

    fn run_of(agreement: &UnitRecovery, carryover: Option<serde_json::Value>) -> Entry {
        Entry::try_from(RAVE {
            code_template: ActionHash::from_raw_36(vec![3; 36]),
            smart_agreement: agreement.agreement.clone().into(),
            required_inputs: Box::new(RAVEInput::new(
                RAVEInputHandler::new(),
                RAVEInputHandler::new(),
            )),
            output: Box::new(RAVEOutput {
                carryover,
                ..Default::default()
            }),
            global_definition: ActionHash::from_raw_36(vec![4; 36]),
            lane_definitions: vec![],
            executed_timestamp: Timestamp::from_micros(0),
        })
        .expect("a run")
    }

    fn recovering(commitments: &[(&ActionHash, &str)]) -> Option<serde_json::Value> {
        let recovered: serde_json::Map<String, serde_json::Value> = commitments
            .iter()
            .map(|(commitment, method)| (commitment.to_string(), json!(method)))
            .collect();
        Some(json!({ "recovered": recovered }))
    }

    fn valid(chain: &TestChain) -> ChainStatus {
        ChainStatus::Valid(ChainHead {
            action_seq: chain.top().action().action_seq(),
            hash: chain.top().action_address().clone(),
        })
    }

    /// What the network serves: `versions` linked from the anchor by their create.
    #[derive(Clone, Default)]
    struct Served {
        versions: Vec<Record>,
        unreadable: Option<ActionHash>,
        chains: Vec<(TestChain, ChainStatus)>,
        warrants: Vec<SignedWarrant>,
        held: Vec<SignedActionHashed>,
        without_progenitor: bool,
    }

    fn serve(served: Served) {
        let Served {
            versions,
            unreadable,
            chains,
            warrants,
            held,
            without_progenitor,
        } = served;
        let mut mock = MockHdkT::new();
        mock.expect_zome_info()
            .returning(|_| Ok(crate::test_support::transactor_zome_info()));
        crate::test_support::accepting_test_signatures(&mut mock);
        let progenitor =
            (!without_progenitor).then(|| AgentPubKey::from_raw_32(vec![PROGENITOR; 32]));
        mock.expect_dna_info().returning(move |_| {
            Ok(DnaInfo {
                name: "alliance".into(),
                hash: DnaHash::from_raw_36(vec![9; 36]),
                modifiers: DnaModifiers {
                    network_seed: String::new(),
                    properties: AllianceDnaProps::for_test(progenitor.clone())
                        .try_into()
                        .expect("dna properties"),
                },
                zome_names: vec![],
            })
        });
        let creates: Vec<SignedActionHashed> = versions
            .first()
            .map(|create| create.signed_action().clone())
            .into_iter()
            .collect();
        mock.expect_get_links().returning(move |queries| {
            Ok(queries
                .iter()
                .map(|query| {
                    creates
                        .iter()
                        .map(|create| Link {
                            author: create.action().author().clone(),
                            base: query.base_address.clone(),
                            target: create.as_hash().clone().into(),
                            timestamp: Timestamp::from_micros(0),
                            zome_index: ZomeIndex(0),
                            link_type: LinkType(0),
                            tag: LinkTag::new("global_definition"),
                            create_link_hash: ActionHash::from_raw_36(vec![5; 36]),
                        })
                        .collect()
                })
                .collect())
        });
        mock.expect_get_details().returning(move |inputs| {
            Ok(inputs
                .iter()
                .map(|input| {
                    let at = versions.iter().position(|version| {
                        AnyDhtHash::from(version.action_address().clone()) == input.any_dht_hash
                    })?;
                    let hash = versions[at].action_address();
                    if unreadable.as_ref() == Some(hash) {
                        return None;
                    }
                    Some(Details::Record(RecordDetails {
                        record: versions[at].clone(),
                        validation_status: ValidationStatus::Valid,
                        deletes: vec![],
                        updates: versions
                            .get(at + 1)
                            .map(|update| update.signed_action().clone())
                            .into_iter()
                            .collect(),
                    }))
                })
                .collect())
        });
        let statuses: Vec<(AgentPubKey, ChainStatus)> = chains
            .iter()
            .map(|(chain, status)| (chain.author().clone(), status.clone()))
            .collect();
        mock.expect_get_agent_activity().returning(move |input| {
            Ok(AgentActivityStatus {
                valid_activity: vec![],
                rejected_activity: vec![],
                status: statuses
                    .iter()
                    .find(|(agent, _)| *agent == input.agent_pubkey)
                    .map(|(_, status)| status.clone())
                    .unwrap_or_default(),
                highest_observed: None,
                warrants: warrants.clone(),
            })
        });
        serve_chains(
            &mut mock,
            chains.into_iter().map(|(chain, _)| chain).collect(),
            held.into_iter()
                .map(|action| {
                    (
                        action.as_hash().clone(),
                        Record::new(action, RecordEntry::NA),
                    )
                })
                .collect(),
        );
        set_hdk(mock);
    }

    fn row(
        commitment: &ActionHash,
        method: &str,
        by: &UnitRecovery,
        run: &Record,
    ) -> RecoveredCommitment {
        RecoveredCommitment {
            commitment: commitment.clone().into(),
            method: method.to_string(),
            agent: by.agent.clone(),
            agreement: by.agreement.clone(),
            run: run.action_address().clone().into(),
        }
    }

    #[test]
    fn every_agreement_any_version_named_lists_its_latest_runs_recovered_set() {
        let (first, second) = (naming(31, 41), naming(32, 42));
        let (stranded, unowned) = (
            ActionHash::from_raw_32(vec![61; 32]),
            ActionHash::from_raw_32(vec![62; 32]),
        );
        let mut runs = TestChain::new(first.agent.clone().into());
        runs.push_entry::<RAVE>(
            Timestamp::from_micros(1),
            run_of(&first, recovering(&[(&stranded, "stranded_commitment")])),
        );
        let latest = runs.push_entry::<RAVE>(
            Timestamp::from_micros(2),
            run_of(
                &first,
                recovering(&[
                    (&stranded, "stranded_commitment"),
                    (&unowned, "not_an_agent_key"),
                ]),
            ),
        );
        runs.push_entry::<RAVE>(Timestamp::from_micros(3), run_of(&naming(31, 43), None));
        let mut never_ran = TestChain::new(second.agent.clone().into());
        never_ran.fill(2, Timestamp::from_micros(1));
        let mut versions = lineage(
            PROGENITOR,
            &[
                Some(first.clone()),
                Some(second),
                Some(first.clone()),
                None,
                Some(naming(34, 45)),
            ],
        );
        let forged = naming(33, 44);
        let mut foreign = TestChain::new(forged.agent.clone().into());
        versions.push(update_of(&mut foreign, &versions[4], &Some(forged.clone())));
        let forged_run = foreign.push_entry::<RAVE>(
            Timestamp::from_micros(9),
            run_of(&forged, recovering(&[(&stranded, "stranded_commitment")])),
        );
        let served = Served {
            versions,
            chains: vec![
                (runs.clone(), valid(&runs)),
                (never_ran.clone(), valid(&never_ran)),
                (foreign.clone(), valid(&foreign)),
            ],
            ..Served::default()
        };
        let key = |row: &RecoveredCommitment| (row.commitment.to_string(), row.agent.to_string());
        let listed = |served: Served| {
            serve(served);
            let mut listed = get_recovered_commitments(()).expect("every read answers");
            listed.sort_by_key(key);
            listed
        };
        let mut expected = vec![
            row(&stranded, "stranded_commitment", &first, &latest),
            row(&unowned, "not_an_agent_key", &first, &latest),
        ];
        expected.sort_by_key(key);
        assert_eq!(listed(served.clone()), expected);

        expected.push(row(&stranded, "stranded_commitment", &forged, &forged_run));
        expected.sort_by_key(key);
        let without_progenitor = Served {
            without_progenitor: true,
            ..served
        };
        assert_eq!(listed(without_progenitor), expected);
    }

    #[test]
    fn what_it_cannot_read_or_trust_fails_the_whole_list() {
        let named = naming(31, 41);
        let commitment = ActionHash::from_raw_32(vec![61; 32]);
        let mut runs = TestChain::new(named.agent.clone().into());
        runs.push_entry::<RAVE>(
            Timestamp::from_micros(1),
            run_of(&named, recovering(&[(&commitment, "stranded_commitment")])),
        );
        let with_set = |set: Option<serde_json::Value>| {
            let mut chain = runs.clone();
            chain.push_entry::<RAVE>(Timestamp::from_micros(2), run_of(&named, set));
            chain
        };
        let (no_set, empty_set) = (with_set(None), with_set(Some(json!({ "recovered": {} }))));
        let unparseable = with_set(Some(json!({ "recovered": { "": "stranded_commitment" } })));
        let mut elsewhere = TestChain::new(AgentPubKey::from_raw_32(vec![35; 32]));
        elsewhere.fill(1, Timestamp::from_micros(1));
        let (fork, pair) = crate::test_support::proven_fork(&named.agent.clone().into());
        let reading = |chain: &TestChain, status: ChainStatus| Served {
            versions: lineage(PROGENITOR, &[None, Some(named.clone())]),
            chains: vec![(chain.clone(), status)],
            ..Served::default()
        };
        let head = |seq: u32, chain: &TestChain| {
            ChainStatus::Valid(ChainHead {
                action_seq: seq,
                hash: chain.top().action_address().clone(),
            })
        };
        let unread = reading(&runs, valid(&runs));
        let cases = [
            (Served::default(), "No global definition is visible"),
            (
                Served {
                    versions: lineage(35, &[Some(named.clone())]),
                    ..unread.clone()
                },
                "No global definition is visible",
            ),
            (
                Served {
                    unreadable: Some(unread.versions[1].action_address().clone()),
                    ..unread.clone()
                },
                "cannot be read",
            ),
            (
                reading(
                    &runs,
                    ChainStatus::Forked(ChainFork {
                        fork_seq: 1,
                        first_action: ActionHash::from_raw_36(vec![7; 36]),
                        second_action: ActionHash::from_raw_36(vec![8; 36]),
                    }),
                ),
                "chain cannot be read",
            ),
            (
                reading(
                    &runs,
                    ChainStatus::Invalid(ChainHead {
                        action_seq: 1,
                        hash: ActionHash::from_raw_36(vec![7; 36]),
                    }),
                ),
                "chain cannot be read",
            ),
            (
                Served {
                    warrants: vec![fork],
                    held: pair.to_vec(),
                    ..unread.clone()
                },
                "is forked",
            ),
            (
                reading(
                    &runs,
                    ChainStatus::Valid(ChainHead {
                        action_seq: 9,
                        hash: ActionHash::from_raw_36(vec![9; 36]),
                    }),
                ),
                "HostShortCircuit",
            ),
            (
                Served {
                    chains: vec![
                        (runs.clone(), head(elsewhere.len() as u32 - 1, &elsewhere)),
                        (elsewhere.clone(), valid(&elsewhere)),
                    ],
                    ..unread.clone()
                },
                "is not its action",
            ),
            (reading(&runs, head(9, &runs)), "is not its action"),
            (reading(&no_set, valid(&no_set)), "holds no recovered set"),
            (
                reading(&empty_set, valid(&empty_set)),
                "holds no recovered set",
            ),
            (
                reading(&unparseable, valid(&unparseable)),
                "a hash string starts with u",
            ),
        ];
        for (served, refusal) in cases {
            serve(served);
            let refused = get_recovered_commitments(()).expect_err(refusal);
            assert!(format!("{refused:?}").contains(refusal), "{refused:?}");
        }
    }
}
