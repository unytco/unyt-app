pub mod create;
pub mod update;

/// The role every shipped credit limit adjustment takes deposit proofs under. An
/// adjustment taking them under another role is not checked.
pub const ADJUSTMENT_ORACLE_ROLE: &str = "oracle";
