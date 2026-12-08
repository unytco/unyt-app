mod delete;
use crate::states::tx_processor::TxProcessor;
pub use delete::validate_deleting_parked_link;
use hdi::prelude::*;
use rave_engine::helper_fn::AuthorsChain;
use rave_engine::trace;
use rave_engine::types::{CodeTemplate, ExecutorRules, ParkedLink, SmartAgreement};

pub fn validate_parked_data(
    action: TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    trace!("**Validating parked data**");
    // validate that the executor appropriate based on the SmartAgreement that its attached to
    let action: Action = action.into();
    let parked_link = ParkedLink::try_from(&action)?;
    // check parked_link is type
    if !parked_link.is_parked_data_link() {
        return Ok(ValidateCallbackResult::Invalid(
            "ParkedLink is not a parked data link".to_string(),
        ));
    }
    if let Err(e) = validate_parked_link_basics(&parked_link) {
        return rave_engine::prelude::invalid_or_host_error(e);
    }
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_parked_spend_balance(
    action: TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    trace!("**Validating parked spend balance**");
    let parked_link = ParkedLink::try_from(&Action::from(action.clone()))?;
    if !parked_link.is_parked_spend_balance_link() {
        return Ok(ValidateCallbackResult::Invalid(
            "ParkedLink is not a parked spend balance link".to_string(),
        ));
    }
    if let Err(e) = validate_parked_link_basics(&parked_link) {
        return rave_engine::prelude::invalid_or_host_error(e);
    }
    // validate a parked spends
    // using a spend tag will trigger a spend validation
    // todo: We will need diff validation for credit and balance
    if let Err(e) = validate_parked_spend(action, true) {
        return rave_engine::prelude::invalid_or_host_error(e);
    }
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_parked_spend_credit(
    action: TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    trace!("**Validating parked spend credit**");
    let parked_link = ParkedLink::try_from(&Action::from(action.clone()))?;
    if !parked_link.is_parked_spend_credit_link() {
        return Ok(ValidateCallbackResult::Invalid(
            "ParkedLink is not a parked spend credit link".to_string(),
        ));
    }
    if let Err(e) = validate_parked_link_basics(&parked_link) {
        return rave_engine::prelude::invalid_or_host_error(e);
    }
    // validate a parked spends
    // using a spend tag will trigger a spend validation
    // todo: We will need diff validation for credit and balance
    if let Err(e) = validate_parked_spend(action, false) {
        return rave_engine::prelude::invalid_or_host_error(e);
    }
    Ok(ValidateCallbackResult::Valid)
}

fn validate_parked_link_basics(parked_link: &ParkedLink) -> ExternResult<()> {
    // trace!("**Validating parked link**");
    // validate that the executor appropriate based on the SmartAgreement that its attached to
    let smart_agreement = SmartAgreement::must_get(&parked_link.ea_id)?;

    if let ExecutorRules::AuthorizedExecutor(executor) = smart_agreement.clone().executor_rules {
        if parked_link.executor != executor.clone().into() {
            return Err(wasm_error!(
                "ParkedLink executor {:?} is not an authorized executor {:?}",
                parked_link.executor,
                executor
            ));
        }
    }
    // check roles used
    let role = parked_link.get_ct_role_id();
    if let Err(e) = smart_agreement.validate_role_used(&role, &parked_link.creator) {
        return Err(wasm_error!(e.to_string()));
    }
    // A template with a role list, even an empty one, takes a link only under a
    // role on it. The executor files the link as consumed or reusable by that
    // role's kind and deletes it by the link's own flag, so the two must agree.
    // A template with no list takes any role, which the executor files reusable
    // and deletes by its flag alone.
    let code_template = CodeTemplate::must_get(&smart_agreement.code_template_id)?;
    if let Some(declared_roles) = code_template
        .agreement_definition_input
        .get_expected_roles()
    {
        let Some(declared) = declared_roles.iter().find(|declared| declared.id == role) else {
            return Err(wasm_error!(bounded_format!(
                "ParkedLink role is not one its code template declares: {role}"
            )));
        };
        let claimed = parked_link.parked_link_type.kind();
        if claimed != declared.parked_link_type {
            return Err(wasm_error!(bounded_format!(
                "ParkedLink is {:?}, but its code template declares {:?} for role {}",
                claimed,
                declared.parked_link_type,
                role
            )));
        }
    }
    // check if all inputs are provided by the role
    let required_inputs = smart_agreement.get_input_required_for_role(&role);
    for input in required_inputs {
        if let Err(e) = parked_link.get_input_for_key(&input) {
            return Err(wasm_error!(e.to_string()));
        }
    }

    Ok(())
}

fn validate_parked_spend(
    action: TypedAction<CreateLinkData>,
    spend_from_balance: bool,
) -> ExternResult<()> {
    // Check the entry type for the given action hash
    let tp = TxProcessor::try_from(&action)?;

    let action: Action = action.into();
    let mut chain = AuthorsChain::below(&action);
    tp.validate_ledger(&mut chain, action, spend_from_balance)
}
