use sweettest::prelude::*;

/// Create a lane with a rated_unit unit
#[allow(clippy::too_many_arguments)]
pub async fn create_lane_with_rated_unit(
    progenitor: &UnytAgent,
    lane_admin: &UnytAgent,
    smart_agreement: ActionHash,
    unit_symbol: &str,
    unit_name: &str,
    unit_description: &str,
    summary_function: StateSummaryFunction,
    lane_name: &str,
    lane_abbr: &str,
) -> Result<ActionHash> {
    keep_network_alive(progenitor).await?;
    let basic_properties = LaneBasicProperties {
        name: lane_name.to_string(),
        abbreviation: lane_abbr.to_string(),
        description: format!("Lane for {unit_name}"),
        url: "https://example.com".to_string(),
        theme: "#084FA2".to_string(),
        lane_editors: vec![lane_admin.pubkey.clone().into()],
    };

    let definition = LaneDefinition {
        effective_start_date: Timestamp::now(),
        expiration_date: (Timestamp::now() + Duration::from_secs(30 * 24 * 60 * 60)).unwrap(),
        special_agents: CommonSpecialAgents {
            bridging_agent: AddressBook {
                pub_key: lane_admin.pubkey.clone().into(),
                address_book_data: Value::Null,
            },
            reserver: None,
            ops_accounts: Vec::new(),
            service_infrastructure_account: None,
            unit_issuers: UnitIssuerMap::new(),
        },
        rave_agreements: CommonRAVEAgreements {
            credit_limit_adjustment: Some(smart_agreement.clone().into()),
            bridging_agreement: None,
            proof_of_service: smart_agreement.into(),
        },
        additional_special_agents: Vec::new(),
        additional_rave_agreements: Vec::new(),
        service_units: Default::default(),
    };

    let unit_definitions = vec![UnitDefinition {
        unit_type: UnytType::RatedUnit(RatedUnitProperties {
            range: None, // No range restriction
            summary_function,
        }),
        unit_symbol: unit_symbol.to_string(),
        unit_name: unit_name.to_string(),
        unit_description: unit_description.to_string(),
        unit_color: "#02b4b3".to_string(),
    }];

    let lane_init = LaneInit {
        basic_properties,
        definition,
        unit_definitions,
    };

    let lane_id = progenitor.initialize_lane(lane_init).await?.expect();

    Ok(lane_id.into())
}

/// Create a lane with a nameable_unit unit
#[allow(clippy::too_many_arguments)]
pub async fn create_lane_with_nameable_unit(
    progenitor: &UnytAgent,
    lane_admin: &UnytAgent,
    smart_agreement: ActionHash,
    unit_symbol: &str,
    unit_name: &str,
    unit_description: &str,
    nameable_unit_properties: NameableUnitProperties,
    lane_name: &str,
    lane_abbr: &str,
) -> Result<ActionHash> {
    keep_network_alive(progenitor).await?;
    let basic_properties = LaneBasicProperties {
        name: lane_name.to_string(),
        abbreviation: lane_abbr.to_string(),
        description: format!("Lane for {unit_name}"),
        url: "https://example.com".to_string(),
        theme: "#084FA2".to_string(),
        lane_editors: vec![lane_admin.pubkey.clone().into()],
    };

    let definition = LaneDefinition {
        effective_start_date: Timestamp::now(),
        expiration_date: (Timestamp::now() + Duration::from_secs(30 * 24 * 60 * 60)).unwrap(),
        special_agents: CommonSpecialAgents {
            bridging_agent: AddressBook {
                pub_key: lane_admin.pubkey.clone().into(),
                address_book_data: Value::Null,
            },
            reserver: None,
            ops_accounts: Vec::new(),
            service_infrastructure_account: None,
            unit_issuers: UnitIssuerMap::new(),
        },
        rave_agreements: CommonRAVEAgreements {
            credit_limit_adjustment: Some(smart_agreement.clone().into()),
            bridging_agreement: None,
            proof_of_service: smart_agreement.into(),
        },
        additional_special_agents: Vec::new(),
        additional_rave_agreements: Vec::new(),
        service_units: Default::default(),
    };

    let unit_definitions = vec![UnitDefinition {
        unit_type: UnytType::NameableUnit(nameable_unit_properties),
        unit_symbol: unit_symbol.to_string(),
        unit_name: unit_name.to_string(),
        unit_description: unit_description.to_string(),
        unit_color: "#02b4b3".to_string(),
    }];

    let lane_init = LaneInit {
        basic_properties,
        definition,
        unit_definitions,
    };

    let lane_id = progenitor.initialize_lane(lane_init).await?.expect();

    Ok(lane_id.into())
}

/// Create a lane with a measurement_unit unit
#[allow(clippy::too_many_arguments)]
pub async fn create_lane_with_measurement_unit(
    progenitor: &UnytAgent,
    lane_admin: &UnytAgent,
    smart_agreement: ActionHash,
    unit_symbol: &str,
    unit_name: &str,
    unit_description: &str,
    precision: u8,
    lane_name: &str,
    lane_abbr: &str,
) -> Result<ActionHash> {
    keep_network_alive(progenitor).await?;
    let basic_properties = LaneBasicProperties {
        name: lane_name.to_string(),
        abbreviation: lane_abbr.to_string(),
        description: format!("Lane for {unit_name}"),
        url: "https://example.com".to_string(),
        theme: "#084FA2".to_string(),
        lane_editors: vec![lane_admin.pubkey.clone().into()],
    };

    let definition = LaneDefinition {
        effective_start_date: Timestamp::now(),
        expiration_date: (Timestamp::now() + Duration::from_secs(30 * 24 * 60 * 60)).unwrap(),
        special_agents: CommonSpecialAgents {
            bridging_agent: AddressBook {
                pub_key: lane_admin.pubkey.clone().into(),
                address_book_data: Value::Null,
            },
            reserver: None,
            ops_accounts: Vec::new(),
            service_infrastructure_account: None,
            unit_issuers: UnitIssuerMap::new(),
        },
        rave_agreements: CommonRAVEAgreements {
            credit_limit_adjustment: Some(smart_agreement.clone().into()),
            bridging_agreement: None,
            proof_of_service: smart_agreement.into(),
        },
        additional_special_agents: Vec::new(),
        additional_rave_agreements: Vec::new(),
        service_units: Default::default(),
    };

    let unit_definitions = vec![UnitDefinition {
        unit_type: UnytType::MeasurementUnit(MeasurementUnitProperties {
            precision: Precision::try_from(precision).unwrap(),
        }),
        unit_symbol: unit_symbol.to_string(),
        unit_name: unit_name.to_string(),
        unit_description: unit_description.to_string(),
        unit_color: "#02b4b3".to_string(),
    }];

    let lane_init = LaneInit {
        basic_properties,
        definition,
        unit_definitions,
    };

    let lane_id = progenitor.initialize_lane(lane_init).await?.expect();

    Ok(lane_id.into())
}
