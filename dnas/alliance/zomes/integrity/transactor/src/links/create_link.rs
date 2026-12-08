use super::{
    base_binding::{base_not_written_at, require_base, require_created_target_of_type},
    blob_links::validate_create_link_doc_def_to_data_blob,
    code_template_links::{
        validate_create_link_all_code_templates,
        validate_create_link_code_template_to_smart_agreements,
    },
    ea_to_rave_links::validate_create_link_smart_agreement_to_raves,
    notification_links::{
        validate_create_link_executor_parked_link_notification,
        validate_create_link_receiver_deposit_notification,
        validate_create_link_spender_parked_invoice_notification,
    },
    parked_link,
    prefix_path_links::validate_create_link_prefix_path,
    tag_path_links::{
        validate_create_link_tag_path, validate_create_link_tag_path_with_permission,
    },
};
use crate::entries::definition_lineage::opens_the_lanes_lineage;
use crate::links::LinkTypes;
use crate::properties::{CODE_TEMPLATE_LIB_PATH, INIT_AGENT_MAX_ACTION_SEQ, INIT_AGENT_PATH};
use crate::system_anchors::{path_base, AlliancePaths};
use hdi::prelude::*;
use rave_engine::types::entries::DeclaredEntryType;
use rave_engine::types::{
    Accept, CodeTemplate, Commitment, ConversionTable, DataBlob, DocDef, GlobalDefinition,
    GlobalUnits, LaneBasicProperties, LaneDefinition, Proposal, Reject, SmartAgreement, Tags,
    TxTrait,
};

pub fn validate_create_link(
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
    tag: LinkTag,
    link_type: LinkTypes,
    action: TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    match link_type {
        LinkTypes::CodeTemplateToSmartAgreements => {
            validate_create_link_code_template_to_smart_agreements(
                action,
                base_address,
                target_address,
            )
        }
        LinkTypes::SmartAgreementToRAVEs => {
            validate_create_link_smart_agreement_to_raves(action, base_address, target_address)
        }
        LinkTypes::AllCodeTemplates => validate_create_link_all_code_templates(
            action,
            base_address,
            target_address,
            &[path_base(&CODE_TEMPLATE_LIB_PATH)?],
        ),
        LinkTypes::AllMyCodeTemplates => {
            let permitted = [action.author().clone().into()];
            validate_create_link_all_code_templates(
                action,
                base_address,
                target_address,
                &permitted,
            )
        }
        LinkTypes::DocDefToDataBlob => {
            validate_create_link_doc_def_to_data_blob(action, base_address, target_address)
        }
        LinkTypes::ParkedData => parked_link::validate_parked_data(action),
        LinkTypes::ParkedSpendCredit => parked_link::validate_parked_spend_credit(action),
        LinkTypes::ParkedSpendBalance => parked_link::validate_parked_spend_balance(action),
        LinkTypes::ProposalNotification => {
            validate_create_link_tx_notification::<Proposal>(action, base_address, target_address)
        }
        LinkTypes::CommitmentNotification => {
            validate_create_link_tx_notification::<Commitment>(action, base_address, target_address)
        }
        LinkTypes::AcceptNotification => {
            validate_create_link_tx_notification::<Accept>(action, base_address, target_address)
        }
        LinkTypes::RejectNotification => {
            validate_create_link_tx_notification::<Reject>(action, base_address, target_address)
        }
        LinkTypes::SystemAnchor => {
            validate_create_link_system_anchor(action, base_address, target_address)
        }
        LinkTypes::GlobalUnits => {
            let permitted = [path_base(&AlliancePaths::new().global_units)?];
            match require_base(&base_address, &permitted) {
                Some(invalid) => Ok(invalid),
                None => require_created_target_of_type::<GlobalUnits>(
                    &action,
                    target_address,
                    "GlobalUnits",
                ),
            }
        }
        LinkTypes::AllMySmartAgreements | LinkTypes::NameableUnits | LinkTypes::RatedUnitsLinks => {
            let permitted = [action.author().clone().into()];
            check_base_and_target_author(action, base_address, target_address, &permitted)
        }
        LinkTypes::InitAgent => {
            validate_create_link_init_agent(action, base_address, target_address)
        }
        LinkTypes::SendReceiverDepositNotification => {
            validate_create_link_receiver_deposit_notification(action, base_address, target_address)
        }
        LinkTypes::SendExecutorParkedLinkNotification => {
            validate_create_link_executor_parked_link_notification(
                action,
                base_address,
                target_address,
            )
        }
        LinkTypes::SendSpenderParkedInvoiceNotification => {
            validate_create_link_spender_parked_invoice_notification(
                action,
                base_address,
                target_address,
            )
        }
        LinkTypes::PathToEA => validate_create_link_tag_path_with_permission(
            link_type,
            action,
            base_address,
            target_address,
            &tag,
            <SmartAgreement as Tags>::root_prefix(),
        ),
        LinkTypes::PathToCT => validate_create_link_tag_path_with_permission(
            link_type,
            action,
            base_address,
            target_address,
            &tag,
            <CodeTemplate as Tags>::root_prefix(),
        ),
        LinkTypes::PathToDataBlob => validate_create_link_tag_path_with_permission(
            link_type,
            action,
            base_address,
            target_address,
            &tag,
            <DataBlob as Tags>::root_prefix(),
        ),
        LinkTypes::PathToDocDef => validate_create_link_tag_path(
            action,
            base_address,
            target_address,
            &tag,
            <DocDef as Tags>::root_prefix(),
        ),
        LinkTypes::LaneDefinition => {
            validate_create_link_lane_definition(action, base_address, target_address)
        }
        LinkTypes::PrefixPath => {
            validate_create_link_prefix_path(base_address, target_address, &tag)
        }
    }
}

/// `SystemAnchor` files a different entry type at each of its three anchors, so
/// the anchor says which type its target must be. Creating each of those types
/// is the progenitor's or the pricing oracle's, and the link's author is its
/// target's author, so the anchors carry those gates too.
fn validate_create_link_system_anchor(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    let paths = AlliancePaths::new();
    if base_address == path_base(&paths.lanes)? {
        require_created_target_of_type::<LaneBasicProperties>(
            &action,
            target_address,
            "LaneBasicProperties",
        )
    } else if base_address == path_base(&paths.conversion_sheets)? {
        require_created_target_of_type::<ConversionTable>(
            &action,
            target_address,
            "ConversionTable",
        )
    } else if base_address == path_base(&paths.global_rave_agreements)? {
        require_created_target_of_type::<GlobalDefinition>(
            &action,
            target_address,
            "GlobalDefinition",
        )
    } else {
        Ok(base_not_written_at(&base_address))
    }
}

/// A lane definition link is the whole of what a lane definition is.
///
/// `LaneDefinitionCreate::from` drops `origin_id`, so the committed entry names
/// no lane and this link is the only place one lane's definitions are told apart
/// from another's. The target must be a definition its author created, and that
/// author must not already have filed one at this base.
///
/// The base is bound to no permitted set: any hash may name a lane, so it
/// carries identity rather than authority, and the target rule is what holds the
/// link to the progenitor. That rule is also read first, because reading the
/// base walks the author's chain and a target of another type should not cost
/// one.
fn validate_create_link_lane_definition(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    match require_created_target_of_type::<LaneDefinition>(
        &action,
        target_address,
        "LaneDefinition",
    )? {
        ValidateCallbackResult::Valid => opens_the_lanes_lineage(&action, &base_address),
        not_a_definition => Ok(not_a_definition),
    }
}

fn validate_create_link_init_agent(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    if action.action_seq() > INIT_AGENT_MAX_ACTION_SEQ {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "An init agent link belongs to its author's setup, at chain sequence \
             {INIT_AGENT_MAX_ACTION_SEQ} or below, not {}",
            action.action_seq()
        )));
    }
    check_base_and_target_is_author_hash(
        action,
        base_address,
        target_address,
        &[path_base(&INIT_AGENT_PATH)?],
    )
}

fn check_base_and_target_author(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
    permitted_bases: &[AnyLinkableHash],
) -> ExternResult<ValidateCallbackResult> {
    if let Some(invalid) = require_base(&base_address, permitted_bases) {
        return Ok(invalid);
    }
    check_target_created_by_author(action, target_address)
}

pub fn check_target_created_by_author(
    action: TypedAction<CreateLinkData>,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    let Some(action_hash) = target_address.into_action_hash() else {
        return Ok(ValidateCallbackResult::Invalid(
            "The target of a link is expected to be an action hash".to_string(),
        ));
    };
    let record = must_get_valid_record(action_hash)?;
    if action.author() != record.action().author() {
        return Ok(ValidateCallbackResult::Invalid(
            "Author of link must be the same as the author of the target".to_string(),
        ));
    }
    Ok(ValidateCallbackResult::Valid)
}

fn check_base_and_target_is_author_hash(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
    permitted_bases: &[AnyLinkableHash],
) -> ExternResult<ValidateCallbackResult> {
    if let Some(invalid) = require_base(&base_address, permitted_bases) {
        return Ok(invalid);
    }
    check_target_is_the_author_hash(action, target_address)
}

pub fn check_target_is_the_author_hash(
    action: TypedAction<CreateLinkData>,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult> {
    let Some(agent_pub_key) = target_address.into_agent_pub_key() else {
        return Ok(ValidateCallbackResult::Invalid(
            "The target of a link is expected to be an agent hash".to_string(),
        ));
    };
    if action.author() != &agent_pub_key {
        return Ok(ValidateCallbackResult::Invalid(
            "Author of link must be the same as the author of the target".to_string(),
        ));
    }
    Ok(ValidateCallbackResult::Valid)
}

fn validate_create_link_tx_notification<T>(
    action: TypedAction<CreateLinkData>,
    base_address: AnyLinkableHash,
    target_address: AnyLinkableHash,
) -> ExternResult<ValidateCallbackResult>
where
    T: TxTrait + Sized + DeclaredEntryType + TryFrom<Record>,
    <T as TryFrom<Record>>::Error: std::fmt::Display,
{
    let Some(target_hash) = target_address.into_action_hash() else {
        return Ok(ValidateCallbackResult::Invalid(
            "Tx notification link target must be an action hash".to_string(),
        ));
    };
    let (target_entry, target_author) = T::must_get(&target_hash)?;

    if action.author() != &target_author {
        return Ok(ValidateCallbackResult::Invalid(
            "Author of a tx notification link must be the author of the entry it notifies about"
                .to_string(),
        ));
    }

    // base should be the counterparty of the target proposal
    let Some(base_counterparty) = base_address.into_agent_pub_key() else {
        return Ok(ValidateCallbackResult::Invalid(
            "Tx notification link base must be an agent pub key".to_string(),
        ));
    };
    let target_counterparty = target_entry.counterparty()?;
    // New Proposal's previous_proposal must match base ActionHash
    if target_counterparty != base_counterparty {
        return Ok(ValidateCallbackResult::Invalid(format!(
            "Tx link: target entry's counterparty {target_counterparty:?} does not match base {base_counterparty:?}"
        )));
    }

    Ok(ValidateCallbackResult::Valid)
}
