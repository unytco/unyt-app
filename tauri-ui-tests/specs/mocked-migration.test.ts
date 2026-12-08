import {
  assertMockBuild,
  bootToAppShell,
  clearMigrationState,
  deepCallMethod,
  deepClickCssInHost,
  deepClickTestid,
  deepClickText,
  deepGetProp,
  deepHasTestid,
  deepHasText,
  deepSetProp,
  setMigrationControl,
  shotsEnabled,
  snap,
  waitForTag,
  waitForTestid,
  waitForText,
} from "./helpers";

/**
 * Migration journeys rendered IN-CONTEXT inside the running shell (real Tauri app +
 * WebKitGTK, conductor mocked), driving the REAL flows — not just the empty-state.
 *
 * Both mock layers are exercised (mock-conductor.ts):
 *   - zome layer: prepare_closing_summary / request_close_check (scripted via
 *     window.__unytMockMigration.checkScript, incl. "hang" → timeout → substitute) /
 *     close_agent_chain / get_migration_close_state / verify_if_migrated (the
 *     restore's init-driving probe; a too-early install is scripted via
 *     window.__unytMockMigration.gdNotInEffectCalls). The restore package now rides
 *     install_app as init_properties, so there is no post-install migration_init.
 *   - router fetch layer: /v1/update-check (upgrade by default → the all-networks
 *     banner gate opens), /v1/migration-options (predecessor opt-in), /v1/migrate
 *     (found / not_found / late-found via migrateFoundAfter / transient).
 *
 * ORDER MATTERS: the close journey flips the app into migration mode (browse-only,
 * permanent — by design there is no unlock), so it runs LAST; the join specs run
 * before it (a locked app blocks joining).
 */

async function navigateTo(route: string): Promise<void> {
  await browser.execute((r) => {
    window.location.hash = `#!/${r}`;
  }, route);
  await browser.waitUntil(
    async () =>
      (await browser.execute(() => {
        const root = document.querySelector("app-root") as any;
        return root?.currentRoute;
      })) === route,
    {
      timeout: 20_000,
      interval: 500,
      timeoutMsg: `app-root never routed to "${route}"`,
    }
  );
}

/** Open the join dialog on the (home) network-dashboard. The visible entry
 * point depends on layout (FAB menu with networks, action button without), so
 * set the dialog flag directly — the dialog itself is what's under test. */
async function openJoinDialog(): Promise<boolean> {
  return browser.execute(() => {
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
    // Reset the pane a previous spec left on screen; the user-equivalent is
    // closing and reopening the dialog. Every spec lets its join settle first,
    // so no attempt is in flight here.
    const dialog = deepFind(dashboard, "network-join-dialog");
    if (dialog) {
      dialog._phase = "form";
      dialog._migration = "idle";
      dialog._forkNotice = "";
      dialog._error = "";
      dialog.requestUpdate();
    }
    return true;
  });
}

/** True once the join dialog has left its W8 resting state for the install
 * path (submitting, the auth phase, or an install error) — the observable
 * "the join/install was attempted" signal, independent of how fast the
 * unreachable mock joining service fails. */
async function joinAttemptStarted(): Promise<boolean> {
  return browser.execute(() => {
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
    const dialog = deepFind(document.body, "network-join-dialog");
    if (!dialog) return false;
    // Submitting / the auth phase / landed back on the decision card with an
    // install-failure notice — all mean "the install path ran".
    return (
      dialog._isSubmitting === true || dialog._phase === "joining" || dialog._forkNotice !== ""
    );
  });
}

/** Hand the join dialog a decoded invite directly (the real code is msgpack+b64;
 * its decoded form holds a Uint8Array, which can't ride JSON through deepSetProp). */
async function seedJoinDialogInvite(name: string): Promise<boolean> {
  return browser.execute((netName) => {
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
    const dialog = deepFind(document.body, "network-join-dialog");
    if (!dialog) return false;
    const dnaHash = new Uint8Array(39);
    dnaHash.set([0x84, 0x2d, 0x24], 0);
    dnaHash[38] = 42;
    dialog._decoded = {
      originalDnaHash: dnaHash,
      name: netName,
      networkSeed: "e2e-seed",
      properties: {},
      joiningServiceUrl: "https://join.invalid",
    };
    dialog._code = "e2e-invite-code";
    dialog.requestUpdate();
    return true;
  }, name);
}

/** Read derived run state off the wizard modal (statuses live on the element;
 * transient rows unmount with their pane, so DOM text alone can't be polled). */
async function wizardState(
  key: "runCount" | "closedCount" | "failedCount" | "anyReplacedRow" | "mentionsSkip"
): Promise<number | boolean | null> {
  return browser.execute((k) => {
    function deepFind(root: any, tag: string): any {
      if (!root) return null;
      if (root.tagName && root.tagName.toLowerCase() === tag) return root;
      const kids: any[] = root.shadowRoot ? [...root.shadowRoot.children] : [];
      if (root.children) kids.push(...root.children);
      for (const c of kids) {
        const hit = deepFind(c, tag);
        if (hit) return hit;
      }
      return null;
    }
    const w = deepFind(document.body, "migration-wizard");
    if (!w) return null;
    switch (k) {
      case "runCount":
        return w.runs?.length ?? 0;
      case "closedCount":
        return w.runs?.filter((r: any) => r.status === "closed").length ?? 0;
      case "failedCount":
        return w.runs?.filter((r: any) => r.status === "failed").length ?? 0;
      case "anyReplacedRow":
        return (
          w.runs?.some((r: any) => r.rows?.some((x: any) => x.status === "replaced")) === true
        );
      case "mentionsSkip":
        return /skip/i.test(w.shadowRoot?.textContent ?? "");
      default:
        return null;
    }
  }, key);
}

describe("Mocked migration journeys in-context (real app, mocked conductor)", () => {
  before(async () => {
    await assertMockBuild();
    if (await clearMigrationState()) {
      // A stale persisted snapshot was already restored at module load —
      // reload so the app boots from genuinely fresh mock state.
      await browser.execute(() => window.location.reload());
      await browser.pause(2_000);
      await assertMockBuild();
    }
    await bootToAppShell();
  });

  after(async () => {
    await clearMigrationState();
  });

  // ── W1: detection banner — pinned, undismissable, on every screen ──────────

  it("shows the undismissable update banner once detection lands, on every screen", async () => {
    // update-check offers an upgrade for every (one) installed network → the
    // all-or-nothing gate opens. Detection is async (launch check).
    await waitForTestid("unyt-update-banner", 60_000);
    // The warning against transacting rides the update banner as a second, stacked banner.
    expect(await deepHasTestid("unyt-update-banner-warning")).toBe(true);
    await snap("w1-update-banner");

    // No dismiss affordance anywhere on the banner (migration is mandatory).
    expect(await deepHasText("Dismiss")).toBe(false);

    // Pinned above the navigation bar on every screen — survives route changes.
    await navigateTo("history");
    expect(await deepHasTestid("unyt-update-banner")).toBe(true);
    // navigateTo returns as soon as app-root's route flips, well before the rows and the fade land.
    await browser.waitUntil(
      async () =>
        (((await deepGetProp("history-table-v2", "allTransactions")) as unknown[]) ?? []).length >
        0,
      {
        timeout: 30_000,
        interval: 500,
        timeoutMsg: "the history route never loaded its transactions",
      }
    );
    await browser.pause(600);
    await snap("w1-banner-on-history");
    await navigateTo("transactions");
    expect(await deepHasTestid("unyt-update-banner")).toBe(true);
  });

  // ── W8/W9: migration-aware join (BEFORE the close journey locks the app) ───

  it("join W9→W8: not-found forks, retry finds late, nothing installs until the user chooses", async () => {
    // The router knows a predecessor for the target DNA; the first /v1/migrate
    // answers no_close_found (record not propagated yet), later calls find it.
    await setMigrationControl({ predecessor: true, migrateFoundAfter: 1 });
    await browser.execute(() => {
      (window as any).__unytMockMigrateCalls = 0;
    });

    // Home dashboard hosts the join entry point.
    await deepCallMethod("app-root", "_goToHome");
    await waitForTag("network-dashboard");

    // Before opening the join dialog, capture the home-dashboard network card: the
    // share control pinned to the card's bottom-right + the copy icon beside the
    // network seed (the app-card surface), each card badged for the pending update.
    await browser.pause(500);
    await snap("dashboard-app-card-share-copy");

    expect(await openJoinDialog()).toBe(true);
    await waitForTag("network-join-dialog");
    expect(await seedJoinDialogInvite("e2e-net")).toBe(true);

    await snap("join-dialog-invite");

    // Join → pre-install check → definitive not-found → the W9 fork.
    expect(await deepClickTestid("unyt-join-submit")).toBe(true);
    await waitForTestid("unyt-join-fork", 30_000);
    expect(await deepHasText("Are you new here")).toBe(true);
    await snap("w9-new-vs-migrating-fork");

    // "I'm migrating, check again" → the record has appeared → W8 restore offer.
    expect(await deepClickTestid("unyt-join-recheck")).toBe(true);
    await waitForTestid("unyt-join-restore", 30_000);
    expect(await deepHasText("We found your previous account")).toBe(true);
    expect(await deepHasText("Complete migration")).toBe(true);
    // The mock package's balance is rendered for confirmation.
    expect(await deepHasText("10")).toBe(true);
    await snap("w8-restore-offer");

    // Until the user confirms, the dialog rests on W8 with no install activity.
    expect(await joinAttemptStarted()).toBe(false);

    // Only NOW does confirming attempt the install (the mock build's joining
    // service is unreachable, so it can't complete — the observable signal is
    // the dialog leaving its resting state for the install path).
    expect(await deepClickTestid("unyt-join-restore-confirm")).toBe(true);
    await browser.waitUntil(joinAttemptStarted, {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: "confirming W8 never attempted the join/install",
    });
    await snap("w8-restore-confirmed-install-attempt");

    // The unreachable joining service fails the attempt; let it settle here so it
    // cannot land on the next spec's screen.
    await waitForText("Couldn't complete the migration join", 60_000);
    expect(await deepGetProp("network-join-dialog", "_isSubmitting")).toBe(false);
  });

  it("join: a transient failure lands on the decision card with a cause notice, retry recovers", async () => {
    // NB: `undefined` is dropped by WebDriver's JSON serialization and would
    // leave the previous spec's migrateFoundAfter in place — null survives.
    await setMigrationControl({ predecessor: true, migrateFoundAfter: null, migrate: "transient" });

    // The previous spec's failed install attempt lands on the decision card —
    // reopen/reset the dialog, re-seed, submit again.
    expect(await openJoinDialog()).toBe(true);
    expect(await seedJoinDialogInvite("e2e-net-2")).toBe(true);
    expect(await deepClickTestid("unyt-join-submit")).toBe(true);

    // The decision card, with the SERVICE-TROUBLE cause line (the user is not
    // locked out — both paths remain) — never the plain no-record message.
    await waitForText("Couldn't retrieve your migration info", 30_000);
    expect(await deepHasText("No migration record found")).toBe(false);
    await snap("join-transient-cause-on-decision-card");

    // Service recovers → "check again" doubles as the retry → the W8 offer.
    await setMigrationControl({ migrate: "found" });
    expect(await deepClickTestid("unyt-join-recheck")).toBe(true);
    await waitForTestid("unyt-join-restore", 30_000);
    await snap("join-recovered-restore-offer");

    // Leave the dialog clean for the next join test.
    expect(await deepClickText("Cancel")).toBe(true);
  });

  it("join: a warranted predecessor lands on a TERMINAL card — join-fresh only, no migrate path", async () => {
    // The predecessor chain carries a warrant, so it can never be migrated: the
    // router answers 422 `warranted` and the dialog shows its own amber terminal
    // card — only "join fresh", NO "check again" / migrate affordance.
    await setMigrationControl({ predecessor: true, migrateFoundAfter: null, migrate: "warranted" });

    expect(await openJoinDialog()).toBe(true);
    expect(await seedJoinDialogInvite("e2e-net-3")).toBe(true);
    expect(await deepClickTestid("unyt-join-submit")).toBe(true);

    await waitForTestid("unyt-join-warranted", 30_000);
    expect(await deepHasText("warranted and can't be migrated")).toBe(true);
    // Terminal: the migrate/re-check affordance is absent; only join-fresh remains.
    expect(await deepHasTestid("unyt-join-warranted-fresh")).toBe(true);
    expect(await deepHasTestid("unyt-join-recheck")).toBe(false);
    await snap("join-warranted-terminal");

    // The terminal warranted card offers only "Join fresh" — no in-body Cancel. Close
    // the dialog deterministically (set the dashboard's dialog flag directly, the same
    // seam openJoinDialog opens it with) so the close journey below starts clean; a
    // stranded-open dialog blocks the create-network gesture.
    await browser.execute(() => {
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
      if (dashboard) {
        dashboard._showJoinDialog = false;
        dashboard.requestUpdate();
      }
    });
    await browser.waitUntil(async () => !(await deepHasTestid("unyt-join-warranted")), {
      timeout: 5_000,
      interval: 250,
      timeoutMsg: "warranted terminal card never dismissed",
    });
  });

  // ── W1→W6b: the close journey — runs LAST (locks the app permanently) ──────
  //
  // The full multi-network story, including the failure + relaunch arc:
  //   create a 2nd network → Begin → network A closes (with a timed-out notary
  //   substituted mid-ceremony) → network B's ceremony FAILS (all notaries
  //   unreachable) → the rail says which network is closed and which still
  //   needs closing → relaunch (page reload) → the wizard auto-reopens with
  //   statuses re-derived from chain state → retry B → done → W6b.

  it("close journey: substitution, one network fails, relaunch resumes, retry completes → W6b", async () => {
    // The mock conductor's per-network close state must survive the reload
    // (like a real chain would) — opt into mock persistence BEFORE closing.
    await browser.execute(() => {
      localStorage.setItem("__unytMockPersist", "1");
    });

    // A second network, so closed-vs-open is visible per network.
    await deepCallMethod("app-root", "_goToHome");
    await waitForTag("network-dashboard");
    await browser.execute(() => {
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
      dashboard._showCreateDialog = true;
      dashboard.requestUpdate();
    });
    await waitForTag("network-create-dialog");
    await browser.keys(["Control", "Shift", "l"]);
    await browser.pause(300);
    if (await deepHasText("Feature Coming Soon")) {
      await deepSetProp("network-create-dialog", "_unlocked", true);
      await browser.pause(200);
    }
    await deepSetProp("network-create-dialog", "_name", "Second Net");
    await browser.pause(200);
    expect(await deepClickCssInHost("network-create-dialog", "button.btn.primary")).toBe(true);
    // The new network installs and the shell switches into it.
    await waitForTestid("unyt-app-shell", 120_000);

    // Network A's ceremony: the FIRST contacted notary hangs → substituted;
    // the substitute + the other notary approve (M=2 of N=3, mock default).
    const checkDelay = shotsEnabled() ? 6_000 : 0;
    await setMigrationControl({
      policy: { perRequestTimeoutMs: shotsEnabled() ? 10_000 : 4_000 },
      checkScript: [
        "hang",
        { delayMs: checkDelay, response: "Approved" },
        { delayMs: checkDelay, response: "Approved" },
      ],
    });

    // Enter the ceremony the way the user does: the banner's Migrate button opens
    // the update MODAL (the migration detail view), and the modal's "Start
    // migration" hands off to the wizard ceremony. The wizard mounts over the home
    // dashboard (the network cards stay visible behind it).
    await waitForTestid("unyt-update-banner", 90_000);
    expect(await deepClickTestid("unyt-update-migrate")).toBe(true);
    await waitForTestid("unyt-update-modal-start-migration", 30_000);
    expect(await deepClickTestid("unyt-update-modal-start-migration")).toBe(true);
    await waitForTag("migration-wizard");
    await browser.waitUntil(
      async () => !(await deepHasText("No migration is available right now")),
      {
        timeout: 60_000,
        interval: 2_000,
        timeoutMsg: "close wizard never showed the pending networks from the migration-service",
      }
    );

    // W2 intro: both networks listed, no skip control anywhere IN THE WIZARD
    // (other shell components may legitimately say "skip"), Begin present.
    expect(await deepHasText("read-only")).toBe(true);
    expect(await wizardState("mentionsSkip")).toBe(false);
    expect(await wizardState("runCount")).toBe(2);
    await snap("w2-ceremony-intro-two-networks");

    expect(await deepClickTestid("unyt-migration-begin")).toBe(true);

    // Begin set the local started-flag (the lock's pre-first-close marker).
    await browser.waitUntil(
      async () =>
        browser.execute(() =>
          Object.keys(localStorage).some(
            k => k.startsWith("unyt_migration_started") && localStorage.getItem(k) === "1"
          )
        ),
      { timeout: 15_000, interval: 500, timeoutMsg: "Begin never set the started-flag" }
    );

    // W3 review of network A, then close it — the W4 ceremony.
    await waitForTestid("unyt-migration-close-network", 60_000);
    await snap("w3-closing-review");
    expect(await deepClickTestid("unyt-migration-close-network")).toBe(true);
    await waitForTestid("unyt-migration-checking", 30_000);
    await snap("w4-checking-waiting-rows");
    if (shotsEnabled()) {
      await browser.waitUntil(async () => (await wizardState("anyReplacedRow")) === true, {
        timeout: 30_000,
        interval: 250,
        timeoutMsg: "no substitution to capture",
      });
      await snap("w4-checking-substituted");
    }

    // Network A closes and the wizard advances to network B's review. Make B's
    // ceremony fail: every notary (and the substitute) unreachable.
    await browser.waitUntil(async () => (await wizardState("closedCount")) === 1, {
      timeout: 90_000,
      interval: 1_000,
      timeoutMsg: "network A never closed",
    });
    await setMigrationControl({
      policy: { perRequestTimeoutMs: 3_000 },
      checkScript: ["hang", "hang", "hang"],
    });
    await waitForTestid("unyt-migration-close-network", 60_000);
    expect(await deepClickTestid("unyt-migration-close-network")).toBe(true);

    // W5: the rail says which network closed and which one failed — Retry only.
    await waitForTestid("unyt-migration-retry", 60_000);
    expect(await wizardState("closedCount")).toBe(1);
    expect(await wizardState("failedCount")).toBe(1);
    expect(await deepHasText("Could not get enough notaries to approve this close.")).toBe(true);
    await snap("w5-one-closed-one-failed");

    // ── Relaunch mid-migration: statuses re-derive from chain state ──────────
    await browser.execute(() => window.location.reload());
    // Boot in migration mode auto-reopens the wizard (modal over the dashboard):
    // network A ticks closed without re-running; B sits in review, needs closing.
    await waitForTag("migration-wizard", 240_000);
    await browser.waitUntil(
      async () =>
        (await wizardState("closedCount")) === 1 &&
        (await deepHasTestid("unyt-migration-close-network")),
      {
        timeout: 120_000,
        interval: 2_000,
        timeoutMsg: "resume never re-derived closed-A + reviewable-B",
      }
    );
    // One status regardless of selection — becoming the current row is not a state change.
    expect(await deepHasText("needs closing")).toBe(true);
    await snap("w5-resume-after-relaunch");

    // Retry network B — the relaunch cleared the scripted outage (notaries
    // reachable again), so the ceremony completes.
    expect(await deepClickTestid("unyt-migration-close-network")).toBe(true);
    await waitForTestid("unyt-migration-done", 90_000);
    expect(await wizardState("closedCount")).toBe(2);
    expect(await deepHasTestid("unyt-migration-download")).toBe(true);
    await snap("w6-all-closed-summary");

    // The chain-derived lock observed both closes (the key is lineage-scoped — match by prefix).
    const closed = await browser.execute(() => {
      const k = Object.keys(localStorage).find(key =>
        key.startsWith("unyt_migration_closed_networks")
      );
      return k ? localStorage.getItem(k) : null;
    });
    expect(closed).toBeTruthy();
    expect(JSON.parse(closed as string).length).toBe(2);

    // Leaving done lands behind the permanent W6b banner.
    expect(await deepClickTestid("unyt-migration-finish")).toBe(true);
    await waitForTestid("unyt-migrated-banner", 30_000);
    expect(await deepHasText("has migrated")).toBe(true);
    // Nothing left to transact against once every chain has closed, so no warning banner.
    expect(await deepHasTestid("unyt-update-banner-warning")).toBe(false);
    await snap("w6b-migrated-banner");

    // Browse-only: the dashboard's join/create entry points render disabled.
    await waitForTag("network-dashboard");
    const joinDisabled = await browser.execute(() => {
      function deepFindAll(root: any, tag: string, acc: any[] = []): any[] {
        if (!root) return acc;
        if (root.tagName && root.tagName.toLowerCase() === tag) acc.push(root);
        const kids: any[] = root.shadowRoot ? [...root.shadowRoot.children] : [];
        if (root.children) kids.push(...root.children);
        for (const k of kids) deepFindAll(k, tag, acc);
        return acc;
      }
      const buttons = deepFindAll(document.body, "button");
      const join = buttons.find((b) => /Join (Unyt )?Network/.test(b.textContent ?? ""));
      return join ? join.disabled === true : null;
    });
    expect(joinDisabled).toBe(true);

    // Make the locked state VISIBLE for the gallery: the join/create entry
    // points live in the FAB menu — open it so the disabled items show.
    await browser.execute(() => {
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
      dashboard._showFabMenu = true;
      dashboard.requestUpdate();
    });
    await browser.pause(400);
    await snap("locked-dashboard-fab-join-create-disabled");
  });
});
