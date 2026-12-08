# Link Worker

A Cloudflare Worker that opens a released Unyt app from an `https` link.

It answers `https://<link domain>/<network>/<action>?<parameters>` with a page that opens `<scheme>://<network>/<action>?<parameters>`, with the path and query unchanged. `<network>` is a DNA hash: `uhC0k` and 48 more characters of letters, digits, `-` and `_`. `<action>` is `pay`, `request`, `trade`, `view`, `agreement-pay` or `agreement-request`. Any other path gets a 404.

The page shows an Open Unyt button and a Download Unyt button. Its Content-Security-Policy allows only its one script and its one style, by their SHA-256 hashes.

[App links](../../docs/app-links.md) describes each action's parameters, and what the app does with a link.

## Deploy

One Worker serves each app, on the app's own link domain:

| App | Link domain |
| -- | -- |
| Unyt, the MainNet app | `link.unyt.co` |
| Unyt Sandbox, the TestNet app | `link.unyt.dev` |

From the project root, once for each app:

```bash
npx wrangler deploy -c deploy/deep-link-redirect/wrangler.toml --name <worker> \
  --var SCHEME:<scheme> --var DOWNLOAD_URL:<url> --route '<link domain>/*'
```

Give each app its own `<worker>` name. A deploy under the other app's name replaces that app's Worker.

The link domain needs a DNS record that Cloudflare proxies, or the route gets no requests.

## Configure

The deploy names both with `--var`. `wrangler.toml` carries neither, and the Worker answers every link with an error until both are set.

- `SCHEME`: the custom URI scheme, as `plugins.deep-link.desktop.schemes` in the [identity file](../../README.md#building-the-app) the released app is built with names it.
- `DOWNLOAD_URL`: where the Download Unyt button links to, such as that app's latest GitHub release.

## Test

`ui/white-label/src/__tests__/deep-link-redirect.test.ts` runs the Worker in the UI workspace's Vitest, so `make ui-test` runs it, and so does the White-label UI workflow in CI.

A change to the page's script or style changes its hash. The test then fails and shows the header the page needs, with the new hash.
