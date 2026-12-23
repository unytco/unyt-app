//! Fixture files of `name = encoding` lines, with `#` comments and blank lines between.

use std::collections::BTreeMap;

pub fn entries<'a>(fixture: &'a str, file: &str) -> BTreeMap<&'a str, &'a str> {
    let mut entries = BTreeMap::new();
    for line in fixture
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
    {
        let (name, encoded) = line
            .split_once(" = ")
            .unwrap_or_else(|| panic!("malformed line in {file}: {line}"));
        assert!(
            entries.insert(name, encoded).is_none(),
            "{file} lists {name} twice"
        );
    }
    entries
}
