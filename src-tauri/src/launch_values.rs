use tauri::plugin::{Builder, TauriPlugin};
use tauri::Runtime;

/// The UI's `BUILD_VALUE_NAMES`, which a UI test reads from this const. The UI holds each value
/// to its build rule, so none is checked here.
const NAMES: [&str; 5] = [
    "VITE_HOT_BRIDGE_URL",
    "VITE_HOT_LOCK_VAULT",
    "VITE_ETH_NETWORK",
    "VITE_MIGRATION_SERVICE_URL",
    "VITE_VOUCHER_SERVICE_URL",
];

fn init_script(env: impl Fn(&str) -> Option<String>, os: &str) -> String {
    let values: serde_json::Map<String, serde_json::Value> = NAMES
        .iter()
        .filter_map(|name| Some((name.to_string(), env(name)?.into())))
        .collect();
    format!(
        "window.__unytLaunchValues = {}; window.__unytPlatform = {};",
        serde_json::Value::Object(values),
        serde_json::Value::from(os)
    )
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("launch-values")
        .js_init_script(init_script(
            |name| std::env::var(name).ok(),
            std::env::consts::OS,
        ))
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ui_gets_the_build_values_the_app_is_started_with_and_its_platform() {
        let env = |name: &str| match name {
            "VITE_VOUCHER_SERVICE_URL" => Some(r#"https://vouchers.example/"x""#.to_string()),
            "VITE_MIGRATION_SERVICE_URL" => Some(String::new()),
            "UNYT_BOOTSTRAP_URL" => Some("https://bootstrap.example".to_string()),
            _ => None,
        };
        assert_eq!(
            init_script(env, "linux"),
            r#"window.__unytLaunchValues = {"VITE_MIGRATION_SERVICE_URL":"","VITE_VOUCHER_SERVICE_URL":"https://vouchers.example/\"x\""}; window.__unytPlatform = "linux";"#
        );
        assert_eq!(
            init_script(|_| None, "android"),
            r#"window.__unytLaunchValues = {}; window.__unytPlatform = "android";"#
        );
    }
}
