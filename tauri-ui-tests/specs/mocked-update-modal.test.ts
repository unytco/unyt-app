import {
  assertMockBuild,
  bootToAppShell,
  clearMigrationState,
  deepCallMethod,
  deepHasText,
  deepSetProp,
  setMigrationControl,
  snap,
  waitForTestid,
} from "./helpers";

/**
 * The unified update / migration modal (migration-update-modal) rendered IN-CONTEXT over the
 * running shell (real Tauri app + WebKitGTK, conductor mocked). One journey walks every view the
 * modal resolves, driven through the app's REAL openers:
 *   - the header check-updates button path → `_openUpdateModalWithCheck()` (a fresh router check,
 *     the checking spinner behind the 2s floor, then the settled result);
 *   - the banner Migrate path → `_openUpdateModalFromCache()` (no re-check, the cached migration).
 *
 * The mock router (`mock-conductor.ts` /v1/update-check) is steered per-view with
 * `window.__unytMockMigration` — `pending` toggles the migration axis, `latestBuild` the build axis
 * — so each of the six drivable views renders from the real detection service, not a faked element.
 *
 * The seventh view, "not-configured", needs an app built with an empty VITE_MIGRATION_SERVICE_URL; the
 * mock binary always bakes one in, so it is unreachable here and captured only by the component
 * unit test (update-modal.test.ts). "checking" and "unreachable" are driven from element state
 * (the mock router always answers, so there is no router-failure knob), the other four from the
 * live mock router.
 */

// unyt.dev/releases is on the allowlist whatever release repo the mock build names.
const RELEASE = "https://unyt.dev/releases";

describe("Update / migration modal views in-context (real app, mocked conductor)", () => {
  before(async () => {
    await assertMockBuild();
    if (await clearMigrationState()) {
      await browser.execute(() => window.location.reload());
      await browser.pause(2_000);
      await assertMockBuild();
    }
    await bootToAppShell();
  });

  after(async () => {
    await deepCallMethod("app-root", "_closeUpdateModal");
    await clearMigrationState();
  });

  it("walks every drivable modal view: checking → migration → build → up-to-date → no-info → unreachable", async () => {
    // ── CHECKING ── the in-flight state, driven directly so it holds still (a real
    // check clears it after the 2s floor). No outcome yet.
    await deepSetProp("app-root", "_updateModalOutcome", null);
    await deepSetProp("app-root", "_updateModalChecking", true);
    await deepSetProp("app-root", "_updateModalOpen", true);
    await waitForTestid("unyt-update-modal-checking", 10_000);
    await snap("update-modal-checking");
    await deepSetProp("app-root", "_updateModalChecking", false);
    await deepCallMethod("app-root", "_closeUpdateModal");

    // ── MIGRATION (major axis) ── a superseded DNA must migrate. Refresh the cache with a
    // pending migration via a real check, then open FROM CACHE — the banner Migrate path.
    await setMigrationControl({ pending: true, latestBuild: null });
    await deepCallMethod("app-root", "_openUpdateModalWithCheck");
    await waitForTestid("unyt-update-modal-migration", 20_000);
    expect(await deepHasText("Major version upgrade")).toBe(true);
    expect(await deepHasText("Start migration")).toBe(true);
    await deepCallMethod("app-root", "_closeUpdateModal");
    await deepCallMethod("app-root", "_openUpdateModalFromCache");
    await waitForTestid("unyt-update-modal-migration", 10_000);
    await snap("update-modal-migration");
    await deepCallMethod("app-root", "_closeUpdateModal");

    // ── BUILD (minor axis) ── a newer build on this lineage.
    await setMigrationControl({
      pending: false,
      latestBuild: { version: "9.9.9", release_url: `${RELEASE}/tag/v9.9.9` },
    });
    await deepCallMethod("app-root", "_openUpdateModalWithCheck");
    await waitForTestid("unyt-update-modal-build", 20_000);
    expect(await deepHasText("Minor version available")).toBe(true);
    expect(await deepHasText("A new version is available: v9.9.9")).toBe(true);
    await snap("update-modal-build");
    await deepCallMethod("app-root", "_closeUpdateModal");

    // ── UP-TO-DATE ── a build answer present but NOT newer than the running version.
    await setMigrationControl({ pending: false, latestBuild: { version: "0.0.1" } });
    await deepCallMethod("app-root", "_openUpdateModalWithCheck");
    await waitForTestid("unyt-update-modal-uptodate", 20_000);
    await snap("update-modal-up-to-date");
    await deepCallMethod("app-root", "_closeUpdateModal");

    // ── NO-INFO ── the router said nothing about builds (dev / unknown lineage) — explicitly
    // NOT "up to date".
    await setMigrationControl({ pending: false, latestBuild: null });
    await deepCallMethod("app-root", "_openUpdateModalWithCheck");
    await waitForTestid("unyt-update-modal-no-info", 20_000);
    await snap("update-modal-no-info");
    await deepCallMethod("app-root", "_closeUpdateModal");

    // ── UNREACHABLE ── the mock router always answers, so there is no router-failure knob; drive
    // the settled outcome directly (a real unreachable check keeps prior state + records this).
    await deepSetProp("app-root", "_updateModalChecking", false);
    await deepSetProp("app-root", "_updateModalOutcome", "unreachable");
    await deepSetProp("app-root", "_updateModalOpen", true);
    await waitForTestid("unyt-update-modal-unreachable", 10_000);
    await snap("update-modal-unreachable");
    await deepCallMethod("app-root", "_closeUpdateModal");
  });
});
