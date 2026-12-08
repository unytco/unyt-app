import {
  assertMockBuild,
  bootToAppShell,
  deepClickCssInHost,
  deepDescendantCount,
  deepExistsTag,
  deepGetProp,
  deepHasTestid,
  navigateTo,
  setUiMode,
  waitForTag,
} from "./helpers";

/**
 * In-shell navigation on the REAL Tauri app + WebKitGTK (conductor mocked). Boots a
 * fresh progenitor into the app shell via `bootToAppShell()`, then drives the main
 * in-shell routes and asserts each destination view actually renders.
 *
 * Navigation mechanics (from `router.ts` + `navigation-bar.ts`): the app uses
 * `page({ hashbang: true })`, and the nav tabs call `page('/<tab>')`. We drive the
 * router the same way the tabs do — by setting `location.hash = '#!/<route>'` — which
 * dispatches `unyt-route-to` and flips `app-root.currentRoute`. We ALSO exercise a real
 * nav-tab click (Home) to prove the visible nav element routes, not just the router.
 *
 * Route → view (router.ts `appRender`):
 *   transactions → <transactions-view>   (Home / "Dashboard" tab)
 *   history      → <history-view>         (no tab; reached via router/deep link)
 *   admin        → <admin-view>           (Networks tab; needs Developer uiMode)
 *   settings     → <settings-dialog>      (opened via the nav settings button event)
 */

describe("Mocked navigation: drive the in-shell routes (real app, mocked conductor)", () => {
  before(async () => {
    await assertMockBuild();
    await bootToAppShell();
  });

  it("renders <transactions-view> incl. the actionable repeat()-with-items (B28)", async () => {
    // Fresh boot lands on the default `transactions` (Home) route.
    await navigateTo("transactions");
    await waitForTag("transactions-view");
    expect(await deepExistsTag("transactions-view")).toBe(true);
    expect(await deepGetProp("app-root", "currentRoute")).toBe("transactions");

    // B28 is a lit-html `repeat()` directive crash that only fires on the repeat-WITH-items
    // path. The mock seeds one actionable Commitment via get_history, so the action table
    // takes the `repeat(visibleActionableItems)` branch (not the empty-state row). We probe
    // (1) that the view didn't blank — a repeat-directive throw aborts the SignalWatcher
    // render and collapses the shadow tree to ~0 descendants — and (2) that the actionable
    // row actually rendered, proving the repeat ran with an item (the exact B28 path).
    const probe = await browser.execute(() => {
      const walk = function* (r: any): any {
        for (const e of r.querySelectorAll("*")) {
          yield e;
          if (e.shadowRoot) yield* walk(e.shadowRoot);
        }
      };
      for (const e of walk(document)) {
        if (e.tagName?.toLowerCase() === "transactions-view") {
          const root = e.shadowRoot || e;
          const content = root.querySelector("#actionable-content");
          const text = (root.textContent || "").replace(/\s+/g, " ").trim();
          return {
            descendants: root.querySelectorAll("*").length,
            actionRows: content ? content.querySelectorAll("tr").length : 0,
            actionButtons: content ? content.querySelectorAll("sl-button, button").length : 0,
            sample: text.slice(0, 120),
          };
        }
      }
      return { descendants: 0, actionRows: 0, actionButtons: 0, sample: "" };
    });
    console.log("[B28-probe] transactions-view render:", JSON.stringify(probe));

    // (1) Didn't blank — rules out a B28 directive error collapsing the render.
    expect(probe.descendants).toBeGreaterThan(20);
    // (2) The seeded actionable Commitment rendered a row via repeat() — the path B28 lives
    // on. If the directive bug were live, the render would throw and this would be 0.
    expect(probe.actionRows).toBeGreaterThan(0);
  });

  it("navigates to History and renders <history-view> with content", async () => {
    await navigateTo("history");
    await waitForTag("history-view");
    expect(await deepExistsTag("history-view")).toBe(true);
    // Richness: a real render populates the view (table header / empty-state row), not
    // just the host element — a crashed/blank render would leave ~0 descendants.
    expect(await deepDescendantCount("history-view")).toBeGreaterThan(10);
  });

  it("returns to Home via the real nav tab and renders <transactions-view>", async () => {
    // Go somewhere else first so the Home click is a genuine route change.
    await navigateTo("history");
    // The Home tab text is the `home` copy key ("Dashboard"); click the first
    // `.tab` div inside the nav bar regardless of copy/locale.
    expect(await deepClickCssInHost("navigation-bar", ".tabs .tab")).toBe(true);
    await browser.waitUntil(
      async () =>
        (await deepGetProp("app-root", "currentRoute")) === "transactions",
      {
        timeout: 20_000,
        interval: 500,
        timeoutMsg: "Home nav tab did not route to transactions",
      },
    );
    await waitForTag("transactions-view");
    expect(await deepExistsTag("transactions-view")).toBe(true);
  });

  it("opens Settings (nav settings button) and renders an open <settings-dialog>", async () => {
    // The nav bar's settings button dispatches `open-settings`, which app-root maps to
    // isSettingsOpen → <settings-dialog isOpen>. Click the visible button rather than
    // synthesizing the event, to prove the nav surface wires it up.
    expect(await deepClickCssInHost("navigation-bar", ".settings-button")).toBe(
      true,
    );
    await browser.waitUntil(
      async () => Boolean(await deepGetProp("settings-dialog", "isOpen")),
      {
        timeout: 20_000,
        interval: 500,
        timeoutMsg: "settings-dialog never opened",
      },
    );
    // Dialog is open AND rendered live content (tabs + the active panel), not just the
    // host element — assert richness rather than the default `_activeTab` field, which is
    // a mock-independent initializer the click never exercised.
    expect(await deepExistsTag("settings-dialog")).toBe(true);
    expect(await deepDescendantCount("settings-dialog")).toBeGreaterThan(15);
  });

  it("unlocks Developer mode in Settings, then navigates to Networks and renders <admin-view>", async () => {
    // The `admin` route is access-gated to Developer features (app-element.updated()
    // redirects a Basic user off `/admin`). setUiMode drives the REAL
    // Settings switcher (writes the agent-settings DB; the store signal propagates to
    // app-root) — the genuine path, not a back door. The dialog is already open from
    // the previous test; the helper handles both.
    await setUiMode("Developer");

    await navigateTo("admin");
    await waitForTag("admin-view");
    expect(await deepExistsTag("admin-view")).toBe(true);
    // Still inside the app shell (not bounced back to Home by the access guard).
    expect(await deepGetProp("app-root", "currentRoute")).toBe("admin");
    expect(await deepHasTestid("unyt-app-shell")).toBe(true);
  });
});
