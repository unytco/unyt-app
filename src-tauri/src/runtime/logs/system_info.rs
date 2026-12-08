use std::fmt::Write;
use std::time::SystemTime;

use crate::consts::{APP_ID_PREFIX, HOLOCHAIN_VERSION};

/// Build a pre-formatted system information header string.
///
/// This is computed once at startup and written at the top of each log file
/// (including after daily rotation) so that every log file is self-describing.
pub fn build_system_header() -> String {
    let app_version = env!("CARGO_PKG_VERSION");
    let tauri_version = tauri::VERSION;

    let os = os_info::get();
    let os_str = format_os_info(&os);

    let mut sys = sysinfo::System::new();
    sys.refresh_cpu_list(sysinfo::CpuRefreshKind::nothing());
    sys.refresh_memory();

    let cpu_str = format_cpu_info(&sys);
    let ram_str = format_ram(sys.total_memory());
    let timestamp = format_utc_timestamp();

    let mut header = String::with_capacity(512);
    let _ = writeln!(
        header,
        "================================================================================"
    );
    let _ = writeln!(header, "System Information");
    let _ = writeln!(header, "  App Version      : {}", app_version);
    let _ = writeln!(header, "  App ID           : {}", APP_ID_PREFIX);
    let _ = writeln!(header, "  Holochain Version: {}", HOLOCHAIN_VERSION);
    let _ = writeln!(header, "  Tauri Version    : {}", tauri_version);
    let _ = writeln!(header, "  OS               : {}", os_str);
    let _ = writeln!(header, "  CPU              : {}", cpu_str);
    let _ = writeln!(header, "  RAM              : {}", ram_str);
    let _ = writeln!(header, "  Timestamp        : {}", timestamp);
    let _ = writeln!(
        header,
        "================================================================================"
    );

    header
}

fn format_os_info(os: &os_info::Info) -> String {
    let mut s = format!("{} {}", os.os_type(), os.version());
    if let Some(edition) = os.edition() {
        s.push_str(&format!(" {}", edition));
    }
    let bitness = os.bitness();
    if bitness != os_info::Bitness::Unknown {
        s.push_str(&format!(" ({})", bitness));
    }
    s
}

fn format_cpu_info(sys: &sysinfo::System) -> String {
    let brand = sys
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .unwrap_or_else(|| "Unknown".to_string());

    let cores = sysinfo::System::physical_core_count()
        .map(|c| format!("{} cores", c))
        .unwrap_or_else(|| "unknown cores".to_string());

    let arch = sysinfo::System::cpu_arch();

    format!("{} ({}, {})", brand, cores, arch)
}

fn format_ram(total_bytes: u64) -> String {
    let gb = total_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
    if gb >= 1.0 {
        format!("{:.2} GB", gb)
    } else {
        let mb = total_bytes as f64 / (1024.0 * 1024.0);
        format!("{:.0} MB", mb)
    }
}

fn format_utc_timestamp() -> String {
    let dur = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default();
    let secs = dur.as_secs();

    let days = secs / 86400;
    let time_secs = secs % 86400;
    let hours = time_secs / 3600;
    let minutes = (time_secs % 3600) / 60;
    let seconds = time_secs % 60;

    // Convert days since epoch to y-m-d (civil calendar)
    let (year, month, day) = days_to_civil(days as i64);

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        year, month, day, hours, minutes, seconds
    )
}

/// Convert days since Unix epoch to (year, month, day).
/// Algorithm from Howard Hinnant's chrono-compatible date library.
fn days_to_civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d)
}
