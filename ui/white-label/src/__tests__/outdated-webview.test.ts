import { describe, it, expect, vi } from "vitest";
import { transformSync } from "esbuild";
import { Window as HappyWindow } from "happy-dom";

const files = (import.meta as any).glob(
  ["../../public/outdated-webview.js", "../../*.html", "../*.ts"],
  { eager: true, query: "?raw", import: "default" }
) as Record<string, string>;
const script = files["../../public/outdated-webview.js"]!;
const bundleRan = transformSync(files["../bundle-ran.ts"]!, { loader: "ts" }).code;

const CSS_USED = [
  "selector(:has(*))",
  "(container-type: inline-size)",
  "(translate: 0)",
  "(rotate: 0deg)",
  "(scale: 1)",
];
const USED = [
  "structuredClone",
  "AbortSignal.timeout",
  "String.prototype.replaceAll",
  "Element.prototype.getAnimations",
  "Element.prototype.replaceChildren",
  "Animation.prototype.finished",
  ...CSS_USED,
];

/** A WebView that has everything the bundle uses, apart from `lacking`. */
function engine(lacking?: string) {
  const has = (feature: string) => feature !== lacking;
  const fn = (feature: string) => (has(feature) ? () => {} : undefined);
  return {
    structuredClone: fn("structuredClone"),
    AbortSignal: { timeout: fn("AbortSignal.timeout") },
    String: { prototype: { replaceAll: fn("String.prototype.replaceAll") } },
    Element: {
      prototype: {
        getAnimations: fn("Element.prototype.getAnimations"),
        replaceChildren: fn("Element.prototype.replaceChildren"),
      },
    },
    Animation: { prototype: has("Animation.prototype.finished") ? { finished: null } : {} },
    CSS: { supports: (condition: string) => CSS_USED.includes(condition) && has(condition) },
  };
}

function loadedPage(globals: Record<string, unknown>, runsBundle = false, lacking?: string) {
  const window = new HappyWindow() as unknown as Window & typeof globalThis;
  for (const [name, value] of Object.entries({ ...engine(lacking), ...globals })) {
    Object.defineProperty(window, name, { value, configurable: true });
  }
  new Function("window", "document", script)(window, window.document);
  if (runsBundle) new Function("globalThis", bundleRan)(window);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const notice = window.document.querySelector<HTMLElement>(
    '[data-testid="unyt-outdated-webview"]'
  );
  return { window, notice };
}

const android = () => ({ UnytWebViewUpdate: { open: vi.fn(), label: () => "Chrome" } });

describe("outdated-webview.js", () => {
  it("on a page whose bundle never ran, says how to update the WebView it names, clear of the bars", () => {
    const open = vi.fn();
    let insets = { top: 24, bottom: 48 };
    const { window, notice } = loadedPage({
      UnytWebViewUpdate: { open, label: () => "Chrome" },
      UnytSystemBars: { insets: () => JSON.stringify(insets) },
    });

    expect(notice!.textContent).toContain(
      "This phone's Chrome is too old. Update it from Google Play, then open Unyt again."
    );
    expect([notice!.style.paddingTop, notice!.style.paddingBottom]).toEqual(["48px", "72px"]);
    insets = { top: 0, bottom: 16 };
    window.dispatchEvent(new window.Event("unyt-system-bars"));
    expect([notice!.style.paddingTop, notice!.style.paddingBottom]).toEqual(["24px", "40px"]);

    notice!.querySelector<HTMLElement>('[data-testid="unyt-outdated-webview-update"]')!.click();
    expect(open).toHaveBeenCalledOnce();
  });

  it.each(USED)("on a page whose bundle ran, shows it when the WebView lacks %s", lacking => {
    expect(loadedPage(android(), true, lacking).notice).not.toBeNull();
  });

  it.each([
    ["a page whose bundle ran", android(), true],
    ["a page outside the Android app", {}, false],
  ])("shows nothing on %s", (_page, globals, runsBundle) => {
    expect(loadedPage(globals, runsBundle).notice).toBeNull();
  });

  it("is ES5 syntax, which every WebView too old for the bundle parses", () => {
    const lowered = (target: string) => transformSync(script, { target, loader: "js" }).code;
    expect(lowered("es5")).toBe(lowered("esnext"));
  });

  it.each(["index.html", "splashscreen.html"])(
    "%s loads it, and its entry marks the bundle as run before anything else",
    page => {
      const html = files[`../../${page}`]!;
      expect(html).toContain('<script defer src="/outdated-webview.js"></script>');
      const entry = html.match(/<script type="module" src="\/src\/(\w+\.ts)">/)![1];
      expect(files[`../${entry}`]!.split("\n")[0]).toBe('import "./bundle-ran";');
    }
  );
});
