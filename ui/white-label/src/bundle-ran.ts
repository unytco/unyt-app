// Each entry imports this first. public/outdated-webview.js reads it once the page has loaded: a
// WebView that cannot parse the bundle runs none of it, so the flag is still unset.
(globalThis as { __unytBundleRan?: boolean }).__unytBundleRan = true;
