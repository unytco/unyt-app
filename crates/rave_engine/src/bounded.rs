//! Caps each log message, and each verdict or error quoting a value its author
//! sized, at [`MAX_DETAIL_BYTES`], marked `…` where cut: the guest formats
//! every log level, and only the host filters by `WASM_LOG`.
//!
//! Build such a verdict or error with [`bounded_format!`](crate::bounded_format!),
//! quoting the value last so a cut keeps what the message says.

use std::fmt;

/// The bytes a message keeps before its cut: room for a ledger of about thirty
/// units whole, at about 30 bytes a unit in each of its four maps.
pub const MAX_DETAIL_BYTES: usize = 4 * 1024;

#[doc(hidden)]
pub use hdi::prelude::tracing;

#[macro_export]
macro_rules! bounded_format {
    ($($arg:tt)*) => { $crate::bounded::format(::core::format_args!($($arg)*)) };
}

/// A value whose formatting stops on a write error, as std's and serde_json's
/// do, costs what its first bytes do. One that fails on its own is marked where
/// it stopped rather than trapping validation as `format!` would.
#[doc(hidden)]
pub fn format(message: fmt::Arguments<'_>) -> String {
    let mut limited = Limited {
        text: String::new(),
        room: MAX_DETAIL_BYTES,
        cut: false,
    };
    if fmt::write(&mut limited, message).is_err() || limited.cut {
        limited.text.push('…');
    }
    limited.text
}

struct Limited {
    text: String,
    room: usize,
    cut: bool,
}

impl fmt::Write for Limited {
    fn write_str(&mut self, piece: &str) -> fmt::Result {
        if piece.len() <= self.room {
            self.room -= piece.len();
            self.text.push_str(piece);
            return Ok(());
        }
        self.text
            .push_str(&piece[..piece.floor_char_boundary(self.room)]);
        self.room = 0;
        self.cut = true;
        Err(fmt::Error)
    }
}

#[cfg(any(test, feature = "test-utils"))]
pub mod test_utils {
    use super::{tracing, MAX_DETAIL_BYTES};
    use std::{cell::Cell, fmt};

    /// A value made of many pieces, which counts the pieces it was asked for.
    pub struct Pieces<'a>(pub &'a Cell<usize>);

    impl fmt::Display for Pieces<'_> {
        fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
            for _ in 0..100 * MAX_DETAIL_BYTES {
                self.0.set(self.0.get() + 1);
                out.write_str("ab")?;
            }
            Ok(())
        }
    }

    pub fn stops_at_the_cut(line: &str, log: fn(&Cell<usize>)) {
        let _guest = tracing::subscriber::set_default(hdi::trace::WasmSubscriber::default());
        let asked = Cell::new(0);
        log(&asked);
        assert!(asked.get() > 0, "{line} formatted nothing");
        assert!(
            asked.get() <= MAX_DETAIL_BYTES / 2 + 1,
            "{line} formatted past the cut: {} pieces",
            asked.get()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::test_utils::Pieces;
    use super::*;
    use std::cell::Cell;

    #[test]
    fn a_message_within_the_bound_is_formatted_whole() {
        assert_eq!(bounded_format!("{}", "receiver"), "receiver");
        assert_eq!(bounded_format!("{:?}", "receiver"), "\"receiver\"");
    }

    #[test]
    fn a_message_past_the_bound_is_cut_and_marked() {
        let half = "x".repeat(MAX_DETAIL_BYTES / 2);
        let shown = bounded_format!("{half}{half}{half}");
        assert_eq!(shown, format!("{}…", "x".repeat(MAX_DETAIL_BYTES)));
    }

    #[test]
    fn a_cut_never_splits_a_character() {
        // One byte ahead of the two-byte characters, so the bound falls inside one.
        let long = format!("x{}", "é".repeat(MAX_DETAIL_BYTES));
        let shown = bounded_format!("{long}");
        let kept = shown.strip_suffix('…').expect("the value was cut");
        assert_eq!(kept.len(), MAX_DETAIL_BYTES - 1);
    }

    #[test]
    fn formatting_stops_at_the_cut() {
        let asked = Cell::new(0);
        bounded_format!("{}", Pieces(&asked));
        assert_eq!(asked.get(), MAX_DETAIL_BYTES / 2 + 1);
    }

    /// A value that carries on writing after it is told to stop.
    struct Stubborn;

    impl fmt::Display for Stubborn {
        fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
            for _ in 0..MAX_DETAIL_BYTES {
                let _ = out.write_str("ab");
            }
            Ok(())
        }
    }

    #[test]
    fn a_value_that_ignores_the_cut_is_still_cut_and_marked() {
        let shown = bounded_format!("{Stubborn}");
        assert_eq!(shown, format!("{}…", "ab".repeat(MAX_DETAIL_BYTES / 2)));
    }

    /// A value that fails to format before the cut, without being asked to stop.
    struct Failing;

    impl fmt::Display for Failing {
        fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
            out.write_str("ab")?;
            Err(fmt::Error)
        }
    }

    #[test]
    fn a_value_that_fails_to_format_is_marked_where_it_stopped() {
        assert_eq!(bounded_format!("x{Failing}y"), "xab…");
    }
}
