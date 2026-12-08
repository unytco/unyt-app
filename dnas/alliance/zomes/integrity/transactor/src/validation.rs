use crate::entries::create;
use crate::entries::delete;
use crate::entries::update;
use crate::entries::EntryTypes;
use crate::links;
use crate::mem_proof::check_membrane_proof;
use hdi::prelude::*;
use rave_engine::types::bounded_value::under_one_budget;
use rave_engine::types::LinkTypes;

/**
 * Validation Functions
 */
#[hdk_extern]
pub fn validate(op: Op) -> ExternResult<ValidateCallbackResult> {
    match under_one_budget(|| op.flattened::<EntryTypes, LinkTypes>())? {
        FlatOp::CreateEntry(store_entry) => match store_entry {
            OpEntry::CreateEntry { app_entry, action } => {
                create::validate_create_entry(app_entry, action.into())
            }
            OpEntry::UpdateEntry {
                app_entry, action, ..
            } => update::validate_update_entry(app_entry, action),
            _ => Ok(ValidateCallbackResult::Valid),
        },
        FlatOp::Update(update_entry) => match update_entry {
            OpUpdate::Entry { app_entry, action } => {
                update::validate_update_entry(app_entry, action)
            }
            _ => Ok(ValidateCallbackResult::Valid),
        },
        FlatOp::Delete(delete_entry) => delete::validate_delete_entry(
            delete_entry.action.deletes_address.clone(),
            delete_entry.action,
        ),
        FlatOp::Link(OpLink::CreateLink { link_type, action }) => {
            links::create_link::validate_create_link(
                action.base_address.clone(),
                action.target_address.clone(),
                action.tag.clone(),
                link_type,
                action,
            )
        }
        FlatOp::Link(OpLink::DeleteLink {
            original_action,
            link_type,
            action,
        }) => links::delete_link::validate_delete_link(original_action, link_type, action),
        FlatOp::CreateRecord(store_record) => match store_record {
            OpRecord::CreateEntry { app_entry, action } => {
                create::validate_create_entry(app_entry, action.into())
            }
            OpRecord::UpdateEntry {
                app_entry, action, ..
            } => update::validate_update_entry(app_entry, action),
            OpRecord::DeleteEntry { action } => {
                delete::validate_delete_entry(action.deletes_address.clone(), action)
            }
            OpRecord::CreateLink { link_type, action } => links::create_link::validate_create_link(
                action.base_address.clone(),
                action.target_address.clone(),
                action.tag.clone(),
                link_type,
                action,
            ),
            OpRecord::DeleteLink { action } => links::delete_link::validate_delete_link_ops(
                action.link_add_address.clone(),
                action,
            ),
            OpRecord::CreatePrivateEntry { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::UpdatePrivateEntry { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::CreateCapClaim { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::CreateCapGrant { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::UpdateCapClaim { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::UpdateCapGrant { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::Dna { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::AgentValidationPkg {
                membrane_proof,
                action,
            } => check_membrane_proof(
                action.author().clone(),
                membrane_proof,
                Some(action.timestamp()),
            ),
            OpRecord::OpenChain { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::CloseChain { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::InitZomesComplete { .. } => Ok(ValidateCallbackResult::Valid),
            _ => Ok(ValidateCallbackResult::Valid),
        },
        FlatOp::AgentActivity(op_activity) => match op_activity {
            OpActivity::AgentValidationPkg {
                membrane_proof,
                action,
            } => check_membrane_proof(
                action.author().clone(),
                membrane_proof,
                Some(action.timestamp()),
            ),
            _ => Ok(ValidateCallbackResult::Valid),
        },
    }
}
