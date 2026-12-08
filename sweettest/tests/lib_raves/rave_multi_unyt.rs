//! Phase 2: rave_multi_unyt — agents 0=developer, 1=spender, 2=executor, 3=receiver.
//! Both transacts; second uses lane. Receiver must run initiate_credit_check before spending unit 1.

use holochain::prelude::ActionHash;
use sweettest::prelude::*;

pub async fn run_rave_multi_unyt(
    test_env: &mut TestEnv,
    lane_definition_id: ActionHash,
) -> Result<()> {
    let developer = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let executor = &test_env.agents[2];
    let receiver = &test_env.agents[3];

    test_env.await_consistency().await?;

    let smart_agreement = setup_test_smart_agreement(developer).await?;

    test_env.await_consistency().await?;

    transact(
        smart_agreement.clone(),
        spender,
        executor,
        receiver,
        UnitMap::from(vec![(0, "100")]),
        vec![],
    )
    .await?;

    test_env.await_consistency().await?;

    receiver.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "100")],
        vec![],
        vec![],
        vec![],
    ));

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-101")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));

    // Receiver will be spender in next transact (spending unit 1); need credit for lane unit 1
    receiver
        .initiate_credit_check(vec![lane_definition_id.clone()])
        .await?;
    test_env.await_consistency().await?;

    transact(
        smart_agreement.clone(),
        receiver,
        executor,
        spender,
        UnitMap::from(vec![(1, "100")]),
        vec![lane_definition_id],
    )
    .await?;

    test_env.await_consistency().await?;

    receiver.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "100"), (1, "-100")],
        vec![],
        vec![],
        vec![],
    ));

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-101"), (1, "100")],
        vec![],
        vec![(0, "1")],
        vec![],
    ));

    Ok(())
}
