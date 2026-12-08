import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "fs";
import { productionSources as sourcesFromSrc } from "./production-sources";

// `tauri dev` never applies this policy: the webview loads the Vite server directly.

const repoFiles = (import.meta as any).glob(
  ["../../../../src-tauri/tauri.conf.json", "../../../../Makefile"],
  { eager: true, query: "?raw", import: "default" }
) as Record<string, string>;
const tauriConfig = JSON.parse(repoFiles["../../../../src-tauri/tauri.conf.json"]!);
const makefile = repoFiles["../../../../Makefile"]!;

const viteConfig = (
  (import.meta as any).glob("../../vite.config.js", { eager: true, import: "default" }) as Record<
    string,
    any
  >
)["../../vite.config.js"];
const webhappPlugin = viteConfig.plugins.find(
  (plugin: any) => plugin?.name === "webhapp-content-security-policy"
);

const productionSources = sourcesFromSrc.map(
  ([path, source]) => [path.replace(/^\.\.\//, ""), source] as const
);

// Only the rate service may name the FX host (source-conventions.test.ts), so read it from there.
const RATE_SERVICE = "services/fx-rates-service.ts";
const fxHost = productionSources
  .find(([path]) => path === RATE_SERVICE)?.[1]
  .match(/https:\/\/[\w.-]+/)?.[0];

type Policy = Map<string, string[]>;
const parsePolicy = (directives: [string, string][]): Policy =>
  new Map(directives.map(([directive, value]) => [directive, value.split(/\s+/).filter(Boolean)]));

const policy = parsePolicy(Object.entries(tauriConfig.app.security.csp as Record<string, string>));

const webhappTags = webhappPlugin?.transformIndexHtml() ?? [];
const webhappPolicy = parsePolicy(
  String(webhappTags[0]?.attrs?.content ?? "")
    .split(";")
    .map(directive => directive.trim())
    .filter(Boolean)
    .map((directive): [string, string] => {
      const [name, ...sources] = directive.split(/\s+/);
      return [name!, sources.join(" ")];
    })
);

// Tauri serves the app from tauri://localhost on Linux, macOS and iOS, and from
// http://tauri.localhost on Windows and Android.
const APP_ORIGINS = ["tauri://localhost", "http://tauri.localhost"];

// Moss serves the webhapp from applet://<applet id>; the Launcher and hc-spin from
// webhapp://webhappwindow.
const WEBHAPP_ORIGINS = [
  "applet://uhcakzpd5l5lufb2gnbjnj2c7ghzmyv4nq6ihtz2q",
  "webhapp://webhappwindow",
];

// CSP3 scheme matching: a scheme also admits its secure form, and ws: admits http: as well.
const WIDER_SCHEMES: Record<string, string[]> = {
  "http:": ["https:"],
  "ws:": ["wss:", "http:", "https:"],
  "wss:": ["https:"],
};
const schemeMatches = (source: string, target: string) =>
  source === target || (WIDER_SCHEMES[source] ?? []).includes(target);

/** Whether a CSP source list admits `url` for a page at `appOrigin`. Models 'self', a scheme, and
 * scheme://host with an optional port or port wildcard; throws on any other form, so a source it
 * cannot read never passes for a refusal. */
function allows(sourceList: string[], url: string, appOrigin: string): boolean {
  const target = new URL(url.startsWith("/") ? `${appOrigin}${url}` : url);
  const targetOrigin = `${target.protocol}//${target.host}`;
  return sourceList.some(source => {
    if (source === "'self'") return targetOrigin === appOrigin;
    if (source.startsWith("'")) return false;
    if (/^[a-z][a-z0-9+.-]*:$/.test(source)) return schemeMatches(source, target.protocol);
    const host = source.match(/^([a-z][a-z0-9+.-]*:)\/\/([^:/*]+)(?::(\d+|\*))?$/);
    if (!host) throw new Error(`the test cannot read the source ${source}`);
    const [, scheme, hostname, port] = host;
    return (
      schemeMatches(scheme!, target.protocol) &&
      target.hostname === hostname &&
      (port === "*" || target.port === (port ?? ""))
    );
  });
}

interface Target {
  url: string;
  why: string;
  /** Where the code names the target, so the entry goes stale loudly. For a connect target, that
   * file also counts as an accounted-for caller of fetch. */
  usedBy?: { file: string; names: string };
}

const CONNECT_TARGETS: Target[] = [
  {
    url: "ipc://localhost/plugin%3Ahc%7Capp_request",
    why: "Tauri IPC on Linux and macOS",
  },
  {
    url: "http://ipc.localhost/plugin%3Ahc%7Capp_request",
    why: "Tauri IPC on Windows, and its channel reads on Android",
  },
  {
    url: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E",
    why: "Shoelace fetches its system icons, such as the dialog close button, as data URLs",
  },
  {
    url: "/assets/icons/material/outlined/toll.svg",
    why: "the icon libraries theme.ts registers",
    usedBy: { file: "theme.ts", names: "assets/icons/material/outlined/" },
  },
  {
    url: "https://migration.unyt.dev/v1/update-check",
    why: "VITE_MIGRATION_SERVICE_URL's TestNet default",
    usedBy: { file: "services/migration-update-service.ts", names: "VITE_MIGRATION_SERVICE_URL" },
  },
  {
    url: "https://migration.unyt.dev/v1/migrate",
    why: "the same router, for the migration open",
    usedBy: { file: "services/migration-open-service.ts", names: "getMigrationServiceUrl()" },
  },
  {
    url: `${fxHost}/v1/latest`,
    why: "exchange rates for reference-unit amounts",
    usedBy: { file: RATE_SERVICE, names: `${fxHost}/` },
  },
  {
    url: "https://hot-bridge.unyt.dev/api/coupon-status",
    why: "the HOT bridge, asked whether each claim coupon has been redeemed on Ethereum",
    usedBy: { file: "services/claim-coupons.ts", names: "/api/coupon-status" },
  },
  {
    url: "https://vouchers.example/v1/vouchers/claim",
    why: "the HoloFuel voucher service, which has no TestNet default",
    usedBy: { file: "services/voucher-service.ts", names: "VITE_VOUCHER_SERVICE_URL" },
  },
  {
    url: "https://joining.any-network.example/v1/join",
    why: "a network's joining service, typed in or carried by its invite code",
    usedBy: { file: "services/client/joining-service.ts", names: "fetch(url" },
  },
  {
    url: "http://127.0.0.1:3000/v1/join",
    why: "a joining service on this machine, such as the local stack's",
    usedBy: { file: "components/network/network-join-dialog.ts", names: "joiningServiceUrl" },
  },
  {
    url: "http://localhost:8787/get-registered-dna",
    why: "the prototype view's log collector, on the developer's own machine",
    usedBy: {
      file: "components/prototype/holo-hosting-host-view.ts",
      names: "http://localhost:8787",
    },
  },
];

const CONDUCTOR_SOCKETS: Target[] = [
  { url: "ws://127.0.0.1:45123", why: "Moss's applet client" },
  {
    url: "ws://localhost:45123",
    why: "@holochain/client under the Launcher's __HC_LAUNCHER_ENV__",
  },
];

/** Files that call the webview's fetch without reaching a target above. */
const FETCHES_WITHOUT_A_TARGET: Record<string, string> = {
  "components/rideshare/services/fetch.ts":
    "Tauri's HTTP plugin carries it over IPC in the app; plain fetch only runs outside Tauri",
  "copy/import-csv.ts": "imported by nothing",
};

/** Build URLs the Makefile bakes in that no webview request reaches. */
const BAKED_WITHOUT_A_REQUEST: Record<string, string> = {
  "http://mock-migration.test": "the mock build answers the migration router itself",
};

const IMAGE_SOURCES: Target[] = [
  {
    url: "/assets/icons/unyt/logo.svg",
    why: "bundled images",
    usedBy: { file: "components/runtime/boot-logo-ring.ts", names: "/assets/icons/unyt/logo.svg" },
  },
  {
    url: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E",
    why: "the background patterns, drawn as data URLs in CSS",
    usedBy: { file: "styles/global-vars.ts", names: 'url("data:image/svg+xml' },
  },
  {
    url: "blob:tauri://localhost/5b4f0a40-6f0c-4c1e-9d59-6a3c8b1f2e10",
    why: "avatars uploaded from disk",
    usedBy: { file: "components/identicon/identicon-component.ts", names: "URL.createObjectURL" },
  },
  {
    url: "https://tile.openstreetmap.org/2/1/1.png",
    why: "the rideshare build's map tiles",
    usedBy: {
      file: "components/rideshare/services/map-leaflet.ts",
      names: "https://tile.openstreetmap.org/",
    },
  },
];

function sourceOf(file: string): string {
  const found = productionSources.find(([path]) => path === file);
  expect(found, `${file} is gone; update this table`).toBeDefined();
  return found![1];
}

function expectAdmitted(
  directive: string,
  targets: Target[],
  { from = policy, origins = APP_ORIGINS } = {}
) {
  const sourceList = from.get(directive) ?? [];
  for (const target of targets) {
    if (target.usedBy) expect(sourceOf(target.usedBy.file)).toContain(target.usedBy.names);
    for (const origin of origins) {
      expect(
        allows(sourceList, target.url, origin),
        `${directive} must admit ${target.url} (${target.why}) from ${origin}`
      ).toBe(true);
    }
  }
}

describe("the Content-Security-Policy", () => {
  it("runs script only from the app's own files", () => {
    // 'wasm-unsafe-eval' compiles WebAssembly and nothing else: @holochain/client loads libsodium
    // and @bitgo/blake2b-wasm, which compile theirs as their modules load.
    expect(policy.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    for (const looser of ["script-src-elem", "script-src-attr", "worker-src", "child-src"]) {
      expect(policy.has(looser), `${looser} would override script-src`).toBe(false);
    }
    expect(policy.get("default-src")).toEqual(["'self'"]);
  });

  it("blocks plugins, base rewrites, frames and being framed", () => {
    expect(policy.get("object-src")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'self'"]);
    expect(policy.get("frame-src")).toEqual(["'none'"]);
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
    expect(policy.get("form-action")).toEqual(["'self'"]);
  });

  it("admits every connect target the code uses", () => {
    expectAdmitted("connect-src", CONNECT_TARGETS);
  });

  it("admits every service URL the Makefile bakes into a build", () => {
    const baked = [
      ...makefile.matchAll(
        /\b(?:VITE_\w+_URL|UNYT_JOINING_SERVICE_URL)\s*[:+?]?=\s*["']?(https?:\/\/[^"'\s\\]+)/g
      ),
    ].map(match => match[1]!);
    expect(baked.length).toBeGreaterThan(0);
    const requested = baked
      .filter(url => !(url in BAKED_WITHOUT_A_REQUEST))
      .map(url => ({ url, why: "baked in by the Makefile" }));
    expectAdmitted("connect-src", requested);
  });

  it("admits every image source the code uses", () => {
    expectAdmitted("img-src", IMAGE_SOURCES);
  });

  it("reaches plain HTTP and plain websockets only on this machine", () => {
    // CSP source grammar cannot name an IPv6 literal, so the IPv6 loopback cannot be admitted.
    const onThisMachine = [
      "http://ipc.localhost",
      "http://localhost:*",
      "http://127.0.0.1:*",
      "ws://localhost:*",
      "ws://127.0.0.1:*",
    ];
    const hosted = [
      { name: "Tauri", from: policy, origins: APP_ORIGINS },
      { name: "webhapp", from: webhappPolicy, origins: WEBHAPP_ORIGINS },
    ];
    for (const { name, from, origins } of hosted) {
      for (const [directive, sourceList] of from) {
        const plain = sourceList.filter(source => /^(http|ws):/.test(source));
        expect(
          plain.filter(source => !onThisMachine.includes(source)),
          `${name} ${directive}`
        ).toEqual([]);
        for (const origin of origins) {
          for (const url of ["http://joining.example.com/v1/join", "ws://joining.example.com"]) {
            expect(
              allows(sourceList, url, origin),
              `${name} ${directive} admits ${url} from ${origin}`
            ).toBe(false);
          }
        }
      }
    }
  });

  it("every file that calls the webview's fetch is accounted for", () => {
    const withoutComments = (source: string) =>
      source.replace(/(^|\s)\/\*[\s\S]*?\*\//g, "$1").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const callers = productionSources
      .filter(([, source]) =>
        /(?<![\w.$])fetch\s*\(|\b(?:window|globalThis|self)\.fetch\s*\(|=\s*fetch\b/.test(
          withoutComments(source)
        )
      )
      .map(([path]) => path);
    const accountedFor = new Set([
      ...CONNECT_TARGETS.flatMap(target => (target.usedBy ? [target.usedBy.file] : [])),
      ...Object.keys(FETCHES_WITHOUT_A_TARGET),
    ]);
    expect(callers.filter(file => !accountedFor.has(file))).toEqual([]);
  });

  it("keeps inline styles working", () => {
    // Tauri adds a nonce to style-src for each inline <style> in the HTML pages, and a nonce makes
    // the webview ignore 'unsafe-inline'. Lit style bindings, the app's and Shoelace's styleMap,
    // set the style attribute and need it.
    expect(tauriConfig.app.security.dangerousDisableAssetCspModification).toEqual(["style-src"]);
    expect(policy.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
  });
});

describe("the webhapp's Content-Security-Policy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("goes into a web build and not a Tauri one", () => {
    vi.stubEnv("TAURI_ENV_PLATFORM", "");
    expect(webhappPlugin.apply({}, { command: "build" })).toBe(true);
    expect(webhappPlugin.apply({}, { command: "serve" })).toBe(false);
    vi.stubEnv("TAURI_ENV_PLATFORM", "android");
    expect(webhappPlugin.apply({}, { command: "build" })).toBe(false);
  });

  it("is a meta tag ahead of every script and stylesheet", () => {
    expect(webhappTags).toEqual([
      {
        tag: "meta",
        attrs: { "http-equiv": "Content-Security-Policy", content: expect.any(String) },
        injectTo: "head-prepend",
      },
    ]);
  });

  it("is Tauri's policy less what a meta tag cannot carry, plus the conductor's websocket", () => {
    const expected = new Map(policy);
    for (const headerOnly of ["frame-ancestors", "report-uri", "sandbox"]) {
      expected.delete(headerOnly);
    }
    expected.set("connect-src", [
      ...policy.get("connect-src")!,
      "ws://localhost:*",
      "ws://127.0.0.1:*",
    ]);
    expect([...webhappPolicy]).toEqual([...expected]);
  });

  it("fails the build on a Tauri policy it cannot read as one source list per directive", () => {
    // Tauri also takes a policy string or source arrays, which read as a map build a broken policy.
    const read = vi.spyOn(fs, "readFileSync");
    for (const csp of ["default-src 'self'", { "script-src": ["'self'"] }, {}, null, undefined]) {
      read.mockReturnValueOnce(JSON.stringify({ app: { security: { csp } } }));
      expect(() => webhappPlugin.transformIndexHtml(), JSON.stringify(csp)).toThrow(
        /app\.security\.csp/
      );
    }
  });

  it("admits the conductor's websocket and every target the code uses, from Moss and the Launcher", () => {
    const fromWebhapp = { from: webhappPolicy, origins: WEBHAPP_ORIGINS };
    expectAdmitted("connect-src", [...CONDUCTOR_SOCKETS, ...CONNECT_TARGETS], fromWebhapp);
    expectAdmitted("img-src", IMAGE_SOURCES, fromWebhapp);
  });
});
