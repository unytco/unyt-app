/// Sweettest for `get_smart_agreements_with_versions`
/// and `get_agreement_bundle`. -- Avoids rebuilding the same `RaveTemplate` + agreements twice.
///
/// Setup:
///   1. Create a `CodeTemplate` from `aggregate_payment`.
///   2. Create one `Public`-tagged `SmartAgreement` referencing it.
///   3. Update that agreement so it has a v2 (so its version chain has
///      `other_versions.len() == 1`).
///   4. Create one `System`-tagged `SmartAgreement` (no update).
///
/// Then:
///   - Run `get_smart_agreements_with_versions` against `Public`, assert one entry with one
///     other-version (the predecessor).
///   - Run `get_smart_agreements_with_versions` against `System`, assert one entry with zero
///     other-versions.
///   - Run `get_agreement_bundle` against the Public head, assert head + 1 version
///     + empty raves + template + (zero) template versions.
///   - Run `get_agreement_bundle` again with `include_raves: false` and
///     `include_template: false`, assert the suppression.
///
use anyhow::Result;
use rave_engine::types::ext_types::{GetSmartAgreementsWithVersionsInput, SmartAgreementBundle};
use serde_json::json;
use sweettest::prelude::*;

#[rstest]
#[case::full_arc(ArcMode::Full)]
#[case::zero_arc(ArcMode::Zero)]
#[tokio::test(flavor = "multi_thread")]
async fn agreements_with_versions_and_bundle(#[case] arc_mode: ArcMode) -> Result<()> {
    let mut test_env = TestEnv::new().await;
    test_env.setup_test_env(2, arc_mode, None, None).await?;

    let developer = &test_env.agents[0];
    let observer = &test_env.agents[1];

    // Load the aggregate_payment template and gemerate a
    // `CodeTemplate` from it.
    let rave = RaveTemplate::get_test_agreement()?;
    let code_template = CodeTemplate {
        title: "agreements_bundle_test_template".to_string(),
        version: semver::Version::new(0, 1, 0),
        execution_engine: ExecutionEngine::Rhai,
        execution_code: rave.execution_code.clone(),
        runtime_input_signature: rave.runtime_input_signature.clone(),
        output_signature: rave.output_signature.clone(),
        agreement_definition_input: rave.agreement_definition_input.clone(),
        one_time_run: rave.one_time_run,
        aggregate_execution: rave.aggregate_execution,
        permissions: rave.permissions.clone(),
        tags: rave.tags.clone(),
    };
    let code_template_id = developer
        .create_code_template(code_template)
        .await?
        .expect();

    let agreement_template = &rave.agreements[0];

    // Public-folder agreement v1.
    let public_v1 = SmartAgreement {
        title: "M2/M3 Public agreement".to_string(),
        version: semver::Version::new(0, 1, 0),
        code_template_id: code_template_id.clone(),
        input_rules: agreement_template.input_rules.clone(),
        roles: agreement_template.roles.clone(),
        executor_rules: agreement_template.executor_rules.clone(),
        tags: vec![TagFilter::Public("m2m3-test".to_string())],
        permissions: agreement_template.permissions.clone(),
    };
    let public_v1_hash = developer
        .create_smart_agreement(public_v1.clone())
        .await?
        .expect();

    // Update Public agreement to v2.
    let public_v2 = SmartAgreement {
        title: "M2/M3 Public agreement v2".to_string(),
        version: semver::Version::new(0, 2, 0),
        ..public_v1
    };
    let public_v2_hash = developer
        .update_smart_agreement(UpdateSmartAgreementInput {
            previous_smart_agreement_hash: public_v1_hash.clone(),
            updated_smart_agreement: public_v2,
        })
        .await?
        .expect();

    // System-folder agreement (no update).
    let system_v1 = SmartAgreement {
        title: "M2/M3 System agreement".to_string(),
        version: semver::Version::new(0, 1, 0),
        code_template_id: code_template_id.clone(),
        input_rules: agreement_template.input_rules.clone(),
        roles: agreement_template.roles.clone(),
        executor_rules: agreement_template.executor_rules.clone(),
        tags: vec![TagFilter::System("m2m3-test".to_string())],
        permissions: agreement_template.permissions.clone(),
    };
    let _system_hash = developer.create_smart_agreement(system_v1).await?.expect();

    test_env.await_consistency().await?;

    // get_smart_agreements_with_versions(Public)
    let public_listing: Vec<SmartAgreementWithVersion> = observer
        .zome_calls()
        .call_transactor_zome(
            "get_smart_agreements_with_versions",
            json!(GetSmartAgreementsWithVersionsInput {
                folder: "Public".to_string(),
                get_strategy: None,
            }),
        )
        .await?;

    // Find our test agreement in the listing. There may be other
    // public agreements from prior phases -- we filter by tag...
    let our_entry = public_listing
        .iter()
        .find(|entry| entry.smart_agreement.title.contains("M2/M3 Public"))
        .expect("our Public test agreement should appear in M2 listing");
    assert_eq!(
        our_entry.other_versions.len(),
        1,
        "Public agreement v2 should have exactly one other_version (its v1 predecessor)",
    );

    // get_smart_agreements_with_versions(System)
    let system_listing: Vec<SmartAgreementWithVersion> = observer
        .zome_calls()
        .call_transactor_zome(
            "get_smart_agreements_with_versions",
            json!(GetSmartAgreementsWithVersionsInput {
                folder: "System".to_string(),
                get_strategy: None,
            }),
        )
        .await?;
    let system_entry = system_listing
        .iter()
        .find(|entry| entry.smart_agreement.title.contains("M2/M3 System"))
        .expect("our System test agreement should appear in M2 listing");
    assert!(
        system_entry.other_versions.is_empty(),
        "System agreement (never updated) should have zero other_versions",
    );

    // -- M3: get_agreement_bundle for Public head, full opts --
    let full_bundle: SmartAgreementBundle = observer
        .zome_calls()
        .call_transactor_zome(
            "get_agreement_bundle",
            json!({
                "agreement_hash": public_v2_hash.clone(),
                "include_raves": true,
                "include_template": true,
                "get_strategy": null,
            }),
        )
        .await?;
    let head = full_bundle
        .agreement
        .as_ref()
        .expect("bundle.agreement should be Some for an existing chain");
    assert!(
        head.title.contains("M2/M3 Public"),
        "bundle.agreement should be the Public head (got title {})",
        head.title,
    );
    assert_eq!(
        full_bundle.versions.len(),
        1,
        "Public head bundle should carry exactly one other version (v1)",
    );
    assert!(
        full_bundle.raves.is_empty(),
        "no raves executed yet, bundle.raves should be empty",
    );
    let template = full_bundle
        .template
        .as_ref()
        .expect("bundle.template should be Some for an agreement with a real template");
    assert_eq!(
        template.title.as_str(),
        "agreements_bundle_test_template",
        "bundle.template should match the code template we created",
    );

    // -- M3: get_agreement_bundle with opt-outs --
    let slim_bundle: SmartAgreementBundle = observer
        .zome_calls()
        .call_transactor_zome(
            "get_agreement_bundle",
            json!({
                "agreement_hash": public_v2_hash,
                "include_raves": false,
                "include_template": false,
                "get_strategy": null,
            }),
        )
        .await?;
    assert!(
        slim_bundle.raves.is_empty(),
        "include_raves: false should yield empty raves",
    );
    assert!(
        slim_bundle.template.is_none(),
        "include_template: false should yield None template",
    );
    assert!(
        slim_bundle.template_versions.is_empty(),
        "include_template: false should yield empty template_versions",
    );
    // Agreement + versions still come through even with opt-outs —
    // those are the spine of the bundle.
    assert!(
        slim_bundle.agreement.is_some(),
        "slim bundle should still carry the head agreement",
    );
    assert_eq!(
        slim_bundle.versions.len(),
        1,
        "slim bundle should still carry the version chain",
    );

    // Suppress the unused-variable warning for the v1 hash
    let _ = public_v1_hash;

    test_env.shutdown().await?;
    Ok(())
}
