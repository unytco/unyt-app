use tauri::plugin::TauriPlugin;
use tauri::{Builder, Runtime};

/// Tauri starts plugins in the order they are added, then the windows and the setup. A second
/// instance exits in the setup of the `check` plugin, so it touches none of the running app's
/// data. The deep-link plugin starts before it, since the check drops a handed over link when the
/// deep-link plugin has not started. The hold starts right after it, so a second instance holds no
/// link and a link handed over cannot replace the start link that `get_current` returns.
pub fn first_plugins<R: Runtime>(builder: Builder<R>, check: Option<TauriPlugin<R>>) -> Builder<R> {
    let mut builder = builder.plugin(tauri_plugin_deep_link::init());
    if let Some(check) = check {
        builder = builder.plugin(check);
    }
    builder.plugin(crate::deep_link::plugin())
}

/// `AGENT_ID` gives a dev instance its own data root, so dev instances run side by side.
pub fn check<R: Runtime>() -> Option<TauriPlugin<R>> {
    #[cfg(desktop)]
    if std::env::var("AGENT_ID").unwrap_or_default().is_empty() {
        return Some(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            tracing::info!("Second instance detected, focusing the app");
            crate::utils::tauri::focus_front_window(app);
        }));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tauri::plugin::Builder as PluginBuilder;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};
    use tauri::Manager;
    use tauri_plugin_deep_link::DeepLink;

    use crate::deep_link::Hold;

    #[derive(Debug, PartialEq)]
    struct Started {
        deep_link: bool,
        hold: bool,
    }

    #[test]
    fn a_second_instance_ends_after_the_deep_link_plugin_and_before_anything_else_starts() {
        let at_check = Arc::new(Mutex::new(None));
        let later_started = Arc::new(Mutex::new(false));
        let seen = at_check.clone();
        // Stands in for the single-instance plugin, which exits a second instance in its setup.
        let second_instance = PluginBuilder::<MockRuntime, ()>::new("single-instance")
            .setup(move |app, _| {
                *seen.lock().unwrap() = Some(Started {
                    deep_link: app.try_state::<DeepLink<MockRuntime>>().is_some(),
                    hold: app.try_state::<Hold>().is_some(),
                });
                Err("a second instance".into())
            })
            .build();
        let later = later_started.clone();
        let started = first_plugins(mock_builder(), Some(second_instance))
            .plugin(
                PluginBuilder::<MockRuntime, ()>::new("later")
                    .setup(move |_, _| {
                        *later.lock().unwrap() = true;
                        Ok(())
                    })
                    .build(),
            )
            .build(mock_context(noop_assets()));

        assert!(started.is_err(), "the second instance started");
        assert_eq!(
            *at_check.lock().unwrap(),
            Some(Started {
                deep_link: true,
                hold: false
            })
        );
        assert!(!*later_started.lock().unwrap(), "a later plugin started");
    }
}
