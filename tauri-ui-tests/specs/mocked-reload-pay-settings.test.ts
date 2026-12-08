import {
  assertMockBuild,
  bootToAppShell,
  deepCallMethod,
  deepClickCssInHost,
  deepExistsTag,
  deepGetProp,
  deepHasTestid,
  deepHasText,
  deepSetProp,
  navigateTo,
  setUiMode,
  waitForTag,
  waitForTestid,
  waitForText,
} from "./helpers";

/**
 * In-shell persistence journeys on the REAL Tauri app + WebKitGTK (conductor mocked):
 *
 *  1. a Pay created in-shell (real <transfer-credits> validate + submit + zome-call
 *     queue; conductor round-trip mocked) genuinely lands in History,
 *  2. a page reload at the app shell re-lands at the app shell (the boot/re-connect
 *     path), with the created transaction still in History,
 *  3. Developer mode toggled through the real Settings switcher persists across the
 *     reload (agent-settings IndexedDB), so /admin stays reachable without re-unlock.
 *
 * Reload needs the mock conductor's in-memory "DHT" to survive like a real conductor's
 * data would — enabled per-spec via the localStorage `__unytMockPersist` flag (see
 * mock-conductor.ts § persistence); other specs keep fresh-per-session state.
 */

/** Reload the webview and wait for the app to re-land at the shell. */
async function reloadToAppShell(): Promise<void> {
  await browser.execute(() => window.location.reload());
  await browser.pause(2_000);
  await assertMockBuild(); // marker is re-set eagerly at module load on the new page
  await waitForTestid("unyt-app-shell", 120_000);
}

describe("Mocked reload + in-shell pay + settings persistence (real app, mocked conductor)", () => {
  before(async () => {
    await assertMockBuild();
    // Opt into mock-state persistence BEFORE any mutation, clearing stale snapshots
    // from earlier runs (same conductor profile ⇒ same localStorage).
    await browser.execute(() => {
      localStorage.removeItem("__unytMockConductorState");
      localStorage.setItem("__unytMockPersist", "1");
    });
    await bootToAppShell();
  });

  after(async () => {
    // Never leak persisted mock state into later sessions/specs.
    await browser.execute(() => {
      localStorage.removeItem("__unytMockConductorState");
      localStorage.removeItem("__unytMockPersist");
    });
  });

  it("creates a Pay in-shell and it appears in History", async () => {
    await navigateTo("transactions");
    await waitForTag("transactions-view");

    // A guaranteed-valid counterparty key, exposed by the mock build.
    const other: string = await browser.execute(
      () => (window as any).__UNYT_MOCK_AGENTS__?.other,
    );
    expect(typeof other).toBe("string");

    // Prefill via the component's public preload() (unit resolved by symbol from the
    // store's wizard-created units), then open the modal through transactions-view —
    // preload's skip-next-reset keeps the values, exactly as the deep-link flow does.
    const preloaded = await deepCallMethod("transfer-credits", "preload", {
      mode: "pay",
      to: other,
      note: "ui-test pay",
      transfers: [{ amount: "5", unit: "ZF" }],
    });
    void preloaded; // preload returns undefined; reaching the element is asserted below
    await deepSetProp("transactions-view", "_transferCreditsMode", "pay");
    expect(await deepSetProp("transactions-view", "_showTransferCredits", true)).toBe(true);
    await browser.pause(500);

    // The submit gate requires the counterparty agent-presence check, which needs a
    // real DHT lookup the mock doesn't model — flip the flag; validateForm still runs
    // the real pubkey validation on submit.
    await deepSetProp("transfer-credits", "counterpartyFound", true);
    await browser.pause(200);

    // Real submit: validateForm → createCommitment through the production zome-call
    // queue → the mock stores the commitment → transaction-created closes the modal.
    expect(await deepClickCssInHost("transfer-credits", "sl-button[submit]")).toBe(true);
    await browser.waitUntil(
      async () => !(await deepGetProp("transfer-credits", "isOpen")),
      {
        timeout: 30_000,
        interval: 500,
        timeoutMsg: "transfer-credits modal never closed after submit",
      },
    );

    // Same path in "request" mode: a Request (credit) through the real submit.
    await deepCallMethod("transfer-credits", "preload", {
      mode: "request",
      to: other,
      note: "ui-test request",
      transfers: [{ amount: "3", unit: "ZF" }],
    });
    await deepSetProp("transactions-view", "_transferCreditsMode", "request");
    await deepSetProp("transactions-view", "_showTransferCredits", true);
    await browser.pause(500);
    await deepSetProp("transfer-credits", "counterpartyFound", true);
    await browser.pause(200);
    expect(await deepClickCssInHost("transfer-credits", "sl-button[submit]")).toBe(true);
    await browser.waitUntil(
      async () => !(await deepGetProp("transfer-credits", "isOpen")),
      {
        timeout: 30_000,
        interval: 500,
        timeoutMsg: "transfer-credits modal never closed after the request submit",
      },
    );

    await navigateTo("history");
    await waitForTag("history-view");
    // The created Pay renders as a debit of 5 ZF (the wizard's base unit), the
    // Request as a credit of 3 ZF.
    await waitForText("-5", 60_000);
    await waitForText("3", 30_000);
    expect(await deepHasText("ZF")).toBe(true);
  });

  it("a page reload at the app shell re-lands at the app shell, data intact", async () => {
    await reloadToAppShell();
    expect(await deepHasTestid("unyt-app-shell")).toBe(true);

    // The in-shell Pay survived the reload (mock state persisted like real DHT data).
    await navigateTo("history");
    await waitForTag("history-view");
    await waitForText("-5", 60_000);
  });

  it("Developer mode set in Settings persists across a reload (admin stays reachable)", async () => {
    // Unlock Developer through the real Settings switcher (shared helper — same
    // path the navigation spec exercises).
    await setUiMode("Developer");

    // Reload: uiMode must come back from the agent-settings DB, no re-unlock. The
    // agent-settings signal is fetched lazily on first REACTIVE subscribe; after the
    // mock's fast reload that subscription can lag the render, so each poll also nudges
    // app-root to re-render (which re-subscribes → fetches). deepGetProp's read alone is
    // non-reactive and would not trigger it.
    await reloadToAppShell();
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => {
          const walk = (r: any, t: string): any => {
            if (r?.tagName?.toLowerCase() === t) return r;
            const k: any[] = r?.shadowRoot ? [...r.shadowRoot.children] : [];
            if (r?.children) k.push(...r.children);
            for (const c of k) {
              const h = walk(c, t);
              if (h) return h;
            }
            return null;
          };
          const app = walk(document.body, "app-root");
          if (app && typeof app.requestUpdate === "function") app.requestUpdate();
          return app ? Number(app.uiMode) : -1;
        })) === 2,
      {
        timeout: 30_000,
        interval: 1_000,
        timeoutMsg: "Developer uiMode did not persist across reload",
      },
    );
    await navigateTo("admin");
    await waitForTag("admin-view");
    expect(await deepExistsTag("admin-view")).toBe(true);
    expect(await deepGetProp("app-root", "currentRoute")).toBe("admin");
  });
});
