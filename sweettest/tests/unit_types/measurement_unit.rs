//! MeasurementUnit unit scenario: developer=0, sensor=1, collector=2, monitor=3. Uses dynamic unit indices.

use sweettest::prelude::*;

use super::{assert_ledger_after_delta, unit_index_for_symbol};
use crate::unit_types::utils::create_lane_with_measurement_unit;

pub async fn run_measurement_unit(test_env: &mut TestEnv) -> Result<()> {
    keep_network_alive(test_env.progenitor()).await?;
    let developer = &test_env.agents[0];
    let sensor = &test_env.agents[1];
    let collector = &test_env.agents[2];
    let monitor = &test_env.agents[3];
    let progenitor = test_env.progenitor();

    let baseline_sensor = sensor.get_ledger().await?.result;
    let baseline_collector = collector.get_ledger().await?.result;
    let baseline_monitor = monitor.get_ledger().await?.result;

    let smart_agreement = setup_test_smart_agreement(developer).await?;

    let lane_meter = create_lane_with_measurement_unit(
        progenitor,
        sensor,
        smart_agreement.clone(),
        "METER",
        "Meters",
        "Distance in meters",
        2,
        "_measurement_unit_lane",
        "SCL",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_meter = unit_index_for_symbol(&units, "METER").expect("METER unit");

    transact(
        smart_agreement.clone(),
        sensor,
        developer,
        collector,
        UnitMap::from(vec![(idx_meter, "123.45")]),
        vec![lane_meter.clone()],
    )
    .await?;

    let delta_collector_1 = Ledger::new(vec![(idx_meter, "123.45")], vec![], vec![], vec![]);
    assert_ledger_after_delta(collector, &baseline_collector, &delta_collector_1).await?;
    assert_ledger_after_delta(
        sensor,
        &baseline_sensor,
        &Ledger::new(vec![(idx_meter, "123.45")], vec![], vec![], vec![]),
    )
    .await?;

    let lane_kg = create_lane_with_measurement_unit(
        progenitor,
        sensor,
        smart_agreement.clone(),
        "KG",
        "Kilograms",
        "Weight in kilograms",
        3,
        "_kg_lane",
        "KG",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_kg = unit_index_for_symbol(&units, "KG").expect("KG unit");

    transact(
        smart_agreement.clone(),
        sensor,
        developer,
        collector,
        UnitMap::from(vec![(idx_kg, "999999.999")]),
        vec![lane_kg.clone()],
    )
    .await?;

    let delta_collector_2 = Ledger::new(
        vec![(idx_meter, "123.45"), (idx_kg, "999999.999")],
        vec![],
        vec![],
        vec![],
    );
    assert_ledger_after_delta(collector, &baseline_collector, &delta_collector_2).await?;

    let lane_temp = create_lane_with_measurement_unit(
        progenitor,
        sensor,
        smart_agreement.clone(),
        "TEMP",
        "Temperature",
        "Temperature readings in Celsius",
        1,
        "_temp_lane",
        "TMP",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_temp = unit_index_for_symbol(&units, "TEMP").expect("TEMP unit");

    transact(
        smart_agreement.clone(),
        sensor,
        developer,
        monitor,
        UnitMap::from(vec![(idx_temp, "23.5")]),
        vec![lane_temp.clone()],
    )
    .await?;
    transact(
        smart_agreement.clone(),
        sensor,
        developer,
        monitor,
        UnitMap::from(vec![(idx_temp, "25.0")]),
        vec![lane_temp.clone()],
    )
    .await?;

    let delta_monitor_1 = Ledger::new(vec![(idx_temp, "48.5")], vec![], vec![], vec![]);
    assert_ledger_after_delta(monitor, &baseline_monitor, &delta_monitor_1).await?;

    transact(
        smart_agreement.clone(),
        sensor,
        developer,
        collector,
        UnitMap::from(vec![(0, "50"), (idx_meter, "100.00")]),
        vec![lane_meter.clone()],
    )
    .await?;
    //  todo:BUG? collector is not able to collect
    let delta_collector_3 = Ledger::new(
        vec![(0, "50"), (idx_meter, "223.45"), (idx_kg, "999999.999")],
        vec![],
        vec![],
        vec![],
    );
    assert_ledger_after_delta(collector, &baseline_collector, &delta_collector_3).await?;

    let delta_sensor = Ledger::new(
        vec![
            (0, "-50.5"),
            (idx_meter, "223.45"),
            (idx_kg, "999999.999"),
            (idx_temp, "48.5"),
        ],
        vec![],
        vec![(0, "0.5")],
        vec![],
    );
    assert_ledger_after_delta(sensor, &baseline_sensor, &delta_sensor).await?;

    let lane_mm = create_lane_with_measurement_unit(
        progenitor,
        sensor,
        smart_agreement.clone(),
        "MM",
        "Millimeters",
        "High precision length",
        4,
        "_mm_lane",
        "MM",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_mm = unit_index_for_symbol(&units, "MM").expect("MM unit");

    transact(
        smart_agreement.clone(),
        sensor,
        developer,
        monitor,
        UnitMap::from(vec![(idx_mm, "12.3456")]),
        vec![lane_mm.clone()],
    )
    .await?;

    let delta_monitor_2 = Ledger::new(
        vec![(idx_temp, "48.5"), (idx_mm, "12.3456")],
        vec![],
        vec![],
        vec![],
    );
    assert_ledger_after_delta(monitor, &baseline_monitor, &delta_monitor_2).await?;

    let lane_humidity = create_lane_with_measurement_unit(
        progenitor,
        sensor,
        smart_agreement.clone(),
        "HUMID",
        "Humidity Percent",
        "Humidity sensor readings",
        1,
        "_humid_lane",
        "HUM",
    )
    .await?;

    let units = progenitor.get_global_units_details().await?.result;
    let idx_humidity = unit_index_for_symbol(&units, "HUMID").expect("HUMID unit");

    for _ in 0..3 {
        transact(
            smart_agreement.clone(),
            sensor,
            developer,
            monitor,
            UnitMap::from(vec![(idx_temp, "0.5"), (idx_humidity, "2")]),
            vec![lane_temp.clone(), lane_humidity.clone()],
        )
        .await?;
    }

    let delta_monitor_final = Ledger::new(
        vec![(idx_temp, "50"), (idx_mm, "12.3456"), (idx_humidity, "6")],
        vec![],
        vec![],
        vec![],
    );
    assert_ledger_after_delta(monitor, &baseline_monitor, &delta_monitor_final).await?;

    Ok(())
}
