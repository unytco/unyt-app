//! What this build's `HOLOCHAIN_ARC_FACTOR` means.
//!
//! `build.rs` bakes the build-time env var into `consts::HOLOCHAIN_ARC_FACTOR`, making it the one fact
//! that says whether this binary's node stores a shard of the DHT. Boot configures the conductor from
//! it and the updater picks the matching update manifest from it, so it lives here once: the two
//! reading it differently is how a user silently ends up on the other variant.

/// Is this a zero-arc build, a node that gossips and validates but stores no shard of the DHT? CI bakes
/// `zero`, `make build-linux-zero` bakes `0`. Every other value, the empty string included, leaves
/// Holochain's default arc factor in place, so such a binary IS a default-arc node whatever the value
/// was meant to say.
pub fn is_zero_arc(arc_factor: &str) -> bool {
    matches!(arc_factor, "0" | "zero")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_two_zero_spellings_are_zero_arc() {
        assert!(is_zero_arc("0"));
        assert!(is_zero_arc("zero"));
        // Boot leaves Holochain's default arc factor in place for both of these, so the binary they
        // produce is a default-arc node and the updater must read them the same way.
        assert!(!is_zero_arc(""));
        assert!(!is_zero_arc("1"));
    }
}
