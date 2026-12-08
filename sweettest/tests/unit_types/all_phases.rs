//! Single test that runs all unit-type scenarios in one TestEnv with 5 agents.
//! Comment out any run_* line to run only the remaining scenarios.

use sweettest::prelude::*;

use super::measurement_unit::run_measurement_unit;
use super::monetary_unit::run_monetary_unit;
use super::nameable_unit::run_nameable_unit;
use super::rated_unit::run_rated_unit;
use super::unit_guards_and_issuers::run_unit_guards_and_issuers;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn unit_types_all_phases(#[case] arc_mode: ArcMode) -> Result<()> {
    // Adds units and issuers to the definition and then spends on them, so it
    // runs on a short window and waits out each boundary.
    let mut test_env = TestEnv::new().await.with_definition_window(TEST_WINDOW);
    test_env.setup_test_env(5, arc_mode, None, None).await?;

    run_monetary_unit(&mut test_env).await?;
    run_rated_unit(&mut test_env).await?;
    run_measurement_unit(&mut test_env).await?;
    run_nameable_unit(&mut test_env).await?;
    run_unit_guards_and_issuers(&mut test_env).await?;

    test_env.shutdown().await?;

    Ok(())
}
