import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resetAppShell, teardownAppShell } from "../__test-utils__/app-shell";

/**
 * Component tests for the app shell's per-mode ROUTE gating (happy-dom).
 *
 * `app-shell-render-views.test.ts` covers which runtime-boot/loading/error view
 * renders; `navigation-and-router.test.ts` covers the router → `unyt-route-to`
 * dispatch contract and the nav bar's tab-active state. This file covers the
 * layer between them: `<app-root>`'s `handleRouteTo()` access guard and its
 * `updated()` re-evaluation backstop, which together decide whether a routed
 * view is allowed for the current `uiMode` or bounced back to home.
 *
 * Regression: in Basic mode, clicking the "Networks" tab (which navigates to
 * `page("/admin")` → routeKey "admin", access "public") used to be bounced back
 * to the dashboard because the `updated()` backstop redirected ANY
 * `currentRoute === "admin"` for non-developers — even though the base
 * Networks view is a public route the nav bar shows in every mode. Only the
 * developer-only `dev` (Build) route and the deeper `/admin/:tab` access-"admin"
 * sub-routes stay gated.
 *
 * Seam: the REAL `<app-root>` is mounted with the real service singletons. The
 * `page` module is mocked so `sendTo()`'s `page.redirect(...)` is captured
 * without a real navigation (a redirect never round-trips back to change
 * `currentRoute`, so "redirected" is observed via the recorded redirect and
 * "navigated" via `currentRoute` staying put). `connectionService.unytStore` is
 * stubbed with a completed `agentSettings` signal so `uiMode` / `_settingsLoaded`
 * resolve deterministically (the real store's `agentSettings` fetches from
 * IndexedDB, which happy-dom lacks). Only the Tauri IPC boundary is mocked.
 */

const { pageMock } = vi.hoisted(() => {
  const navigations: string[] = [];
  const redirects: string[] = [];
  const fn = ((patternOrPath: string, handler?: (ctx: any) => void) => {
    // Route registrations (setupRoutes) pass a handler; bare navigations don't.
    if (typeof handler !== "function") navigations.push(patternOrPath);
  }) as any;
  fn.redirect = (path: string) => redirects.push(path);
  fn.start = () => {};
  return { pageMock: { fn, navigations, redirects } };
});

vi.mock("page", () => ({ default: pageMock.fn }));

import "../app-element";
import { tauriBridgeService } from "../services/client/tauri-bridge-service";
import { sessionManager } from "../services/client/session-manager";
import { connectionService } from "../services/client/connection-service";
import { UiMode } from "../services/ui-mode";
import { RUNTIME_STATUS } from "../types/runtime";

/** Minimal stand-in for the parts of UnytStore the loading render + route
 *  guards read. `agentSettings` drives `uiMode` / `_settingsLoaded`. */
function makeStoreStub(uiMode: UiMode) {
  return {
    agentSettings: { get: () => ({ status: "completed", value: [{ uiMode }] }) },
    boot: { get: () => undefined },
    criticalDataPreloaded: { get: () => false },
    preloadTimedOut: { get: () => false },
  } as any;
}

/** Store stub whose `agentSettings` starts UNRESOLVED (pending) and resolves on
 *  demand — models the boot window where route handlers run synchronously
 *  before `uiMode` is known and `handleRouteTo()` skips its access guard. */
function makeLateStoreStub(uiMode: UiMode) {
  let status = "pending";
  return {
    stub: {
      agentSettings: { get: () => ({ status, value: [{ uiMode }] }) },
      boot: { get: () => undefined },
      criticalDataPreloaded: { get: () => false },
      preloadTimedOut: { get: () => false },
    } as any,
    resolveSettings: () => {
      status = "completed";
    },
  };
}

/** Let SignalWatcher's scheduled update land, then await Lit's render + updated(). */
async function settle(el: any): Promise<void> {
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
}

/**
 * Mount `<app-root>` for the given mode, parked in the loading-no-nav view so
 * the render stays minimal while the route guards still run in `updated()`.
 */
async function mount(uiMode: UiMode): Promise<any> {
  (connectionService as any).unytStore = makeStoreStub(uiMode);

  const el: any = document.createElement("app-root");
  el._triggerSessionRestore = vi.fn().mockResolvedValue(undefined);
  el._sessionRestoreTriggered = true;
  document.body.appendChild(el);

  tauriBridgeService.state.set({
    status: { status: RUNTIME_STATUS.STARTING },
    backendReady: true,
    port: 1420,
  });
  sessionManager.lifecycle.set("connecting");

  await settle(el);
  pageMock.redirects.length = 0;
  pageMock.navigations.length = 0;
  return el;
}

/** Dispatch the exact `unyt-route-to` event the router emits for `/<routeKey>`. */
function routeTo(routeKey: string, access: "public" | "admin" | "dev"): void {
  window.dispatchEvent(
    new CustomEvent("unyt-route-to", {
      detail: { routeKey, access, context: { path: `/${routeKey}`, params: {} } },
    })
  );
}

beforeEach(resetAppShell);

afterEach(() => {
  teardownAppShell();
  (connectionService as any).unytStore = undefined;
});

describe("app-root route gating by uiMode", () => {
  it("Basic mode: the Networks tab (routeKey 'admin', access 'public') navigates without a redirect", async () => {
    const el = await mount(UiMode.Basic);

    routeTo("admin", "public");
    await settle(el);

    // Navigable: the app lands on the network route and is NOT bounced home.
    expect(el.currentRoute).toBe("admin");
    expect(pageMock.redirects).not.toContain("/");
  });

  it("Developer (Build) mode: the Networks route still navigates", async () => {
    const el = await mount(UiMode.Developer);

    routeTo("admin", "public");
    await settle(el);

    expect(el.currentRoute).toBe("admin");
    expect(pageMock.redirects).not.toContain("/");
  });

  it("Prototype mode: the Networks route still navigates", async () => {
    const el = await mount(UiMode.Prototype);

    routeTo("admin", "public");
    await settle(el);

    expect(el.currentRoute).toBe("admin");
    expect(pageMock.redirects).not.toContain("/");
  });

  it("Basic mode: the developer-only Build ('dev') route is still redirected home", async () => {
    const el = await mount(UiMode.Basic);

    routeTo("dev", "dev");
    await settle(el);

    // Access guard bounces it before currentRoute becomes "dev".
    expect(el.currentRoute).not.toBe("dev");
    expect(pageMock.redirects).toContain("/");
  });

  it("updated() backstop: a Basic user already parked on 'admin' is kept; on 'dev' is redirected", async () => {
    const el = await mount(UiMode.Basic);

    // The `admin` route survives the settings-loaded re-evaluation.
    el.currentRoute = "admin";
    await settle(el);
    expect(el.currentRoute).toBe("admin");
    expect(pageMock.redirects).not.toContain("/");

    // The developer-only `dev` route is still bounced by the same backstop.
    el.currentRoute = "dev";
    await settle(el);
    expect(pageMock.redirects).toContain("/");
  });

  /** Mount with settings still PENDING (guard skipped), dispatch a route, then
   *  resolve settings and let `updated()` re-evaluate — the deep-link/refresh
   *  boot window for a Basic user. */
  async function mountLateAndRoute(
    routeKey: string,
    access: "public" | "admin" | "dev"
  ): Promise<any> {
    const { stub, resolveSettings } = makeLateStoreStub(UiMode.Basic);
    (connectionService as any).unytStore = stub;

    const el: any = document.createElement("app-root");
    el._triggerSessionRestore = vi.fn().mockResolvedValue(undefined);
    el._sessionRestoreTriggered = true;
    document.body.appendChild(el);
    tauriBridgeService.state.set({
      status: { status: RUNTIME_STATUS.STARTING },
      backendReady: true,
      port: 1420,
    });
    sessionManager.lifecycle.set("connecting");
    await settle(el);
    pageMock.redirects.length = 0;

    // Dispatch while settings are unresolved: the access guard is skipped and
    // the route (with its access) is stored.
    routeTo(routeKey, access);
    await settle(el);
    expect(el.currentRoute).toBe(routeKey);
    expect(pageMock.redirects).not.toContain("/");

    // Settings resolve to Basic → the updated() backstop re-evaluates.
    resolveSettings();
    el.requestUpdate();
    await settle(el);
    return el;
  }

  it("Basic mode deep link: /admin/:tab (access 'admin') dispatched before settings load is re-gated once they resolve", async () => {
    await mountLateAndRoute("admin", "admin");
    expect(pageMock.redirects).toContain("/");
  });

  it("Basic mode deep link: /admin/new-lane (access 'admin') dispatched before settings load is re-gated once they resolve", async () => {
    await mountLateAndRoute("new-lane", "admin");
    expect(pageMock.redirects).toContain("/");
  });

  it("Basic mode deep link: bare /admin (access 'public') dispatched before settings load STAYS once they resolve", async () => {
    const el = await mountLateAndRoute("admin", "public");
    expect(el.currentRoute).toBe("admin");
    expect(pageMock.redirects).not.toContain("/");
  });

  it("Basic mode: an admin-access route restored from localStorage is re-gated on boot", async () => {
    // A previous session (e.g. Developer mode) parked on an admin sub-route;
    // the restore path never re-dispatches through the router.
    localStorage.setItem("unyt-current-route", "admin");
    localStorage.setItem("unyt-current-route-access", "admin");

    const el = await mount(UiMode.Basic);
    // mount() clears redirect capture after the initial settle, so re-trigger
    // the backstop with settings loaded.
    el.requestUpdate();
    await settle(el);
    expect(pageMock.redirects).toContain("/");
  });

  it("a build without the developer features restores a saved Prototype route as transactions", async () => {
    vi.stubEnv("VITE_DEV_FEATURES_ENABLED", "false");
    localStorage.setItem("unyt-current-route", "prototype");

    const el = await mount(UiMode.Basic);
    vi.unstubAllEnvs();

    expect(el.currentRoute).toBe("transactions");
  });
});
