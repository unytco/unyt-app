use std::fs;
use std::path::Path;

#[path = "build/identity.rs"]
mod identity;

fn main() {
    // src-tauri embeds the packed app bundle at compile time via
    // `include_bytes!(".../workdir/unyt.happ")`. The bundle is gitignored and
    // absent on a fresh checkout, so a bare `cargo` build would otherwise fail
    // with a cryptic include_bytes! error. Turn that into an actionable one. A
    // build script's CWD is the crate dir (src-tauri/), so the bundle sits one
    // level up. Existence is enough: an empty stub (as `make ci-prepare`
    // creates) satisfies the compile; a real bundle comes from `make build`.
    println!("cargo:rerun-if-changed=../workdir/unyt.happ");
    if !Path::new("../workdir/unyt.happ").exists() {
        println!(
            "cargo:warning=workdir/unyt.happ is missing — run `make build` (full pack) \
             or `make ci-prepare` (empty stub for compile/clippy/test), then re-run cargo."
        );
        panic!("workdir/unyt.happ not found; see the cargo warning above for how to build it");
    }

    let code = identity::consts_rs(
        &fs::read_to_string("tauri.conf.json").expect("Failed to read tauri.conf.json"),
        |name| std::env::var(name),
        &extract_holochain_version().unwrap_or_else(|| "unknown".to_string()),
    );

    // Write into Cargo's build-script output dir so the generated file
    // never lives in `src/`. `lib.rs` pulls it in via `include!`.
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR not set by cargo");
    let out_path = Path::new(&out_dir).join("consts.rs");
    fs::write(&out_path, code).expect("Failed to write generated consts.rs");

    println!("cargo:rerun-if-env-changed=HOLOCHAIN_ARC_FACTOR");
    println!("cargo:rerun-if-env-changed=UNYT_JOINING_SERVICE_URL");
    println!("cargo:rerun-if-env-changed=UNYT_RELEASE_REPO");
    println!("cargo:rerun-if-env-changed=UNYT_BOOTSTRAP_URL");
    println!("cargo:rerun-if-env-changed=UNYT_RELAY_URL");
    println!("cargo:rerun-if-env-changed=UNYT_AUTH_SERVER_URL");
    println!("cargo:rerun-if-env-changed=UNYT_AUTH_RELAY");
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=build/identity.rs");
    println!("cargo:rerun-if-changed=../Cargo.lock");

    // With an app manifest, Tauri checks every app command against the capabilities and
    // refuses one this list leaves out.
    let manifest = tauri_build::AppManifest::new().commands(&[
        "get_runtime_status",
        "is_authorized_progenitor",
        "open_network",
        "open_dashboard",
        "retry_network_setup",
        "open_logs_folder",
        "ui_ready",
        "unlock_lair",
        "generate_agent_key",
        "get_onboarding_identity",
        "get_joining_service_url",
        "sign_reconnect_timestamp",
        "sign_voucher_request",
        "install_network_app",
        "list_installed_apps",
        "uninstall_network_app",
        "reset_joining_state",
        "complete_hc_auth_and_restart",
        "export_agent_key",
        "backup_status",
        "choose_keystore_backup",
        "read_keystore_backup",
        "check_backup_passphrase",
        "discard_pending_restore",
        "restore_account",
        "check_account_again",
        "retry_account_restore",
        "abandon_account_restore",
        "join_fresh_after_restore",
        "quit_app",
        "take_open_links",
        "restart_app",
        "save_text_file",
        "install_update",
        "move_task_to_back",
        "fit_to_keyboard",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("tauri-build failed");
}

fn extract_holochain_version() -> Option<String> {
    // Try to read Cargo.lock from parent directory
    let cargo_lock_path = Path::new("../Cargo.lock");

    let contents = fs::read_to_string(cargo_lock_path).ok()?;

    // Parse Cargo.lock to find holochain version
    // Look for: [[package]]
    //           name = "holochain"
    //           version = "x.y.z"
    let lines: Vec<&str> = contents.lines().collect();

    for i in 0..lines.len() {
        if lines[i].trim() == "[[package]]" {
            // Check next few lines for name = "holochain"
            if i + 1 < lines.len() && lines[i + 1].contains("name = \"holochain\"") {
                // Look for version on next line
                if i + 2 < lines.len() {
                    let version_line = lines[i + 2];
                    if version_line.contains("version = ") {
                        // Extract version between quotes
                        if let Some(start) = version_line.find("\"") {
                            if let Some(end) = version_line[start + 1..].find("\"") {
                                return Some(version_line[start + 1..start + 1 + end].to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    None
}
