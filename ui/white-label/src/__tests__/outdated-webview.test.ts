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
  const errors: unknown[] = [];
  window.addEventListener("error", event => errors.push((event as ErrorEvent).error));
  new Function("window", "document", script)(window, window.document);
  if (runsBundle) new Function("globalThis", bundleRan)(window);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const notice = window.document.querySelector<HTMLElement>(
    '[data-testid="unyt-outdated-webview"]'
  );
  return { window, notice, errors };
}

const android = () => ({
  UnytWebViewUpdate: { open: vi.fn(), label: () => "Chrome", app: () => "Unyt Sandbox" },
});

describe("outdated-webview.js", () => {
  it("on a page whose bundle never ran, covers the app with how to update the WebView it names, clear of the bars", () => {
    const update = android().UnytWebViewUpdate;
    let insets = { top: 24, bottom: 48 };
    const { window, notice } = loadedPage({
      UnytWebViewUpdate: update,
      UnytSystemBars: { insets: () => JSON.stringify(insets) },
    });

    expect(notice!.textContent).toContain(
      "This phone's Chrome is too old. Update it from Google Play, then open Unyt Sandbox again."
    );
    const { position, zIndex } = window.getComputedStyle(notice!);
    expect({ position, zIndex }).toEqual({ position: "fixed", zIndex: "2147483647" });
    expect([notice!.style.paddingTop, notice!.style.paddingBottom]).toEqual(["48px", "72px"]);
    insets = { top: 0, bottom: 16 };
    window.dispatchEvent(new window.Event("unyt-system-bars"));
    expect([notice!.style.paddingTop, notice!.style.paddingBottom]).toEqual(["24px", "40px"]);

    notice!.querySelector<HTMLElement>('[data-testid="unyt-outdated-webview-update"]')!.click();
    expect(update.open).toHaveBeenCalledOnce();
  });

  it.each(USED)("on a page whose bundle ran, shows it when the WebView lacks %s", lacking => {
    expect(loadedPage(android(), true, lacking).notice).not.toBeNull();
  });

  it("shows nothing on a page whose bundle ran", () => {
    expect(loadedPage(android(), true).notice).toBeNull();
  });

  it("leaves the page alone outside the Android app, even in a browser that lacks what the bundle uses", () => {
    const { window, errors } = loadedPage({}, true, "structuredClone");

    expect(window.document.querySelector("style")).toBeNull();
    expect(errors).toEqual([]);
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
