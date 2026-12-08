export interface Env {
  DOWNLOAD_URL: string;
  SCHEME: string;
}

const LINK_PATH =
  /^\/uhC0k[A-Za-z0-9_-]{48}\/(?:pay|request|trade|view|agreement-pay|agreement-request)$/;

const SCRIPT = `location.href = document.getElementById("open").getAttribute("href");`;
const SCRIPT_HASH = "sha256-X5f1RDFqFSPkDVc4iRt0TWkActr73iHYPewlPc6DMcg=";

const STYLE = `
:root { color-scheme: dark; }
body {
  margin: 0; min-height: 100vh; box-sizing: border-box; padding: 2rem;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  background: #0b0f14; color: #e6edf3; text-align: center;
}
h1 { font-weight: 500; font-size: 1.25rem; margin: 0 0 0.5rem; }
p { color: #9ba7b4; margin: 0 0 1.5rem; max-width: 36ch; line-height: 1.45; }
.actions { display: flex; flex-wrap: wrap; gap: 0.75rem; justify-content: center; }
.actions a {
  padding: 0.75rem 1.25rem; border-radius: 0.5rem; text-decoration: none;
  font-weight: 600; color: #fff; background: #30363d;
}
.actions a#open { background: #2f81f7; }
`;
const STYLE_HASH = "sha256-nDWWKLrEpztShuQwkVKf4nu96ARPwGg3Nkzk41frOLk=";

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": `default-src 'none'; script-src '${SCRIPT_HASH}'; style-src '${STYLE_HASH}'; frame-ancestors 'none'`,
  // A link names who pays whom, so no cache keeps it.
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!LINK_PATH.test(url.pathname)) {
      return new Response("Not Found", { status: 404 });
    }
    if (!env.SCHEME || !env.DOWNLOAD_URL) {
      return new Response("This link Worker was deployed without SCHEME or DOWNLOAD_URL", {
        status: 500,
      });
    }
    const link = `${env.SCHEME}://${url.pathname.slice(1)}${url.search}`;
    return new Response(renderPage(link, env.DOWNLOAD_URL), { headers: PAGE_HEADERS });
  },
} satisfies ExportedHandler<Env>;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Chrome on Android can block a scheme change that no tap started, so the Open Unyt button
// shows from the start.
function renderPage(link: string, downloadUrl: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open Unyt</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Opening Unyt</h1>
<p>If Unyt does not open, use the Open Unyt button. If you do not have Unyt yet, download it.</p>
<div class="actions">
<a id="open" href="${escapeHtml(link)}">Open Unyt</a>
<a href="${escapeHtml(downloadUrl)}">Download Unyt</a>
</div>
<script>${SCRIPT}</script>
</body>
</html>`;
}
