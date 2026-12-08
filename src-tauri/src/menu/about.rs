use crate::{
    app_config::AppConfig,
    consts::HOLOCHAIN_VERSION,
    runtime::boot::holochain::{joining_service_url, network_config, AppNetworkConfig},
};
use anyhow::anyhow;
use holochain::conductor::{api::AppInfo, config::ReportConfig};
use log::error;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_holochain::HolochainExt;

pub async fn about_menu<R: tauri::Runtime>(h: &AppHandle<R>) {
    let product_name = AppConfig::new(h).product_name.clone();
    let mut lines = vec![format!(
        "{} v{} | Holochain {}",
        product_name,
        h.package_info().version,
        HOLOCHAIN_VERSION
    )];

    if let Ok(apps) = get_installed_apps(h.clone()).await {
        lines.extend(app_lines(&apps));
    }

    lines.extend(network_lines(&network_config()));

    // hc-auth status/key (authenticated mode only).
    if joining_service_url().is_some() {
        if let Ok(holochain) = h.holochain() {
            use tauri_plugin_holochain::hc_auth::HcAuthStatus;
            let status = match holochain.runtime().hc_auth_status() {
                HcAuthStatus::Authorized => "Authorized".to_string(),
                HcAuthStatus::Pending => "Pending (not yet approved)".to_string(),
                HcAuthStatus::NotRegistered => "Not Registered".to_string(),
                HcAuthStatus::Blocked => "BLOCKED".to_string(),
                HcAuthStatus::Failed(msg) => format!("Failed: {}", msg),
            };
            lines.push(format!("  hc-auth: {}", status));

            if let Some(key) = holochain.runtime().hc_auth_raw_ed25519_b64url() {
                lines.push(format!("  hc-auth key: {}", key));
            }
        }
    }

    let about_message = lines.join("\n");
    let message_for_clipboard = about_message.clone();
    let handle = h.clone();

    h.dialog()
        .message(about_message)
        .title(format!("About {}", product_name))
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Copy".to_string(),
            "Close".to_string(),
        ))
        .show(move |result| {
            if result {
                // User clicked "Copy" button
                if let Some(window) = handle.get_webview_window("main") {
                    let msg = message_for_clipboard.clone();
                    let js_code = format!(
                        "navigator.clipboard.writeText({}).then(() => console.log('Copied to clipboard'), (err) => console.error('Failed to copy:', err))",
                        serde_json::to_string(&msg).unwrap_or_default()
                    );
                    if let Err(e) = window.eval(&js_code) {
                        error!("Failed to copy to clipboard: {:?}", e);
                    }
                }
            }
        })
}

fn app_lines(apps: &[AppInfo]) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(app) = apps.first() {
        lines.push(format!("Agent: {}", app.agent_pub_key));
    }
    lines.push(String::new());
    lines.push("Installed Apps:".to_string());
    if apps.is_empty() {
        lines.push("  None".to_string());
    }
    for app in apps {
        lines.push(format!("  {} | {:?}", app.installed_app_id, app.status));
    }
    lines
}

fn network_lines(cfg: &AppNetworkConfig) -> Vec<String> {
    let net = &cfg.network;
    let on_off = |on: bool| if on { "On" } else { "Off" };
    let report = match &net.report {
        ReportConfig::None => "none".to_string(),
        other => serde_json::to_string(other).unwrap_or_default(),
    };

    let mut lines = vec![
        String::new(),
        "Network:".to_string(),
        format!("  Bootstrap: {}", net.bootstrap_url),
        format!("  Relay: {}", net.relay_url),
        format!(
            "  Auth: Bootstrap {} | Relay {}",
            on_off(cfg.auth_bootstrap),
            on_off(cfg.auth_relay)
        ),
        format!(
            "  Request timeout: {} s | Target arc factor: {} | Report: {}",
            net.request_timeout_s, net.target_arc_factor, report
        ),
    ];
    if let Some(advanced) = &net.advanced {
        lines.push(format!("  Advanced: {}", advanced));
    }
    lines
}

async fn get_installed_apps<R: tauri::Runtime>(
    handle: AppHandle<R>,
) -> anyhow::Result<Vec<AppInfo>> {
    let holochain = handle.holochain().map_err(|e| anyhow!("{e:?}"))?;
    let installed_apps = holochain
        .runtime()
        .list_apps()
        .await
        .map_err(|err| anyhow!("Failed to list apps: {:?}", err))?;

    Ok(installed_apps)
}
