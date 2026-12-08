use crate::utils::get_filters_for_history;
use hdk::prelude::*;
use rave_engine::trace;
use transactor_integrity::prelude::*;

// Configuration constants
const MIN_CHECK_SIZE: u32 = 20;
const MAX_ITERATIONS: u32 = 100;

pub fn handle_get_history(pagination: Pagination) -> ExternResult<History> {
    let high_boundary = determine_high_boundary(&pagination)?;
    let config = PaginationConfig::from_pagination(&pagination);
    let max_items = config.per_page as usize;

    trace!("Starting get_history with pagination: {:?}", pagination);

    let (all_transactions, low_boundary, end_of_chain) =
        config.get_history_in_chunks(high_boundary, max_items)?;

    Ok(History {
        items: all_transactions,
        low_boundary,
        end_of_chain,
    })
}

fn get_history_chunk(low_boundary: u32, high_boundary: u32) -> ExternResult<History> {
    let (filter_entries, filter_links) = get_filters_for_history(false)?;
    let filter = filter_entries.sequence_range(ChainQueryFilterRange::ActionSeqRange(
        low_boundary,
        high_boundary,
    ));
    let mut chain = query(filter)?;

    let filter = filter_links.sequence_range(ChainQueryFilterRange::ActionSeqRange(
        low_boundary,
        high_boundary,
    ));
    let chain_links = query(filter)?;
    chain.extend(chain_links);

    trace!(
        "Fetched {} records from chain for history chunk ({} to {})",
        chain.len(),
        low_boundary,
        high_boundary
    );

    // Check if end of chain reached
    if chain.is_empty() {
        trace!(
            "No records found in history chunk at sequence range {} to {}",
            low_boundary,
            high_boundary
        );
        return Ok(History {
            items: Vec::new(),
            low_boundary,
            end_of_chain: low_boundary == 0,
        });
    }

    let lowest_chain_sequence = chain.last().map(|r| r.action_seq()).unwrap_or(0);
    trace!(
        "Processing {} records for history chunk between {} and {}",
        chain.len(),
        low_boundary,
        high_boundary
    );

    let transactions = chain
        .iter()
        .filter_map(|record| Transaction::try_from(record).ok())
        .collect();

    Ok(History {
        items: transactions,
        low_boundary: lowest_chain_sequence,
        end_of_chain: low_boundary == 0,
    })
}

/// Determines the starting boundary for history retrieval
fn determine_high_boundary(pagination: &Pagination) -> ExternResult<u32> {
    if let Some(high_boundary) = pagination.high_boundary {
        trace!("Using provided high_boundary: {}", high_boundary);
        return Ok(high_boundary);
    }

    // Find the highest sequence in the chain
    let agent_info = agent_info()?;
    let high_boundary = agent_info.chain_head.1;

    trace!("Determined high_boundary as {} from chain", high_boundary);
    Ok(high_boundary)
}

/// Configuration for pagination behavior
#[derive(Debug)]
struct PaginationConfig {
    per_page: u32,
    check_size: u32,
}

impl PaginationConfig {
    fn from_pagination(pagination: &Pagination) -> Self {
        let per_page = pagination.per_page;
        Self {
            per_page,
            check_size: if per_page > MIN_CHECK_SIZE {
                per_page
            } else {
                MIN_CHECK_SIZE
            },
        }
    }
    /// Collects transactions in chunks until the desired amount or end of chain
    fn get_history_in_chunks(
        &self,
        mut high_boundary: u32,
        max_items: usize,
    ) -> ExternResult<(Vec<Transaction>, u32, bool)> {
        let mut all_transactions = Vec::new();
        let mut iterations = 0;
        let mut end_of_chain = false;

        while all_transactions.len() < max_items && high_boundary > 0 {
            if iterations >= MAX_ITERATIONS {
                trace!(
                    "Max iterations reached in collect_transactions_chunked: {}",
                    MAX_ITERATIONS
                );
                break;
            }
            iterations += 1;

            let low_boundary = high_boundary.saturating_sub(self.check_size);

            let chunk = get_history_chunk(low_boundary, high_boundary)?;
            trace!(
                "Fetched history chunk: low boundary {}, end_of_chain {}, found {} items",
                chunk.low_boundary,
                chunk.end_of_chain,
                chunk.items.len()
            );

            all_transactions.extend(chunk.items);

            if chunk.end_of_chain || low_boundary == 0 {
                end_of_chain = true;
                trace!("End of chain reached in collect_transactions_chunked");
                break;
            } else {
                // Prevent underflow by checking if low_boundary is 0
                if chunk.low_boundary == 0 {
                    end_of_chain = true;
                    trace!("Reached beginning of chain (sequence 0)");
                    break;
                }
                high_boundary = low_boundary - 1;
            }
        }

        // If exit due to high_boundary reaching 0
        if high_boundary == 0 {
            end_of_chain = true;
        }

        Ok((all_transactions, high_boundary, end_of_chain))
    }
}
