import { describe, it, expect, vi } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";

/**
 * `parseDeepLink` is a pure parser; it never touches the client singletons, but
 * importing the module evaluates them, so the heavy imports are stubbed.
 */
vi.mock("../client/session-manager", () => ({ sessionManager: {} }));
vi.mock("../client/network-manager", () => ({ networkManager: {} }));
vi.mock("../migration-mode-service", () => ({ migrationModeService: {} }));
vi.mock("../../utils/conts", () => ({ isTauriContext: () => false }));
vi.mock("../../utils/toast", () => ({ showToast: vi.fn() }));

import { parseDeepLink } from "../deep-link-service";

const tauriConfigs = (import.meta as any).glob(
  ["../../../../../src-tauri/tauri.conf.json", "../../../../../src-tauri/tauri.testnet.conf.json"],
  { eager: true, import: "default" }
) as Record<string, any>;
const configIn = (config: string): any => tauriConfigs[`../../../../../src-tauri/${config}`];
const schemeIn = (config: string): string =>
  configIn(config).plugins["deep-link"].desktop.schemes[0];
const BASE = configIn("tauri.conf.json");
const DEV = schemeIn("tauri.conf.json");
const TESTNET = schemeIn("tauri.testnet.conf.json");

const { deepLinkSchemesIn, tauriConfigWith } = (import.meta as any).glob(
  "../../../vite.config.js",
  { eager: true }
)["../../../vite.config.js"];

describe("deepLinkSchemesIn", () => {
  it.each([
    ["no deep-link plugin", {}],
    ["no desktop schemes", { plugins: { "deep-link": { desktop: [{ schemes: ["x"] }] } } }],
    ["an empty scheme list", { plugins: { "deep-link": { desktop: { schemes: [] } } } }],
    [
      "a scheme that is not a string",
      { plugins: { "deep-link": { desktop: { schemes: [null] } } } },
    ],
  ])("fails the build on a config with %s", (_, config) => {
    expect(() => deepLinkSchemesIn(config)).toThrow("plugins.deep-link.desktop.schemes");
  });
});

describe("the Tauri config a build bakes its scheme from", () => {
  it("is tauri.conf.json when the build was given no --config", () => {
    expect(tauriConfigWith(undefined)).toEqual(BASE);
    expect(deepLinkSchemesIn(tauriConfigWith(undefined))).toEqual([DEV]);
  });

  it("takes the scheme of the --config files merged over tauri.conf.json", () => {
    const testnet = tauriConfigWith(JSON.stringify(configIn("tauri.testnet.conf.json")));
    expect(deepLinkSchemesIn(testnet)).toEqual([TESTNET]);
    expect(testnet.app).toEqual(BASE.app);
  });

  it("merges as Tauri does: an object key by key, a list whole, and null removes a key", () => {
    const merged = tauriConfigWith(
      JSON.stringify({
        productName: "Example",
        app: { windows: [{ label: "main" }] },
        plugins: { updater: null },
      })
    );
    expect(merged.productName).toBe("Example");
    expect(merged.identifier).toBe(BASE.identifier);
    expect(merged.app.windows).toEqual([{ label: "main" }]);
    expect(merged.app.security).toEqual(BASE.app.security);
    expect(merged.plugins).toEqual({ "deep-link": BASE.plugins["deep-link"] });
  });
});

/** A valid 39-byte DNA hash (multihash prefix + a distinguishing tail byte). */
function dnaHash(tail: number): { raw: Uint8Array; b64: string } {
  const raw = new Uint8Array(39);
  raw.set([0x84, 0x20, 0x24], 0);
  raw[38] = tail;
  return { raw, b64: encodeHashToBase64(raw) };
}

describe("parseDeepLink", () => {
  const { raw, b64 } = dnaHash(7);

  it("parses a transfer link and decodes the DNA hash", () => {
    const intent = parseDeepLink(
      `${DEV}://transfer/${encodeURIComponent(b64)}?mode=pay&amount=5&unit=HOT`
    );
    expect(intent?.kind).toBe("transfer");
    expect(intent && Array.from(intent.dnaHash)).toEqual(Array.from(raw));
    if (intent?.kind !== "transfer") throw new Error("expected transfer intent");
    expect(intent.preload.mode).toBe("pay");
    expect(intent.preload.transfers).toEqual([{ amount: "5", unit: "HOT" }]);
  });

  it("parses a request link", () => {
    const intent = parseDeepLink(`${DEV}://transfer/${encodeURIComponent(b64)}?mode=request`);
    if (intent?.kind !== "transfer") throw new Error("expected transfer intent");
    expect(intent.preload.mode).toBe("request");
  });

  it("parses an open link", () => {
    const intent = parseDeepLink(`${DEV}://open/${encodeURIComponent(b64)}`);
    expect(intent?.kind).toBe("open");
    expect(intent && Array.from(intent.dnaHash)).toEqual(Array.from(raw));
  });

  it("refuses a link in another build's scheme", () => {
    expect(TESTNET).not.toBe(DEV);
    expect(parseDeepLink(`${TESTNET}://open/${encodeURIComponent(b64)}`)).toBeNull();
  });

  it("rejects a foreign scheme", () => {
    expect(parseDeepLink(`https://example.com/open/${encodeURIComponent(b64)}`)).toBeNull();
    // A near-miss prefix must not match (the scheme is anchored + exact).
    expect(parseDeepLink(`${DEV}-evil://open/${encodeURIComponent(b64)}`)).toBeNull();
  });

  it("rejects a transfer link missing the required mode", () => {
    expect(parseDeepLink(`${DEV}://transfer/${encodeURIComponent(b64)}`)).toBeNull();
  });

  it("rejects an unrecognized shape (no hash path segment)", () => {
    // `<action>` only, with no `/<hash>` segment: DEEP_LINK_RE fails to match, so
    // the `!match` guard returns null.
    expect(parseDeepLink(`${DEV}://open`)).toBeNull();
  });

  it("rejects a hash segment that cannot be decoded", () => {
    // A malformed percent-escape can't be URI-decoded, so `decodeURIComponent`
    // throws and the hash-decode try/catch returns null instead of propagating.
    expect(parseDeepLink(`${DEV}://open/%zz`)).toBeNull();
  });

  it("rejects an unknown action", () => {
    // Well-formed shape and a valid DNA hash, but the action is neither `open`
    // nor `transfer`, so parsing falls through to the unknown-action return.
    expect(parseDeepLink(`${DEV}://frobnicate/${encodeURIComponent(b64)}`)).toBeNull();
  });
});
