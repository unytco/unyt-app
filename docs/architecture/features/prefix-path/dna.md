# prefix-path: DNA

**DNA:** alliance • **Zomes:** transactor_integrity

## Scope

`PrefixPath` is the link `TypedPath::ensure()` writes from a parent path to its child. In this DNA it builds one tree, `{root}.{scope}.{prefix}`, which `Tags::get_all_payloads` walks for every folder listing (`crates/rave_engine/src/types/tags.rs:105-117`). The create rule in `dnas/alliance/zomes/integrity/transactor/src/links/prefix_path_links.rs` accepts a link only when it is byte for byte what `ensure()` writes for a path of that tree, because the HDK trusts every child link it reads.

## What the HDK does with a link it did not write

- `children_paths` decodes every child's tag inside one `collect()` into `ExternResult` and propagates the first failure with `?`. One undecodable tag under `{root}.{scope}` fails every listing for every agent.
- `exists()` filters children by `tag_prefix(make_tag())` and matches on target, so a canonical tag with bytes appended passes it, and every later `ensure()` treats the level as written. The poison never repairs.
- `children()` deduplicates on raw tag bytes, so tags differing only in trailing bytes are distinct children, each another network `get_links` for every reader. They decode alike because `holochain_serialized_bytes::decode` is `rmp_serde::from_slice`, which reads one value and ignores what follows. That is why the rule compares tag bytes, never decoded components.

## What the rule does not stop

- An attacker still appears in the tree, and in listings under their own tags: `links/tag_path_links.rs` bounds what they list to entries they wrote. The gain is availability and structural honesty, not access control.
- The child count stays unbounded: a legal prefix is any lowercase string of one to three characters, so N links buy N children and every listing pays N `get_links`. Bounding it needs a different index shape, not a stricter link rule.

## Delete

`PrefixPath` is undeletable by anyone, its creator included (`links/delete_link.rs:34-38`): a listing only reads what `get_links` returns under `{root}.{scope}`, so a deleted prefix link would hide every entry beneath it until some agent tagged under that prefix again. With the create rule the tree is append-only and every link in it is canonical.
