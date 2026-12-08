use crate::entries::{assert_not_warranted, smart_agreement::ExecuteTrait, TxExt};
use hdk::prelude::*;
use rave_engine::{debug, error, info, trace, warn};
use transactor_integrity::prelude::*;
pub mod parked_link;
pub use parked_link::*;
pub mod parked_spend;
pub use parked_spend::*;

const MAX_CONSUMED_LINKS: usize = 256;

pub struct RunRaveOutput {
    pub rave: RAVE,
    pub links: ScriptVerdicts,
}

#[derive(Debug)]
pub struct ScriptVerdicts {
    /// The links handed to the script that it neither rejected nor redacted, which are the
    /// links the RAVE records.
    pub used: Vec<(ParkedLink, Link)>,
    pub redacted: Vec<(ParkedLink, Link)>,
}

impl ScriptVerdicts {
    /// A verdict naming a link the script was not handed is refused rather than dropped: a
    /// stray rejection invalidates the RAVE once the network replays the script, and a stray
    /// redaction would hand the template's author the executor's delete authority.
    fn from_output(
        handed: Vec<(ParkedLink, Link)>,
        output: &RhaiEngineOutput,
    ) -> ExternResult<Self> {
        let named = |verdicts: &[ProcessedLinks], link: &ParkedLink| {
            verdicts.iter().any(|verdict| verdict.hash == link.id)
        };
        let lists = [
            ("rejected", &output.rejected_links),
            ("redacted", &output.redacted_links),
        ];
        for (kind, list) in lists {
            if let Some(stray) = list
                .iter()
                .find(|verdict| !handed.iter().any(|(link, _)| link.id == verdict.hash))
            {
                return Err(wasm_error!(
                    "The script {} link {}, which is not among the {} parked links it was handed",
                    kind,
                    stray.hash,
                    handed.len()
                ));
            }
        }
        let (redacted, kept): (Vec<_>, Vec<_>) = handed
            .into_iter()
            .partition(|(link, _)| named(&output.redacted_links, link));
        let used = kept
            .into_iter()
            .filter(|(link, _)| !named(&output.rejected_links, link))
            .collect();
        Ok(Self { used, redacted })
    }

    /// A redacted link goes whether or not it was consumable.
    fn deletions(&self) -> impl Iterator<Item = &ParkedLink> {
        self.used
            .iter()
            .filter(|(link, _)| link.is_consumed_link())
            .chain(self.redacted.iter())
            .map(|(link, _)| link)
    }
}

/// The links among `links` parked no later than a run at `now`. Validation
/// refuses a link parked after the run, and a spender chooses its link's time,
/// so one left in would stall every run that takes it.
fn parked_by(links: Vec<(ParkedLink, Link)>, now: Timestamp) -> Vec<(ParkedLink, Link)> {
    links
        .into_iter()
        .filter(|(link, _)| {
            let due = link.timestamp <= now;
            if !due {
                error!(
                    "RAVE: leaving a link parked until its time | link={} parked_at={}",
                    link.id, link.timestamp
                );
            }
            due
        })
        .collect()
}

/// Counted on the links a run records rather than those it loads: a run that is not aggregate
/// leaves all but one link of each role parked, so a backlog past the cap would otherwise
/// refuse every run that could drain it.
fn within_consumed_link_cap(handed: &[(ParkedLink, Link)]) -> ExternResult<()> {
    let consumed = handed
        .iter()
        .filter(|(link, _)| link.is_consumed_link())
        .count();
    if consumed > MAX_CONSUMED_LINKS {
        return Err(wasm_error!(
            "Execution has a limit of {} consumed links, you have {} consumed links",
            MAX_CONSUMED_LINKS,
            consumed
        ));
    }
    Ok(())
}

/// The links among `links` that `input` records. An agreement that is not aggregate records
/// only the latest link for each role, so the rest stay parked for a later run.
fn recorded_in(
    links: Vec<(ParkedLink, Link)>,
    input: &RAVEInput,
) -> ExternResult<Vec<(ParkedLink, Link)>> {
    let recorded: Vec<ActionHashB64> = input
        .get_consumed_inputs()?
        .get_link_hashes()
        .into_iter()
        .chain(input.get_inputs()?.get_link_hashes())
        .collect();
    Ok(links
        .into_iter()
        .filter(|(link, _)| recorded.contains(&link.id))
        .collect())
}

/// The creators of the consumed links in `handed` who forked their chain. A run
/// takes value from or pays the creator of a link it consumes, and one forked
/// creator must not stop the run for every other, so its links stay parked.
/// `unforked` holds the creators already cleared, so a run asks once for each.
fn forked_creators(
    handed: &[(ParkedLink, Link)],
    unforked: &mut Vec<AgentPubKey>,
) -> Vec<AgentPubKey> {
    let mut forked = Vec::new();
    for (link, _) in handed.iter().filter(|(link, _)| link.is_consumed_link()) {
        let creator = &link.creator;
        if unforked.contains(creator) || forked.contains(creator) {
            continue;
        }
        match assert_not_warranted(creator) {
            Ok(()) => unforked.push(creator.clone()),
            Err(refusal) => {
                warn!("RAVE: leaving the links of a forked creator parked | {refusal:?}");
                forked.push(creator.clone());
            }
        }
    }
    forked
}

impl TxExt for RAVE {
    fn entry(&self) -> EntryTypes {
        EntryTypes::RAVE(self.clone())
    }
}

pub fn run_rave(data: RAVEExecuteInputs) -> ExternResult<RunRaveOutput> {
    info!("RAVE: Executing agreement | ea_id={:?}", data.ea_id);
    let smart_agreement = smart_agreement::SmartAgreement::must_get(&data.ea_id.clone())?;
    debug!("running agreement: {:?}", smart_agreement.title);
    let (code_template, _) = smart_agreement.get_code_template()?;
    debug!("running code template: {:?}", code_template.title);
    let parked = get_parked_links_to_me(data.ea_id.clone())?;
    let parked = if data.links.is_empty() {
        parked
    } else {
        parked
            .into_iter()
            .filter(|(l, _)| data.links.iter().any(|t| t.id == l.id))
            .collect()
    };
    let mut using_links = parked_by(parked, sys_time()?);

    let mut unforked = Vec::new();
    let (inputs, handed) = loop {
        let inputs = smart_agreement.collect_input(
            data.ea_id.clone(),
            data.executor_inputs.clone(),
            using_links.clone(),
            data.global_definition.clone(),
            data.lane_definitions.clone(),
            data.strategy,
        )?;
        let handed = recorded_in(using_links.clone(), &inputs)?;
        within_consumed_link_cap(&handed)?;
        let forked = forked_creators(&handed, &mut unforked);
        if forked.is_empty() {
            break (inputs, handed);
        }
        using_links.retain(|(link, _)| !forked.contains(&link.creator));
    };
    let agent = agent_info()?;
    // Never before the chain head, because the conductor stamps this run's
    // action at `max(now, head + 1µs)` and validation refuses a recorded time
    // before the previous action. A clock that has stepped backwards would
    // otherwise fail every execution until wall time caught the head up.
    let executed_timestamp = std::cmp::max(sys_time()?, agent.chain_head.2);
    let preset_variables = PresetVariables {
        ea_id: data.ea_id.clone(),
        executor: agent.agent_initial_pubkey,
        executed_timestamp,
    };
    // Scoped to its one reader, so the copy is not held through the second
    // input collection and the commit below.
    let rhai_engine_output = {
        let engine_input: serde_json::Value = (&inputs).into();
        match code_template.execution_engine {
            ExecutionEngine::Rhai => {
                let engine = RhaiEngine::new();
                engine.execute(
                    &engine_input,
                    code_template.execution_code,
                    Some(preset_variables),
                )?
            }
        }
    };

    trace!("Output: {:?}", rhai_engine_output);

    let links =
        ScriptVerdicts::from_output(handed, &rhai_engine_output).inspect_err(|refusal| {
            warn!(
                "RAVE: Execution refused | ea_id={:?} code_template={:?} {}",
                data.ea_id, smart_agreement.code_template_id, refusal
            )
        })?;
    let inputs = smart_agreement.collect_input(
        data.ea_id.clone(),
        data.executor_inputs,
        links.used.clone(),
        data.global_definition.clone(),
        data.lane_definitions.clone(),
        data.strategy,
    )?;
    // Create RAVE with boxed values to reduce stack size
    let rave = RAVE {
        code_template: smart_agreement.code_template_id,
        smart_agreement: data.ea_id,
        required_inputs: Box::new(inputs),
        output: Box::new(rhai_engine_output.output.clone()),
        global_definition: data.global_definition,
        lane_definitions: data.lane_definitions,
        executed_timestamp,
    };
    Ok(RunRaveOutput { rave, links })
}

pub fn handle_execute(e: RAVEExecuteInputs) -> ExternResult<(RAVE, ActionHash)> {
    // todo: check if its in your requested list?
    let RunRaveOutput { rave, links } = run_rave(e.clone())?;

    let rave_hash = rave.commit()?;

    // Get receivers once to avoid multiple iterations
    let receivers = rave.output.get_receivers();

    for receiver in receivers {
        create_link(
            receiver,
            rave_hash.clone(),
            LinkTypes::SendReceiverDepositNotification,
            (),
        )?;
    }

    // Get unique sources once
    let unique_sources = rave.output.get_unique_sources();

    // Process sources in a single pass
    for parked_spend_id in unique_sources {
        debug!(
            "Removing a possible notification link for parked spend: {:?}",
            parked_spend_id
        );
        // Remove notification link
        // it is possible that the link is not there in the case the agent creating the parked spend
        // has not created the notification link
        remove_link(
            LinkQuery::try_new(
                agent_info()?.agent_initial_pubkey,
                LinkTypes::SendExecutorParkedLinkNotification,
            )?,
            GetStrategy::Local, // todo: this can be local, since we should already have a local cache
            parked_spend_id.clone().into(),
        )
        .ok();
    }

    for link in links.deletions() {
        delete_link(link.id.clone().into(), GetOptions::local())?;
    }

    // Create link to track RAVEs for BlockExplorer
    create_link(
        e.ea_id.clone(),
        rave_hash.clone(),
        LinkTypes::SmartAgreementToRAVEs,
        (),
    )?;

    info!(
        "RAVE: RAVE committed successfully | ea_id={:?} hash={:?}",
        e.ea_id, rave_hash
    );
    Ok((rave, rave_hash))
}

pub fn handle_get_incoming_raves(
    strategy: GetStrategy,
    links: Vec<Link>,
) -> ExternResult<Vec<Transaction>> {
    let me = agent_info()?.agent_initial_pubkey;
    let values = if !links.is_empty() {
        load_type_from_links::<RAVE>(links, strategy)?
    } else {
        get_links_and_load_type::<RAVE>(
            LinkQuery::try_new(me.clone(), LinkTypes::SendReceiverDepositNotification)?,
            strategy,
        )?
    };

    // Pre-allocate with capacity
    let mut transactions = Vec::with_capacity(values.len());

    // Process in a single pass
    for loaded_links in values {
        if let Ok(tx) = Transaction::from_rave(
            loaded_links.record.action_address().clone().into(),
            loaded_links.record.action().author().clone().into(),
            loaded_links.record.action().timestamp(),
            &loaded_links.entry,
            // TransactionStatus::Actionable,
            Some(me.clone().into()),
            AgreementRequiredAction::CollectFromRAVE,
        ) {
            transactions.push(tx);
        }
    }

    Ok(transactions)
}

/// The links in `links` parked to `executor`: the only ones a RAVE it runs may
/// consume.
pub fn parked_to(
    executor: &AgentPubKey,
    links: Vec<(ParkedLink, Link)>,
) -> Vec<(ParkedLink, Link)> {
    links
        .into_iter()
        .filter(|(link, _)| link.executor == *executor)
        .collect()
}

/// The parked links to `ea_id` that this agent, as its executor, may consume.
pub fn get_parked_links_to_me(ea_id: ActionHash) -> ExternResult<Vec<(ParkedLink, Link)>> {
    Ok(parked_to(
        &agent_info()?.agent_initial_pubkey,
        get_all_parked_links_to_ea(ea_id)?,
    ))
}

/// Reads the links from the **network**: a parked link is current state authored
/// by the counterparty, so a node only holds it if it is an authority for that
/// base. A zero-arc node never is, and `GetStrategy::Local` does not fall back —
/// so a local read came back empty and, because an `aggregate_execution` RAVE
/// input treats "no links" as a valid empty input rather than an error, the RAVE
/// computed from nothing (a credit-limit adjustment landing at zero) and the
/// damage only surfaced on a later, unrelated spend.
///
/// There is deliberately no caller-supplied strategy: every caller wants the
/// counterparty's current links, and a `Local` option here can only ever mean
/// "silently see less than the truth".
pub fn get_all_parked_links_to_ea(ea_id: ActionHash) -> ExternResult<Vec<(ParkedLink, Link)>> {
    // check ea and see that we get the links only if is expected in the properties of the agreement
    let (ct, sa) = CodeTemplate::get_from_smart_agreement(&ea_id)?;
    // check all the roles and the parked link types
    let (parked_data, parked_spend_balance, parked_spend_credit) = ct.check_expected_link_types();
    trace!(
        "Getting links for ea: {:?}, parked_data: {:?}, parked_spend_balance: {:?}, parked_spend_credit: {:?}",
        ea_id,
        parked_data,
        parked_spend_balance,
        parked_spend_credit,
    );
    let mut all_links = vec![];
    if parked_data {
        let links = get_links_retried(
            LinkQuery::try_new(ea_id.clone(), LinkTypes::ParkedData)?,
            GetStrategy::Network,
        )?;
        all_links.extend(links);
    }
    if parked_spend_balance {
        let links = get_links_retried(
            LinkQuery::try_new(ea_id.clone(), LinkTypes::ParkedSpendBalance)?,
            GetStrategy::Network,
        )?;
        all_links.extend(links);
    }
    if parked_spend_credit {
        let links = get_links_retried(
            LinkQuery::try_new(ea_id, LinkTypes::ParkedSpendCredit)?,
            GetStrategy::Network,
        )?;
        all_links.extend(links);
    }
    // Pre-allocate with capacity
    let mut parked_links = Vec::with_capacity(all_links.len());

    // Process links in a single pass
    for link in all_links {
        if let Some(parked_link) = ParkedLink::from_link(&link)? {
            parked_links.push((parked_link, link));
        }
    }

    if let ExecutorRules::AuthorizedExecutor(executor) = sa.executor_rules {
        // Filter in-place
        parked_links.retain(|(l, _)| l.executor == executor.clone().into());
    };

    Ok(parked_links)
}

pub fn parked_link_standing(link: ActionHash) -> ExternResult<ParkedLinkStanding> {
    let Some(record) = get(link.clone(), GetOptions::network())? else {
        return Ok(ParkedLinkStanding::NotHeld);
    };
    let (ActionData::CreateLink(create), Some(parked)) = (
        &record.action().data,
        ParkedLink::from_action(record.action())?,
    ) else {
        return Ok(ParkedLinkStanding::NotAParkedLink);
    };
    // Holochain loads every link on the base, whatever the type and tag, so
    // this read grows with the agreement's history. Unoptimized on purpose.
    let on_base = get_links_details(
        LinkQuery::new(
            create.base_address.clone(),
            LinkTypeFilter::single_type(create.zome_index, create.link_type),
        )
        .tag_prefix(create.tag.clone()),
        GetStrategy::Network,
    )?;
    let Some((_, deletes)) = on_base
        .into_inner()
        .into_iter()
        .find(|(held, _)| *held.as_hash() == link)
    else {
        return Ok(ParkedLinkStanding::NotHeld);
    };
    if !deletes.is_empty() {
        return Ok(ParkedLinkStanding::Unparked);
    }
    Ok(ParkedLinkStanding::Parked(Box::new(
        Transaction::from_parked(&parked, Some(&record), None)?,
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{agent, host_with_forker};
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use serde_json::{json, Value};

    /// A hash whose location bytes are computed, so it survives the b64 round trip a script's
    /// verdict goes through.
    fn hash(seed: u8) -> ActionHash {
        ActionHash::from_raw_32(vec![seed; 32])
    }

    fn hashes(seeds: &[u8]) -> Vec<ActionHashB64> {
        seeds.iter().map(|seed| hash(*seed).into()).collect()
    }

    fn parked_link(seed: u8, consumed: bool) -> (ParkedLink, Link) {
        let parked = ParkedLink {
            id: hash(seed).into(),
            timestamp: Timestamp::from_micros(0),
            ea_id: hash(0),
            executor: AgentPubKey::from_raw_36(vec![1; 36]),
            creator: AgentPubKey::from_raw_36(vec![2; 36]),
            parked_link_type: ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: "role".to_string(),
                    amount: None,
                    payload: Value::Null,
                },
                consumed,
            )),
        };
        let link = Link {
            author: parked.creator.clone(),
            base: parked.ea_id.clone().into(),
            target: parked.executor.clone().into(),
            timestamp: parked.timestamp,
            zome_index: ZomeIndex(0),
            link_type: LinkType(0),
            tag: LinkTag::new([]),
            create_link_hash: hash(seed),
        };
        (parked, link)
    }

    fn consumed_link(seed: u8) -> (ParkedLink, Link) {
        parked_link(seed, true)
    }

    fn created_by(creator: u8, (mut link, raw): (ParkedLink, Link)) -> (ParkedLink, Link) {
        link.creator = agent(creator);
        (link, raw)
    }

    fn reusable_link(seed: u8) -> (ParkedLink, Link) {
        parked_link(seed, false)
    }

    /// A `rejected_links` or `redacted_links` entry as the script returns it.
    fn verdict(seed: u8) -> ProcessedLinks {
        serde_json::from_value(json!({
            "hash": ActionHashB64::from(hash(seed)),
            "reason": "test",
        }))
        .expect("a hash and a reason parse")
    }

    fn output(rejected: Vec<ProcessedLinks>, redacted: Vec<ProcessedLinks>) -> RhaiEngineOutput {
        RhaiEngineOutput {
            output: RAVEOutput::default(),
            rejected_links: rejected,
            redacted_links: redacted,
        }
    }

    fn ids(links: &[(ParkedLink, Link)]) -> Vec<ActionHashB64> {
        links.iter().map(|(link, _)| link.id.clone()).collect()
    }

    fn deleted(verdicts: &ScriptVerdicts) -> Vec<ActionHashB64> {
        verdicts.deletions().map(|link| link.id.clone()).collect()
    }

    /// Inputs recording `spend` as consumed and `data` as read, as a run that is not
    /// aggregate records the latest link of each role.
    fn recording(spend: &(ParkedLink, Link), data: &(ParkedLink, Link)) -> RAVEInput {
        let entry = |link: &(ParkedLink, Link)| {
            RAVEInputStdPayload::Single(RAVEInputStdPayloadInner {
                data: Box::new(json!({})),
                link_hash: Some(link.0.id.clone()),
            })
        };
        let mut consumed = RAVEInputHandler::new();
        consumed.insert("spender_allocations".to_string(), entry(spend));
        let mut read = RAVEInputHandler::new();
        read.insert("receiver".to_string(), entry(data));
        RAVEInput::new(consumed, read)
    }

    fn parked_at(at: i64, (mut link, raw): (ParkedLink, Link)) -> (ParkedLink, Link) {
        link.timestamp = Timestamp::from_micros(at);
        (link, raw)
    }

    #[test]
    fn a_run_takes_a_link_of_any_age_and_leaves_one_dated_after_it() {
        let links = vec![
            parked_at(5, consumed_link(10)),
            parked_at(5, reusable_link(11)),
            parked_at(3_000, consumed_link(12)),
            parked_at(3_001, consumed_link(13)),
            parked_at(3_001, reusable_link(14)),
        ];
        assert_eq!(
            ids(&parked_by(links, Timestamp::from_micros(3_000))),
            hashes(&[10, 11, 12])
        );
    }

    #[test]
    fn a_run_deletes_only_the_spends_its_inputs_record() {
        let (earlier, later, data) = (consumed_link(10), consumed_link(11), reusable_link(12));
        let handed = recorded_in(
            vec![earlier, later.clone(), data.clone()],
            &recording(&later, &data),
        )
        .expect("the inputs parse");
        assert_eq!(ids(&handed), hashes(&[11, 12]));

        let verdicts = ScriptVerdicts::from_output(handed, &output(vec![], vec![]))
            .expect("a run with no verdicts is accepted");

        assert_eq!(deleted(&verdicts), hashes(&[11]));
    }

    fn consumed_links(count: usize) -> Vec<(ParkedLink, Link)> {
        (0..count)
            .map(|at| {
                let (mut link, raw) = consumed_link(0);
                let mut bytes = vec![0; 32];
                bytes[..8].copy_from_slice(&(at as u64).to_be_bytes());
                link.id = ActionHash::from_raw_32(bytes).into();
                (link, raw)
            })
            .collect()
    }

    #[test]
    fn the_consumed_link_cap_counts_the_links_a_run_records() {
        assert!(within_consumed_link_cap(&consumed_links(MAX_CONSUMED_LINKS)).is_ok());
        let refused = within_consumed_link_cap(&consumed_links(MAX_CONSUMED_LINKS + 1))
            .expect_err("one past the cap")
            .to_string();
        assert!(refused.contains("limit of 256"), "{refused}");

        let backlog = consumed_links(MAX_CONSUMED_LINKS + 1);
        let latest = backlog.last().expect("a backlog").clone();
        let handed = recorded_in(backlog, &recording(&latest, &reusable_link(12)))
            .expect("the inputs parse");
        assert!(within_consumed_link_cap(&handed).is_ok());
    }

    #[test]
    fn a_verdict_on_a_loaded_link_the_script_was_not_handed_is_refused() {
        let (earlier, later, data) = (consumed_link(10), consumed_link(11), reusable_link(12));
        let handed = recorded_in(
            vec![earlier, later.clone(), data.clone()],
            &recording(&later, &data),
        )
        .expect("the inputs parse");

        let refused = ScriptVerdicts::from_output(handed, &output(vec![], vec![verdict(10)]))
            .expect_err("the earlier spend was loaded but not handed")
            .to_string();

        assert!(refused.contains("redacted"), "{refused}");
        assert!(refused.contains(&verdict(10).hash.to_string()), "{refused}");
    }

    /// Under `ExecutorRules::Any` too: a link parked to another key is not this
    /// executor's to consume.
    #[test]
    fn an_executor_loads_only_the_links_parked_to_it() {
        let me = AgentPubKey::from_raw_36(vec![1; 36]);
        let parked_to_another = |(mut link, raw): (ParkedLink, Link)| {
            link.executor = AgentPubKey::from_raw_36(vec![9; 36]);
            (link, raw)
        };
        let links = vec![
            consumed_link(7),
            parked_to_another(consumed_link(8)),
            reusable_link(6),
            parked_to_another(reusable_link(5)),
        ];
        assert_eq!(ids(&parked_to(&me, links)), hashes(&[7, 6]));
    }

    #[test]
    fn redacted_links_leave_the_inputs_and_are_deleted_with_the_consumed_ones() {
        let verdicts = ScriptVerdicts::from_output(
            vec![consumed_link(10), consumed_link(11), consumed_link(12)],
            &output(vec![], vec![verdict(10), verdict(11)]),
        )
        .expect("a redaction of a loaded link is accepted");

        assert_eq!(ids(&verdicts.used), hashes(&[12]));
        assert_eq!(ids(&verdicts.redacted), hashes(&[10, 11]));
        assert_eq!(deleted(&verdicts), hashes(&[12, 10, 11]));
    }

    #[test]
    fn a_rejected_link_leaves_the_inputs_and_stays() {
        let verdicts = ScriptVerdicts::from_output(
            vec![consumed_link(10), consumed_link(11)],
            &output(vec![verdict(10)], vec![]),
        )
        .expect("a rejection of a loaded link is accepted");

        assert_eq!(ids(&verdicts.used), hashes(&[11]));
        assert!(verdicts.redacted.is_empty());
        assert_eq!(deleted(&verdicts), hashes(&[11]));
    }

    #[test]
    fn a_reusable_link_is_deleted_only_when_the_script_redacts_it() {
        let verdicts = ScriptVerdicts::from_output(
            vec![reusable_link(10), reusable_link(11)],
            &output(vec![], vec![verdict(11)]),
        )
        .expect("a redaction of a reusable link is accepted");

        assert_eq!(ids(&verdicts.used), hashes(&[10]));
        assert_eq!(deleted(&verdicts), hashes(&[11]));
    }

    #[test]
    fn a_link_the_script_both_rejects_and_redacts_is_redacted() {
        let verdicts = ScriptVerdicts::from_output(
            vec![consumed_link(10)],
            &output(vec![verdict(10)], vec![verdict(10)]),
        )
        .expect("a contradictory verdict on a loaded link is accepted");

        assert!(verdicts.used.is_empty());
        assert_eq!(deleted(&verdicts), hashes(&[10]));
    }

    #[test]
    fn a_redaction_of_a_link_the_script_was_not_handed_is_refused_by_name() {
        let stray = verdict(99);

        let refused = ScriptVerdicts::from_output(
            vec![consumed_link(10)],
            &output(vec![], vec![verdict(10), stray.clone()]),
        )
        .expect_err("a redaction outside the handed links is refused")
        .to_string();

        assert!(refused.contains("redacted"), "{refused}");
        assert!(refused.contains(&stray.hash.to_string()), "{refused}");
    }

    #[test]
    fn a_rejection_of_a_link_the_script_was_not_handed_is_refused_by_name() {
        let stray = verdict(99);

        let refused = ScriptVerdicts::from_output(
            vec![consumed_link(10)],
            &output(vec![verdict(10), stray.clone()], vec![]),
        )
        .expect_err("a rejection outside the handed links is refused")
        .to_string();

        assert!(refused.contains("rejected"), "{refused}");
        assert!(refused.contains(&stray.hash.to_string()), "{refused}");
    }

    #[test]
    fn a_run_finds_each_forked_creator_of_a_link_it_consumes_once() {
        let mut mock = MockHdkT::new();
        host_with_forker(&mut mock, &agent(1));
        set_hdk(mock);
        let handed = vec![
            created_by(1, consumed_link(11)),
            created_by(2, consumed_link(12)),
            created_by(1, consumed_link(13)),
            created_by(3, reusable_link(14)),
        ];
        let mut unforked = vec![];
        assert_eq!(forked_creators(&handed, &mut unforked), vec![agent(1)]);
        assert_eq!(unforked, vec![agent(2)]);
        assert_eq!(forked_creators(&handed, &mut unforked), vec![agent(1)]);
        assert_eq!(unforked, vec![agent(2)]);
    }
}
