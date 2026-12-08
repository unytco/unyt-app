//! The base of a link, checked against the places its producer writes it.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/links/create_link.rs`
//! and `links/base_binding.rs`.
//!
//! The base is chosen by whoever writes the link. A type that only checks the
//! target lets an author hang their own entry off any base they like, which is
//! how a reader looking the entry up by base finds it. Every case here is driven
//! through `validate_create_link`, so the permitted set each type is dispatched
//! with is covered as well as the comparison itself.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use rave_engine::types::tags::tag_path;
use rave_engine::types::{CodeTemplate, DocDef, LaneDefinition, LinkTypes, SmartAgreement, Tags};
use transactor_integrity::links::create_link::validate_create_link;
use transactor_integrity::prelude::{AlliancePaths, CODE_TEMPLATE_LIB_PATH, INIT_AGENT_PATH};

fn create_link_action(
    author: AgentPubKey,
    link_type: LinkTypes,
    base: AnyLinkableHash,
    target: AnyLinkableHash,
    tag: LinkTag,
) -> TypedAction<CreateLinkData> {
    TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(0),
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: base,
            target_address: target,
            zome_index: 0.into(),
            link_type: LinkType(link_type_index(link_type)),
            tag,
        },
    }
}

/// Drive the dispatch the way `validate` does, with the same base and target on
/// the action as in the arguments.
fn validate(
    author: AgentPubKey,
    link_type: LinkTypes,
    base: AnyLinkableHash,
    target: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    validate_tagged(author, link_type, base, target, ().into())
}

/// [`validate`] with the link's position on its author's chain, which only the
/// `InitAgent` rule reads.
fn validate_at_seq(
    author: AgentPubKey,
    link_type: LinkTypes,
    base: AnyLinkableHash,
    target: AnyLinkableHash,
    action_seq: u32,
) -> ExternResult<ValidateCallbackResult> {
    let mut action = create_link_action(author, link_type, base.clone(), target.clone(), ().into());
    action.header.action_seq = action_seq;
    validate_create_link(base, target, ().into(), link_type, action)
}

fn validate_tagged(
    author: AgentPubKey,
    link_type: LinkTypes,
    base: AnyLinkableHash,
    target: AnyLinkableHash,
    tag: LinkTag,
) -> ExternResult<ValidateCallbackResult> {
    let action = create_link_action(author, link_type, base.clone(), target.clone(), tag.clone());
    validate_create_link(base, target, tag, link_type, action)
}

fn path_base(path: &Path) -> AnyLinkableHash {
    path.path_entry_hash().expect("hash a path").into()
}

/// A record authored by `author` that the target of a link can resolve to.
fn target_record_by(author: AgentPubKey) -> Record {
    code_template_record_by(author)
}

// -----------------------------------------------------------------------------
// Predicate 1: the base is the link author's own key
// -----------------------------------------------------------------------------

/// `handle_create_smart_agreement` and `rave_receipt_notification` both write
/// `agent_info()?.agent_initial_pubkey` as the base.
#[test]
fn own_key_types_accept_the_authors_own_key() {
    for link_type in [
        LinkTypes::AllMySmartAgreements,
        LinkTypes::NameableUnits,
        LinkTypes::RatedUnitsLinks,
    ] {
        let author = agent_pub_key_from_seed(70);
        let target = action_hash_from_seed(30);

        let mut mock = MockHdkT::new();
        expect_records_by_hash(
            &mut mock,
            vec![(target.clone(), target_record_by(author.clone()))],
        );
        set_hdk(mock);

        assert_valid(validate(
            author.clone(),
            link_type,
            author.into(),
            target.into(),
        ));
    }
}

/// Placing these at another agent's key puts the attacker's own receipts and
/// agreements into the set that agent's own lookups return.
#[test]
fn own_key_types_refuse_another_agents_key() {
    for link_type in [
        LinkTypes::AllMySmartAgreements,
        LinkTypes::NameableUnits,
        LinkTypes::RatedUnitsLinks,
    ] {
        let author = agent_pub_key_from_seed(70);
        let victim = agent_pub_key_from_seed(71);
        let target = action_hash_from_seed(30);

        let mut mock = MockHdkT::new();
        expect_records_by_hash(
            &mut mock,
            vec![(target.clone(), target_record_by(author.clone()))],
        );
        set_hdk(mock);

        assert_invalid_contains(
            validate(author, link_type, victim.into(), target.into()),
            "is not a base this link type is written at",
        );
    }
}

// -----------------------------------------------------------------------------
// Predicate 2: the base is a named system anchor
// -----------------------------------------------------------------------------

/// One anchor `SystemAnchor` is written at: the path, a record of the entry type
/// that anchor is for, and the name the refusal spells.
type SystemAnchorCase = (Path, fn(AgentPubKey) -> Record, &'static str);

/// The three anchors, each with the entry type it is for.
fn system_anchors_and_their_targets() -> [SystemAnchorCase; 3] {
    let paths = AlliancePaths::new();
    [
        (
            paths.lanes,
            lane_basic_properties_record_by,
            "LaneBasicProperties",
        ),
        (
            paths.conversion_sheets,
            conversion_table_record_by,
            "ConversionTable",
        ),
        (
            paths.global_rave_agreements,
            global_definition_record_by,
            "GlobalDefinition",
        ),
    ]
}

#[test]
fn system_anchor_accepts_the_entry_type_each_of_its_anchors_is_for() {
    for (anchor, target_record, _) in system_anchors_and_their_targets() {
        let author = agent_pub_key_from_seed(72);
        let target = action_hash_from_seed(31);

        let mut mock = MockHdkT::new();
        expect_records_by_hash(
            &mut mock,
            vec![(target.clone(), target_record(author.clone()))],
        );
        set_hdk(mock);

        assert_valid(validate(
            author,
            LinkTypes::SystemAnchor,
            path_base(&anchor),
            target.into(),
        ));
    }
}

/// The attack itself: a code template is a record any agent may write, and the
/// rule used to take any record its author wrote. Each anchor's own type is
/// progenitor or pricing-oracle gated, so refusing everything else is what
/// carries that gate onto an anchor nothing can be deleted from.
#[test]
fn system_anchor_refuses_a_target_any_agent_could_write() {
    for (anchor, _, target_name) in system_anchors_and_their_targets() {
        let author = agent_pub_key_from_seed(72);
        let target = action_hash_from_seed(31);

        let mut mock = MockHdkT::new();
        expect_records_by_hash(
            &mut mock,
            vec![(target.clone(), code_template_record_by(author.clone()))],
        );
        set_hdk(mock);

        assert_invalid_contains(
            validate(
                author,
                LinkTypes::SystemAnchor,
                path_base(&anchor),
                target.into(),
            ),
            &format!("Link target must be an action hash naming a {target_name}"),
        );
    }
}

/// One type per anchor, not one set across all three: each anchor is offered the
/// type the next one is for.
#[test]
fn system_anchor_refuses_another_anchors_type() {
    let anchors = system_anchors_and_their_targets();
    for (index, (anchor, _, target_name)) in anchors.iter().enumerate() {
        let (_, next_anchors_type, _) = &anchors[(index + 1) % anchors.len()];
        let author = agent_pub_key_from_seed(72);
        let target = action_hash_from_seed(31);

        let mut mock = MockHdkT::new();
        expect_records_by_hash(
            &mut mock,
            vec![(target.clone(), next_anchors_type(author.clone()))],
        );
        set_hdk(mock);

        assert_invalid_contains(
            validate(
                author,
                LinkTypes::SystemAnchor,
                path_base(anchor),
                target.into(),
            ),
            &format!("Link target must be an action hash naming a {target_name}"),
        );
    }
}

/// An update declares the slot of the entry it writes, so the type check alone
/// takes one, and a `LaneBasicProperties` update is a lane editor's to write as
/// well as the progenitor's. Every producer names the hash `create_entry`
/// returned, so only a creation is a link a producer wrote.
#[test]
fn system_anchor_refuses_an_update_of_the_type_its_anchor_is_for() {
    let editor = agent_pub_key_from_seed(78);
    let target = action_hash_from_seed(31);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            target.clone(),
            lane_basic_properties_update_record_by(editor.clone()),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            editor,
            LinkTypes::SystemAnchor,
            path_base(&AlliancePaths::new().lanes),
            target.into(),
        ),
        "must be a LaneBasicProperties its author created, not an update of one",
    );
}

/// The slot its author declared is the type, not the bytes: these decode as the
/// `lanes` anchor's own type, and are refused for being filed under another
/// type's slot. Every other refusal here would survive the slot check being
/// dropped, because its bytes do not decode either.
#[test]
fn system_anchor_refuses_its_own_bytes_under_another_types_slot() {
    let author = agent_pub_key_from_seed(79);
    let target = action_hash_from_seed(31);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            target.clone(),
            record_with_app_entry_at::<LaneDefinition>(
                author.clone(),
                Timestamp::from_micros(1),
                1,
                lane_basic_properties_entry(),
            ),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::SystemAnchor,
            path_base(&AlliancePaths::new().lanes),
            target.into(),
        ),
        "Link target must be an action hash naming a LaneBasicProperties",
    );
}

/// The type rule reaches the progenitor only through the author rule: a global
/// definition is the progenitor's, so anyone else attaching one is refused.
#[test]
fn system_anchor_refuses_an_author_who_did_not_write_the_target() {
    let progenitor = agent_pub_key_from_seed(72);
    let stranger = agent_pub_key_from_seed(76);
    let target = action_hash_from_seed(31);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), global_definition_record_by(progenitor))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            stranger,
            LinkTypes::SystemAnchor,
            path_base(&AlliancePaths::new().global_rave_agreements),
            target.into(),
        ),
        "Author of the link must be the author of the GlobalDefinition",
    );
}

/// `global_units` is a real anchor, but not one `SystemAnchor` is written at, so
/// the rule is the set and not merely "some anchor".
#[test]
fn system_anchor_refuses_an_anchor_it_is_not_written_at() {
    let author = agent_pub_key_from_seed(72);
    let target = action_hash_from_seed(31);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), target_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::SystemAnchor,
            path_base(&AlliancePaths::new().global_units),
            target.into(),
        ),
        "is not a base this link type is written at",
    );
}

/// The unit registry, which anything else at this anchor would be loaded
/// alongside. It used to take any record its author wrote.
#[test]
fn global_units_accepts_the_unit_registry_at_its_anchor() {
    let author = agent_pub_key_from_seed(73);
    let target = action_hash_from_seed(32);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), global_units_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_valid(validate(
        author,
        LinkTypes::GlobalUnits,
        path_base(&AlliancePaths::new().global_units),
        target.into(),
    ));
}

#[test]
fn global_units_refuses_a_target_of_another_type() {
    let author = agent_pub_key_from_seed(73);
    let target = action_hash_from_seed(32);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), code_template_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::GlobalUnits,
            path_base(&AlliancePaths::new().global_units),
            target.into(),
        ),
        "Link target must be an action hash naming a GlobalUnits",
    );
}

#[test]
fn global_units_refuses_an_attacker_chosen_base() {
    let author = agent_pub_key_from_seed(73);
    let target = action_hash_from_seed(32);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), target_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author.clone(),
            LinkTypes::GlobalUnits,
            author.into(),
            target.into(),
        ),
        "is not a base this link type is written at",
    );
}

/// `init_agent_link` writes `INIT_AGENT_PATH` as the base and the agent's own key
/// as the target, so both halves are bound.
#[test]
fn init_agent_accepts_the_init_agent_path() {
    let author = agent_pub_key_from_seed(74);

    set_hdk(MockHdkT::new());

    assert_valid(validate(
        author.clone(),
        LinkTypes::InitAgent,
        path_base(&INIT_AGENT_PATH),
        author.into(),
    ));
}

/// One link per member is written by `init`, at sequence 4, and the type cannot
/// be deleted. Nothing else bounds how many a swapped coordinator writes, so the
/// rule is where on the chain the link sits.
#[test]
fn init_agent_accepts_a_link_inside_the_authors_setup() {
    let author = agent_pub_key_from_seed(74);

    for action_seq in [4, 10] {
        set_hdk(MockHdkT::new());

        assert_valid(validate_at_seq(
            author.clone(),
            LinkTypes::InitAgent,
            path_base(&INIT_AGENT_PATH),
            author.clone().into(),
            action_seq,
        ));
    }
}

#[test]
fn init_agent_refuses_a_link_past_the_authors_setup() {
    let author = agent_pub_key_from_seed(74);

    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        validate_at_seq(
            author.clone(),
            LinkTypes::InitAgent,
            path_base(&INIT_AGENT_PATH),
            author.clone().into(),
            11,
        ),
        "belongs to its author's setup",
    );
}

#[test]
fn init_agent_refuses_a_base_that_is_not_the_init_agent_path() {
    let author = agent_pub_key_from_seed(74);

    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        validate(
            author.clone(),
            LinkTypes::InitAgent,
            action_hash_from_seed(97).into(),
            author.into(),
        ),
        "is not a base this link type is written at",
    );
}

// -----------------------------------------------------------------------------
// A type with no permitted base, where the target's type is the whole rule
// -----------------------------------------------------------------------------

/// `LaneDefinition` binds no base: any hash may name a lane, so the target's
/// type is all that stops a lane carrying anything its author wrote.
///
/// The empty chain answers a separate rule, which refuses a second definition at
/// a base this author already filed one at. That rule is lineage rather than
/// base binding, and is covered in `tests/definition_lineage.rs`.
#[test]
fn lane_definition_accepts_a_lane_definition() {
    let author = agent_pub_key_from_seed(77);
    let lane = action_hash_from_seed(35);
    let target = action_hash_from_seed(32);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), lane_definition_record_by(author.clone()))],
    );
    expect_must_get_agent_activity_empty(&mut mock);
    set_hdk(mock);

    assert_valid(validate(
        author,
        LinkTypes::LaneDefinition,
        lane.into(),
        target.into(),
    ));
}

#[test]
fn lane_definition_refuses_a_target_of_another_type() {
    let author = agent_pub_key_from_seed(77);
    let lane = action_hash_from_seed(35);
    let target = action_hash_from_seed(32);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), code_template_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::LaneDefinition,
            lane.into(),
            target.into(),
        ),
        "Link target must be an action hash naming a LaneDefinition",
    );
}

// -----------------------------------------------------------------------------
// Predicate 3: the base is a hash the target entry names
// -----------------------------------------------------------------------------

#[test]
fn doc_def_to_data_blob_accepts_the_doc_def_the_blob_names() {
    let author = agent_pub_key_from_seed(75);
    let doc_def = action_hash_from_seed(33);
    let blob = action_hash_from_seed(34);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            blob.clone(),
            data_blob_record_by(author.clone(), Some(doc_def.clone())),
        )],
    );
    set_hdk(mock);

    assert_valid(validate(
        author,
        LinkTypes::DocDefToDataBlob,
        doc_def.into(),
        blob.into(),
    ));
}

#[test]
fn doc_def_to_data_blob_refuses_a_doc_def_the_blob_does_not_name() {
    let author = agent_pub_key_from_seed(75);
    let blob = action_hash_from_seed(34);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            blob.clone(),
            data_blob_record_by(author.clone(), Some(action_hash_from_seed(33))),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::DocDefToDataBlob,
            action_hash_from_seed(96).into(),
            blob.into(),
        ),
        "is not the base the DataBlob names",
    );
}

/// `create_data_blob` writes no link at all for a blob with no `doc_def_hash`, so
/// a link claiming one is a base its producer never wrote.
#[test]
fn doc_def_to_data_blob_refuses_a_blob_that_names_no_doc_def() {
    let author = agent_pub_key_from_seed(75);
    let blob = action_hash_from_seed(34);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(blob.clone(), data_blob_record_by(author.clone(), None))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::DocDefToDataBlob,
            action_hash_from_seed(33).into(),
            blob.into(),
        ),
        "names no base for this link type",
    );
}

// -----------------------------------------------------------------------------
// Predicate 2 continued: the code template arms, which share one validator
// -----------------------------------------------------------------------------
//
// `AllCodeTemplates` and `AllMyCodeTemplates` reach the same function with
// different permitted sets, so only the dispatch says which set each gets. The
// tests in `code_template_links.rs` pass the set in themselves and cannot see
// the two arms folded back together, which is how they were written before.

#[test]
fn all_code_templates_dispatches_to_the_library_anchor() {
    let author = agent_pub_key_from_seed(90);
    let target = action_hash_from_seed(36);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), code_template_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_valid(validate(
        author,
        LinkTypes::AllCodeTemplates,
        path_base(&CODE_TEMPLATE_LIB_PATH),
        target.into(),
    ));
}

#[test]
fn all_code_templates_refuses_the_authors_own_key() {
    let author = agent_pub_key_from_seed(90);
    let target = action_hash_from_seed(36);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), code_template_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author.clone(),
            LinkTypes::AllCodeTemplates,
            author.into(),
            target.into(),
        ),
        "is not a base this link type is written at",
    );
}

#[test]
fn all_my_code_templates_dispatches_to_the_authors_own_key() {
    let author = agent_pub_key_from_seed(90);
    let target = action_hash_from_seed(36);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), code_template_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_valid(validate(
        author.clone(),
        LinkTypes::AllMyCodeTemplates,
        author.into(),
        target.into(),
    ));
}

#[test]
fn all_my_code_templates_refuses_the_library_anchor() {
    let author = agent_pub_key_from_seed(90);
    let target = action_hash_from_seed(36);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), code_template_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::AllMyCodeTemplates,
            path_base(&CODE_TEMPLATE_LIB_PATH),
            target.into(),
        ),
        "is not a base this link type is written at",
    );
}

/// A base of the right hash kind but a rival anchor. Every other negative here
/// uses the wrong kind, which a permitted set widened to a union would survive.
#[test]
fn anchor_types_refuse_a_rival_anchor_of_the_right_hash_kind() {
    let paths = AlliancePaths::new();
    for (link_type, rival) in [
        (LinkTypes::GlobalUnits, &paths.lanes),
        (LinkTypes::AllCodeTemplates, &paths.lanes),
    ] {
        let author = agent_pub_key_from_seed(91);
        let target = action_hash_from_seed(37);

        let mut mock = MockHdkT::new();
        expect_records_by_hash(
            &mut mock,
            vec![(target.clone(), code_template_record_by(author.clone()))],
        );
        set_hdk(mock);

        assert_invalid_contains(
            validate(author, link_type, path_base(rival), target.into()),
            "is not a base this link type is written at",
        );
    }
}

#[test]
fn init_agent_refuses_a_target_that_is_not_the_author() {
    let author = agent_pub_key_from_seed(92);
    let victim = agent_pub_key_from_seed(93);

    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::InitAgent,
            path_base(&INIT_AGENT_PATH),
            victim.into(),
        ),
        "Author of link must be the same as the author of the target",
    );
}

// -----------------------------------------------------------------------------
// The author half, shared by every rule here
// -----------------------------------------------------------------------------

/// Binding the base stops the link pointing anywhere, and this stops a third
/// party writing it at all. Deleting it leaves every base test green.
#[test]
fn predicate_3_refuses_an_author_who_did_not_write_the_target() {
    let owner = agent_pub_key_from_seed(94);
    let stranger = agent_pub_key_from_seed(95);
    let doc_def = action_hash_from_seed(38);
    let blob = action_hash_from_seed(39);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            blob.clone(),
            data_blob_record_by(owner, Some(doc_def.clone())),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            stranger,
            LinkTypes::DocDefToDataBlob,
            doc_def.into(),
            blob.into(),
        ),
        "must be the author of the DataBlob",
    );
}

#[test]
fn own_key_types_refuse_an_author_who_did_not_write_the_target() {
    let owner = agent_pub_key_from_seed(94);
    let stranger = agent_pub_key_from_seed(95);
    let target = action_hash_from_seed(30);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(&mut mock, vec![(target.clone(), target_record_by(owner))]);
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            stranger.clone(),
            LinkTypes::AllMySmartAgreements,
            stranger.into(),
            target.into(),
        ),
        "Author of link must be the same as the author of the target",
    );
}

// -----------------------------------------------------------------------------
// A malformed hash is a verdict, never an error the conductor retries
// -----------------------------------------------------------------------------
//
// These were `Err(WasmErrorInner::Guest(..))` before this change. A hostile peer
// picks the hash, so an error here parks an honest node on a dependency that can
// never resolve.

#[test]
fn refuses_a_target_that_is_not_an_action_hash() {
    let author = agent_pub_key_from_seed(96);

    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author.clone(),
            LinkTypes::SystemAnchor,
            path_base(&AlliancePaths::new().lanes),
            author.into(),
        ),
        "Link target must be an action hash naming a LaneBasicProperties",
    );
}

#[test]
fn refuses_an_init_agent_target_that_is_not_an_agent_hash() {
    let author = agent_pub_key_from_seed(96);

    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::InitAgent,
            path_base(&INIT_AGENT_PATH),
            action_hash_from_seed(94).into(),
        ),
        "target of a link is expected to be an agent hash",
    );
}

/// A record committed under another entry type resolves, so the miss is
/// deterministic and settles as a verdict rather than propagating.
#[test]
fn refuses_a_target_committed_under_another_entry_type() {
    let author = agent_pub_key_from_seed(96);
    let doc_def = action_hash_from_seed(38);
    let target = action_hash_from_seed(39);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(target.clone(), code_template_record_by(author.clone()))],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate(
            author,
            LinkTypes::DocDefToDataBlob,
            doc_def.into(),
            target.into(),
        ),
        "must be an action hash naming a DataBlob",
    );
}

#[test]
fn doc_def_to_data_blob_regression_propagates_host_short_circuit() {
    let author = agent_pub_key_from_seed(96);

    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    assert_host_short_circuit(validate(
        author,
        LinkTypes::DocDefToDataBlob,
        action_hash_from_seed(38).into(),
        action_hash_from_seed(39).into(),
    ));
}

#[test]
fn anchor_types_regression_propagate_host_short_circuit() {
    let author = agent_pub_key_from_seed(96);

    let mut mock = MockHdkT::new();
    expect_must_get_valid_record_short_circuits(&mut mock);
    set_hdk(mock);

    assert_host_short_circuit(validate(
        author,
        LinkTypes::SystemAnchor,
        path_base(&AlliancePaths::new().lanes),
        action_hash_from_seed(31).into(),
    ));
}

// -----------------------------------------------------------------------------
// Tag paths: the base is the prefix path the link's own tag spells
// -----------------------------------------------------------------------------
//
// `Tags::create_tag` files the link at `{root}.{scope}.{first 3 chars of the
// lowercased tag}`. The scope is not recoverable from the tag, so all three are
// accepted; the root is fixed by the link type.

fn tag_path_base(root: &str, scope: &str, prefix: &str) -> AnyLinkableHash {
    path_base(&tag_path(&[root, scope, prefix]))
}

/// The entry type each tag link's target must carry. Three of the four resolve
/// their target through its permission space, which reads the entry, so a target
/// of another type is refused before the base rule is ever reached.
fn tag_target_record_by(link_type: LinkTypes, author: AgentPubKey) -> Record {
    match link_type {
        LinkTypes::PathToEA => smart_agreement_record_by(author, action_hash_from_seed(21)),
        LinkTypes::PathToCT => code_template_record_by(author),
        LinkTypes::PathToDataBlob => data_blob_record_by(author, None),
        LinkTypes::PathToDocDef => doc_def_record_by(author),
        other => panic!("{other:?} is not a tag link"),
    }
}

#[test]
fn tag_path_accepts_each_scope_for_the_tag_it_carries() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);
    let root = <SmartAgreement as Tags>::root_prefix();

    for scope in ["public", "system", "sn"] {
        let mut mock = MockHdkT::new();
        set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(99));
        expect_records_by_hash(
            &mut mock,
            vec![(
                target.clone(),
                tag_target_record_by(LinkTypes::PathToEA, author.clone()),
            )],
        );
        set_hdk(mock);

        assert_valid(validate_tagged(
            author.clone(),
            LinkTypes::PathToEA,
            tag_path_base(root, scope, "inv"),
            target.clone().into(),
            LinkTag::new(b"invoicing".to_vec()),
        ));
    }
}

/// The whole point of the rule: a link filed under a prefix its own tag does not
/// spell is reachable from a search the tag never matches.
#[test]
fn tag_path_refuses_a_prefix_the_tag_does_not_spell() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);
    let root = <SmartAgreement as Tags>::root_prefix();

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            target.clone(),
            tag_target_record_by(LinkTypes::PathToEA, author.clone()),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_tagged(
            author,
            LinkTypes::PathToEA,
            tag_path_base(root, "public", "pay"),
            target.into(),
            LinkTag::new(b"invoicing".to_vec()),
        ),
        "is not a base this link type is written at",
    );
}

/// Each `PathTo*` type has its own root, so a link cannot be filed under another
/// type's tree.
#[test]
fn tag_path_refuses_another_types_root() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            target.clone(),
            tag_target_record_by(LinkTypes::PathToEA, author.clone()),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_tagged(
            author,
            LinkTypes::PathToEA,
            tag_path_base(<CodeTemplate as Tags>::root_prefix(), "public", "inv"),
            target.into(),
            LinkTag::new(b"invoicing".to_vec()),
        ),
        "is not a base this link type is written at",
    );
}

/// The base rule and the permission rule are both in force, and neither stands
/// in for the other. Here the base is the one the tag spells, so only the
/// permission check can refuse this: it resolves the target through the entry
/// type the link type names, and a `CodeTemplate` is not a `SmartAgreement`.
/// Routing `PathToEA` back to the target-author rule would accept it.
#[test]
fn tag_path_refuses_a_target_of_another_entry_type() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            target.clone(),
            tag_target_record_by(LinkTypes::PathToCT, author.clone()),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_tagged(
            author,
            LinkTypes::PathToEA,
            tag_path_base(<SmartAgreement as Tags>::root_prefix(), "public", "inv"),
            target.into(),
            LinkTag::new(b"invoicing".to_vec()),
        ),
        "entry def index",
    );
}

/// `PathToDocDef` takes the other target rule, so its base binding is reached
/// through a different arm and needs its own negative case.
#[test]
fn tag_path_doc_def_refuses_a_prefix_the_tag_does_not_spell() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            target.clone(),
            tag_target_record_by(LinkTypes::PathToDocDef, author.clone()),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_tagged(
            author,
            LinkTypes::PathToDocDef,
            tag_path_base(<DocDef as Tags>::root_prefix(), "public", "pay"),
            target.into(),
            LinkTag::new(b"invoicing".to_vec()),
        ),
        "is not a base this link type is written at",
    );
}

/// `PathToDocDef` is the one tag link whose target carries no permission space,
/// so after the base rule its author is still the rule.
#[test]
fn tag_path_doc_def_still_refuses_another_agents_target() {
    let owner = agent_pub_key_from_seed(97);
    let stranger = agent_pub_key_from_seed(98);
    let target = action_hash_from_seed(50);

    let mut mock = MockHdkT::new();
    expect_records_by_hash(
        &mut mock,
        vec![(
            target.clone(),
            tag_target_record_by(LinkTypes::PathToDocDef, owner),
        )],
    );
    set_hdk(mock);

    assert_invalid_contains(
        validate_tagged(
            stranger,
            LinkTypes::PathToDocDef,
            tag_path_base(<DocDef as Tags>::root_prefix(), "public", "inv"),
            target.into(),
            LinkTag::new(b"invoicing".to_vec()),
        ),
        "Author of link must be the same as the author of the target",
    );
}

/// Every `PathTo*` type reaches its own root, which only the dispatch sets.
#[test]
fn tag_path_dispatches_each_type_to_its_own_root() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);

    for (link_type, root) in [
        (LinkTypes::PathToEA, <SmartAgreement as Tags>::root_prefix()),
        (LinkTypes::PathToCT, <CodeTemplate as Tags>::root_prefix()),
        (LinkTypes::PathToDataBlob, "db"),
        (LinkTypes::PathToDocDef, "dd"),
    ] {
        let mut mock = MockHdkT::new();
        set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(99));
        expect_records_by_hash(
            &mut mock,
            vec![(
                target.clone(),
                tag_target_record_by(link_type, author.clone()),
            )],
        );
        set_hdk(mock);

        assert_valid(validate_tagged(
            author.clone(),
            link_type,
            tag_path_base(root, "public", "inv"),
            target.clone().into(),
            LinkTag::new(b"invoicing".to_vec()),
        ));
    }
}

/// A tag shorter than the prefix names the whole tag, which is what
/// `chars().take(3)` yields and what the producer writes for a two-character tag.
#[test]
fn tag_path_accepts_a_tag_shorter_than_the_prefix() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);

    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(99));
    expect_records_by_hash(
        &mut mock,
        vec![(
            target.clone(),
            tag_target_record_by(LinkTypes::PathToDataBlob, author.clone()),
        )],
    );
    set_hdk(mock);

    assert_valid(validate_tagged(
        author,
        LinkTypes::PathToDataBlob,
        tag_path_base("db", "public", "id"),
        target.into(),
        LinkTag::new(b"id".to_vec()),
    ));
}

/// A dot in the first three characters is part of the prefix, not a level of its
/// own: `tag_path` builds from components, so the producer files the link three
/// levels down and this rule has to reconstruct the same base. Building the base
/// by formatting a dotted string instead would put it four levels down, where no
/// listing reads.
#[test]
fn tag_path_accepts_a_dotted_prefix_as_one_component() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);

    let mut mock = MockHdkT::new();
    set_progenitor_dna_info(&mut mock, agent_pub_key_from_seed(99));
    expect_records_by_hash(
        &mut mock,
        vec![(
            target.clone(),
            tag_target_record_by(LinkTypes::PathToCT, author.clone()),
        )],
    );
    set_hdk(mock);

    assert_valid(validate_tagged(
        author,
        LinkTypes::PathToCT,
        path_base(&tag_path(&["ct", "public", "u.s"])),
        target.into(),
        LinkTag::new("u.s.a payroll".as_bytes().to_vec()),
    ));
}

#[test]
fn tag_path_refuses_a_dotted_prefix_split_into_levels() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);

    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        validate_tagged(
            author,
            LinkTypes::PathToCT,
            path_base(&Path::from("ct.public.u.s")),
            target.into(),
            LinkTag::new("u.s.a payroll".as_bytes().to_vec()),
        ),
        "is not a base this link type is written at",
    );
}

#[test]
fn tag_path_refuses_a_tag_that_is_not_utf8() {
    let author = agent_pub_key_from_seed(97);
    let target = action_hash_from_seed(50);

    set_hdk(MockHdkT::new());

    assert_invalid_contains(
        validate_tagged(
            author,
            LinkTypes::PathToEA,
            tag_path_base(<SmartAgreement as Tags>::root_prefix(), "public", "inv"),
            target.into(),
            LinkTag::new(vec![0xff, 0xfe, 0xfd]),
        ),
        "must be the utf8 tag it is filed under",
    );
}
