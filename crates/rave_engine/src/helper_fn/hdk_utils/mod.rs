use hdk::prelude::*;
mod batched_get;
pub use batched_get::*;
mod get_latest_records;
pub use get_latest_records::*;
mod get_links_and_load_types;
pub use get_links_and_load_types::*;
mod get_from;
pub use get_from::*;
mod get_details;
// pub use get_details::*;
mod remove_link;
pub use remove_link::*;
mod get_entry_all_versions;
pub use get_entry_all_versions::*;
mod get_links_and_load_type_all_versions;
pub use get_links_and_load_type_all_versions::*;

/// optimized get details by links
/// TODO: multiple duplicates with slight variations in the links
pub fn hc_utils_get_details(
    links: Vec<Link>,
    option: GetOptions,
) -> ExternResult<Vec<(Details, Vec<Link>, ActionHash)>> {
    let links: Vec<(AnyDhtHash, Link)> = links
        .iter()
        .filter_map(|l| match l.clone().target.into_entry_hash() {
            Some(e) => Some((e.into(), l.clone())),
            None => l
                .clone()
                .target
                .into_action_hash()
                .map(|a| (a.into(), l.clone())),
        })
        .collect();
    let msg_results_input: Vec<GetInput> = links
        .clone()
        .into_iter()
        .map(|link| GetInput::new(link.0, option.clone()))
        .collect();
    let list = get_details_batched(msg_results_input)?;

    Ok(list
        .iter()
        .filter_map(|d| match d {
            Some(details) => {
                if let Details::Record(r) = details {
                    let action_hash = r.record.action_address().clone();
                    let any_hash: AnyDhtHash = action_hash.clone().into();
                    // let found = links
                    //     .iter()
                    //     .find_map(|(h, l)| if h == &any_hash { Some(l) } else { None });
                    // find all links with the target hash
                    let found_links = links
                        .iter()
                        .filter(|(h, _)| h == &any_hash)
                        .map(|(_, l)| l.clone())
                        .collect::<Vec<_>>();
                    Some((details.clone(), found_links, action_hash))
                } else {
                    //  Details::Entry(e): this is not needed for our app, but thats because we will alway link to ActionHash
                    None
                }
            }
            None => None,
        })
        .collect())
}
