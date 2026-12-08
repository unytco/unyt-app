use super::entries::DeclaredEntryType;
use super::LinkTypes;
use crate::helper_fn::remove_link_matching;
use crate::helper_fn::{get_links_and_load_type_all_versions, CustomLoadedLinks};
use hdk::prelude::*;

/// The tag tree's roots, one per [`Tags`] implementation. The producer builds its
/// paths from these and integrity validation enumerates the tree from them, so
/// the two cannot drift.
pub const ROOT_SMART_AGREEMENT: &str = "sa";
pub const ROOT_CODE_TEMPLATE: &str = "ct";
pub const ROOT_DATA_BLOB: &str = "db";
pub const ROOT_DOC_DEF: &str = "dd";
pub const ROOTS: [&str; 4] = [
    ROOT_SMART_AGREEMENT,
    ROOT_CODE_TEMPLATE,
    ROOT_DATA_BLOB,
    ROOT_DOC_DEF,
];

/// The tag tree's scopes, one per [`TagFilter`] variant.
pub const SCOPE_PUBLIC: &str = "public";
pub const SCOPE_SYSTEM: &str = "system";
pub const SCOPE_LANE: &str = "sn";
pub const SCOPES: [&str; 3] = [SCOPE_PUBLIC, SCOPE_SYSTEM, SCOPE_LANE];

/// How many leading characters of the lowercased tag name its prefix path.
pub const PREFIX_CHARS: usize = 3;

/// A node of the tag tree, from its levels. Every producer and every validator
/// builds one through here, so the tree has one shape.
///
/// A level becomes a component directly, never `Path::from(&str)`, which splits
/// on `.`: a prefix holding a dot would file itself a level below where a reader
/// walking down from `{root}.{scope}` looks. An empty level is dropped, so an
/// empty tag names `{root}.{scope}`.
pub fn tag_path(levels: &[&str]) -> Path {
    Path::from(
        levels
            .iter()
            .filter(|level| !level.is_empty())
            .map(|level| Component::from(*level))
            .collect::<Vec<_>>(),
    )
}

pub trait Tags {
    fn link_type() -> LinkTypes;
    fn root_prefix() -> &'static str;
    fn create_tag(&self, tag_filter: TagFilter, target: ActionHash) -> ExternResult<()> {
        let path = tag_filter.prefix_path(Self::root_prefix())?;

        path.ensure()?;

        create_link(
            path.path_entry_hash()?,
            target,
            Self::link_type(),
            tag_filter.link_tag(),
        )?;
        Ok(())
    }

    fn remove_tag(&self, tag_filter: &TagFilter, og_target: ActionHash) -> ExternResult<()> {
        let path = tag_filter.prefix_path(Self::root_prefix())?;
        let tag = tag_filter.link_tag();
        let target = AnyLinkableHash::from(og_target);
        remove_link_matching(
            LinkQuery::try_new(path.path_entry_hash()?, Self::link_type())?.tag_prefix(tag.clone()),
            GetStrategy::Local,
            |link| link.target == target && link.tag == tag,
        )?;
        Ok(())
    }

    fn search_payloads(
        tag_filter: TagFilter,
        strategy: GetStrategy,
    ) -> ExternResult<Vec<Vec<CustomLoadedLinks<Self>>>>
    where
        Self: Sized,
        Self: TryFrom<Record>,
        Self: DeclaredEntryType,
    {
        // No minimum tag length: the UI searches with an empty tag to list everything.
        let get_options = GetOptions::from(strategy);
        let prefix_path = tag_filter.prefix_path(Self::root_prefix())?;
        let links = get_links_and_load_type_all_versions::<Self>(vec![GetLinksInput {
            base_address: prefix_path.path_entry_hash()?.into(),
            link_type: Self::link_type().try_into_filter()?,
            tag_prefix: Some(tag_filter.link_tag()),
            get_options,
            after: None,
            before: None,
            author: None,
        }])?;

        Ok(links)
    }
    fn get_all_payloads(
        tag_filter: TagFilter,
        strategy: GetStrategy,
    ) -> ExternResult<Vec<Vec<CustomLoadedLinks<Self>>>>
    where
        Self: Sized,
        Self: TryFrom<Record>,
        Self: DeclaredEntryType,
    {
        let path =
            tag_path(&[Self::root_prefix(), tag_filter.scope()]).typed(LinkTypes::PrefixPath)?;

        let children = path.children_paths()?;

        let get_links_input: Vec<GetLinksInput> = children
            .into_iter()
            .map(|path| {
                Ok(GetLinksInput {
                    base_address: path.path_entry_hash()?.into(),
                    link_type: Self::link_type().try_into_filter()?,
                    tag_prefix: None,
                    get_options: GetOptions::from(strategy),
                    after: None,
                    before: None,
                    author: None,
                })
            })
            .collect::<ExternResult<Vec<GetLinksInput>>>()?;

        let links = get_links_and_load_type_all_versions::<Self>(get_links_input)?;

        Ok(links)
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, SerializedBytes)]
pub enum TagFilter {
    Public(String),
    System(String),
    Lane(String),
}
impl Default for TagFilter {
    fn default() -> Self {
        TagFilter::Public("".to_string())
    }
}

impl TagFilter {
    pub fn scope(&self) -> &'static str {
        match self {
            TagFilter::Public(_) => SCOPE_PUBLIC,
            TagFilter::System(_) => SCOPE_SYSTEM,
            TagFilter::Lane(_) => SCOPE_LANE,
        }
    }
    pub fn check(tags: &Vec<Self>) -> ExternResult<()> {
        // check that they are adding only 3 tags
        if tags.len() > 3 {
            return Err(wasm_error!(WasmErrorInner::Guest(
                "Cannot add more than 3 tags".into(),
            )));
        }

        // check that the tag string are larger than 3 charecters
        for tag in tags {
            if tag.get_tag().len() < 3 {
                return Err(wasm_error!(WasmErrorInner::Guest(
                    "Cannot add a tag with less than 3 characters".into(),
                )));
            }
        }

        Ok(())
    }
    pub fn get_tag(&self) -> String {
        match self {
            TagFilter::Public(tag) => tag.to_lowercase(),
            TagFilter::System(tag) => tag.to_lowercase(),
            TagFilter::Lane(tag) => tag.to_lowercase(),
        }
    }
    pub fn link_tag(&self) -> LinkTag {
        LinkTag::new(self.get_tag().into_bytes())
    }
    pub fn prefix(&self) -> String {
        self.get_tag().chars().take(PREFIX_CHARS).collect()
    }
    pub fn prefix_path(&self, root: &str) -> ExternResult<TypedPath> {
        tag_path(&[root, self.scope(), &self.prefix()]).typed(LinkTypes::PrefixPath)
    }
}
