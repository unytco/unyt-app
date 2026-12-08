//! Only one definition is in force at any instant, for a `GlobalDefinition` and
//! for the `LaneDefinition`s filed on one lane alike. One filed on no lane opens
//! a lineage nothing refuses.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/entries/definition_lineage.rs`,
//! reached from `entries/global_definition/create.rs`, `entries/lane_definition/create.rs`
//! and `links/create_link.rs`.

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::{
    GlobalDefinition, LaneDefinition, LinkTypes, MigrationConfig, UnitRecovery,
};
use transactor_integrity::entries::global_definition::create::validate_global_definition;
use transactor_integrity::entries::lane_definition::create::validate_lane_definition;
use transactor_integrity::links::create_link::validate_create_link;

const IN_FORCE: (i64, i64) = (1_000, 5_000);

fn progenitor() -> AgentPubKey {
    agent_pub_key_from_seed(31)
}

fn replaced_hash() -> ActionHash {
    action_hash_from_seed(70)
}

fn lane_hash() -> ActionHash {
    action_hash_from_seed(71)
}

fn another_lane_hash() -> ActionHash {
    action_hash_from_seed(72)
}

fn definition_link_hash() -> ActionHash {
    action_hash_from_seed(73)
}

/// When the definition updates these tests validate were written, inside
/// [`IN_FORCE`].
fn updated_at() -> Timestamp {
    Timestamp::from_micros(2_000)
}

fn activity(action: Action) -> AgentActivity {
    AgentActivity {
        action: SignedActionHashed::new_unchecked(action, Signature([0u8; 64])),
        cached_entry: None,
    }
}

/// An action on the author's chain that replaces `original`: what a second
/// replacement of the same definition would be branching away from.
fn replacement_of(author: AgentPubKey, action_seq: u32, original: ActionHash) -> AgentActivity {
    activity(entry_creation_update(author, updated_at(), action_seq, original).into())
}

/// Answers a walk to genesis with `chain` and any shorter walk with nothing,
/// so a rule that stops short of genesis sees less than it would need.
fn expect_chain(mock: &mut MockHdkT, chain: Vec<AgentActivity>) {
    mock.expect_must_get_agent_activity()
        .returning(move |input| {
            Ok(match input.chain_filter.limit_conditions {
                LimitConditions::ToGenesis => chain.clone(),
                _ => Vec::new(),
            })
        });
}

// -----------------------------------------------------------------------------
// GlobalDefinition
// -----------------------------------------------------------------------------

fn global_definition(start_us: i64, expiry_us: i64) -> GlobalDefinition {
    test_global_definition_with_window(MigrationConfig::default(), start_us, expiry_us)
}

fn definition_in_force_record() -> Record {
    in_force_record(global_definition(IN_FORCE.0, IN_FORCE.1))
}

/// `definition` in force, as the record an update fetches: written by the
/// progenitor at sequence 2, well before the update at 9.
fn in_force_record(definition: GlobalDefinition) -> Record {
    record_with_app_entry_at::<GlobalDefinition>(
        progenitor(),
        Timestamp::from_micros(IN_FORCE.0),
        2,
        Entry::try_from(definition).expect("serialize"),
    )
}

/// Validate a replacement starting at `start_us`, over `chain`, the author's
/// actions before it.
fn replacing(start_us: i64, chain: Vec<AgentActivity>) -> ExternResult<ValidateCallbackResult> {
    replacing_record(start_us, chain, definition_in_force_record())
}

fn replacing_record(
    start_us: i64,
    chain: Vec<AgentActivity>,
    replaced: Record,
) -> ExternResult<ValidateCallbackResult> {
    replacing_with(
        global_definition(start_us, start_us + 4_000),
        chain,
        replaced,
    )
}

fn replacing_with(
    definition: GlobalDefinition,
    chain: Vec<AgentActivity>,
    replaced: Record,
) -> ExternResult<ValidateCallbackResult> {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor());
    expect_records_by_hash(&mut mock, vec![(replaced_hash(), replaced)]);
    expect_chain(&mut mock, chain);
    set_hdk(mock);

    validate_global_definition(
        definition,
        entry_creation_update(progenitor(), updated_at(), 9, replaced_hash()),
    )
}

#[test]
fn valid_when_a_replacement_starts_where_the_definition_in_force_ends() {
    let recovery = |agent: u8, agreement: u8| {
        Some(UnitRecovery {
            agent: agent_pub_key_from_seed_32(agent).into(),
            agreement: ActionHash::from_raw_32(vec![agreement; 32]).into(),
        })
    };
    for (in_force, next) in [
        (None, None),
        (None, recovery(150, 151)),
        (recovery(150, 151), recovery(152, 153)),
        (recovery(150, 151), None),
    ] {
        let mut replaced = global_definition(IN_FORCE.0, IN_FORCE.1);
        replaced.unit_recovery = in_force;
        let mut replacement = global_definition(IN_FORCE.1, IN_FORCE.1 + 4_000);
        replacement.unit_recovery = next;
        assert_valid(replacing_with(
            replacement,
            vec![],
            in_force_record(replaced),
        ));
    }
}

#[test]
fn invalid_when_a_replacement_starts_before_the_definition_in_force_ends() {
    assert_invalid_contains(replacing(IN_FORCE.1 - 1, vec![]), "starts exactly where");
}

#[test]
fn invalid_when_a_replacement_leaves_a_gap() {
    assert_invalid_contains(replacing(IN_FORCE.1 + 1, vec![]), "starts exactly where");
}

#[test]
fn invalid_when_the_definition_it_replaces_was_replaced_already() {
    // The chain between this action and the definition it names already holds a
    // replacement of that same definition, so this one branches the lineage.
    assert_invalid_contains(
        replacing(
            IN_FORCE.1,
            vec![replacement_of(progenitor(), 5, replaced_hash())],
        ),
        "replaced already",
    );
}

#[test]
fn valid_when_the_chain_between_holds_a_replacement_of_something_else() {
    assert_valid(replacing(
        IN_FORCE.1,
        vec![replacement_of(progenitor(), 5, action_hash_from_seed(90))],
    ));
}

#[test]
fn invalid_when_it_replaces_a_definition_from_another_chain() {
    let elsewhere = record_with_app_entry_at::<GlobalDefinition>(
        agent_pub_key_from_seed(32),
        Timestamp::from_micros(IN_FORCE.0),
        2,
        Entry::try_from(global_definition(IN_FORCE.0, IN_FORCE.1)).expect("serialize"),
    );
    assert_invalid_contains(
        replacing_record(IN_FORCE.1, vec![], elsewhere),
        "the chain that wrote it",
    );
}

#[test]
fn invalid_when_it_replaces_a_definition_later_on_the_chain_than_itself() {
    let later = record_with_app_entry_at::<GlobalDefinition>(
        progenitor(),
        Timestamp::from_micros(IN_FORCE.0),
        40,
        Entry::try_from(global_definition(IN_FORCE.0, IN_FORCE.1)).expect("serialize"),
    );
    assert_invalid_contains(
        replacing_record(IN_FORCE.1, vec![], later),
        "later on the chain than itself",
    );
}

/// The boundary the comparison is drawn at: a definition at the replacing
/// action's own sequence, not past it.
#[test]
fn invalid_when_it_replaces_a_definition_at_its_own_sequence() {
    let alongside = record_with_app_entry_at::<GlobalDefinition>(
        progenitor(),
        Timestamp::from_micros(IN_FORCE.0),
        9,
        Entry::try_from(global_definition(IN_FORCE.0, IN_FORCE.1)).expect("serialize"),
    );
    assert_invalid_contains(
        replacing_record(IN_FORCE.1, vec![], alongside),
        "later on the chain than itself",
    );
}

#[test]
fn valid_when_it_is_the_networks_first_definition() {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor());
    expect_records_by_hash(&mut mock, Vec::new());
    expect_chain(&mut mock, vec![]);
    set_hdk(mock);

    assert_valid(validate_global_definition(
        global_definition(500, 5_000),
        entry_creation_create(progenitor(), Timestamp::from_micros(1_000)),
    ));
}

#[test]
fn invalid_when_a_second_definition_is_created_rather_than_replacing_the_first() {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor());
    expect_records_by_hash(&mut mock, Vec::new());
    expect_chain(
        &mut mock,
        vec![activity(definition_in_force_record().action().clone())],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_global_definition(
            global_definition(500, 5_000),
            entry_creation_create(progenitor(), Timestamp::from_micros(1_000)),
        ),
        "already holds a definition of this kind",
    );
}

// -----------------------------------------------------------------------------
// LaneDefinition
// -----------------------------------------------------------------------------

fn lane_in_force_record() -> Record {
    record_with_app_entry_at::<LaneDefinition>(
        progenitor(),
        Timestamp::from_micros(IN_FORCE.0),
        2,
        Entry::try_from(test_lane_definition_with_window(IN_FORCE.0, IN_FORCE.1))
            .expect("serialize"),
    )
}

fn replacing_lane(
    start_us: i64,
    chain: Vec<AgentActivity>,
) -> ExternResult<ValidateCallbackResult> {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor());
    expect_records_by_hash(&mut mock, vec![(replaced_hash(), lane_in_force_record())]);
    expect_chain(&mut mock, chain);
    set_hdk(mock);

    validate_lane_definition(
        test_lane_definition_with_window(start_us, start_us + 4_000),
        entry_creation_update(progenitor(), updated_at(), 9, replaced_hash()),
    )
}

#[test]
fn valid_when_a_lane_replacement_starts_where_the_definition_in_force_ends() {
    assert_valid(replacing_lane(IN_FORCE.1, vec![]));
}

#[test]
fn invalid_when_a_lane_replacement_starts_before_the_definition_in_force_ends() {
    assert_invalid_contains(
        replacing_lane(IN_FORCE.1 - 1, vec![]),
        "starts exactly where",
    );
}

#[test]
fn invalid_when_a_lane_replacement_leaves_a_gap() {
    assert_invalid_contains(
        replacing_lane(IN_FORCE.1 + 1, vec![]),
        "starts exactly where",
    );
}

#[test]
fn invalid_when_the_lane_definition_it_replaces_was_replaced_already() {
    assert_invalid_contains(
        replacing_lane(
            IN_FORCE.1,
            vec![replacement_of(progenitor(), 5, replaced_hash())],
        ),
        "replaced already",
    );
}

/// A lane definition entry names no lane, so a second one is not a second
/// lineage as far as the entry can tell. The link it is filed under is where a
/// lane's second lineage is refused.
#[test]
fn valid_when_a_lane_definition_is_created_beside_another_lanes() {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor());
    expect_records_by_hash(&mut mock, Vec::new());
    set_hdk(mock);

    assert_valid(validate_lane_definition(
        test_lane_definition_with_window(500, 5_000),
        entry_creation_create(progenitor(), Timestamp::from_micros(1_000)),
    ));
}

// -----------------------------------------------------------------------------
// The lane definition link, which is where a lane is named
// -----------------------------------------------------------------------------

fn lane_definition_link(base: ActionHash) -> TypedAction<CreateLinkData> {
    TypedAction {
        header: ActionHeader {
            author: progenitor(),
            timestamp: Timestamp::from_micros(2_000),
            action_seq: 9,
            prev_action: Some(action_hash_from_seed(1)),
        },
        data: CreateLinkData {
            base_address: base.into(),
            target_address: definition_link_hash().into(),
            zome_index: 0.into(),
            link_type: link_type_index(LinkTypes::LaneDefinition).into(),
            tag: LinkTag("lane_definition".as_bytes().to_vec()),
        },
    }
}

/// An earlier lane-definition link on `base`, pointing at `target`.
fn earlier_link(base: ActionHash, target: ActionHash) -> AgentActivity {
    let mut link = lane_definition_link(base);
    link.header.action_seq = 3;
    link.data.target_address = target.into();
    activity(link.into())
}

fn filing_a_lane_definition(
    base: ActionHash,
    chain: Vec<AgentActivity>,
    earlier_target: Option<Action>,
) -> ExternResult<ValidateCallbackResult> {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_chain(&mut mock, chain);
    if let Some(action) = earlier_target {
        mock.expect_must_get_action().returning(move |_| {
            Ok(SignedActionHashed::new_unchecked(
                action.clone(),
                Signature([0u8; 64]),
            ))
        });
    }
    // The definition this link files, for `require_created_target_of_type`.
    expect_records_by_hash(
        &mut mock,
        vec![(definition_link_hash(), lane_in_force_record())],
    );
    set_hdk(mock);

    let action = lane_definition_link(base.clone());
    validate_create_link(
        base.into(),
        definition_link_hash().into(),
        action.tag.clone(),
        LinkTypes::LaneDefinition,
        action,
    )
}

#[test]
fn valid_when_a_lane_is_given_its_first_definition() {
    assert_valid(filing_a_lane_definition(lane_hash(), vec![], None));
}

#[test]
fn invalid_when_a_lane_is_given_a_second_definition() {
    let already = lane_in_force_record().action().clone();
    assert_invalid_contains(
        filing_a_lane_definition(
            lane_hash(),
            vec![earlier_link(lane_hash(), action_hash_from_seed(74))],
            Some(already),
        ),
        "This lane already holds a definition",
    );
}

#[test]
fn valid_when_another_lane_already_holds_one() {
    assert_valid(filing_a_lane_definition(
        lane_hash(),
        vec![earlier_link(another_lane_hash(), action_hash_from_seed(74))],
        None,
    ));
}

/// A link filed against an update rather than a create files the same lineage
/// again, not a second one. The arm's target rule refuses such a link before it
/// ever reaches a chain, so this holds the lineage half to its own terms rather
/// than to that rule's.
#[test]
fn valid_when_the_link_a_lane_already_holds_files_an_update() {
    let an_update: Action =
        entry_creation_update(progenitor(), updated_at(), 5, action_hash_from_seed(90)).into();
    assert_valid(filing_a_lane_definition(
        lane_hash(),
        vec![earlier_link(lane_hash(), action_hash_from_seed(74))],
        Some(an_update),
    ));
}

/// A link of another type at the same base is not a lane definition, so it does
/// not stop the lane being given its first one. The mock answers no
/// `must_get_action`, so counting that link would panic rather than refuse.
#[test]
fn valid_when_a_link_of_another_type_sits_at_the_same_base() {
    let mut other = lane_definition_link(lane_hash());
    other.header.action_seq = 3;
    other.data.link_type = link_type_index(LinkTypes::SystemAnchor).into();
    assert_valid(filing_a_lane_definition(
        lane_hash(),
        vec![activity(other.into())],
        None,
    ));
}

/// The arm's two halves compose in one order: the target's type, then the lane.
/// The mock answers no agent activity at all, so reaching the chain walk would
/// panic rather than pass, which is what proves a target of another type is
/// refused without paying for the walk.
#[test]
fn invalid_when_the_target_is_not_a_lane_definition_and_the_chain_is_never_walked() {
    let mut mock = MockHdkT::new();
    set_zome_info_with_link_types(&mut mock, 32, LINK_TYPE_COUNT);
    expect_records_by_hash(
        &mut mock,
        vec![(
            definition_link_hash(),
            code_template_record_by(progenitor()),
        )],
    );
    set_hdk(mock);

    let action = lane_definition_link(lane_hash());
    assert_invalid_contains(
        validate_create_link(
            lane_hash().into(),
            definition_link_hash().into(),
            action.tag.clone(),
            LinkTypes::LaneDefinition,
            action,
        ),
        "Link target must be an action hash naming a LaneDefinition",
    );
}

// -----------------------------------------------------------------------------
// Nothing follows a close
// -----------------------------------------------------------------------------

/// A chain holding only its genesis action.
fn history() -> Vec<AgentActivity> {
    vec![genesis_activity()]
}

/// [`history`] with the progenitor's `CloseChain` at 5 on top of it.
fn history_closed() -> Vec<AgentActivity> {
    let close = close_chain_record(progenitor(), 5);
    let mut chain = vec![activity(close.action().clone())];
    chain.extend(history());
    chain
}

fn creating_a_definition(chain: Vec<AgentActivity>) -> ExternResult<ValidateCallbackResult> {
    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, progenitor());
    expect_records_by_hash(&mut mock, Vec::new());
    expect_chain(&mut mock, chain);
    set_hdk(mock);

    validate_global_definition(
        global_definition(500, 5_000),
        entry_creation_create(progenitor(), Timestamp::from_micros(1_000)),
    )
}

#[test]
fn a_definition_written_after_its_authors_close_is_refused() {
    assert_refused_after_close(creating_a_definition(history_closed()));
    assert_refused_after_close(replacing(IN_FORCE.1, history_closed()));
    assert_refused_after_close(replacing_lane(IN_FORCE.1, history_closed()));
    assert_refused_after_close(filing_a_lane_definition(
        lane_hash(),
        history_closed(),
        None,
    ));
}

#[test]
fn a_definition_written_before_its_authors_close_is_valid() {
    assert_valid(creating_a_definition(history()));
    assert_valid(replacing(IN_FORCE.1, history()));
    assert_valid(replacing_lane(IN_FORCE.1, history()));
    assert_valid(filing_a_lane_definition(lane_hash(), history(), None));
}

/// A replacement of a definition that was itself written after the close, at
/// 6, over the close at 5. The host stops a walk until that definition short
/// of the close, so only a walk of the whole chain before the replacement
/// sees it.
#[test]
fn a_replacement_is_refused_however_far_back_its_authors_close_sits() {
    let written_after_the_close = record_with_app_entry_at::<GlobalDefinition>(
        progenitor(),
        Timestamp::from_micros(IN_FORCE.0),
        6,
        Entry::try_from(global_definition(IN_FORCE.0, IN_FORCE.1)).expect("serialize"),
    );
    assert_refused_after_close(replacing_record(
        IN_FORCE.1,
        history_closed(),
        written_after_the_close.clone(),
    ));
    assert_valid(replacing_record(
        IN_FORCE.1,
        history(),
        written_after_the_close,
    ));
}
