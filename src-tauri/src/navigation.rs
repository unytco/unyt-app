use tauri::plugin::{Builder, TauriPlugin};
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Manager, Runtime, Url};
use tauri_plugin_shell::ShellExt;

#[derive(Debug, PartialEq)]
enum Route {
    Stay,
    Browser,
    Refuse,
}

/// Where Tauri serves a bundled app's pages from, the rule its private
/// `tauri_protocol_url` follows for an app that does not set `useHttpsScheme`.
fn bundled_app_origin() -> Url {
    let origin = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    Url::parse(origin).expect("a valid origin")
}

fn is_page_of(page: &Url, origin: &Url) -> bool {
    page.scheme() == origin.scheme()
        && page.host_str() == origin.host_str()
        && page.port_or_known_default() == origin.port_or_known_default()
        && page.username().is_empty()
        && page.password().is_none()
}

fn route(target: &Url, bundled_app: &Url, dev_url: Option<&Url>) -> Route {
    // An export downloads from a `blob:` URL of the page that made it.
    let page = match target.scheme() {
        "blob" => Url::parse(target.path()).ok(),
        _ => Some(target.clone()),
    };
    let own = page.is_some_and(|page| {
        is_page_of(&page, bundled_app) || dev_url.is_some_and(|dev| is_page_of(&page, dev))
    });
    if own {
        Route::Stay
    } else if matches!(target.scheme(), "http" | "https") {
        Route::Browser
    } else {
        Route::Refuse
    }
}

/// Whether a webview may load `url`. An outside web page goes to the system browser.
fn may_load<R: Runtime>(app: &AppHandle<R>, url: &Url) -> bool {
    let dev_url = tauri::is_dev()
        .then(|| app.config().build.dev_url.as_ref())
        .flatten();
    match route(url, &bundled_app_origin(), dev_url) {
        Route::Stay => true,
        Route::Browser => {
            let app = app.clone();
            let url = url.to_string();
            // On Android the shell plugin waits on the UI thread, which is running this.
            tauri::async_runtime::spawn_blocking(move || {
                // Deprecated for tauri-plugin-opener, which the app does not ship: the UI
                // opens outside links through the shell plugin too.
                #[allow(deprecated)]
                if let Err(err) = app.shell().open(url.as_str(), None) {
                    tracing::error!("navigation: could not open {url} in the browser: {err}");
                }
            });
            false
        }
        Route::Refuse => {
            tracing::warn!("navigation: refused {url}");
            false
        }
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("navigation")
        .on_navigation(|webview, url| may_load(webview.app_handle(), url))
        .build()
}

/// `may_load` as a window's own navigation handler, which Tauri runs before any plugin's.
pub fn on_navigation<R: Runtime>(app: AppHandle<R>) -> impl Fn(&Url) -> bool + Send + 'static {
    move |url| may_load(&app, url)
}

/// For a `target="_blank"` link or `window.open`: the app opens no second window.
pub fn on_new_window<R: Runtime>(
    app: AppHandle<R>,
) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<R> + Send + Sync + 'static {
    move |url, _| {
        may_load(&app, &url);
        NewWindowResponse::Deny
    }
}

#[cfg(test)]
mod tests {
    use super::{route, Route};
    use tauri::Url;

    fn url(url: &str) -> Url {
        Url::parse(url).unwrap()
    }

    /// The bundled origin on macOS and Linux, then on Windows and Android.
    const BUNDLED: [&str; 2] = ["tauri://localhost", "http://tauri.localhost"];

    fn route_bundled(page: &str, bundled: &str) -> Route {
        route(&url(page), &url(bundled), None)
    }

    #[test]
    fn the_app_s_own_pages_and_exports_stay_in_the_window() {
        for app in BUNDLED {
            for page in [
                format!("{app}/index.html"),
                format!("{app}/splashscreen.html"),
                format!("{app}/index.html#/settings"),
                format!("blob:{app}/2f1d4c3a-0b7e-4e0f-9d1a-7c3b5e6f8a90"),
            ] {
                assert_eq!(route_bundled(&page, app), Route::Stay, "{page}");
            }
        }
    }

    #[test]
    fn a_dev_build_stays_on_its_dev_server() {
        let dev = url("http://localhost:1420");
        let bundled = url(BUNDLED[0]);
        for (page, expected) in [
            ("http://localhost:1420/index.html", Route::Stay),
            ("blob:http://localhost:1420/2f1d4c3a", Route::Stay),
            ("http://localhost:1421/", Route::Browser),
        ] {
            assert_eq!(route(&url(page), &bundled, Some(&dev)), expected, "{page}");
        }
        assert_eq!(
            route_bundled("http://localhost:1420/index.html", BUNDLED[0]),
            Route::Browser
        );
    }

    #[test]
    fn an_outside_web_page_opens_in_the_browser() {
        for app in BUNDLED {
            for page in [
                "https://example.com",
                "http://example.com/path?q=1",
                "https://localhost/",
                "https://tauri.localhost/index.html",
                "http://tauri.localhost:8080/",
                "http://someone@tauri.localhost/",
                "http://tauri.localhost.example.com/",
            ] {
                assert_eq!(route_bundled(page, app), Route::Browser, "{page}");
            }
        }
        // Each platform's app origin is an outside page on the other.
        assert_eq!(
            route_bundled("http://tauri.localhost/", BUNDLED[0]),
            Route::Browser
        );
    }

    #[test]
    fn anything_else_is_refused() {
        for app in BUNDLED {
            for page in [
                "file:///etc/passwd",
                "data:text/html,<p>hi</p>",
                "about:blank",
                "javascript:alert(1)",
                "unyt-app://join?code=1",
                "tauri://example.com/",
                "tauri://someone@localhost/",
                "blob:https://example.com/2f1d4c3a",
                "blob:null/2f1d4c3a",
                "mailto:someone@example.com",
            ] {
                assert_eq!(route_bundled(page, app), Route::Refuse, "{page}");
            }
        }
        assert_eq!(
            route_bundled("tauri://localhost/", BUNDLED[1]),
            Route::Refuse
        );
    }
}
