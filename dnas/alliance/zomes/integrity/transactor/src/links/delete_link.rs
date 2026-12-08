use super::parked_link::validate_deleting_parked_link;
use crate::links::LinkTypes;
use crate::permission_space::check_tag_link_permission;
use hdi::prelude::*;

pub fn validate_delete_link(
    original_action: TypedAction<CreateLinkData>,
    link_type: LinkTypes,
    action: TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    match link_type {
        // Read off the create link, never the delete, whose fields Holochain does not bind to it.
        LinkTypes::PathToCT | LinkTypes::PathToEA | LinkTypes::PathToDataBlob => {
            check_tag_link_permission(link_type, &original_action.target_address, &action.into())
        }
        LinkTypes::ParkedSpendCredit | LinkTypes::ParkedSpendBalance | LinkTypes::ParkedData => {
            validate_deleting_parked_link(original_action, action)
        }
        LinkTypes::SendExecutorParkedLinkNotification
        | LinkTypes::SendReceiverDepositNotification
        | LinkTypes::SendSpenderParkedInvoiceNotification
        | LinkTypes::AllMySmartAgreements
        | LinkTypes::ProposalNotification
        | LinkTypes::CommitmentNotification
        | LinkTypes::AcceptNotification
        | LinkTypes::RejectNotification => {
            if AnyLinkableHash::from(action.author().clone()) != original_action.base_address {
                return Ok(ValidateCallbackResult::Invalid(
                    "Link deleted by unauthorized agent".to_string(),
                ));
            }
            Ok(ValidateCallbackResult::Valid)
        }
        // `PrefixPath` carries the folder structure every agent's tags share. `TypedPath::ensure`
        // creates a parent-to-child link only when it is absent, so one agent authors each one and
        // enumeration through `children_paths` never re-creates a deleted child. An author-only
        // rule would leave that agent able to hide every tagged entry under a prefix.
        LinkTypes::PrefixPath
        | LinkTypes::AllCodeTemplates
        | LinkTypes::AllMyCodeTemplates
        | LinkTypes::CodeTemplateToSmartAgreements
        | LinkTypes::PathToDocDef
        | LinkTypes::SmartAgreementToRAVEs
        | LinkTypes::GlobalUnits
        | LinkTypes::LaneDefinition
        | LinkTypes::SystemAnchor
        | LinkTypes::InitAgent
        | LinkTypes::DocDefToDataBlob
        | LinkTypes::NameableUnits
        | LinkTypes::RatedUnitsLinks => Ok(ValidateCallbackResult::Invalid(format!(
            "{link_type:?} links cannot be deleted"
        ))),
    }
}

pub fn validate_delete_link_ops(
    original_action_hash: ActionHash,
    action: TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let record = must_get_valid_record(original_action_hash)?;
    let create_link = match TypedAction::<CreateLinkData>::try_from(record.action().clone()) {
        Ok(create_link) => create_link,
        Err(_) => {
            return Ok(ValidateCallbackResult::Invalid(
                "The action that a DeleteLink deletes must be a CreateLink".to_string(),
            ));
        }
    };
    let link_type = match LinkTypes::from_type(create_link.zome_index, create_link.link_type)? {
        Some(lt) => lt,
        None => {
            return Ok(ValidateCallbackResult::Valid);
        }
    };
    validate_delete_link(create_link, link_type, action)
}
