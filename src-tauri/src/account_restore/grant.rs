use std::collections::HashSet;

use holochain::prelude::{
    AppCapGrantInfo, CapGrant, CellId, DesensitizedCapGrant, GrantConstraint,
    GrantZomeCallCapabilityGrant, GrantZomeCallCapabilityPayload, GrantedFunctions, ZomeCallGrant,
};

/// The grant that `init` of the coordinator makes
/// (`dnas/alliance/zomes/coordinator/transactor/src/lib.rs`). The network does not hold
/// that private entry, so a restored chain lacks it. A change to one function list
/// changes the other.
fn participant_grant() -> GrantZomeCallCapabilityGrant {
    let functions: HashSet<_> = ["recv_remote_signal", "notary_check_closing_summary"]
        .into_iter()
        .map(|function| ("transactor".into(), function.into()))
        .collect();
    GrantZomeCallCapabilityGrant {
        tag: "by_participant".to_string(),
        constraint: GrantConstraint::Unrestricted,
        grant: ZomeCallGrant {
            functions: GrantedFunctions::Listed(functions),
        },
    }
}

/// The participant grant to commit on `cell_id`, unless one equal to it is live there. A
/// grant under the same tag with other functions or access is left in place.
pub fn missing_participant_grant(
    grants: &AppCapGrantInfo,
    cell_id: CellId,
) -> Option<GrantZomeCallCapabilityPayload> {
    let wanted = DesensitizedCapGrant::from(CapGrant::from(participant_grant()));
    let live = grants
        .0
        .iter()
        .filter(|(cell, _)| *cell == cell_id)
        .flat_map(|(_, grants)| grants)
        .any(|grant| grant.revoked_at.is_none() && grant.cap_grant == wanted);
    (!live).then(|| GrantZomeCallCapabilityPayload {
        cell_id,
        cap_grant: participant_grant(),
    })
}
