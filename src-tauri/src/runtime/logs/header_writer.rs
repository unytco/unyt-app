use std::io::Write;
use std::time::SystemTime;

/// A writer wrapper that injects a pre-formatted header at the start of each
/// new log file. It detects daily rotation by tracking the current UTC day and
/// writing the header whenever the day changes (which aligns with
/// `RollingFileAppender`'s UTC-based `Rotation::DAILY`).
pub struct HeaderWriter<W: Write> {
    inner: W,
    header: String,
    current_day: u32,
}

impl<W: Write> HeaderWriter<W> {
    pub fn new(inner: W, header: String) -> Self {
        Self {
            inner,
            header,
            current_day: 0, // Forces header on first write
        }
    }
}

impl<W: Write + Send> Write for HeaderWriter<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let now = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let day = (now / 86400) as u32;

        if day != self.current_day {
            self.current_day = day;
            self.inner.write_all(self.header.as_bytes())?;
        }

        self.inner.write(buf)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}
