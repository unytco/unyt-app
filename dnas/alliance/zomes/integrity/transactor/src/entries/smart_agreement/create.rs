use crate::permission_space::PermissionSpaceTrait;
use crate::properties::AllianceDnaProps;
use crate::utils::verdict_from;
use hdi::prelude::*;
use rave_engine::types::SmartAgreement;

pub fn validate_create_smart_agreement(
    action: TypedAction<EntryCreationData>,
    smart_agreement: SmartAgreement,
) -> ExternResult<ValidateCallbackResult> {
    // Rule 1: check that the code template is a valid entry. Propagate host
    // errors via `?` so unresolved-dependency retries reach the conductor
    // instead of being warranted as `Invalid`.
    let (code_template, record) = smart_agreement.get_code_template()?;

    // Rule 2: only progenitor can add an executable to a code template that is created by the progenitor
    let progenitor_agent = match AllianceDnaProps::new() {
        Ok(props) => props.progenitor_pubkey,
        Err(e) => return rave_engine::prelude::invalid_or_host_error(e),
    };
    if Some(record.action().author().clone()) == progenitor_agent {
        // check that the smart_agreement is also created by the progenitor
        if Some(action.author().clone()) != progenitor_agent {
            return Ok(ValidateCallbackResult::Invalid(
                "Only the progenitor can add an executable to a code template that is created by the progenitor"
                    .to_string(),
            ));
        }
    }

    // Rule 3: validate that the input_rules is added for every runtime_input_signature variable
    // Rule 4: Check that the input_rules are valid roles
    // Rule 5: Check that the input_rules that are provided by a role are arrays if the aggregate_execution is true
    // `validate_inputs_rules` itself makes a host call to refetch the code
    // template, so its errors cannot be blanket-collapsed into `Invalid`: a
    // fetch this node could not complete retries, only a deterministic schema
    // mismatch is a verdict.
    if let Err(e) = smart_agreement.validate_inputs_rules(&code_template.runtime_input_signature) {
        if rave_engine::prelude::is_deferrable_host_error(&e) {
            return Err(e);
        }
        return Ok(ValidateCallbackResult::Invalid(e.to_string()));
    }

    // Rule 6: a link parked under a role its code template does not declare is refused, so no
    // agreement may name one.
    if let Some(role) = code_template
        .agreement_definition_input
        .undeclared_role(&smart_agreement.roles)
    {
        return Ok(ValidateCallbackResult::Invalid(bounded_format!(
            "SmartAgreement role is not one its code template declares: {}",
            role.ct_role_id
        )));
    }

    verdict_from(
        smart_agreement.permissions.check_create(&action),
        "Smart agreement is not valid for the given permissions",
    )
}
