//! `PrefixPath` links, the tag tree behind every listing.
//!
//! Source: `dnas/alliance/zomes/integrity/transactor/src/links/prefix_path_links.rs`.
//! What the rule defends against: `docs/architecture/features/prefix-path/dna.md`.
//!
//! Every case runs against a bare `MockHdkT` with no expectations set, so any
//! host call the validator made would panic the test.
//!
//! Naming convention (intent-prefix; see `rave.rs`).

mod common;

use common::*;
use hdi::hash_path::path::root_hash;
use hdi::prelude::*;
use hdk::hdk::set_hdk;
use hdk::prelude::MockHdkT;
use proptest::prelude::*;
use rave_engine::types::tags::{tag_path, TagFilter, Tags, PREFIX_CHARS, ROOTS, SCOPES};
use rave_engine::types::{CodeTemplate, DataBlob, DocDef, LinkTypes, SmartAgreement};
use transactor_integrity::links::create_link::validate_create_link;

/// One link, as `TypedPath::ensure()` writes it.
#[derive(Clone)]
struct PathLink {
    base: AnyLinkableHash,
    target: AnyLinkableHash,
    tag: LinkTag,
}

/// The links `TypedPath::ensure()` writes for `path`, parent first. This is
/// `ensure()`'s own shape: a level's base is its parent's path hash, or the
/// global path root for the first level, and its tag is the child's leaf
/// component.
fn ensure_links(path: &Path) -> Vec<PathLink> {
    let mut links = Vec::new();
    let mut parent = Path::default();
    for component in path.as_ref() {
        let base = match parent.as_ref().is_empty() {
            true => root_hash().expect("hash the path root"),
            false => parent.path_entry_hash().expect("hash a path").into(),
        };
        let mut child = parent.clone();
        child.append_component(component.clone());
        links.push(PathLink {
            base,
            target: child.path_entry_hash().expect("hash a path").into(),
            tag: child.make_tag().expect("tag a path"),
        });
        parent = child;
    }
    links
}

/// The path `TagFilter::prefix_path` builds, without the `TypedPath` wrapper a
/// `zome_info` host call would be needed for.
fn producer_path(root: &str, filter: &TagFilter) -> Path {
    tag_path(&[root, filter.scope(), &filter.prefix()])
}

/// Every `TagFilter` variant, in `SCOPES` order. The array length is `SCOPES`,
/// so a scope added to the constant without a variant here stops compiling.
fn tag_filters(tag: &str) -> [TagFilter; SCOPES.len()] {
    [
        TagFilter::Public(tag.to_string()),
        TagFilter::System(tag.to_string()),
        TagFilter::Lane(tag.to_string()),
    ]
}

fn path_hash(path: &str) -> AnyLinkableHash {
    Path::from(path)
        .path_entry_hash()
        .expect("hash a path")
        .into()
}

fn tag_for(component: &str) -> LinkTag {
    Path::from(component).make_tag().expect("tag a path")
}

/// Drive the link through the dispatch, so the wiring is covered with the rule.
fn validate(link: &PathLink) -> ExternResult<ValidateCallbackResult> {
    validate_as(link, agent_pub_key_from_seed(97))
}

fn validate_as(link: &PathLink, author: AgentPubKey) -> ExternResult<ValidateCallbackResult> {
    set_hdk(MockHdkT::new());
    let action = TypedAction {
        header: ActionHeader {
            author,
            timestamp: Timestamp::from_micros(0),
            action_seq: 1,
            prev_action: Some(action_hash_from_seed(0)),
        },
        data: CreateLinkData {
            base_address: link.base.clone(),
            target_address: link.target.clone(),
            zome_index: 0.into(),
            link_type: LinkType(link_type_index(LinkTypes::PrefixPath)),
            tag: link.tag.clone(),
        },
    };
    validate_create_link(
        link.base.clone(),
        link.target.clone(),
        link.tag.clone(),
        LinkTypes::PrefixPath,
        action,
    )
}

/// The canonical level-3 link for `sa.public.abc`, the shape every rejection
/// below mutates one part of.
fn canonical_leaf_link() -> PathLink {
    ensure_links(&Path::from("sa.public.abc"))
        .pop()
        .expect("three levels")
}

// -----------------------------------------------------------------------------
// What the producer writes
// -----------------------------------------------------------------------------

#[test]
fn prefix_path_accepts_every_level_of_every_root_and_scope() {
    for root in ROOTS {
        for scope in SCOPES {
            for link in ensure_links(&Path::from(format!("{root}.{scope}.abc"))) {
                assert_valid(validate(&link));
            }
        }
    }
}

/// The rule enumerates the tree from `ROOTS` and `SCOPES` while the producer
/// builds from them, and nothing in the type system holds the two together. A
/// root or scope the producer can reach but the constants omit would make every
/// link into that subtree `Invalid`, so every listing of it would fail to commit
/// for every agent.
#[test]
fn prefix_path_constants_cover_every_root_and_scope_the_producer_reaches() {
    let roots = [
        <SmartAgreement as Tags>::root_prefix(),
        <CodeTemplate as Tags>::root_prefix(),
        <DataBlob as Tags>::root_prefix(),
        <DocDef as Tags>::root_prefix(),
    ];
    assert_eq!(
        ROOTS.len(),
        roots.len(),
        "a Tags implementation was added or removed: list its root here and in ROOTS"
    );
    for root in roots {
        assert!(ROOTS.contains(&root), "{root:?} is missing from ROOTS");
    }
    for (scope, filter) in SCOPES.iter().zip(tag_filters("")) {
        assert_eq!(
            *scope,
            filter.scope(),
            "SCOPES is not in TagFilter variant order"
        );
    }
}

/// A tag shorter than the prefix names the whole tag, which is what
/// `chars().take(PREFIX_CHARS)` yields for a two-character tag.
#[test]
fn prefix_path_accepts_a_prefix_shorter_than_the_producer_takes() {
    let filter = TagFilter::Public("id".to_string());
    assert_eq!(filter.prefix(), "id");
    for link in ensure_links(&producer_path("db", &filter)) {
        assert_valid(validate(&link));
    }
}

/// `str::to_lowercase` has one context sensitive rule, `Σ` at the end of a word,
/// and the producer truncates after lowercasing, which can move a character into
/// word final position. It cannot bite, because the output of `to_lowercase`
/// holds no `Σ`, but the premise is worth exercising through the producer rather
/// than argued.
#[test]
fn prefix_path_accepts_a_prefix_truncated_out_of_a_final_sigma() {
    let filter = TagFilter::Public("ΑΣΣΣ".to_string());
    assert_eq!(filter.prefix(), "ασσ");
    for link in ensure_links(&producer_path("sa", &filter)) {
        assert_valid(validate(&link));
    }
}

/// The premise `is_tag_prefix`'s lowercase clause rests on, exercised rather
/// than assumed: a character that lowercased to something not itself lowercase
/// would make a legitimate tag unfileable. This tests `std`, not the rule.
#[test]
fn prefix_path_lowercasing_a_tag_twice_is_lowercasing_it_once() {
    for scalar in (0..=0x10FFFFu32).filter_map(char::from_u32) {
        let once = scalar.to_string().to_lowercase();
        assert_eq!(
            once.to_lowercase(),
            once,
            "U+{:04X} lowercases to {once:?}, which is not itself lowercase",
            scalar as u32
        );
    }
}

/// An empty tag names no third component, so the tree stops at level 2.
#[test]
fn prefix_path_accepts_the_two_levels_an_empty_tag_builds() {
    let path = producer_path("ct", &TagFilter::Public(String::new()));
    let links = ensure_links(&path);
    assert_eq!(links.len(), 2, "an empty tag yields no third component");
    for link in links {
        assert_valid(validate(&link));
    }
}

/// The producer lowercases before it truncates, so a non-ascii prefix reaches
/// the tree and the leaf predicate has to accept it.
#[test]
fn prefix_path_accepts_a_non_ascii_prefix_the_producer_lowercased() {
    let filter = TagFilter::Public("ÜNYT docs".to_string());
    assert_eq!(filter.prefix(), "ünyt".chars().take(3).collect::<String>());
    for link in ensure_links(&producer_path("db", &filter)) {
        assert_valid(validate(&link));
    }
}

/// `Path::from(&str)` splits on `.`, so a dotted prefix built from a string
/// would file itself a level below where a reader walking down from
/// `{root}.{scope}` looks. `tag_path` builds from components, so the tree stays
/// three levels deep and the link is one the rule accepts.
#[test]
fn prefix_path_accepts_a_prefix_that_holds_a_dot() {
    let filter = TagFilter::Public("U.S.A payroll".to_string());
    assert_eq!(filter.prefix(), "u.s");
    let path = producer_path("ct", &filter);
    assert_eq!(path.as_ref().len(), 3);
    for link in ensure_links(&path) {
        assert_valid(validate(&link));
    }
}

/// The rule reads nothing off the action's author. A level of the tree is written
/// by whichever agent first tags under it, and two agents tagging a new prefix at
/// once both call `ensure()` for the same missing level, so the canonical link must
/// validate from anyone. Nothing here is about deletion: `PrefixPath` is undeletable.
#[test]
fn prefix_path_accepts_the_same_canonical_link_from_any_agent() {
    let link = canonical_leaf_link();
    assert_valid(validate_as(&link, agent_pub_key_from_seed(1)));
    assert_valid(validate_as(&link, agent_pub_key_from_seed(2)));
}

// -----------------------------------------------------------------------------
// Clause 1: the base is a path of this tree
// -----------------------------------------------------------------------------

#[test]
fn prefix_path_refuses_a_base_outside_the_tree() {
    let link = PathLink {
        base: entry_hash_from_seed(11).into(),
        ..canonical_leaf_link()
    };
    assert_invalid_contains(validate(&link), "is not a path of the tag tree");
}

/// The fourth level is not addressable: `{root}.{scope}.{prefix}` is where the
/// producer stops, so that path is never a parent.
#[test]
fn prefix_path_refuses_a_base_below_the_third_level() {
    let link = PathLink {
        base: path_hash("sa.public.abc"),
        target: path_hash("sa.public.abc.def"),
        tag: tag_for("def"),
    };
    assert_invalid_contains(validate(&link), "is not a path of the tag tree");
}

#[test]
fn prefix_path_refuses_a_root_of_its_own_choosing() {
    let link = PathLink {
        base: root_hash().expect("hash the path root"),
        target: path_hash("xx"),
        tag: tag_for("xx"),
    };
    assert_invalid_contains(validate(&link), "is not a root of the tag tree");
}

#[test]
fn prefix_path_refuses_a_scope_of_its_own_choosing() {
    let link = PathLink {
        base: path_hash("sa"),
        target: path_hash("sa.private"),
        tag: tag_for("private"),
    };
    assert_invalid_contains(validate(&link), "is not a scope of the tag tree");
}

/// The base decides the level, so a leaf legal at one level is refused at
/// another. A scope hung straight off the path root would be a second tree.
#[test]
fn prefix_path_refuses_a_scope_where_a_root_belongs() {
    let link = PathLink {
        base: root_hash().expect("hash the path root"),
        target: path_hash("public"),
        tag: tag_for("public"),
    };
    assert_invalid_contains(validate(&link), "is not a root of the tag tree");
}

#[test]
fn prefix_path_refuses_a_root_where_a_scope_belongs() {
    let link = PathLink {
        base: path_hash("sa"),
        target: path_hash("sa.ct"),
        tag: tag_for("ct"),
    };
    assert_invalid_contains(validate(&link), "is not a scope of the tag tree");
}

/// The other direction of the same rule: `sn` is a scope and also a legal two
/// character prefix, so a user tagging something "sniper" must be able to file
/// it. Narrowing the prefix set to exclude scope names would break that.
#[test]
fn prefix_path_accepts_a_prefix_that_is_also_a_scope_name() {
    let filter = TagFilter::Public("sniper".to_string());
    assert_eq!(filter.prefix(), "sni");
    for link in ensure_links(&producer_path("sa", &filter)) {
        assert_valid(validate(&link));
    }
    for link in ensure_links(&producer_path("sa", &TagFilter::Public("sn".to_string()))) {
        assert_valid(validate(&link));
    }
}

#[test]
fn prefix_path_refuses_a_prefix_longer_than_the_producer_takes() {
    let link = PathLink {
        base: path_hash("sa.public"),
        target: path_hash("sa.public.abcd"),
        tag: tag_for("abcd"),
    };
    assert_invalid_contains(validate(&link), "is not a tag prefix of the tag tree");
}

/// The producer lowercases the tag first, so an uppercase prefix names a path no
/// search will ever ask for.
#[test]
fn prefix_path_refuses_a_prefix_that_is_not_lowercase() {
    let link = PathLink {
        base: path_hash("sa.public"),
        target: path_hash("sa.public.Abc"),
        tag: tag_for("Abc"),
    };
    assert_invalid_contains(validate(&link), "is not a tag prefix of the tag tree");
}

/// An empty component is well formed msgpack, so it reaches the leaf predicate
/// rather than the decode branch. `children_paths` reads an empty tag as no
/// component at all and hands the parent path back, so such a child costs every
/// reader a `get_links` against a path that holds nothing.
#[test]
fn prefix_path_refuses_a_prefix_with_no_characters() {
    let mut child = Path::from("sa.public");
    child.append_component(Component::new(Vec::new()));
    let link = PathLink {
        base: path_hash("sa.public"),
        target: child.path_entry_hash().expect("hash a path").into(),
        tag: child.make_tag().expect("tag a path"),
    };
    assert_eq!(link.tag.0, vec![0xc4, 0x00], "an empty bin8 frame");
    assert_invalid_contains(validate(&link), "is not a tag prefix of the tag tree");
}

/// `Component::from(&str)` is four bytes per character, so a component whose
/// length is not a multiple of four is not a string at all.
#[test]
fn prefix_path_refuses_a_prefix_that_is_not_a_string() {
    let component = Component::new(vec![0xff, 0xff, 0xff]);
    let mut child = Path::from("sa.public");
    child.append_component(component);
    let link = PathLink {
        base: path_hash("sa.public"),
        target: child.path_entry_hash().expect("hash a path").into(),
        tag: child.make_tag().expect("tag a path"),
    };
    assert_invalid_contains(validate(&link), "is not a tag prefix of the tag tree");
}

// -----------------------------------------------------------------------------
// Clause 2: the target is the child the tag names
// -----------------------------------------------------------------------------

#[test]
fn prefix_path_refuses_a_target_that_is_not_the_child_its_tag_names() {
    let link = PathLink {
        target: path_hash("sa.public.abd"),
        ..canonical_leaf_link()
    };
    assert_invalid_contains(
        validate(&link),
        "is not the path its tag names under its base",
    );
}

/// A path hash is an entry hash; a target of any other kind is not a path.
#[test]
fn prefix_path_refuses_a_target_that_is_not_a_path_hash() {
    let link = PathLink {
        target: action_hash_from_seed(23).into(),
        ..canonical_leaf_link()
    };
    assert_invalid_contains(
        validate(&link),
        "is not the path its tag names under its base",
    );
}

// -----------------------------------------------------------------------------
// Clause 3: the tag is the canonical encoding
// -----------------------------------------------------------------------------

/// The whole point of the rule. `children_paths` decodes every child tag with
/// `?`, so this one link would fail every listing for every agent, forever.
#[test]
fn prefix_path_refuses_a_tag_that_is_not_msgpack() {
    let link = PathLink {
        tag: LinkTag::new(b"agreement".to_vec()),
        ..canonical_leaf_link()
    };
    assert_invalid_contains(validate(&link), "must encode the component of the path");
}

#[test]
fn prefix_path_refuses_an_empty_tag() {
    let link = PathLink {
        tag: LinkTag::new(Vec::new()),
        ..canonical_leaf_link()
    };
    assert_invalid_contains(validate(&link), "must encode the component of the path");
}

/// `rmp_serde` ignores trailing bytes, so this decodes to the same component and
/// names the same child. `children()` deduplicates on raw tag bytes, so it would
/// survive as a second copy of that child in every reader's listing.
#[test]
fn prefix_path_refuses_a_tag_with_trailing_bytes() {
    let canonical = canonical_leaf_link();
    let mut bytes = canonical.tag.0.clone();
    bytes.push(0x00);
    let link = PathLink {
        tag: LinkTag::new(bytes),
        ..canonical
    };
    assert_invalid_contains(validate(&link), "must be the canonical encoding");
}

/// A `bin16` frame decodes to the same component as the `bin8` frame `make_tag`
/// writes, and every wider frame is another distinct child.
#[test]
fn prefix_path_refuses_a_wider_msgpack_frame() {
    let canonical = canonical_leaf_link();
    let payload = &canonical.tag.0[2..];
    let mut bytes = vec![0xc5, 0x00, payload.len() as u8];
    bytes.extend_from_slice(payload);
    let link = PathLink {
        tag: LinkTag::new(bytes),
        ..canonical
    };
    assert_invalid_contains(validate(&link), "must be the canonical encoding");
}

// -----------------------------------------------------------------------------
// Over every tag the producer can be handed
// -----------------------------------------------------------------------------

/// How many ways [`mutate`] can vary a link.
const MUTATIONS: usize = 6;

/// A mutation of a link the producer wrote. Each one is a link an attacker can
/// mint, and each must be refused. `grafted_base` is another path of the tree,
/// so the last case is a subtree hung off a legal parent rather than a base the
/// tree never had.
fn mutate(link: &PathLink, grafted_base: AnyLinkableHash, choice: usize, byte: u8) -> PathLink {
    let mut mutated = link.clone();
    match choice % MUTATIONS {
        0 => mutated.tag.0.push(byte),
        1 => {
            mutated.tag.0.insert(0, byte);
        }
        2 => {
            mutated.tag.0.pop();
        }
        3 => mutated.target = entry_hash_from_seed(byte).into(),
        4 => mutated.base = entry_hash_from_seed(byte).into(),
        _ => mutated.base = grafted_base,
    }
    mutated
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// Whatever tag a client hands the producer, every link `ensure()` writes
    /// for it is accepted. This is what makes the leaf predicate safe to state
    /// as "an already lowercase string": the producer lowercases first, and
    /// `str::to_lowercase` is idempotent over every scalar value.
    #[test]
    fn prefix_path_accepts_every_link_the_producer_writes(
        root_choice in 0usize..ROOTS.len(),
        scope_choice in 0usize..SCOPES.len(),
        tag in "\\PC{0,12}",
    ) {
        let filter = tag_filters(&tag)[scope_choice].clone();
        let path = producer_path(ROOTS[root_choice], &filter);
        let prefix = filter.prefix();
        prop_assert_eq!(
            path.as_ref().len(),
            if prefix.is_empty() { 2 } else { 3 },
            "a dot in the prefix must not deepen the tree"
        );
        prop_assert!(prefix.chars().count() <= PREFIX_CHARS);
        for link in ensure_links(&path) {
            prop_assert!(matches!(
                validate(&link).expect("the rule makes no host call"),
                ValidateCallbackResult::Valid
            ));
        }
    }

    /// Nothing but the link the producer writes is accepted: change any byte of
    /// its base, target or tag and the rule refuses it.
    #[test]
    fn prefix_path_refuses_every_mutation_of_a_link_the_producer_writes(
        root_choice in 0usize..ROOTS.len(),
        scope_choice in 0usize..SCOPES.len(),
        tag in "\\PC{1,12}",
        level in 0usize..3,
        mutation in 0usize..MUTATIONS,
        byte in any::<u8>(),
    ) {
        let filter = tag_filters(&tag)[scope_choice].clone();
        let root = ROOTS[root_choice];
        let links = ensure_links(&producer_path(root, &filter));
        let link = &links[level % links.len()];
        let grafted = ROOTS[(root_choice + 1) % ROOTS.len()];
        let grafted_base = tag_path(&[grafted])
            .path_entry_hash()
            .expect("hash a path")
            .into();
        let mutated = mutate(link, grafted_base, mutation, byte);
        prop_assume!(
            mutated.base != link.base || mutated.target != link.target || mutated.tag != link.tag
        );
        prop_assert!(matches!(
            validate(&mutated).expect("the rule makes no host call"),
            ValidateCallbackResult::Invalid(_)
        ));
    }
}
