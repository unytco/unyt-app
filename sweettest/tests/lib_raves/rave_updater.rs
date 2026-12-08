//! Phase 4: rave_updater. developer=0, dao_agent=1, reader=2.
//! Uses template/agreement created in phase 2; updates code template and exercises tags/search/versions,
//! including a tag removed by an update and a retag by a permitted editor who is not the author.
//! Leaves behind a republished GlobalDefinition (in `test_env.global_definition`) that names dao_agent
//! as an additional special agent, so from here on dao_agent may edit any Global space entry.

use holochain::prelude::ActionHash;
use sweettest::prelude::*;

pub async fn run_rave_updater(test_env: &mut TestEnv) -> Result<()> {
    let developer = &test_env.agents[0];
    let dao_agent = &test_env.agents[1];

    test_env.await_consistency().await?;

    // Template and one smart agreement already exist from phase 2
    let my_smart_agreements = developer.get_all_my_smart_agreements().await?.result;
    assert!(
        !my_smart_agreements.is_empty(),
        "Should have at least 1 smart agreement group"
    );
    let first_group = my_smart_agreements.iter().find(|g| {
        !g.is_empty() && g[0].title.as_str() == "Example: Collect payments then allocate"
    });
    assert!(
        first_group.is_some(),
        "Should have Example: Collect payments then allocate"
    );

    let code_template = dao_agent.get_code_templates_lib().await?.result;

    let found_code_template = code_template
        .iter()
        .find(|ct| ct.title.as_str() == "aggregate_payment")
        .expect("Should find aggregate_payment code template");

    let mut updated_ct = found_code_template.clone();
    updated_ct.title = "test_code_template_2".to_string();
    updated_ct.version = semver::Version::new(0, 1, 0);

    let ct_id: ActionHash = found_code_template.id.clone().into();

    developer
        .update_code_template(UpdateCodeTemplateInput {
            previous_code_template_hash: ct_id,
            updated_code_template: updated_ct.into(),
        })
        .await?;

    test_env.await_consistency().await?;

    let updated_code_template = dao_agent.get_code_templates_lib().await?.result;
    let found_updated_ct = updated_code_template
        .iter()
        .find(|ct| ct.title.as_str() == "test_code_template_2")
        .expect("Should find updated code template");

    let all_versions = dao_agent.get_code_templates_lib_all().await?.expect();
    assert!(
        all_versions.len() >= 3,
        "Should have at least 3 code template groups (consolidated: more from prior phases)"
    );

    let mut length_2 = 0;
    let mut _index_of_update = 0;
    for (idx, version) in all_versions.iter().enumerate() {
        if version.len() == 2 {
            length_2 += 1;
            _index_of_update = idx;
        }
    }
    assert!(
        length_2 >= 1,
        "Should have at least one template group with 2 versions (updated aggregate_payment)"
    );

    let test_data = RaveTemplate::get_test_agreement()?;
    let ct_id: ActionHash = found_updated_ct.id.clone().into();

    let agreement_payload = SmartAgreement {
        title: "Agreement with tag gaming and Holo".to_string(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: ct_id.clone(),
        input_rules: test_data.agreements[0].input_rules.clone(),
        roles: test_data.agreements[0].roles.clone(),
        executor_rules: test_data.agreements[0].executor_rules.clone(),
        tags: vec![
            TagFilter::Public("gaming".to_string()),
            TagFilter::Lane("Holo".to_string()),
        ],
        permissions: test_data.agreements[0].permissions.clone(),
    };

    developer
        .create_smart_agreement(agreement_payload)
        .await?
        .expect();

    test_env.await_consistency().await?;

    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Public("gam".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(search_result.len(), 1, "Should find 1 result for 'gam'");
    assert_eq!(
        search_result[0][0].title.as_str(),
        "Agreement with tag gaming and Holo"
    );

    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Public("gaming".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(search_result.len(), 1, "Should find 1 result for 'gaming'");

    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Lane("Holo".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(search_result.len(), 1, "Should find 1 result for 'Holo'");

    let agreement_payload2 = SmartAgreement {
        title: "Agreement with tag gaming and Holo-Hosting".to_string(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: ct_id.clone(),
        input_rules: test_data.agreements[0].input_rules.clone(),
        roles: test_data.agreements[0].roles.clone(),
        executor_rules: test_data.agreements[0].executor_rules.clone(),
        tags: vec![
            TagFilter::Public("wifi".to_string()),
            TagFilter::Public("contract".to_string()),
            TagFilter::Lane("Holo-Hosting".to_string()),
        ],
        permissions: test_data.agreements[0].permissions.clone(),
    };

    let agreement_id_2 = developer
        .create_smart_agreement(agreement_payload2)
        .await?
        .expect();

    test_env.await_consistency().await?;

    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Lane("Holo".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(search_result.len(), 2, "Should find 2 results for 'Holo'");

    let titles: Vec<&str> = search_result.iter().map(|r| r[0].title.as_str()).collect();
    assert!(titles.contains(&"Agreement with tag gaming and Holo"));
    assert!(titles.contains(&"Agreement with tag gaming and Holo-Hosting"));

    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Lane("Holo-Hosting".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(search_result.len(), 1);
    assert_eq!(
        search_result[0][0].title.as_str(),
        "Agreement with tag gaming and Holo-Hosting"
    );

    let mut updated_agreement = search_result[0][0].clone();
    updated_agreement.title = "UpdatedAgreement with tag gaming and Holo-Hosting".to_string();

    let updated_agreement_id = developer
        .update_smart_agreement(UpdateSmartAgreementInput {
            previous_smart_agreement_hash: agreement_id_2.clone(),
            updated_smart_agreement: updated_agreement.into(),
        })
        .await?
        .expect();

    test_env.await_consistency().await?;

    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Lane("Holo-Hosting".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(search_result[0].len(), 2);
    assert_eq!(
        search_result[0][1].title.as_str(),
        "UpdatedAgreement with tag gaming and Holo-Hosting"
    );

    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Public("wifi".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(search_result.len(), 1, "Should find 1 result for 'wifi'");
    assert_eq!(search_result[0].len(), 2);

    let mut without_wifi = search_result[0][1].clone();
    without_wifi.title = "UpdatedAgreement without wifi".to_string();
    without_wifi
        .tags
        .retain(|tag| *tag != TagFilter::Public("wifi".to_string()));

    let without_wifi_id = developer
        .update_smart_agreement(UpdateSmartAgreementInput {
            previous_smart_agreement_hash: updated_agreement_id,
            updated_smart_agreement: without_wifi.into(),
        })
        .await?
        .expect();

    test_env.await_consistency().await?;

    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Public("wifi".to_string()),
            local: false,
        })
        .await?
        .result;
    assert!(
        search_result.is_empty(),
        "a tag dropped by an update must stop finding the agreement, still found {} group(s)",
        search_result.len()
    );

    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Public("contract".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(
        search_result.len(),
        1,
        "Should find 1 result for 'contract'"
    );
    assert_eq!(
        search_result[0].len(),
        3,
        "a kept tag must still find every version of the agreement"
    );
    assert_eq!(
        search_result[0][2].title.as_str(),
        "UpdatedAgreement without wifi"
    );

    let invalid_agreement = SmartAgreement {
        title: "invalid number of tags".to_string(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: ct_id.clone(),
        input_rules: test_data.agreements[0].input_rules.clone(),
        roles: test_data.agreements[0].roles.clone(),
        executor_rules: test_data.agreements[0].executor_rules.clone(),
        tags: vec![
            TagFilter::Public("gaming".to_string()),
            TagFilter::Lane("Holo-Hosting".to_string()),
            TagFilter::Public("score".to_string()),
            TagFilter::Public("extra".to_string()),
        ],
        permissions: test_data.agreements[0].permissions.clone(),
    };
    let result = developer.create_smart_agreement(invalid_agreement).await;
    assert!(
        result.is_err(),
        "Should fail when trying to add multiple tags"
    );

    let invalid_agreement2 = SmartAgreement {
        title: "invalid tag length".to_string(),
        version: semver::Version::new(0, 0, 0),
        code_template_id: ct_id.clone(),
        input_rules: test_data.agreements[0].input_rules.clone(),
        roles: test_data.agreements[0].roles.clone(),
        executor_rules: test_data.agreements[0].executor_rules.clone(),
        tags: vec![TagFilter::Public("ga".to_string())],
        permissions: test_data.agreements[0].permissions.clone(),
    };
    let result = developer.create_smart_agreement(invalid_agreement2).await;
    assert!(
        result.is_err(),
        "Should fail when trying to add tags with less than 3 characters"
    );

    let search_result = dao_agent
        .get_all_smart_agreements(ZomeFnInput::<FolderType> {
            input: FolderType::Public,
            local: false,
        })
        .await?
        .result;

    for result in &search_result {
        for data in result {
            let title = data.title.as_str();
            if title == "Agreement with tag gaming and Holo-Hosting" {
                assert_eq!(data.tags.len(), 3);
            } else if title == "Agreement with tag gaming and Holo" {
                assert_eq!(data.tags.len(), 2);
            } else if title == "UpdatedAgreement with tag gaming and Holo-Hosting" {
                assert_eq!(data.tags.len(), 3);
            } else if title == "UpdatedAgreement without wifi" {
                assert_eq!(data.tags.len(), 2);
            }
        }
    }
    assert!(
        search_result.len() >= 3,
        "Should have at least 3 agreement groups (consolidated: more from prior phases)"
    );

    let sa_versions = dao_agent
        .get_smart_agreement_all_versions(agreement_id_2)
        .await?
        .result;
    assert_eq!(
        sa_versions.smart_agreement.title.as_str(),
        "Agreement with tag gaming and Holo-Hosting"
    );
    assert_eq!(sa_versions.other_versions.len(), 2);
    assert_eq!(
        sa_versions.other_versions[0].title.as_str(),
        "UpdatedAgreement with tag gaming and Holo-Hosting"
    );

    let other_version_id: ActionHash = sa_versions.other_versions[0].id.clone().into();

    let sa_versions_2 = dao_agent
        .get_smart_agreement_all_versions(other_version_id.clone())
        .await?
        .result;
    assert_eq!(
        sa_versions_2.smart_agreement.title.as_str(),
        "UpdatedAgreement with tag gaming and Holo-Hosting"
    );
    assert_eq!(sa_versions_2.other_versions.len(), 2);

    let updated_agreement3_source = search_result
        .iter()
        .flat_map(|g| g.iter())
        .find(|d| d.title.as_str() == "UpdatedAgreement without wifi")
        .expect("Should find UpdatedAgreement without wifi in search result");
    let mut updated_agreement3 = updated_agreement3_source.clone();
    updated_agreement3.title =
        "Third UpdatedAgreement with tag gaming and Holo-Hosting".to_string();
    updated_agreement3
        .tags
        .retain(|tag| *tag != TagFilter::Public("contract".to_string()));

    developer
        .update_smart_agreement(UpdateSmartAgreementInput {
            previous_smart_agreement_hash: without_wifi_id,
            updated_smart_agreement: updated_agreement3.into(),
        })
        .await?
        .expect();

    test_env.await_consistency().await?;

    let sa_versions_3 = dao_agent
        .get_smart_agreement_all_versions(other_version_id)
        .await?
        .result;
    assert_eq!(
        sa_versions_3.smart_agreement.title.as_str(),
        "UpdatedAgreement with tag gaming and Holo-Hosting"
    );
    assert_eq!(sa_versions_3.other_versions.len(), 3);

    let chain_titles = [
        "Agreement with tag gaming and Holo-Hosting",
        "UpdatedAgreement with tag gaming and Holo-Hosting",
        "UpdatedAgreement without wifi",
        "Third UpdatedAgreement with tag gaming and Holo-Hosting",
    ];
    let search_result = dao_agent
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Public("contract".to_string()),
            local: false,
        })
        .await?
        .result;
    let still_tagged = search_result
        .iter()
        .flatten()
        .map(|agreement| agreement.title.as_str())
        .filter(|title| chain_titles.contains(title))
        .collect::<Vec<_>>();
    assert!(
        still_tagged.is_empty(),
        "a tag dropped three updates down a chain must stop finding every version, still found {still_tagged:?}"
    );

    let dao_agent_pubkey = test_env.agents[1].pubkey.clone();
    let global_definition = republish_global_definition(test_env, |updated| {
        updated
            .lane_def
            .additional_special_agents
            .push(AddressBook {
                pub_key: dao_agent_pubkey.into(),
                address_book_data: Value::Null,
            });
    })
    .await?;
    let progenitor = test_env.progenitor();
    let developer = &test_env.agents[0];
    let dao_agent = &test_env.agents[1];
    let reader = &test_env.agents[2];

    let global_agreement_id = progenitor
        .create_smart_agreement(SmartAgreement {
            title: "Agreement in the global permission space".to_string(),
            version: semver::Version::new(0, 0, 0),
            code_template_id: ct_id.clone(),
            input_rules: test_data.agreements[0].input_rules.clone(),
            roles: test_data.agreements[0].roles.clone(),
            executor_rules: test_data.agreements[0].executor_rules.clone(),
            tags: vec![TagFilter::Public("unreviewed".to_string())],
            permissions: PermissionSpace::Global(Some(global_definition)),
        })
        .await?
        .expect();

    test_env.await_consistency().await?;

    let search_result = reader
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Public("unreviewed".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(
        search_result.len(),
        1,
        "Should find 1 result for 'unreviewed'"
    );
    assert_eq!(
        ActionHash::from(search_result[0][0].id.clone()),
        global_agreement_id
    );

    let mut reviewed: SmartAgreement = search_result[0][0].clone().into();
    reviewed.tags = vec![TagFilter::Public("reviewed".to_string())];

    let reviewed_id = dao_agent
        .update_smart_agreement(UpdateSmartAgreementInput {
            previous_smart_agreement_hash: global_agreement_id.clone(),
            updated_smart_agreement: reviewed.clone(),
        })
        .await?
        .expect();

    test_env.await_consistency().await?;

    let search_result = reader
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Public("reviewed".to_string()),
            local: false,
        })
        .await?
        .result;
    assert_eq!(
        search_result.len(),
        1,
        "a special agent's retag must be searchable by a third party"
    );
    assert_eq!(search_result[0].len(), 2);
    assert_eq!(
        ActionHash::from(search_result[0][0].id.clone()),
        global_agreement_id
    );
    assert_eq!(
        ActionHash::from(search_result[0][1].id.clone()),
        reviewed_id
    );

    let search_result = reader
        .search_smart_agreement(ZomeFnInput::<TagFilter> {
            input: TagFilter::Public("unreviewed".to_string()),
            local: false,
        })
        .await?
        .result;
    assert!(
        search_result.is_empty(),
        "a special agent's retag must drop the creator's tag, still found {} group(s)",
        search_result.len()
    );

    let mut hijacked = reviewed;
    hijacked.tags = vec![TagFilter::Public("hijacked".to_string())];
    let refused = match developer
        .update_smart_agreement(UpdateSmartAgreementInput {
            previous_smart_agreement_hash: reviewed_id.clone(),
            updated_smart_agreement: hijacked,
        })
        .await
    {
        Ok(_) => {
            panic!("an agent outside the global permission space must not retag the agreement")
        }
        Err(e) => format!("{e:?}"),
    };
    assert!(
        refused.contains("may not edit the SmartAgreement"),
        "the refusal must come from the permission space, got: {refused}"
    );

    a_pinned_space_lasts_as_long_as_its_definition(test_env, reviewed_id).await
}

/// A permission space names one definition, and that definition authorises its
/// special agents only while it is in force. Windows do not overlap, so once the
/// network has rotated past it the space it pinned authorises nobody, and the
/// entry is the progenitor's to edit or to retag.
async fn a_pinned_space_lasts_as_long_as_its_definition(
    test_env: &mut TestEnv,
    agreement_id: ActionHash,
) -> Result<()> {
    republish_global_definition(test_env, |_| {}).await?;

    let dao_agent = &test_env.agents[1];
    let agreement: SmartAgreement = dao_agent
        .get_smart_agreement(&agreement_id)
        .await?
        .result
        .into();

    let mut retagged = agreement.clone();
    retagged.tags = vec![TagFilter::Public("after the rotation".to_string())];
    let refused = match dao_agent
        .update_smart_agreement(UpdateSmartAgreementInput {
            previous_smart_agreement_hash: agreement_id.clone(),
            updated_smart_agreement: retagged.clone(),
        })
        .await
    {
        Ok(_) => panic!(
            "a special agent of a definition the network has rotated past must not edit the \
             entry pinned to it"
        ),
        Err(e) => format!("{e:?}"),
    };
    assert!(
        refused.contains("may not edit the SmartAgreement"),
        "the refusal must come from the permission space, got: {refused}"
    );

    test_env
        .progenitor()
        .update_smart_agreement(UpdateSmartAgreementInput {
            previous_smart_agreement_hash: agreement_id,
            updated_smart_agreement: retagged,
        })
        .await?
        .expect();

    Ok(())
}
