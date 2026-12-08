import {
  assertMockBuild,
  bootToAppShell,
  deepClickTestid,
  deepHasTestid,
  deepHasText,
  navigateTo,
  waitForTestid,
} from "./helpers";

/**
 * The build-update NOTICE — the dismissible axis of the two-channel update surface — rendered
 * in-context in the running shell (real Tauri app + WebKitGTK, conductor mocked). Proves the notice
 * appears for a newer build on the running lineage, is dismissible + non-blocking, never enters
 * migration mode, and is SUPPRESSED by a pending migration (the mandatory banner wins).
 *
 * Its action is the in-app **Update now**. It is never clicked here: that would drive the real Rust
 * install command at a release that doesn't exist.
 *
 * The router mock's build axis is opt-in:
 * `__unytMockMigration.latestBuild = { version, release_url }` (mock-conductor.ts, which passes
 * the object through verbatim); `pending` toggles the migration axis (default ON), which the
 * build-notice case turns OFF. The exhaustive service-level proof is the vitest suite
 * (ui/white-label/src/services/__tests__/migration-update-service.build.test.ts) plus the
 * `_handleUpdateNow` cases in network-dashboard.test.ts; this is the in-shell integration check, run
 * via `make tauri-test` (on-demand / CI, like the other mocked-*).
 */

const NEWER = "https://unyt.dev/releases/tag/v9.9.9";

/** Patch the gated migration-service mock's control flags (read by mock-conductor). */
async function setMigrationControl(
  patch: Record<string, unknown>,
): Promise<void> {
  await browser.execute((p) => {
    (window as any).__unytMockMigration = {
      ...((window as any).__unytMockMigration || {}),
      ...p,
    };
  }, patch);
}

/**
 * Press the header "Check for updates", the way a user reaches a second check.
 *
 * The press opens the update modal and runs a fresh check, which app-element holds behind a ~2s
 * "searching" floor and guards against a concurrent press: a press inside that window is dropped
 * silently, leaving the previous check's answer on screen. So settle the previous check first (the
 * modal's checking view mirrors that guard), then close the modal it left open over the very button
 * being pressed.
 */
async function checkForUpdates(): Promise<void> {
  await browser.waitUntil(
    async () => !(await deepHasTestid("unyt-update-modal-checking")),
    {
      timeout: 20_000,
      interval: 500,
      timeoutMsg: "the previous update check never left its checking view",
    },
  );
  if (await deepHasTestid("unyt-update-modal-close")) {
    expect(await deepClickTestid("unyt-update-modal-close")).toBe(true);
  }
  expect(await deepClickTestid("unyt-check-updates")).toBe(true);
}

describe("Mocked build-update notice (real app, mocked conductor)", () => {
  before(async () => {
    await assertMockBuild();
    await setMigrationControl({
      pending: false,
      latestBuild: { version: "9.9.9", release_url: NEWER },
    });
    await bootToAppShell();

    // Both the "Check for updates" action and the build-update notice live on the app-less HOME
    // dashboard (`network-dashboard`'s `isHomePage` branch, rendered by app-element's `viewMode ===
    // "home"` view) — NOT inside an entered network. `bootToAppShell()` leaves us inside the network it
    // just created, where neither element exists, so return to the dashboard first: the "apps" route is
    // what goes there (`sessionManager.goHome()` → `open_dashboard`).
    //
    // This spec had never actually run — the Tauri suite is label-gated and was skipped on the branch
    // that added it — so it was pointed at the wrong screen from the day it was written.
    await navigateTo("apps");
    await waitForTestid("unyt-home-dashboard", 30_000);
  });

  it("surfaces a dismissible in-app 'Update now' notice for a newer build — and no migration banner", async () => {
    // The "Check for updates" button re-polls the router — a deterministic re-check.
    await checkForUpdates();
    await waitForTestid("unyt-build-update-notice", 30_000);

    expect(await deepHasText("Update available: v9.9.9")).toBe(true);
    expect(await deepHasText("Update now")).toBe(true);
    expect(await deepHasTestid("unyt-build-update-download")).toBe(true);
    expect(await deepHasTestid("unyt-build-update-dismiss")).toBe(true);
    // Non-blocking: no migration banner is present, and migration mode is never entered.
    expect(await deepHasTestid("unyt-update-banner")).toBe(false);

    // Dismiss removes it.
    expect(await deepClickTestid("unyt-build-update-dismiss")).toBe(true);
    await browser.waitUntil(
      async () => !(await deepHasTestid("unyt-build-update-notice")),
      {
        timeout: 10_000,
        timeoutMsg: "the build-update notice did not dismiss",
      },
    );
  });

  it("the app's install command answers the version the notice names", async () => {
    const answer = await browser.execute(() =>
      (window as any).__TAURI_INTERNALS__.invoke("install_update", { version: "not-a-version" }).then(
        () => "resolved",
        (e: unknown) => JSON.stringify(e),
      ),
    );
    expect(JSON.parse(answer)).toMatchObject({ kind: "failed" });
    expect(answer).toContain("is not a release version");
  });

  it("a pending migration suppresses the notice — only the mandatory banner shows", async () => {
    // Now the DNA is ALSO superseded: has_upgrade and a newer build ride the same response. A version
    // the first case did not dismiss, so only the pending migration can hide the notice.
    await setMigrationControl({
      pending: true,
      latestBuild: { version: "9.9.10", release_url: NEWER },
    });
    await checkForUpdates();
    await waitForTestid("unyt-update-banner", 60_000);
    // The banner wins; the build notice is suppressed while a migration is pending.
    expect(await deepHasTestid("unyt-build-update-notice")).toBe(false);
  });
});
