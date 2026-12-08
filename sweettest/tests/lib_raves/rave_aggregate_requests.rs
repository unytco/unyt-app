//! Phase 3: rave_aggregate_requests — requestor=0, spender=1, executor=2, receiver=3.
//! After phase 2: receiver (100,-100), spender (-101,100) fees 1;
//! this phase adds +300 receiver unit 0, -303 spender unit 0, +3 fees. Exact assertions.

use sweettest::prelude::*;

pub async fn run_rave_aggregate_requests(test_env: &mut TestEnv) -> Result<()> {
    let requestor = &test_env.agents[0];
    let spender = &test_env.agents[1];
    let executor = &test_env.agents[2];
    let receiver = &test_env.agents[3];

    test_env.await_consistency().await?;

    let smart_agreement = setup_aggregate_requests(executor, spender).await?;

    test_env.await_consistency().await?;

    for _ in 0..3 {
        let parked_link_input = CreateParkedLinkInput {
            ea_id: smart_agreement.clone(),
            executor: executor.pubkey.clone().into(),
            parked_link_type: ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: "requestor".to_string(),
                    amount: Some(UnitMap::from(vec![(0, "100")])),
                    payload: json!({
                        "receiver": receiver.pubkey.to_string(),
                        "work_proof": "test data"
                    }),
                },
                true,
            )),
        };

        requestor.create_parked_link(parked_link_input).await?;
    }

    test_env.await_consistency().await?;

    let mut grouped_requests = spender.get_sorted_requests_to_spend().await?.result;
    assert_eq!(grouped_requests.len(), 1, "Should have 1 grouped request");

    let transactions = expect_grouped_parked(&grouped_requests[0]).to_vec();

    assert_eq!(transactions.len(), 3, "Should have 3 transactions");

    let payment_payload = json!({
        "payload": transactions,
        "spender_payload": null
    });

    spender
        .accept_paying_parked_invoice(payment_payload)
        .await?;

    test_env.await_consistency().await?;

    grouped_requests = spender.get_sorted_requests_to_spend().await?.result;
    assert_eq!(
        grouped_requests.len(),
        0,
        "Should have no grouped requests left"
    );

    let requests = executor.get_requests_to_execute_agreements().await?.result;
    assert_eq!(requests.len(), 1, "Should have 1 request to execute");

    let rave_execute_input = RAVEExecuteInputs {
        executor_inputs: json!({}),
        ea_id: requests[0].id.clone().into(),
        global_definition: definition_in_force(executor).await?,
        lane_definitions: vec![],
        links: vec![],
        strategy: GetStrategy::Network,
    };

    let rave_result = executor.execute_rave(rave_execute_input).await?.expect();

    let unyt_allocation = &rave_result.0.output.unyt_allocation;
    if let Some(unyt_allocation) = unyt_allocation {
        assert_eq!(unyt_allocation.len(), 3, "Should have 3 allocations");
        for (i, allocation) in unyt_allocation.iter().enumerate().take(3) {
            assert_eq!(
                allocation.amounts.get("0").unwrap().to_string(),
                "100",
                "Allocation {} amount should be 100",
                i
            );
        }
    } else {
        panic!("Should have unyt allocation");
    }

    test_env.await_consistency().await?;

    let incoming_raves = receiver.get_incoming_raves().await?.expect();
    assert_eq!(incoming_raves.len(), 1, "Should have 1 incoming RAVE");

    receiver
        .create_receipt_from_rave(&incoming_raves[0].clone().id)
        .await?
        .expect();

    test_env.await_consistency().await?;

    // Exact: after phase 2 receiver (100,-100), spender (-101,100) fees 1; +300/-303 and +3 fees
    receiver.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "400"), (1, "-100")],
        vec![],
        vec![],
        vec![],
    ));

    spender.get_ledger().await?.expect_param(Ledger::new(
        vec![(0, "-404"), (1, "100")],
        vec![],
        vec![(0, "4")],
        vec![],
    ));

    let history = spender
        .get_history(Pagination {
            high_boundary: None,
            per_page: 100,
        })
        .await?
        .result;
    let mut count = 0;
    for item in history.items {
        if let TransactionDetails::ParkedSpend { .. } = &item.details {
            count += 1;
        }
    }
    // Phase 2 has 2 transacts (2 parked spends); phase 3 batch may appear as 1 or 2 in history
    assert_eq!(
        count, 2,
        "Should have 2 parked spends in spender history after phase 2"
    );

    // Second agreement and 4 more links (2 per agreement), 2 grouped requests
    let new_smart_agreement = setup_aggregate_requests(executor, spender).await?;

    test_env.await_consistency().await?;

    for i in 0..4 {
        let agreement = if i > 1 {
            new_smart_agreement.clone()
        } else {
            smart_agreement.clone()
        };

        let parked_link_input = CreateParkedLinkInput {
            ea_id: agreement,
            executor: executor.pubkey.clone().into(),
            parked_link_type: ParkedLinkType::ParkedData((
                ParkedData {
                    ct_role_id: "requestor".to_string(),
                    amount: Some(UnitMap::from(vec![(0, "100")])),
                    payload: json!({
                        "receiver": receiver.pubkey.to_string(),
                        "work_proof": "test data"
                    }),
                },
                true,
            )),
        };

        requestor.create_parked_link(parked_link_input).await?;
    }

    test_env.await_consistency().await?;

    let grouped_requests = spender.get_sorted_requests_to_spend().await?.result;
    assert_eq!(grouped_requests.len(), 2, "Should have 2 grouped requests");
    assert_eq!(
        expect_grouped_parked(&grouped_requests[0]).len(),
        2,
        "Should have 2 transactions"
    );
    assert_eq!(
        expect_grouped_parked(&grouped_requests[1]).len(),
        2,
        "Should have 2 transactions"
    );

    Ok(())
}
