use crate::externs::progenitor_calls::lane_definition::get_latest_lane_definition;
use crate::externs::progenitor_calls::version_in_force;
use hdk::prelude::*;
use rave_engine::warn;
use transactor_integrity::prelude::*;

fn collect_lane_agreement_hashes(lane: &LaneDefinitionExt) -> Vec<ActionHash> {
    let mut hashes = Vec::new();
    if let Some(ref adjustment) = lane.rave_agreements.credit_limit_adjustment {
        hashes.push(adjustment.clone().into());
    }
    if let Some(ref bridging) = lane.rave_agreements.bridging_agreement {
        hashes.push(bridging.clone().into());
    }
    hashes.push(lane.rave_agreements.proof_of_service.clone().into());
    for hash in &lane.additional_rave_agreements {
        hashes.push(hash.clone().into());
    }
    hashes
}

/// Lane definition plus every referenced agreement with its version chain.
#[hdk_extern]
pub fn get_project_bundle(options: GetProjectBundleOptions) -> ExternResult<ProjectBundle> {
    let _strategy = options.get_strategy.unwrap_or(GetStrategy::Network);
    let loaded = get_latest_lane_definition(&options.lane_id.clone().into())?;
    let lane = LaneDefinitionExt::from(
        options.lane_id.clone(),
        loaded.record.action_address().clone(),
        loaded.entry,
    );

    let mut agreements = Vec::new();
    for hash in collect_lane_agreement_hashes(&lane) {
        match get_entry_all_versions(hash.clone(), SmartAgreementExt::must_get) {
            Ok(version_result) => {
                agreements.push(SmartAgreementWithVersion {
                    smart_agreement: version_result.current_entry,
                    other_versions: version_result.other_versions,
                });
            }
            Err(e) => {
                warn!("get_project_bundle: skipping {:?}: {}", hash, e);
            }
        }
    }

    Ok(ProjectBundle { lane, agreements })
}

#[hdk_extern]
pub fn update_lane_basic_properties(update: LaneBasicPropertiesExt) -> ExternResult<ActionHash> {
    let latest_record =
        get_latest_lane_basic_properties(&update.id.clone().into(), GetStrategy::Network)?;
    let lane_basic_properties: LaneBasicProperties = update.into();

    update_entry(
        latest_record.record.action_address().clone(),
        EntryTypes::LaneBasicProperties(lane_basic_properties),
    )
}

#[hdk_extern]
pub fn get_all_lane(strategy: Option<GetStrategy>) -> ExternResult<Vec<LaneExt>> {
    let strategy = strategy.unwrap_or(GetStrategy::Network);
    // Get links from the system anchor
    let system_anchor = AlliancePaths::new().lanes.path_entry_hash()?;
    let values = get_links_and_load_type::<LaneBasicProperties>(
        LinkQuery::try_new(system_anchor, LinkTypes::SystemAnchor)?,
        strategy,
    )?;

    // Convert to LaneBasicPropertiesExt more efficiently
    let links: Vec<LaneBasicPropertiesExt> = values
        .into_iter()
        .map(|latest_record| {
            LaneBasicPropertiesExt::from(latest_record.original_record_hash, latest_record.entry)
        })
        .collect();

    // Process Lane definitions more efficiently
    let data = links
        .into_iter()
        .map(|link| {
            let lane_definition = get_latest_lane_definition(&link.id.clone()).ok();
            LaneExt {
                basic_properties: link.clone(),
                definition: lane_definition.map(|def| {
                    LaneDefinitionExt::from(
                        link.id.clone().into(),
                        def.record.action_address().clone(),
                        def.entry,
                    )
                }),
            }
        })
        .collect();

    Ok(data)
}

pub fn get_latest_lane_basic_properties(
    id: &ActionHash,
    strategy: GetStrategy,
) -> ExternResult<LoadedLinks<LaneBasicProperties>> {
    let system_anchor = AlliancePaths::new().lanes.path_entry_hash()?;
    let values = get_links_and_load_type::<LaneBasicProperties>(
        LinkQuery::try_new(system_anchor, LinkTypes::SystemAnchor)?,
        strategy,
    )?;

    values
        .iter()
        .find(|latest_record| latest_record.original_record_hash == id.clone())
        .cloned()
        .ok_or_else(|| wasm_error!("LaneBasicProperties not found"))
}

/// The lane definitions a spend over these units must cite: the version of each
/// lane's definition that is in force, not the newest. A lane whose definition
/// is edited has a pending version until the one in force expires, and a spend
/// citing the pending one is refused.
pub fn get_lane_definitions_for_unique_indices(
    unique_indices: Vec<String>,
) -> ExternResult<Vec<ActionHash>> {
    let now = sys_time()?;
    let mut in_force = Vec::new();
    for lane in get_all_lane(Some(GetStrategy::Local))? {
        let Some(definition) = lane.definition else {
            continue;
        };
        if !definition
            .service_units
            .get_unit_indexes()
            .iter()
            .all(|index| unique_indices.contains(index))
        {
            continue;
        }
        let newest = must_get_record(definition.definition_hash.clone().into())?;
        if let Some(record) = definition_in_force(newest, now)? {
            in_force.push(record.action_address().clone());
        }
    }
    Ok(in_force)
}

/// The version of each of these lane definitions that is in force now. A client
/// holds the newest version of a lane's definition, which is the pending one
/// whenever an edit is waiting, and a spend citing a pending definition is
/// refused. Which version is in force is the DNA's to answer: nothing in the
/// lane list says it.
#[hdk_extern]
pub fn get_lane_definitions_in_force(newest: Vec<ActionHash>) -> ExternResult<Vec<ActionHash>> {
    let now = sys_time()?;
    let mut in_force = Vec::new();
    for hash in newest {
        if let Some(record) = definition_in_force(must_get_record(hash)?, now)? {
            in_force.push(record.action_address().clone());
        }
    }
    Ok(in_force)
}

fn definition_in_force(newest: Record, now: Timestamp) -> ExternResult<Option<Record>> {
    version_in_force(newest, GetStrategy::Local, |record| {
        Ok(LaneDefinition::try_from(record.clone())?.effective_start_date <= now)
    })
}

/// The version in force now of each lane these definitions belong to. A
/// negotiation's later leg carries the lanes its earlier leg cited, and once a
/// boundary passes those have expired and a leg citing them is refused.
pub fn lane_definitions_carried_forward(cited: &[ActionHash]) -> ExternResult<Vec<ActionHash>> {
    let now = sys_time()?;
    cited
        .iter()
        .map(|version| {
            carried_forward(
                version.clone(),
                now,
                |lane| Ok(LaneDefinition::must_get(lane)?.expiration_date),
                replacement_of,
            )
        })
        .collect()
}

/// A cited version has begun and windows tile, so one that has not expired is
/// the one in force. One that expired with nothing after it comes back as it
/// is, and validation refuses the leg for citing an expired lane.
fn carried_forward(
    mut version: ActionHash,
    now: Timestamp,
    expiry_of: impl Fn(&ActionHash) -> ExternResult<Timestamp>,
    replacement_of: impl Fn(&ActionHash) -> ExternResult<Option<ActionHash>>,
) -> ExternResult<ActionHash> {
    while expiry_of(&version)? < now {
        match replacement_of(&version)? {
            Some(replacement) => version = replacement,
            None => {
                warn!(
                    "TX: Lane definition expired with nothing replacing it | lane_definition={:?}",
                    version
                );
                break;
            }
        }
    }
    Ok(version)
}

fn replacement_of(version: &ActionHash) -> ExternResult<Option<ActionHash>> {
    match get_details(version.clone(), GetOptions::network())? {
        Some(Details::Record(details)) => Ok(newest_replacement(
            details.record.action().author(),
            details.updates,
        )),
        _ => Err(wasm_error!(
            "Lane definition {:?} could not be read to find what replaces it",
            version
        )),
    }
}

/// Only a definition's own author may replace it, which validation holds
/// every update to.
fn newest_replacement(
    author: &AgentPubKey,
    updates: Vec<SignedActionHashed>,
) -> Option<ActionHash> {
    updates
        .into_iter()
        .filter(|update| update.action().author() == author)
        .max_by_key(|update| update.action().timestamp())
        .map(|update| update.action_address().clone())
}

fn must_get_record(hash: ActionHash) -> ExternResult<Record> {
    get(
        hash.clone(),
        GetOptions::default().with_strategy(GetStrategy::Local),
    )?
    .ok_or_else(|| wasm_error!("Lane definition {:?} is not held locally", hash))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::agent;
    use std::cell::RefCell;
    use std::collections::HashMap;

    fn version(seed: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![seed; 36])
    }

    /// A lineage of versions `1..=count`, each replacing the one before it and
    /// expiring at `10 * seed`. Every replacement lookup is recorded.
    struct Lineage {
        count: u8,
        looked_up: RefCell<Vec<ActionHash>>,
    }

    impl Lineage {
        fn new(count: u8) -> Self {
            Self {
                count,
                looked_up: RefCell::new(Vec::new()),
            }
        }

        fn carried_forward(&self, from: u8, now: i64) -> ActionHash {
            let seeds: HashMap<ActionHash, u8> =
                (1..=self.count).map(|seed| (version(seed), seed)).collect();
            carried_forward(
                version(from),
                Timestamp::from_micros(now),
                |v| Ok(Timestamp::from_micros(i64::from(seeds[v]) * 10)),
                |v| {
                    self.looked_up.borrow_mut().push(v.clone());
                    let next = seeds[v] + 1;
                    Ok((next <= self.count).then(|| version(next)))
                },
            )
            .unwrap()
        }
    }

    #[test]
    fn a_version_still_in_its_window_is_kept_without_reading_what_replaces_it() {
        let lineage = Lineage::new(3);

        assert_eq!(lineage.carried_forward(1, 10), version(1));
        assert!(lineage.looked_up.borrow().is_empty());
    }

    #[test]
    fn an_expired_version_gives_way_to_the_replacement_in_force() {
        assert_eq!(Lineage::new(3).carried_forward(1, 11), version(2));
    }

    #[test]
    fn several_boundaries_are_followed_to_the_version_in_force() {
        assert_eq!(Lineage::new(3).carried_forward(1, 25), version(3));
    }

    #[test]
    fn a_lineage_that_expired_with_nothing_after_it_ends_at_its_newest() {
        assert_eq!(Lineage::new(3).carried_forward(1, 99), version(3));
    }

    fn update_by(author: u8, micros: i64, entry: u8) -> SignedActionHashed {
        let action = Action {
            header: ActionHeader {
                author: agent(author),
                timestamp: Timestamp::from_micros(micros),
                action_seq: 5,
                prev_action: Some(version(9)),
            },
            data: ActionData::Update(UpdateData {
                original_action_address: version(1),
                original_entry_address: EntryHash::from_raw_36(vec![1; 36]),
                entry_type: EntryType::AgentPubKey,
                entry_hash: EntryHash::from_raw_36(vec![entry; 36]),
            }),
        };
        SignedActionHashed::with_presigned(
            ActionHashed::from_content_sync(action),
            Signature([0; 64]),
        )
    }

    #[test]
    fn a_replacement_by_anyone_but_the_definitions_author_is_passed_over() {
        let honest = update_by(1, 10, 2);
        let stranger = update_by(2, 20, 3);

        assert_eq!(
            newest_replacement(&agent(1), vec![stranger.clone(), honest.clone()]),
            Some(honest.action_address().clone())
        );
        assert_eq!(newest_replacement(&agent(1), vec![stranger]), None);
        assert_eq!(newest_replacement(&agent(1), vec![]), None);
    }
}
