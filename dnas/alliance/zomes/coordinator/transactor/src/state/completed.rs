use hdk::prelude::*;
use transactor_integrity::prelude::*;

pub fn handle_get_parked_spend() -> ExternResult<Vec<Transaction>> {
    let filter = QueryFilter::new()
        .include_entries(true)
        .action_type(ActionType::CreateLink)
        .descending();
    let mut spends = Vec::new();
    for record in query(filter)? {
        if let Ok(Some(link)) = ParkedLink::from_action(record.action()) {
            if link.tag_type_spend() {
                spends.extend(Transaction::from_parked(&link, Some(&record), None).ok());
            }
        }
    }
    Ok(spends)
}
