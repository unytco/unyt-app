# Deep-link redirect Worker

A tiny Cloudflare Worker that bounces public `https://` links on a static
domain (e.g. `unyt.co`) to the custom scheme of the released app it serves.
It falls back to a "Download Unyt" page if the app isn't installed.

## Link shapes

Websites publish links like:

- `https://unyt.co/open/<dnaHashB64>`
- `https://unyt.co/transfer/<dnaHashB64>?mode=pay&to=<pubkey>&amount=10&unit=USD&note=thanks`

The Worker rewrites these to:

- `<SCHEME>://open/<dnaHashB64>`
- `<SCHEME>://transfer/<dnaHashB64>?mode=pay&to=...&amount=10&unit=USD&note=thanks`

## Deploy

```bash
# from the project root
npx wrangler deploy -c deploy/deep-link-redirect/wrangler.toml \
  --var SCHEME:<scheme> --var DOWNLOAD_URL:<url>
```

Then in the Cloudflare dashboard (or via `wrangler.toml` `routes`), bind the
Worker to:

- `unyt.co/open/*`
- `unyt.co/transfer/*`

## Configure

The deploy names both with `--var`. `wrangler.toml` carries neither, and the Worker answers every link with an error until both are set.

- `SCHEME`: the custom URI scheme, as `plugins.deep-link.desktop.schemes` in the [identity file](../../README.md#building-the-app) the released app is built with names it.
- `DOWNLOAD_URL`: where the fallback button links to, such as that app's latest GitHub release.
