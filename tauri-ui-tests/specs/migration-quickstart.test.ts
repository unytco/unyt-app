import {
  activeScenario,
  assertMockBuild,
  deepCallMethod,
  deepClickTestid,
  deepHasTestid,
  deepHasText,
  deepSetProp,
  navigateTo,
  snap,
  waitForTag,
  waitForTestid,
  waitForText,
} from "./helpers";

/**
 * Migration QUICK-START: prove a migration flow can be exercised WITHOUT the ~8-step
 * onboarding wizard. A migration-* scenario, selected at LAUNCH via UNYT_MOCK_SCENARIO
 * (Rust forwards it to window.__unytMockScenario before the app entry runs), pre-seeds a
 * full app state, so the app boots straight into the situation under test — deliberately
 * never calls bootToAppShell.
 *
 * ONE mock binary serves every scenario (no per-scenario build); each launch picks one, so
 * each block runs only under its own scenario (read from the __unytMockScenarioActive marker
 * index.ts sets) and skips otherwise. This spec is deliberately OUT of the default `mocked-*`
 * suite (its filename has no `mocked-` prefix): those run against the same mock binary with no
 * scenario. Run one via `make tauri-test-mock-quickstart SCENARIO=migration-close|migration-open`,
 * or all via `make tauri-test-quickstart`.
 */

/** Open the join dialog on the picker and seed an invite (a Uint8Array DNA hash can't ride
 * JSON, so it's built in-page). Mirrors the mocked-migration join helpers. */
async function openJoinWithInvite(name: string): Promise<boolean> {
  return browser.execute(netName => {
    function deepFind(root: any, tag: string): any {
      if (!root) return null;
      if (root.tagName && root.tagName.toLowerCase() === tag) return root;
      const kids: any[] = root.shadowRoot ? [...root.shadowRoot.children] : [];
      if (root.children) kids.push(...root.children);
      for (const k of kids) {
        const hit = deepFind(k, tag);
        if (hit) return hit;
      }
      return null;
    }
    const dashboard = deepFind(document.body, "network-dashboard");
    if (!dashboard) return false;
    dashboard._showJoinDialog = true;
    dashboard.requestUpdate();
    const dialog = deepFind(dashboard, "network-join-dialog");
    if (!dialog) return false;
    const dnaHash = new Uint8Array(39);
    dnaHash.set([0x84, 0x2d, 0x24], 0);
    dnaHash[38] = 42;
    dialog._decoded = {
      originalDnaHash: dnaHash,
      name: netName,
      networkSeed: "quickstart-seed",
      properties: {},
      joiningServiceUrl: "https://join.invalid",
    };
    dialog._code = "quickstart-invite-code";
    dialog._phase = "form";
    dialog.requestUpdate();
    return true;
  }, name);
}

describe("Migration quick-start (auto-enter scenario, no onboarding)", () => {
  // ── CLOSE: the migration-close scenario boots into a network with the banner ──
  describe("close: run the close ceremony straight from the update banner", () => {
    before(async function () {
      await assertMockBuild();
      if ((await activeScenario()) !== "migration-close") this.skip();
      // No bootToAppShell — the scenario auto-entered a populated network.
      await waitForTestid("unyt-app-shell", 60_000);
    });

    it("banner → modal → wizard → Begin → close → the migrated (W6b) state", async () => {
      // Launch-time detection lands the undismissable banner with zero onboarding.
      await waitForTestid("unyt-update-banner", 60_000);
      // The banner's Migrate opens the update MODAL; its "Start migration" hands
      // off to the wizard ceremony.
      expect(await deepClickTestid("unyt-update-migrate")).toBe(true);
      await waitForTestid("unyt-update-modal-start-migration", 30_000);
      expect(await deepClickTestid("unyt-update-modal-start-migration")).toBe(true);
      await waitForTag("migration-wizard", 30_000);

      expect(await deepClickTestid("unyt-migration-begin")).toBe(true);
      // Single network + the mock's notaries approve by default → one close → done.
      await waitForTestid("unyt-migration-close-network", 60_000);
      // The mock network defines two units, so this is where a multi-unit balance renders.
      expect(await deepHasText("1,250.75 ZF")).toBe(true);
      expect(await deepHasText("480 HOT")).toBe(true);
      await snap("w3-closing-review-two-units");
      expect(await deepClickTestid("unyt-migration-close-network")).toBe(true);
      await waitForTestid("unyt-migration-done", 90_000);
      expect(await deepHasTestid("unyt-migration-download")).toBe(true);
      // W6 is permanent and unreachable once Done is pressed. A single line can't carry
      // every balance, so it always shows the base unit plus a fixed-width count of the
      // rest — never the full list. Asserted before the snap so the frame cannot go stale.
      expect(
        await deepHasText(
          "closed, 1,250.75 ZF and 1 other unit balance ready to restore in the new version"
        )
      ).toBe(true);
      await snap("w6-done-rail-two-units");
    });
  });

  // ── OPEN: the migration-open scenario starts at the picker with a predecessor ──
  describe("open: join detects a restorable predecessor from the picker", () => {
    before(async function () {
      await assertMockBuild();
      if ((await activeScenario()) !== "migration-open") this.skip();
      // A "-open" scenario intentionally starts at the picker (no auto-enter).
      await waitForTag("network-dashboard", 60_000);
    });

    // Scope note: the mock faithfully covers the open-side DETECTION — driving the
    // pre-install migration check (migrationOptions → the /v1/migrate router) through the
    // real dialog flow to the W8 "restore your account?" decision. It stops at the offer on
    // purpose: actually applying a restore installs a successor DNA and runs its `init` to
    // open the migrated chain — real-Holochain behaviour the migration-at-init sweettests
    // own. The mock's migrate package is a decision-time placeholder (the real
    // install_network_app rejects it as non-install-shaped), so "completing" it here would
    // assert only that the mock echoes what it was seeded with, not that a migration works.
    it("join → pre-install check finds the prior account → the W8 restore offer", async () => {
      expect(await openJoinWithInvite("quickstart-net")).toBe(true);
      await waitForTag("network-join-dialog");
      // Submit drives the REAL check: migrationOptions finds a predecessor + /v1/migrate
      // answers "found", so the dialog classifies the join as restorable and renders W8.
      expect(await deepClickTestid("unyt-join-submit")).toBe(true);
      await waitForTestid("unyt-join-restore", 30_000);
      expect(await deepHasText("We found your previous account")).toBe(true);
      // The offer is fully rendered + actionable (the restore path is wired to this button;
      // exercising the install itself is sweettest territory — see the scope note above).
      expect(await deepHasTestid("unyt-join-restore-confirm")).toBe(true);
    });
  });

  // ── PAUSED: a pending migration takes the external-service actions away, and an
  //    unresolvable watch entry blocks the gate. The gallery for both. ──
  describe("paused: the external-service modals + the blocked migration gate", () => {
    before(async function () {
      await assertMockBuild();
      if ((await activeScenario()) !== "migration-paused") this.skip();
      await waitForTestid("unyt-app-shell", 60_000);
      await waitForTestid("unyt-update-banner", 60_000);
    });

    it("swap + both bridge transfers show the pause; the watch row is clearable; the gate explains itself", async () => {
      // ── The three EXTERNAL-SERVICE modals: each opens onto the pause, not its form.
      // Opened through the view's own handlers (the same entry points the buttons use).
      for (const [method, beat, closedText] of [
        ["_handleSwap", "pause-swap", "The HOT Reserve has closed its chain and migrated."],
        [
          "_handleTransferOut",
          "pause-transfer-out",
          "The bridge agent has closed its chain on this version.",
        ],
        [
          "_handleTransferIn",
          "pause-transfer-in",
          "The bridge agent has closed its chain on this version.",
        ],
      ] as const) {
        await deepCallMethod("transactions-view", method);
        await waitForTestid("unyt-migration-paused", 20_000);
        expect(await deepHasText("App Migration in Progress")).toBe(true);
        expect(await deepHasText(closedText)).toBe(true);
        expect(await deepHasTestid("unyt-migration-paused-migrate")).toBe(true);
        // The testid lands mid-fade, so the snap needs the open transition to settle.
        await browser.pause(500);
        await snap(beat);
        // Close via the modal's own dismiss so the next one opens clean.
        await deepSetProp("transactions-view", "_showSwapModal", false);
        await deepSetProp("transactions-view", "_showTransferOutModal", false);
        await deepSetProp("transactions-view", "_showTransferInModal", false);
        await browser.pause(300);
      }

      // ── The watch row that cannot resolve: visible, labelled, and carrying its unwatch.
      await deepSetProp("transactions-view", "_showWatchedV2", true);
      await deepCallMethod("watch-table-v2", "refreshAll");
      await waitForText("Details unavailable", 20_000);
      await snap("watch-details-unavailable");

      // ── The gate, from inside the network: that row is why migration is blocked.
      expect(await deepClickTestid("unyt-update-migrate")).toBe(true);
      await waitForTestid("unyt-update-modal-start-migration", 30_000);
      expect(await deepClickTestid("unyt-update-modal-start-migration")).toBe(true);
      await waitForTestid("unyt-update-modal-unresolved", 30_000);
      expect(await deepHasText("unwatch everything else in your Watch list")).toBe(true);
      await snap("blocked-unresolved");
      await deepCallMethod("app-root", "_closeUpdateModal");

      // ── The same funnel from the app-LESS dashboard: it cannot check readiness there,
      //    so it asks the user into a network instead of hanging.
      await navigateTo("apps");
      await waitForTestid("unyt-home-dashboard", 30_000);
      expect(await deepClickTestid("unyt-update-migrate")).toBe(true);
      await waitForTestid("unyt-update-modal-start-migration", 30_000);
      expect(await deepClickTestid("unyt-update-modal-start-migration")).toBe(true);
      await waitForTestid("unyt-update-modal-open-app", 30_000);
      expect(await deepHasText("Open your value network first")).toBe(true);
      await snap("dashboard-open-app-gate");
    });
  });

  // ── CLEAR-WATCH: the gate's other blocking beat — everything watched is COMPLETE, so
  //    it is safe housekeeping rather than pending work. ──
  describe("clear-watch: the gate's safe-housekeeping message", () => {
    before(async function () {
      await assertMockBuild();
      if ((await activeScenario()) !== "migration-clear-watch") this.skip();
      await waitForTestid("unyt-app-shell", 60_000);
      await waitForTestid("unyt-update-banner", 60_000);
    });

    it("a completed watch list blocks with the unwatch-everything message", async () => {
      expect(await deepClickTestid("unyt-update-migrate")).toBe(true);
      await waitForTestid("unyt-update-modal-start-migration", 30_000);
      expect(await deepClickTestid("unyt-update-modal-start-migration")).toBe(true);
      await waitForTestid("unyt-update-modal-clear-watch", 30_000);
      expect(await deepHasText("Unwatch every item left in your Watch list")).toBe(true);
      await snap("blocked-clear-watch");
    });
  });
});
