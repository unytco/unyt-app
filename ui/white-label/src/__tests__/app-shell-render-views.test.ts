import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { setTauriContext, mockInvoke } from "../__test-utils__/tauri-mock";
import {
  fakeNetwork,
  resetAppShell,
  stubCanvasContext,
  teardownAppShell,
} from "../__test-utils__/app-shell";

/**
 * Component tests for the app shell's RenderView → template mapping (happy-dom).
 *
 * `src/services/client/__tests__/render-state.test.ts` covers WHICH view name
 * `resolveRenderView()` picks; these tests cover that each view name actually
 * renders the right DOM in `<app-root>` (the `unyt-*` data-testid hooks from
 * TESTING.md, the leaf components inside each branch, and the
 * `data-unyt-render-view` mirror attribute).
 *
 * Seam: the REAL `<app-root>` is mounted with the real service singletons —
 * tests drive the same signals the app does (`tauriBridgeService.state`,
 * `sessionManager.lifecycle`, `networkManager.networks`). Only the Tauri IPC
 * boundary is mocked (shared `tauri-mock` util), plus two deliberate
 * test-only suppressions:
 *   - `window._unytRouterStarted = true` so `setupRoutes()` (one-time global
 *     page.js setup, not under test) doesn't dispatch a real initial route
 *     mid-test and reset session state via `goHome()`.
 *   - the instance's `_triggerSessionRestore` is stubbed per-mount, because
 *     the boot-restore branch fire-and-forgets the real restore flow (network
 *     refresh over IPC) which would race the DOM under assertion.
 */

import "../app-element";
import { tauriBridgeService } from "../services/client/tauri-bridge-service";
import { sessionManager } from "../services/client/session-manager";
import { networkManager } from "../services/client/network-manager";
import { migrationUpdateService } from "../services/migration-update-service";
import { RUNTIME_STATUS } from "../types/runtime";

// The migration gate reads the real stores/DB; mock it so the Start-migration tests drive the
// both-lists-empty decision directly.
const { readinessMock } = vi.hoisted(() => ({ readinessMock: vi.fn() }));
vi.mock("../services/migration-readiness", () => ({ getMigrationReadiness: readinessMock }));

stubCanvasContext();

const ALL_TESTIDS = [
  "unyt-boot-restore",
  "unyt-boot-backend-waiting",
  "unyt-account-gate",
  "unyt-loading-with-nav",
  "unyt-loading-no-nav",
  "unyt-connection-error",
  "unyt-network-unreachable",
  "unyt-error-banner",
  "unyt-home-dashboard",
  "unyt-app-shell",
] as const;

function byTestId(el: any, id: string): HTMLElement | null {
  return el.shadowRoot.querySelector(`[data-testid="${id}"]`);
}

/** Every render branch stamps its root with data-unyt-render-view — exactly one per render. */
function renderViews(el: any): string[] {
  return Array.from(el.shadowRoot.querySelectorAll("[data-unyt-render-view]")).map(n =>
    (n as HTMLElement).getAttribute("data-unyt-render-view")
  ) as string[];
}

function expectOnlyTestId(el: any, expected: string) {
  for (const id of ALL_TESTIDS) {
    if (id === expected) {
      expect(byTestId(el, id), `expected [data-testid=${id}] to be rendered`).toBeTruthy();
    } else {
      expect(byTestId(el, id), `expected [data-testid=${id}] to be absent`).toBeNull();
    }
  }
}

/** Let SignalWatcher's scheduled update land, then await Lit's render. */
async function settle(el: any): Promise<void> {
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
}

async function mount(prep?: (el: any) => void): Promise<any> {
  const el: any = document.createElement("app-root");
  el._triggerSessionRestore = vi.fn().mockResolvedValue(undefined);
  prep?.(el);
  document.body.appendChild(el);
  await settle(el);
  return el;
}

beforeEach(() => {
  resetAppShell();
  readinessMock.mockReset();
});

afterEach(teardownAppShell);

describe("app-root render views (component)", () => {
  it("backend not ready renders boot-backend-waiting as a runtime-boot-view", async () => {
    const el = await mount();

    const node = byTestId(el, "unyt-boot-backend-waiting")!;
    expectOnlyTestId(el, "unyt-boot-backend-waiting");
    expect(node.tagName.toLowerCase()).toBe("runtime-boot-view");
    expect(renderViews(el)).toEqual(["boot-backend-waiting"]);

    // The leaf component really renders (status display inside its shadow root).
    await (node as any).updateComplete;
    expect((node as any).shadowRoot.querySelector("boot-status-display")).toBeTruthy();
  });

  it("an account status holds the shell on its screen, and a session restore follows it", async () => {
    const el = await mount(prepped => {
      prepped._sessionRestoreTriggered = true;
      tauriBridgeService.state.set({
        status: {
          status: RUNTIME_STATUS.ACCOUNT_CHECK,
          data: { state: "checking", next_attempt_in_secs: null },
        },
        backendReady: true,
        port: 1420,
      });
    });

    const node = byTestId(el, "unyt-account-gate")! as any;
    expectOnlyTestId(el, "unyt-account-gate");
    expect(node.tagName.toLowerCase()).toBe("runtime-boot-view");
    await node.updateComplete;
    expect(node.shadowRoot.querySelector("account-status-view")).toBeTruthy();
    expect(el._triggerSessionRestore).not.toHaveBeenCalled();

    tauriBridgeService.state.set({
      status: { status: RUNTIME_STATUS.READY },
      backendReady: true,
      port: 1420,
    });
    await settle(el);
    expect(renderViews(el)).toEqual(["boot-restore"]);
    expect(el._triggerSessionRestore).toHaveBeenCalled();
  });

  it("backend ready before restore renders boot-restore and kicks off session restore", async () => {
    const el = await mount(() => {
      tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.STARTING },
        backendReady: true,
        port: 1420,
      });
    });

    const node = byTestId(el, "unyt-boot-restore")! as any;
    expectOnlyTestId(el, "unyt-boot-restore");
    expect(node.tagName.toLowerCase()).toBe("runtime-boot-view");
    expect(node.status).toEqual({ status: RUNTIME_STATUS.STARTING });
    expect(renderViews(el)).toEqual(["boot-restore"]);
    // Rendering this view is what triggers the restore flow.
    expect(el._triggerSessionRestore).toHaveBeenCalled();
  });

  it("conductor crash renders connection-error-overlay with the crashed status", async () => {
    const el = await mount(() => {
      tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.CONDUCTOR_CRASHED },
        backendReady: false,
      });
    });

    const overlay = byTestId(el, "unyt-connection-error")! as any;
    expectOnlyTestId(el, "unyt-connection-error");
    expect(overlay.tagName.toLowerCase()).toBe("connection-error-overlay");
    expect(overlay.status).toEqual({ status: RUNTIME_STATUS.CONDUCTOR_CRASHED });
    expect(renderViews(el)).toEqual(["connection-error-overlay"]);

    await overlay.updateComplete;
    const text = overlay.shadowRoot.textContent;
    expect(text).toContain("System Connection Lost");
    expect(text).toContain("conductor process has crashed");
  });

  it("NetworkUnreachable during onboarding renders the retryable network-unreachable boot view", async () => {
    const el = await mount(inst => {
      // Past backend-ready + restore, still onboarding (no network entered → not everReady).
      tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.NETWORK_UNREACHABLE },
        backendReady: true,
        port: 1420,
      });
      inst._sessionRestoreTriggered = true;
      sessionManager.lifecycle.set("idle");
    });

    const node = byTestId(el, "unyt-network-unreachable")! as any;
    expectOnlyTestId(el, "unyt-network-unreachable");
    expect(node.tagName.toLowerCase()).toBe("runtime-boot-view");
    expect(node.status).toEqual({ status: RUNTIME_STATUS.NETWORK_UNREACHABLE });
    expect(renderViews(el)).toEqual(["network-unreachable"]);

    // The leaf really renders the plain-language message + a Retry affordance.
    await node.updateComplete;
    expect(node.shadowRoot.textContent).toContain("Couldn't reach the network");
    expect(
      node.shadowRoot.querySelector('[data-testid="unyt-network-unreachable-retry"]')
    ).toBeTruthy();
  });

  it("holochain-connection-failed flips a mounted shell to the error overlay (non-crash status)", async () => {
    const el = await mount();
    expect(byTestId(el, "unyt-boot-backend-waiting")).toBeTruthy();

    window.dispatchEvent(new Event("holochain-connection-failed"));
    await settle(el);

    const overlay = byTestId(el, "unyt-connection-error")! as any;
    expectOnlyTestId(el, "unyt-connection-error");
    expect(overlay.status).toEqual({ status: RUNTIME_STATUS.ERROR });
    await overlay.updateComplete;
    expect(overlay.shadowRoot.textContent).toContain("lost connection to the underlying system");
  });

  it("session-restore error renders the error banner with its message and dashboard", async () => {
    const el = await mount(inst => {
      tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.STARTING },
        backendReady: true,
        port: 1420,
      });
      inst._sessionRestoreTriggered = true;
      sessionManager.lifecycle.set("error");
    });

    const banner = byTestId(el, "unyt-error-banner")!;
    expectOnlyTestId(el, "unyt-error-banner");
    expect(renderViews(el)).toEqual(["error-banner"]);

    expect(banner.textContent).toContain("Failed to restore session");
    expect(banner.textContent).toContain("unable to reconnect");
    expect(banner.querySelector("navigation-bar")).toBeTruthy();
    expect(banner.querySelector("network-dashboard")).toBeTruthy();
  });

  it("error banner Retry resets the lifecycle and returns to boot-restore", async () => {
    const el = await mount(inst => {
      tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.STARTING },
        backendReady: true,
        port: 1420,
      });
      inst._sessionRestoreTriggered = true;
      sessionManager.lifecycle.set("error");
    });

    const retry = Array.from(byTestId(el, "unyt-error-banner")!.querySelectorAll("sl-button")).find(
      b => /Retry/i.test(b.textContent || "")
    ) as HTMLElement;
    expect(retry).toBeTruthy();
    retry.click();
    await settle(el);

    expect(sessionManager.lifecycle.get()).toBe("idle");
    expectOnlyTestId(el, "unyt-boot-restore");
  });

  it("loading lifecycle WITH networks renders loading-with-nav: nav bar + boot view + network name", async () => {
    const el = await mount(inst => {
      tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.STARTING },
        backendReady: true,
        port: 1420,
      });
      inst._sessionRestoreTriggered = true;
      sessionManager.lifecycle.set("connecting");
      sessionManager.currentAppId.set("app-test");
      networkManager.networks.set([fakeNetwork]);
    });

    const container = byTestId(el, "unyt-loading-with-nav")!;
    expectOnlyTestId(el, "unyt-loading-with-nav");
    expect(renderViews(el)).toEqual(["loading-with-nav"]);

    expect(container.querySelector("navigation-bar")).toBeTruthy();
    const bootView = container.querySelector("runtime-boot-view") as any;
    expect(bootView).toBeTruthy();
    // Without a boot store the shell synthesizes a SYNCING status for the boot view.
    expect(bootView.status.status).toBe(RUNTIME_STATUS.SYNCING);
    // Footer shows the active network's display name, separated from the branding: "<name> | Powered by".
    expect(container.textContent).toContain("Test Net | Powered by");
  });

  it("loading lifecycle WITHOUT networks renders loading-no-nav: boot view, no nav bar", async () => {
    const el = await mount(inst => {
      tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.STARTING },
        backendReady: true,
        port: 1420,
      });
      inst._sessionRestoreTriggered = true;
      sessionManager.lifecycle.set("connecting");
    });

    const node = byTestId(el, "unyt-loading-no-nav")! as any;
    expectOnlyTestId(el, "unyt-loading-no-nav");
    expect(node.tagName.toLowerCase()).toBe("runtime-boot-view");
    expect(node.status.status).toBe(RUNTIME_STATUS.SYNCING);
    expect(renderViews(el)).toEqual(["loading-no-nav"]);
    expect(el.shadowRoot.querySelector("navigation-bar")).toBeNull();
  });

  it("data-unyt-render-view mirrors the resolved view across live signal transitions", async () => {
    const el = await mount();
    expect(renderViews(el)).toEqual(["boot-backend-waiting"]);

    tauriBridgeService.state.set({
      status: { status: RUNTIME_STATUS.STARTING },
      backendReady: true,
      port: 1420,
    });
    await settle(el);
    expect(renderViews(el)).toEqual(["boot-restore"]);

    el._sessionRestoreTriggered = true;
    sessionManager.lifecycle.set("connecting");
    await settle(el);
    expect(renderViews(el)).toEqual(["loading-no-nav"]);

    networkManager.networks.set([fakeNetwork]);
    await settle(el);
    expect(renderViews(el)).toEqual(["loading-with-nav"]);

    sessionManager.lifecycle.set("error");
    await settle(el);
    expect(renderViews(el)).toEqual(["error-banner"]);
  });

  it("error overlay wins over every other view (crash during loading)", async () => {
    const el = await mount(inst => {
      tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.STARTING },
        backendReady: true,
        port: 1420,
      });
      inst._sessionRestoreTriggered = true;
      sessionManager.lifecycle.set("connecting");
      networkManager.networks.set([fakeNetwork]);
    });
    expect(renderViews(el)).toEqual(["loading-with-nav"]);

    tauriBridgeService.state.set({
      status: { status: RUNTIME_STATUS.CONDUCTOR_CRASHED },
      backendReady: false,
    });
    await settle(el);

    expectOnlyTestId(el, "unyt-connection-error");
    expect(renderViews(el)).toEqual(["connection-error-overlay"]);
  });

  it("home-dashboard onboarding lifts network-dashboard's resolved key into the navbar header identicon", async () => {
    // The onboarding home dashboard: backend ready + restored, idle lifecycle, home mode, no networks.
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity"
        ? Promise.resolve({ agent_key: "uhCAk_integration", has_existing_key: true })
        : Promise.resolve(undefined)
    );
    const el = await mount(inst => {
      tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.STARTING },
        backendReady: true,
        port: 1420,
      });
      inst._sessionRestoreTriggered = true;
      sessionManager.lifecycle.set("idle");
    });
    expectOnlyTestId(el, "unyt-home-dashboard");

    // network-dashboard resolves the boot identity over IPC, emits onboarding-agent-key, app-element
    // lifts it to .dashboardAgentKey, and the navbar renders the identicon from it — the full glue.
    await settle(el);
    await settle(el);

    const navbar = byTestId(el, "unyt-home-dashboard")!.querySelector("navigation-bar") as any;
    expect(navbar).toBeTruthy();
    await navbar.updateComplete;
    expect(navbar.shadowRoot.querySelector("identicon-component")?.getAttribute("pubkey")).toBe(
      "uhCAk_integration"
    );

    // No active network on the onboarding screen → footer shows "Powered by Unyt" with no orphaned "|".
    const footer = byTestId(el, "unyt-home-dashboard")!.querySelector(".footer")!;
    expect(footer.textContent).toContain("Powered by");
    expect(footer.textContent).not.toContain("| Powered by");
    // Onboarding footer-right uses the real sync-driven connection-status, not the old stub auth-status.
    expect(footer.querySelector("connection-status")).toBeTruthy();
    expect(footer.querySelector("auth-status")).toBeNull();
  });

  it("open-update-check opens the always-mounted update modal and runs a fresh check", async () => {
    const el = await mount();
    el._updateCheckMinSearchMs = 0; // no artificial floor for the wiring assertions

    // The modal is hoisted to the top of render(), so it exists in every shell branch, closed.
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;
    expect(modal).toBeTruthy();
    expect(modal.open).toBe(false);

    // The composed, bubbling event the header check-updates button emits (dispatched on the host).
    el.dispatchEvent(new CustomEvent("open-update-check", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(modal.open).toBe(true);

    // The shell ran a fresh check. The suite builds with an empty VITE_MIGRATION_SERVICE_URL → runCheck resolves
    // "unreachable" and the modal settles out of `checking` into a terminal (not-configured) view.
    await settle(el);
    await modal.updateComplete;
    expect(modal.checking).toBe(false);
    expect(el._updateModalOutcome).toBe("unreachable");
    expect(
      modal.shadowRoot.querySelector('[data-testid="unyt-update-modal-not-configured"]')
    ).toBeTruthy();
  });

  it("the download-button check holds the 'searching' state until the minimum floor elapses", async () => {
    const el = await mount();
    el._updateCheckMinSearchMs = 120; // small but real, to prove the floor is honoured
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    el.dispatchEvent(new CustomEvent("open-update-check", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(modal.open).toBe(true);
    expect(modal.checking).toBe(true);

    // runCheck resolves ~instantly (no URL → "unreachable"), but a macrotask tick is well within the
    // floor, so the modal must still be searching.
    await new Promise(r => setTimeout(r, 0));
    await el.updateComplete;
    expect(modal.checking).toBe(true);

    // Past the floor, it settles into the terminal view.
    await new Promise(r => setTimeout(r, 200));
    await el.updateComplete;
    await modal.updateComplete;
    expect(modal.checking).toBe(false);
    expect(el._updateModalOutcome).toBe("unreachable");
  });

  it("open-update-modal opens the modal from cache (NO re-check)", async () => {
    const el = await mount();
    const runSpy = vi.spyOn(migrationUpdateService, "runCheck");
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    // Banner path: open from the already-cached detection state — runCheck must NOT be called, and
    // the modal never enters the checking state.
    el.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(modal.open).toBe(true);
    expect(modal.checking).toBe(false);
    expect(el._updateModalOutcome).toBe(null);
    expect(runSpy).not.toHaveBeenCalled();
    runSpy.mockRestore();
  });

  it("Start migration opens the wizard when readiness is 'ready' (both lists clear)", async () => {
    readinessMock.mockResolvedValue({
      status: "ready",
      actionCount: 0,
      watchTotal: 0,
      watchIncompleteCount: 0,
    });
    sessionManager.mode.set("app");
    const el = await mount();
    // Stub the wizard open so the heavy real wizard isn't mounted — we only verify the hand-off.
    el._openMigrationWizard = vi.fn();
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    el.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
    await el.updateComplete;

    modal.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
    await settle(el);
    expect(readinessMock).toHaveBeenCalled();
    expect(el._openMigrationWizard).toHaveBeenCalledOnce();
    expect(el._updateModalOpen).toBe(false);
    expect(el._updateModalBlockReason).toBe("");
  });

  it("Start migration BLOCKS on 'unresolved' → the wait/contact view, no wizard", async () => {
    readinessMock.mockResolvedValue({
      status: "unresolved",
      actionCount: 1,
      watchTotal: 0,
      watchIncompleteCount: 0,
    });
    sessionManager.mode.set("app");
    const el = await mount();
    el._openMigrationWizard = vi.fn();
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    el.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
    await el.updateComplete;

    modal.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
    await settle(el);
    expect(el._openMigrationWizard).not.toHaveBeenCalled();
    expect(el._updateModalBlockReason).toBe("unresolved");
    expect(el._updateModalOpen).toBe(true);
    await modal.updateComplete;
    expect(
      modal.shadowRoot.querySelector('[data-testid="unyt-update-modal-unresolved"]')
    ).toBeTruthy();
  });

  it("Start migration BLOCKS on 'clear-watch' → the safe watch-cleanup view, no wizard", async () => {
    readinessMock.mockResolvedValue({
      status: "clear-watch",
      actionCount: 0,
      watchTotal: 2,
      watchIncompleteCount: 0,
    });
    sessionManager.mode.set("app");
    const el = await mount();
    el._openMigrationWizard = vi.fn();
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    el.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
    await el.updateComplete;

    modal.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
    await settle(el);
    expect(el._openMigrationWizard).not.toHaveBeenCalled();
    expect(el._updateModalBlockReason).toBe("clear-watch");
    await modal.updateComplete;
    expect(
      modal.shadowRoot.querySelector('[data-testid="unyt-update-modal-clear-watch"]')
    ).toBeTruthy();
  });

  it("Start migration does NOT proceed when the readiness check fails (conservative)", async () => {
    readinessMock.mockRejectedValue(new Error("db read failed"));
    sessionManager.mode.set("app");
    const el = await mount();
    el._openMigrationWizard = vi.fn();
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    el.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
    await el.updateComplete;

    modal.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
    await settle(el);
    // Indeterminate → neither the wizard nor a block view; the migration view stays for a retry.
    expect(el._openMigrationWizard).not.toHaveBeenCalled();
    expect(el._updateModalBlockReason).toBe("");
    expect(el._updateModalOpen).toBe(true);
  });

  /**
   * The home dashboard is app-LESS: the window is bound to no network, so there is no conductor
   * connection. Readiness resolves every watched transaction through `get_transaction`, which is
   * neither an enforced boot call nor a bypass call — with no app bound the enforced trio can
   * never complete, so the read is never dispatched and only the queue's 5-minute stall timeout
   * ends it. That is the reported hang: Start-migration does nothing at all.
   *
   * The fix gates the funnel on being inside the app, so readiness is never started there.
   */
  it("Start migration from the DASHBOARD never starts the readiness check (it cannot finish there)", async () => {
    // A readiness promise that never settles stands in for the stalled zome-call queue.
    readinessMock.mockReturnValue(new Promise(() => {}));
    sessionManager.mode.set("home"); // app-less dashboard
    const el = await mount();
    el._openMigrationWizard = vi.fn();
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    el.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
    await el.updateComplete;

    modal.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
    await settle(el);

    expect(readinessMock).not.toHaveBeenCalled();
    expect(el._openMigrationWizard).not.toHaveBeenCalled();
    // Not a dead button: the modal answers immediately with the "open your network" view.
    expect(el._updateModalBlockReason).toBe("open-app");
    expect(el._updateModalOpen).toBe(true);
    await modal.updateComplete;
    expect(
      modal.shadowRoot.querySelector('[data-testid="unyt-update-modal-open-app"]')
    ).toBeTruthy();
  });

  it("the dashboard block view's action enters the network, where migration can be started", async () => {
    readinessMock.mockReturnValue(new Promise(() => {}));
    sessionManager.mode.set("home");
    networkManager.networks.set([fakeNetwork]);
    const el = await mount();
    const openApp = vi.spyOn(el, "_openApp").mockImplementation(() => {});
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    el.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
    await el.updateComplete;
    modal.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
    await settle(el);
    await modal.updateComplete;

    (
      modal.shadowRoot.querySelector('[data-testid="unyt-update-modal-open-app-action"]') as
        | HTMLElement
        | undefined
    )?.click();
    await settle(el);

    expect(openApp).toHaveBeenCalledWith("app-test");
    // The modal steps aside so the user lands in the network; the banner keeps the requirement.
    expect(el._updateModalOpen).toBe(false);
    expect(el._updateModalBlockReason).toBe("");
    openApp.mockRestore();
  });

  it("with no network to enter, the dashboard block view STAYS — never a silent close", async () => {
    // Closing onto a dashboard whose undismissable banner still demands a migration, having given
    // the user no way to start one, is the dead button again.
    readinessMock.mockReturnValue(new Promise(() => {}));
    sessionManager.mode.set("home");
    networkManager.networks.set([{ ...fakeNetwork, enabled: false }]);
    const el = await mount();
    const openApp = vi.spyOn(el, "_openApp").mockImplementation(() => {});
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    el.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
    await el.updateComplete;
    modal.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
    await settle(el);
    await modal.updateComplete;

    (
      modal.shadowRoot.querySelector('[data-testid="unyt-update-modal-open-app-action"]') as
        | HTMLElement
        | undefined
    )?.click();
    await settle(el);

    expect(openApp).not.toHaveBeenCalled();
    expect(el._updateModalOpen).toBe(true);
    expect(el._updateModalBlockReason).toBe("open-app");
    openApp.mockRestore();
  });

  it("a second Start-migration click while the check runs doesn't stack another check", async () => {
    let resolveReadiness!: (r: unknown) => void;
    readinessMock.mockReturnValue(new Promise(r => (resolveReadiness = r)));
    sessionManager.mode.set("app");
    const el = await mount();
    el._openMigrationWizard = vi.fn();
    const modal = el.shadowRoot.querySelector("migration-update-modal") as any;

    el.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
    await el.updateComplete;

    modal.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
    modal.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
    await settle(el);
    expect(readinessMock).toHaveBeenCalledTimes(1);

    // Once it settles the funnel is usable again.
    resolveReadiness({ status: "ready", actionCount: 0, watchTotal: 0, watchIncompleteCount: 0 });
    await settle(el);
    expect(el._openMigrationWizard).toHaveBeenCalledOnce();
  });
});
