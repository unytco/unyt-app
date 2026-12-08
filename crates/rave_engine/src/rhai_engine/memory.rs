//! What a run holds, in bytes, counted by the allocator.
//!
//! Rhai caps a value by counts: its array elements, its map properties and the
//! length of the strings in it. A map's keys are counted nowhere, so one map of
//! 2048 properties can hold 2048 keys of a megabyte each, and a copy of it is a
//! copy of every key. Counts bound what a script can name, not what it holds,
//! and in wasm running out of memory traps rather than failing: every
//! validator retries it forever.
//!
//! So the allocator keeps the count that matters. Every allocation this thread
//! makes adds its size, every free takes it away, and a run is refused once it
//! holds more than [`MAX_RUN_BYTES`] beyond what it started with and what the
//! host call memo keeps under its own cap. The sizes are the ones the code asks
//! for, which the same wasm asks for identically on every node, so the refusal
//! is a verdict the whole network reaches.
//!
//! Anywhere the counting allocator is not the global one, the count stays at
//! zero and no run is refused for its size.

use crate::rhai_engine::error::rhai_terminated_error;
use crate::rhai_engine::MAX_ARRAY_SIZE;
use rhai::{Array, Dynamic, EvalAltResult, Position, INT};
use std::cell::Cell;

/// The most a run may hold beyond what it started with and what the host call
/// memo keeps under its own cap. The heaviest shipped template holds under an
/// eighth of it.
///
/// Rhai checks between operations, so a refused run can also hold what its
/// last operation made. The budget leaves room for that inside what wasm32
/// allows one allocation, 2 GiB, and its memory in all, 4 GiB. A chain walk is
/// one operation, and checks itself as each record arrives.
pub const MAX_RUN_BYTES: usize = 32 * 1024 * 1024;

thread_local! {
    static LIVE: Cell<usize> = const { Cell::new(0) };
    static RUN: Cell<Option<Run>> = const { Cell::new(None) };
}

#[derive(Clone, Copy)]
struct Run {
    start: usize,
    over: bool,
}

/// The global allocator of every wasm build and of this crate's own tests.
/// `test-utils` exports it without installing it: a binary has one global
/// allocator, and a test may install its own.
#[cfg(any(target_arch = "wasm32", test, feature = "test-utils"))]
mod counting {
    use super::LIVE;
    use std::alloc::{GlobalAlloc, Layout, System};

    /// [`System`], counting what this thread holds.
    pub struct CountingAllocator;

    #[cfg(any(target_arch = "wasm32", test))]
    #[global_allocator]
    static ALLOCATOR: CountingAllocator = CountingAllocator;

    // Wrapping: a block freed on another thread than the one that allocated
    // it comes off the freeing thread's count, which can then run below zero,
    // and an allocator must not panic.
    fn hold(bytes: usize) {
        let _ = LIVE.try_with(|live| {
            live.set(live.get().wrapping_add(bytes));
            #[cfg(test)]
            super::peak::rise_to(live.get());
        });
    }

    fn release(bytes: usize) {
        let _ = LIVE.try_with(|live| live.set(live.get().wrapping_sub(bytes)));
    }

    unsafe impl GlobalAlloc for CountingAllocator {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            let block = System.alloc(layout);
            if !block.is_null() {
                hold(layout.size());
            }
            block
        }

        unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
            let block = System.alloc_zeroed(layout);
            if !block.is_null() {
                hold(layout.size());
            }
            block
        }

        unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
            System.dealloc(block, layout);
            release(layout.size());
        }

        unsafe fn realloc(&self, block: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
            let moved = System.realloc(block, layout, new_size);
            if !moved.is_null() {
                release(layout.size());
                hold(new_size);
            }
            moved
        }
    }
}

#[cfg(feature = "test-utils")]
pub use counting::CountingAllocator;

/// What this thread holds now.
pub(crate) fn held() -> usize {
    LIVE.with(Cell::get)
}

/// Starts counting a run from what this thread holds now.
pub(crate) fn start_run() {
    RUN.with(|run| {
        run.set(Some(Run {
            start: held(),
            over: false,
        }))
    });
}

pub(crate) fn running() -> bool {
    RUN.with(|run| run.get().is_some())
}

/// Leaves `bytes` the running run has just come to hold out of its count, for
/// what a host function keeps for the rest of the run under caps of its own.
pub(crate) fn exempt(bytes: usize) {
    RUN.with(|run| {
        if let Some(mut current) = run.get() {
            current.start = current.start.wrapping_add(bytes);
            run.set(Some(current));
        }
    });
}

/// Whether the running run has held more than [`MAX_RUN_BYTES`] at any check,
/// this one included. Outside a run, nothing is over.
pub(crate) fn over_budget() -> bool {
    RUN.with(|run| {
        let Some(mut current) = run.get() else {
            return false;
        };
        if exceeds_budget(held() as u64, current.start as u64) {
            current.over = true;
            run.set(Some(current));
        }
        current.over
    })
}

/// Signed, since a run can free what it started with, and 64-bit, since one
/// operation can take the count past what wasm32's `isize` holds.
fn exceeds_budget(held: u64, start: u64) -> bool {
    (held as i64).wrapping_sub(start as i64) > MAX_RUN_BYTES as i64
}

/// Ends the run, answering whether it ever went over, what it holds now
/// included: rhai checks between operations, so nothing checks what the last
/// one left.
pub(crate) fn end_run() -> bool {
    let over = over_budget();
    RUN.with(|run| run.set(None));
    over
}

fn refusal_message() -> String {
    format!("a run may hold {MAX_RUN_BYTES} bytes")
}

/// What `Engine::on_progress` ends a run over its budget with.
pub(crate) fn refusal_token() -> Dynamic {
    refusal_message().into()
}

/// The refusal that ends a run over its budget from inside a function, which a
/// script cannot catch any more than the one between operations.
pub(crate) fn refusal() -> Box<EvalAltResult> {
    rhai_terminated_error(refusal_message())
}

/// Rhai's own `pad` checks the counts the padded array reaches, then copies the
/// item into every slot at once, and a map's keys come along uncounted: two
/// keys of a megabyte padded 1024 times is two gigabytes in one call. This one
/// copies an item at a time and stops at the budget. Rhai checks the counts of
/// the padded array when it returns, as it does after its own.
pub(crate) fn pad(array: &mut Array, len: INT, item: Dynamic) -> Result<(), Box<EvalAltResult>> {
    if len <= 0 {
        return Ok(());
    }
    let len = usize::try_from(len).unwrap_or(usize::MAX);
    if len > MAX_ARRAY_SIZE {
        return Err(Box::new(EvalAltResult::ErrorDataTooLarge(
            "Size of array/BLOB".to_string(),
            Position::NONE,
        )));
    }
    while array.len() < len {
        if over_budget() {
            return Err(refusal());
        }
        array.push(item.clone());
    }
    Ok(())
}

/// The most this thread has held since a test last asked.
#[cfg(test)]
pub(crate) mod peak {
    use super::*;

    thread_local! {
        /// Signed, as the count is: freeing a block another thread allocated
        /// can take it below zero.
        static PEAK: Cell<i64> = const { Cell::new(0) };
    }

    pub(super) fn rise_to(held: usize) {
        let _ = PEAK.try_with(|peak| peak.set(peak.get().max(held as i64)));
    }

    /// Starts watching from what this thread holds now.
    pub(crate) fn watch() -> usize {
        let held = held();
        PEAK.with(|peak| peak.set(held as i64));
        held
    }

    /// The most this thread has held since [`watch`] returned `from`, above it.
    pub(crate) fn above(from: usize) -> usize {
        usize::try_from(PEAK.with(Cell::get).wrapping_sub(from as i64)).unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_ends_on_a_count_of_what_it_holds() {
        start_run();
        let held = vec![1u8; MAX_RUN_BYTES + 1];
        assert!(end_run(), "the run ended holding more than the budget");
        drop(held);
        start_run();
        assert!(!end_run(), "a run that holds nothing is not over");
    }

    #[test]
    fn what_a_run_exempts_is_not_counted() {
        start_run();
        let kept = vec![1u8; MAX_RUN_BYTES + 1];
        exempt(kept.len());
        assert!(!end_run(), "what the run exempted is outside its count");
        drop(kept);
    }

    #[test]
    fn a_count_gigabytes_past_its_start_is_over_on_any_target() {
        assert!(exceeds_budget(3 << 30, 0));
        assert!(!exceeds_budget(u64::MAX - 99, 1000));
    }

    /// A shared regex's cache pool can hand this thread a cache another thread
    /// grew, and drop it here.
    #[test]
    fn freeing_here_what_another_thread_allocated_leaves_the_peak_where_it_was() {
        let size = held() + (1 << 20);
        let foreign = std::thread::spawn(move || vec![1u8; size])
            .join()
            .expect("the other thread allocates");
        let from = peak::watch();
        drop(foreign);
        let held_after = vec![1u8; 1024];
        assert!(
            peak::above(from) <= held_after.len() + 1024,
            "peak {}",
            peak::above(from)
        );
    }

    #[test]
    fn a_run_that_lets_go_of_what_it_started_with_is_not_over() {
        let before = vec![1u8; 1024];
        start_run();
        drop(before);
        assert!(!end_run(), "holding less than at the start is not over");
    }
}
