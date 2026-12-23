import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pressBack } from "../../../__test-utils__/back-press";

vi.mock("../../../utils/platform", async importOriginal => ({
  ...(await importOriginal<object>()),
  onBackPress: (await import("../../../__test-utils__/back-press")).onBackPress,
}));

/**
 * Component tests for the unified update / migration modal (happy-dom). The detection service is
 * mocked so each of the six views can be pinned deterministically: the modal reads
 * `migrationUpdateService.state.get()`, `getMigrationServiceUrl()`, and its own `checking` /
 * `outcome` props. The build-axis action (`runInAppUpdate`) is stubbed so no Tauri backend is hit.
 */

type UpdateState = {
  pending: Array<{
    installedAppId: string;
    displayName: string;
    currentDnaHashB64: string;
    target: { to_dna_hash: string; to_version: string; release_url?: string };
  }>;
  show: boolean;
  everyResponded: boolean;
  newerBuild: { version: string; release_url?: string } | null;
};

const emptyState = (): UpdateState => ({
  pending: [],
  show: false,
  everyResponded: true,
  newerBuild: null,
});

const { stateFixture, urlHolder, runInAppUpdateMock } = vi.hoisted(() => ({
  stateFixture: { current: null as unknown as UpdateState },
  urlHolder: { current: "https://router.example.dev" },
  runInAppUpdateMock: vi.fn(),
}));

vi.mock("../../../services/migration-update-service", async () => {
  const actual = await vi.importActual<typeof import("../../../services/migration-update-service")>(
    "../../../services/migration-update-service"
  );
  return {
    ...actual,
    getMigrationServiceUrl: () => urlHolder.current,
    migrationUpdateService: { state: { get: () => stateFixture.current } },
  };
});

vi.mock("../../../services/build-update-service", async () => {
  const actual = await vi.importActual<typeof import("../../../services/build-update-service")>(
    "../../../services/build-update-service"
  );
  return { ...actual, runInAppUpdate: runInAppUpdateMock };
});

import "../update-modal";

const RELEASE = "https://github.com/example/app/releases";

// `to_version` is a DNA registry label (`alliance-$release_version`), not an app version:
// the fixture carries a real one so the modal can be proven not to show it.
function migrationState(count: number, toVersion = "alliance-v0.100.0"): UpdateState {
  const pending = Array.from({ length: count }, (_, i) => ({
    installedAppId: `app-${i}`,
    displayName: `Net ${i}`,
    currentDnaHashB64: `uhC0k_${i}`,
    target: {
      to_dna_hash: `uhC0k_${i}_next`,
      to_version: toVersion,
      release_url: `${RELEASE}/v0.2`,
    },
  }));
  return { pending, show: count > 0, everyResponded: true, newerBuild: null };
}

async function mountModal(props: Record<string, unknown>): Promise<any> {
  const el: any = document.createElement("migration-update-modal");
  Object.assign(el, { open: true, ...props });
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function flush(times = 3): Promise<void> {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < times; i++) p = p.then(() => new Promise(r => setTimeout(r, 0)));
  return p;
}

const bodyText = (el: any): string => el.shadowRoot.textContent.replace(/\s+/g, " ").trim();
const q = (el: any, testid: string) => el.shadowRoot.querySelector(`[data-testid="${testid}"]`);

describe("migration-update-modal", () => {
  beforeEach(() => {
    stateFixture.current = emptyState();
    urlHolder.current = "https://router.example.dev";
    runInAppUpdateMock.mockReset().mockResolvedValue({ version: "0.93.2", outcome: "working" });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("closes on Android back", async () => {
    const el = await mountModal({ outcome: "up-to-date" });
    const closed = vi.fn();
    el.addEventListener("close", closed);

    expect(pressBack()).toBe(true);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("renders nothing while closed", async () => {
    const el = await mountModal({ open: false });
    expect(el.shadowRoot.querySelector(".overlay")).toBeNull();
    expect(q(el, "unyt-update-modal")).toBeNull();
  });

  it("checking: shows the spinner and heading", async () => {
    const el = await mountModal({ checking: true });
    expect(q(el, "unyt-update-modal-checking")).toBeTruthy();
    expect(el.shadowRoot.querySelector("sl-spinner")).toBeTruthy();
    expect(bodyText(el)).toContain("Checking for updates");
  });

  it("not-configured: empty service URL → 'isn't configured'", async () => {
    urlHolder.current = "";
    const el = await mountModal({});
    expect(q(el, "unyt-update-modal-not-configured")).toBeTruthy();
    expect(bodyText(el)).toContain("Update service isn't configured");
  });

  it("up-to-date: no migration, no newer build → 'on the latest version'", async () => {
    const el = await mountModal({ outcome: "up-to-date" });
    expect(q(el, "unyt-update-modal-uptodate")).toBeTruthy();
    expect(bodyText(el)).toContain("You're on the latest version");
  });

  it("unreachable: an explicit unreachable outcome → 'Couldn't reach the update service' + a recovery line", async () => {
    const el = await mountModal({ outcome: "unreachable" });
    expect(q(el, "unyt-update-modal-unreachable")).toBeTruthy();
    const text = bodyText(el);
    expect(text).toContain("Couldn't reach the update service");
    expect(text).toContain("Check that you're online, then try again later.");
  });

  it("no-info: outcome 'none' is its OWN view (not 'up to date')", async () => {
    // The router had no update info for this build (dev / unknown lineage) — the service documents
    // "none" as explicitly NOT up-to-date, so the modal must not claim the user is on the latest.
    const el = await mountModal({ outcome: "none" });
    expect(q(el, "unyt-update-modal-no-info")).toBeTruthy();
    expect(q(el, "unyt-update-modal-uptodate")).toBeNull();
    const text = bodyText(el);
    expect(text).toContain("No update information");
    expect(text).not.toContain("on the latest version");
  });

  it("migration (major): 'Major version upgrade' header + a requirement that names no version, emits start-migration", async () => {
    stateFixture.current = migrationState(1);
    const el = await mountModal({ appName: "Unyt" });
    expect(q(el, "unyt-update-modal-migration")).toBeTruthy();
    // Prominent header, with the migration requirement as the detail line beneath it.
    expect(el.shadowRoot.querySelector("h2")!.textContent!.trim()).toBe("Major version upgrade");
    const text = bodyText(el);
    expect(text).toContain(
      "Migration required. Your value network must migrate to the new version to continue."
    );
    // The DNA label is an internal id, and this is prose: no version reaches the user here.
    expect(text).not.toContain("alliance");
    expect(text).not.toContain("v0.100.0");
    // Read-only persists THROUGH and AFTER migration, not just "until you migrate".
    expect(text).toContain("during and after migration until you install the new version");
    expect(text).not.toContain("read-only until you migrate");
    expect(text).not.toContain("v2");

    const events: CustomEvent[] = [];
    el.addEventListener("start-migration", (e: CustomEvent) => events.push(e));
    q(el, "unyt-update-modal-start-migration").click();
    expect(events).toHaveLength(1);
    expect(events[0]!.composed).toBe(true);
  });

  it("migration (major): plural networks name the count under the same header", async () => {
    stateFixture.current = migrationState(3);
    const el = await mountModal({});
    expect(el.shadowRoot.querySelector("h2")!.textContent!.trim()).toBe("Major version upgrade");
    const text = bodyText(el);
    expect(text).toContain(
      "Migration required. All 3 of your value networks must migrate to the new version to continue."
    );
    expect(text).not.toContain("alliance");
  });

  it("migration view offers 'Not now' + 'Start migration' (deferral is safe — the banner enforces it)", async () => {
    // "Not now" (and the ✕) only close this detail modal; the undismissable, show-gated banner still
    // enforces the mandatory migration, so a deferral label here is no hard escape.
    stateFixture.current = migrationState(1);
    const el = await mountModal({});
    const labels = Array.from(
      (q(el, "unyt-update-modal-migration") as HTMLElement).querySelectorAll("button.btn")
    ).map(b => (b.textContent ?? "").trim());
    expect(labels).toEqual(["Not now", "Start migration"]);
  });

  it("blockReason 'unresolved': shows the wait/contact view, overriding the migration view", async () => {
    // Even with a pending migration (would be the migration view), the shell's block wins.
    stateFixture.current = migrationState(1);
    const el = await mountModal({ blockReason: "unresolved" });
    expect(q(el, "unyt-update-modal-unresolved")).toBeTruthy();
    expect(q(el, "unyt-update-modal-migration")).toBeNull();
    const text = bodyText(el);
    expect(text).toContain("You can't migrate yet");
    expect(text).toContain("Your Action or Watch list still has items");
    // The actionable half: a completed or unavailable watch row blocks until it is UNWATCHED, which
    // the old "wait for them / contact the other agents" wording sent users away from.
    expect(text).toContain("unwatch everything else in your Watch list");
    expect(text).toContain('including completed items and "Details unavailable" rows');
    expect(text).not.toContain("contact the other agents");
    // The added guidance: wait out a genuinely unresolved transaction, otherwise unwatch.
    expect(text).toContain(
      "If you want an unresolved transaction to finish, wait for it and start no new ones."
    );
    expect(text).toContain(
      "Otherwise unwatch what you do not care about, what has stalled, and what has completed."
    );
  });

  it("blockReason 'open-app': asks the user into their value network and emits open-app", async () => {
    // Pressed on the app-less dashboard, where there is no conductor connection to migrate over.
    stateFixture.current = migrationState(1);
    const el = await mountModal({ blockReason: "open-app" });
    expect(q(el, "unyt-update-modal-open-app")).toBeTruthy();
    expect(q(el, "unyt-update-modal-migration")).toBeNull();
    const text = bodyText(el);
    expect(text).toContain("Open your value network first");
    expect(text).toContain("start the migration from there");
    expect(q(el, "unyt-update-modal-open-app-action")!.textContent!.trim()).toBe(
      "Open value network"
    );

    // Listened for on the parent: the shell's handler sits on the modal's host, so it must escape
    // the shadow root and bubble.
    const events: CustomEvent[] = [];
    document.body.addEventListener("open-app", (e: Event) => events.push(e as CustomEvent));
    q(el, "unyt-update-modal-open-app-action").click();
    expect(events).toHaveLength(1);
    expect(events[0]!.composed).toBe(true);
    expect(events[0]!.bubbles).toBe(true);
  });

  it("a fresh check still wins over an 'open-app' block (the spinner isn't overridden)", async () => {
    const el = await mountModal({ blockReason: "open-app", checking: true });
    expect(q(el, "unyt-update-modal-checking")).toBeTruthy();
    expect(q(el, "unyt-update-modal-open-app")).toBeNull();
  });

  it("blockReason 'clear-watch': shows the safe watch-cleanup view (distinct from unresolved)", async () => {
    stateFixture.current = migrationState(1);
    const el = await mountModal({ blockReason: "clear-watch" });
    expect(q(el, "unyt-update-modal-clear-watch")).toBeTruthy();
    expect(q(el, "unyt-update-modal-unresolved")).toBeNull();
    expect(q(el, "unyt-update-modal-migration")).toBeNull();
    const watchText = bodyText(el);
    expect(watchText).toContain("Unwatch every item left in your Watch list");
    expect(watchText).toContain("completed and unavailable rows too");
    expect(watchText).toContain(
      "Otherwise unwatch what you do not care about, what has stalled, and what has completed."
    );
  });

  it("major suppresses minor: a pending migration wins even when a newer build exists", async () => {
    const st = migrationState(2);
    st.newerBuild = { version: "9.9.9", release_url: `${RELEASE}/tag/v9.9.9` };
    stateFixture.current = st;
    const el = await mountModal({});
    expect(q(el, "unyt-update-modal-migration")).toBeTruthy();
    expect(q(el, "unyt-update-modal-build")).toBeNull();
  });

  it("build (minor): 'Minor version available' header + UI-only detail, 'Update now' runs the update", async () => {
    stateFixture.current = {
      ...emptyState(),
      newerBuild: { version: "0.93.2", release_url: `${RELEASE}/tag/v0.93.2` },
    };
    const el = await mountModal({ outcome: "update-available" });
    expect(q(el, "unyt-update-modal-build")).toBeTruthy();
    // Parallel to the migration view's "Major version upgrade" header.
    expect(el.shadowRoot.querySelector("h2")!.textContent!.trim()).toBe("Minor version available");
    const text = bodyText(el);
    expect(text).toContain("A new version is available");
    expect(text).toContain("v0.93.2");
    // The clarifying second line: this is a UI-only upgrade (no chain migration / read-only lock).
    expect(text).toContain("UI-only update");
    const action = q(el, "unyt-update-modal-build-action") as HTMLButtonElement & {
      disabled: boolean;
    };
    expect(action.textContent!.trim()).toBe("Update now");
    expect(action.disabled).toBe(false);
    // The deferrable build view offers "Not now" (like migration), not a bare "Close".
    const buildLabels = Array.from(
      (q(el, "unyt-update-modal-build") as HTMLElement).querySelectorAll("button.btn")
    ).map(b => (b.textContent ?? "").trim());
    expect(buildLabels).toEqual(["Not now", "Update now"]);

    action.click();
    await flush();
    await el.updateComplete;
    expect(runInAppUpdateMock).toHaveBeenCalledOnce();
    // The app is relaunching into the update: the action stays busy.
    expect(action.textContent!.trim()).toBe("Updating…");
    expect(action.disabled).toBe(true);
  });

  for (const [outcome, hint] of [
    ["opened-page", "Opened the release page for v0.93.2"],
    ["refused", "v0.93.2 failed its checks and was not installed."],
    ["failed", "v0.93.2 could not be installed."],
  ]) {
    it(`build (minor): an ${outcome} attempt says so and offers the action again`, async () => {
      runInAppUpdateMock.mockResolvedValue({ version: "0.93.2", outcome });
      stateFixture.current = {
        ...emptyState(),
        newerBuild: { version: "0.93.2", release_url: `${RELEASE}/tag/v0.93.2` },
      };
      const el = await mountModal({});
      (q(el, "unyt-update-modal-build-action") as HTMLButtonElement).click();
      await flush();
      await el.updateComplete;
      expect(q(el, "unyt-update-modal-build-hint")!.textContent).toContain(hint);
      const action = q(el, "unyt-update-modal-build-action") as HTMLButtonElement;
      expect(action.textContent!.trim()).toBe("Update now");
      expect(action.disabled).toBe(false);
    });
  }

  it("build (minor): reopening while the update installs keeps the action busy", async () => {
    runInAppUpdateMock.mockReturnValue(new Promise(() => {}));
    stateFixture.current = {
      ...emptyState(),
      newerBuild: { version: "0.93.2", release_url: `${RELEASE}/tag/v0.93.2` },
    };
    const el = await mountModal({});
    (q(el, "unyt-update-modal-build-action") as HTMLButtonElement).click();
    el.open = false;
    await el.updateComplete;
    el.open = true;
    // Until no update is pending: a state change made in `updated()` renders in a second pass.
    while (!(await el.updateComplete));
    const action = q(el, "unyt-update-modal-build-action") as HTMLButtonElement;
    expect(action.textContent!.trim()).toBe("Updating…");
    expect(action.disabled).toBe(true);
  });

  it("closes via the ✕ button and via Escape (no outside-click dismiss)", async () => {
    const el = await mountModal({ outcome: "up-to-date" });
    const closes: CustomEvent[] = [];
    el.addEventListener("close", (e: CustomEvent) => closes.push(e));

    q(el, "unyt-update-modal-close").click();
    expect(closes).toHaveLength(1);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(closes).toHaveLength(2);
    expect(closes[1]!.composed).toBe(true);
  });

  it("Escape is a no-op while the modal is closed", async () => {
    const el = await mountModal({ open: false });
    const closes: CustomEvent[] = [];
    el.addEventListener("close", (e: CustomEvent) => closes.push(e));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(closes).toHaveLength(0);
  });
});
