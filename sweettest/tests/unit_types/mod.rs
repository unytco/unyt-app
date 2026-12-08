//! Unit types consolidated: one test runs all unit-type scenarios in a single TestEnv.
//! Each scenario captures baseline at start and asserts baseline + delta; comment out any run_* to run only the others.

mod all_phases;
mod measurement_unit;
mod monetary_unit;
mod nameable_unit;
mod rated_unit;
mod unit_guards_and_issuers;
mod utils;
use sweettest::prelude::*;

/// Assert that agent's current ledger equals baseline + delta (per-unit balance and fees).
pub(crate) async fn assert_ledger_after_delta(
    agent: &UnytAgent,
    baseline: &Ledger,
    delta: &Ledger,
) -> Result<()> {
    let current = agent.get_ledger().await?.result;
    // println!("current ledger: {:?}", current);
    // println!("baseline ledger: {:?}", baseline);
    // println!("delta ledger: {:?}", delta);
    let mut expected_balance = baseline.balance.clone();
    expected_balance
        .add(delta.balance.clone())
        .map_err(|e| anyhow::anyhow!("UnitMap add: {:?}", e))?;

    let mut expected_fees = baseline.fees_owed.clone();
    expected_fees
        .add(delta.fees_owed.clone())
        .map_err(|e| anyhow::anyhow!("UnitMap add fees: {:?}", e))?;

    let mut expected_proposed = baseline.proposed_balance.clone();
    expected_proposed
        .add(delta.proposed_balance.clone())
        .map_err(|e| anyhow::anyhow!("UnitMap add proposed: {:?}", e))?;

    // println!("expected balance: {:?}", expected_balance);
    assert_eq!(
        current.balance, expected_balance,
        "Balance mismatch for agent"
    );
    // println!("expected fees: {:?}", expected_fees);
    assert_eq!(
        current.fees_owed, expected_fees,
        "Fees owed mismatch for agent"
    );
    // println!("expected proposed: {:?}", expected_proposed);
    assert_eq!(
        current.proposed_balance, expected_proposed,
        "Proposed balance mismatch for agent"
    );

    Ok(())
}

/// Return the unit index for the given symbol in global units (index in the vec = unit index).
pub(crate) fn unit_index_for_symbol(units: &[UnitDefinitionExt], symbol: &str) -> Option<u32> {
    units
        .iter()
        .position(|u| u.unit_symbol.as_str() == symbol)
        .map(|i| i as u32)
}
