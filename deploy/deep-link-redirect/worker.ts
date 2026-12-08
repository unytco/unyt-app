/**
 * Deep-link bouncer Worker.
 *
 * Receives https URLs like:
 *   https://unyt.co/open/<dnaHashB64>
 *   https://unyt.co/transfer/<dnaHashB64>?mode=pay&to=...&amount=...&unit=...&note=...
 *
 * Returns an HTML page that:
 *   1. Immediately sets `window.location = <SCHEME>://<path><query>`, which
 *      triggers the OS URL-scheme handler and opens the installed app.
 *   2. After ~1.5s, if the page is still visible (meaning the app didn't claim
 *      the URL and hide the tab), reveals a "Download Unyt" fallback.
 *
 * Works in every desktop and mobile browser. No client-side framework,
 * analytics, or trackers.
 */

export interface Env {
  DOWNLOAD_URL: string;
  SCHEME: string;
}

const ALLOWED_ACTIONS = new Set(["open", "transfer"]);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);
    const action = segments[0];

    if (!action || !ALLOWED_ACTIONS.has(action)) {
      return new Response("Not Found", { status: 404 });
    }
    if (!env.SCHEME || !env.DOWNLOAD_URL) {
      return new Response("This redirect was deployed without SCHEME and DOWNLOAD_URL", {
        status: 500,
      });
    }

    const deepLink = `${env.SCHEME}://${url.pathname.slice(1)}${url.search}`;
    const body = renderBouncePage(deepLink, env.DOWNLOAD_URL);

    return new Response(body, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        // Never let the CDN or browser cache the bounce page -- the target URL
        // is effectively single-use and often carries per-user state.
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      },
    });
  },
} satisfies ExportedHandler<Env>;

function renderBouncePage(deepLink: string, downloadUrl: string): string {
  const deepLinkJs = JSON.stringify(deepLink);
  const downloadJs = JSON.stringify(downloadUrl);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Opening Unyt…</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; min-height: 100vh;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: #0b0f14; color: #e6edf3;
    text-align: center; padding: 2rem;
  }
  h1 { font-weight: 500; font-size: 1.25rem; margin: 0 0 0.5rem; }
  p  { color: #9ba7b4; margin: 0 0 1.5rem; max-width: 36ch; line-height: 1.45; }
  .fallback { display: none; }
  .fallback.visible { display: block; }
  a.btn {
    display: inline-block; padding: 0.75rem 1.25rem;
    border-radius: 0.5rem; text-decoration: none;
    background: #2f81f7; color: #fff; font-weight: 600;
  }
  a.btn:hover { background: #2563eb; }
  .spinner {
    width: 28px; height: 28px; border-radius: 50%;
    border: 3px solid #1c2128; border-top-color: #2f81f7;
    animation: spin 0.8s linear infinite; margin-bottom: 1rem;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>
  <div class="spinner" aria-hidden="true"></div>
  <h1>Opening Unyt…</h1>
  <p>If the app doesn't open automatically, you may need to install it first.</p>
  <div class="fallback" id="fallback">
    <a class="btn" id="download" href="#">Download Unyt</a>
  </div>
<script>
  (function () {
    var deepLink = ${deepLinkJs};
    var downloadUrl = ${downloadJs};
    document.getElementById('download').href = downloadUrl;

    // Trigger the OS to open the custom-scheme URL. Browsers either switch to
    // the registered app and blur/hide this tab, or do nothing at all.
    try { window.location.href = deepLink; } catch (e) { /* ignore */ }

    // If after 1500ms the tab is still visible, the handler almost certainly
    // isn't registered. Reveal the download fallback.
    var fallbackEl = document.getElementById('fallback');
    setTimeout(function () {
      if (!document.hidden) fallbackEl.classList.add('visible');
    }, 1500);

    // If the user comes back to this tab (e.g. closed the app prompt), reveal
    // the fallback too.
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) fallbackEl.classList.add('visible');
    });
  })();
</script>
</body>
</html>`;
}
