import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

/**
 * Tests for the hashbang router mapping (src/router.ts) and the navigation-bar
 * active state (src/components/navigation-bar.ts), run under happy-dom.
 *
 * The page.js module is mocked: `page(pattern, handler)` registrations are
 * captured so the route table can be exercised by invoking the captured
 * handlers directly, `page(path)` navigations and `page.redirect(path)` calls
 * are recorded, and `page.start(opts)` is a no-op recorder. Both router.ts and
 * navigation-bar.ts import the same `page` default export, so one mock covers
 * the dispatch contract AND the nav-bar's tab navigation.
 *
 * happy-dom notes:
 * - happy-dom 20.x provides a real ResizeObserver and a settable
 *   window.innerWidth, so no stubs are needed.
 * - getBoundingClientRect() returns all-zero rects, so the animated
 *   `.active-indicator` geometry (left/width) is NOT asserted here — only the
 *   class-based active state, which is what routing actually keys off.
 */

const { pageMock } = vi.hoisted(() => {
  const registrations = new Map<string, (ctx: any) => void>();
  const navigations: string[] = [];
  const redirects: string[] = [];
  const startCalls: Record<string, unknown>[] = [];
  const fn = ((patternOrPath: string, handler?: (ctx: any) => void) => {
    if (typeof handler === "function") {
      registrations.set(patternOrPath, handler);
    } else {
      navigations.push(patternOrPath);
    }
  }) as any;
  fn.redirect = (path: string) => redirects.push(path);
  fn.start = (opts: Record<string, unknown>) => startCalls.push(opts);
  return { pageMock: { fn, registrations, navigations, redirects, startCalls } };
});

vi.mock("page", () => ({ default: pageMock.fn }));

// Isolate the nav-bar's "check for updates" button from the real update service (which pulls in
// network-manager); the header only needs runCheck() to be callable and awaitable.
const { runCheckMock } = vi.hoisted(() => ({ runCheckMock: vi.fn() }));
vi.mock("../../services/migration-update-service", () => ({
  migrationUpdateService: { runCheck: runCheckMock },
}));

import { setupRoutes, type RouteToEventDetail } from "../../router";
import "../navigation-bar";
import { getCopy } from "../../copy/copy";
import { UiMode } from "../../services/ui-mode";
import { iconExists } from "../../__test-utils__/icon-assets";
// The real connection singleton (the navbar reads the same instance via the
// services index) — the identicon-reactivity test drives its health signal.
import { connectionService } from "../../services/client/connection-service";

const received: RouteToEventDetail[] = [];
window.addEventListener("unyt-route-to", e =>
  received.push((e as CustomEvent<RouteToEventDetail>).detail)
);

beforeAll(() => {
  setupRoutes();
});

beforeEach(() => {
  received.length = 0;
  pageMock.navigations.length = 0;
  pageMock.redirects.length = 0;
});

describe("router: setupRoutes → unyt-route-to dispatch contract", () => {
  // The route table exactly as registered in src/router.ts. Note the access
  // values asserted here are the REAL current behavior: bare `/admin` is
  // dispatched with access "public" while `/admin/:tab` uses "admin" — see
  // the dedicated comment on that row.
  const simpleRoutes: Array<[pattern: string, routeKey: string, access: string]> = [
    ["/", "apps", "public"],
    ["/apps", "apps", "public"],
    ["/transactions", "transactions", "public"],
    ["/history", "history", "public"],
    ["/settings", "settings", "public"],
    // /migration was retired: the close wizard is a modal over the home
    // dashboard now (app-element._migrationWizardOpen), not a route.
    // /migration-import was retired: the join flow owns the restore path now
    // (migration is checked BEFORE install in network-join-dialog).
    // Suspicious but real: /admin dispatches access "public" although
    // /admin/:tab dispatches "admin" for the same view.
    ["/admin", "admin", "public"],
    ["/admin/new-lane", "new-lane", "admin"],
    ["/admin/:tab", "admin", "admin"],
    ["/prototype", "prototype", "public"],
    ["/dev", "dev", "dev"],
    // Registered but unreachable in real page.js: "/dev/:folder" is registered
    // first and matches any single-segment /dev/x without calling next(), so
    // this handler is shadowed. We still verify its registration contract.
    ["/dev/:tab", "dev", "dev"],
  ];

  it.each(simpleRoutes)(
    "%s dispatches routeKey=%s access=%s with the page context and no extraRouteParams",
    (pattern, routeKey, access) => {
      const handler = pageMock.registrations.get(pattern);
      expect(handler, `route ${pattern} should be registered`).toBeTypeOf("function");

      const ctx = { path: pattern, params: { tab: "lanes" } };
      handler!(ctx);

      expect(received).toHaveLength(1);
      const detail = received[0]!;
      expect(detail.routeKey).toBe(routeKey);
      expect(detail.access).toBe(access);
      expect(detail.context).toBe(ctx);
      expect("extraRouteParams" in detail).toBe(false);
    }
  );

  it("dev detail routes attach extraRouteParams (folder / activeTab / entity id)", () => {
    const agreements = pageMock.registrations.get("/dev/:folder/agreements/:id")!;
    agreements({ path: "/dev/f1/agreements/a1", params: { folder: "f1", id: "a1" } });
    expect(received[0]!.routeKey).toBe("dev");
    expect(received[0]!.access).toBe("dev");
    expect(received[0]!.extraRouteParams).toEqual({
      folder: "f1",
      activeTab: "agreements",
      agreementId: "a1",
    });

    const templates = pageMock.registrations.get("/dev/:folder/templates/:id")!;
    templates({ path: "/dev/f2/templates/t9", params: { folder: "f2", id: "t9" } });
    expect(received[1]!.extraRouteParams).toEqual({
      folder: "f2",
      activeTab: "templates",
      templateId: "t9",
    });

    const folder = pageMock.registrations.get("/dev/:folder")!;
    folder({ path: "/dev/drafts", params: { folder: "drafts" } });
    expect(received[2]!.routeKey).toBe("dev");
    expect(received[2]!.extraRouteParams).toEqual({ folder: "drafts" });
  });

  it("/prototype redirects home and dispatches nothing in a build without the developer features", () => {
    vi.stubEnv("VITE_DEV_FEATURES_ENABLED", "false");
    pageMock.registrations.get("/prototype")!({ path: "/prototype", params: {} });
    vi.unstubAllEnvs();

    expect(pageMock.redirects).toEqual(["/"]);
    expect(received).toHaveLength(0);
  });

  it("the wildcard route dispatches not-found for an unknown path", () => {
    const wildcard = pageMock.registrations.get("*")!;
    const ctx = { path: "/definitely-not-a-route", params: {} };
    wildcard(ctx);

    expect(received).toHaveLength(1);
    expect(received[0]!.routeKey).toBe("not-found");
    expect(received[0]!.access).toBe("public");
    expect(pageMock.redirects).toHaveLength(0);
  });

  it("the // hashbang+popstate workaround redirects to the single-slash path without dispatching", () => {
    const wildcard = pageMock.registrations.get("*")!;
    wildcard({ path: "//dev/f1/agreements/a1", params: {} });

    expect(pageMock.redirects).toEqual(["/dev/f1/agreements/a1"]);
    expect(received).toHaveLength(0);

    // Any number of leading slashes collapses to one.
    wildcard({ path: "///transactions", params: {} });
    expect(pageMock.redirects[1]).toBe("/transactions");
    expect(received).toHaveLength(0);
  });

  it("setupRoutes is idempotent (window._unytRouterStarted guard) and starts page in hashbang mode once", () => {
    expect((window as any)._unytRouterStarted).toBe(true);
    expect(pageMock.startCalls).toEqual([{ hashbang: true }]);

    const registrationCount = pageMock.registrations.size;
    setupRoutes(); // second call must be a no-op
    setupRoutes(); // and a third

    expect(pageMock.registrations.size).toBe(registrationCount);
    expect(pageMock.startCalls).toHaveLength(1);
  });
});

describe("navigation-bar: active tab state + tab navigation", () => {
  const HOME = getCopy("home");
  const NETWORKS = getCopy("networks");
  const BUILD = getCopy("build");
  const PROTOTYPE = getCopy("prototype");
  // happy-dom default viewport width (1024) is <= the 1100px DESKTOP
  // breakpoint, so the component sees isDesktopNarrow=true / isMobile=false.
  const DEFAULT_WIDTH = window.innerWidth;

  afterEach(() => {
    document.body.innerHTML = "";
    window.innerWidth = DEFAULT_WIDTH;
  });

  async function mountNav(props: Partial<{ activeTab: string; uiMode: UiMode }> = {}) {
    const el: any = document.createElement("navigation-bar");
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }

  function tabTexts(el: any): string[] {
    return Array.from(el.shadowRoot.querySelectorAll(".tab")).map(t =>
      ((t as HTMLElement).textContent || "").trim()
    );
  }

  function tabByText(el: any, text: string): HTMLElement {
    const tab = Array.from(el.shadowRoot.querySelectorAll(".tab")).find(t =>
      ((t as HTMLElement).textContent || "").includes(text)
    ) as HTMLElement;
    expect(tab, `tab "${text}" should be rendered`).toBeTruthy();
    return tab;
  }

  it("the tab matching activeTab carries the active class, and switching activeTab moves it", async () => {
    const el = await mountNav({ activeTab: "transactions" });

    let active = el.shadowRoot.querySelectorAll(".tab.active");
    expect(active).toHaveLength(1);
    expect(active[0].textContent).toContain(HOME);

    el.activeTab = "admin";
    await el.updateComplete;

    active = el.shadowRoot.querySelectorAll(".tab.active");
    expect(active).toHaveLength(1);
    expect(active[0].textContent).toContain(NETWORKS);
    expect(tabByText(el, HOME).classList.contains("active")).toBe(false);
  });

  it("clicking a tab navigates via page('/<tab>'), dispatches change-tab, and updates activeTab", async () => {
    const el = await mountNav({ activeTab: "transactions" });
    const changeTabEvents: CustomEvent[] = [];
    el.addEventListener("change-tab", (e: CustomEvent) => changeTabEvents.push(e));

    tabByText(el, NETWORKS).click();
    await el.updateComplete;

    expect(pageMock.navigations).toEqual(["/admin"]);
    expect(changeTabEvents).toHaveLength(1);
    expect(changeTabEvents[0]!.detail).toEqual({ tab: "admin" });
    expect(changeTabEvents[0]!.composed).toBe(true);
    expect(el.activeTab).toBe("admin");
    expect(tabByText(el, NETWORKS).classList.contains("active")).toBe(true);
  });

  it("Basic mode renders only the public tabs — no build/prototype", async () => {
    const el = await mountNav({ uiMode: UiMode.Basic });
    const texts = tabTexts(el);
    expect(texts).toContain(HOME);
    expect(texts).toContain(NETWORKS);
    expect(texts.join(" ")).not.toContain(BUILD);
    expect(texts.join(" ")).not.toContain(PROTOTYPE);
    expect(el.shadowRoot.querySelector("sl-dropdown")).toBeNull();
  });

  it("Developer mode adds the build (dev) tab inline but still hides prototype", async () => {
    const el = await mountNav({ uiMode: UiMode.Developer });
    const texts = tabTexts(el);
    expect(texts).toContain(BUILD);
    expect(texts.join(" ")).not.toContain(PROTOTYPE);
    // One gated tab → no "Advanced" collapse dropdown even on a narrow desktop.
    expect(el.shadowRoot.querySelector("sl-dropdown")).toBeNull();
  });

  it("Prototype mode on a narrow desktop collapses dev+prototype into the Advanced dropdown", async () => {
    // Default happy-dom width (1024) is within the collapse window
    // (isDesktopNarrow && !isMobile) and Prototype mode gates 2 tabs.
    const el = await mountNav({ uiMode: UiMode.Prototype });

    const dropdown = el.shadowRoot.querySelector("sl-dropdown");
    expect(dropdown).not.toBeNull();
    const items = Array.from(el.shadowRoot.querySelectorAll("sl-menu-item")) as HTMLElement[];
    expect(items.map(i => (i.textContent || "").trim())).toEqual([BUILD, PROTOTYPE]);

    // The dropdown trigger reflects the active state for the collapsed tabs.
    el.activeTab = "dev";
    await el.updateComplete;
    const trigger = el.shadowRoot.querySelector("sl-dropdown .tab") as HTMLElement;
    expect(trigger.classList.contains("active")).toBe(true);

    // Selecting a collapsed item navigates like a regular tab.
    const protoItem = items.find(i => (i.textContent || "").includes(PROTOTYPE))!;
    protoItem.click();
    await el.updateComplete;
    expect(pageMock.navigations).toEqual(["/prototype"]);
    expect(el.activeTab).toBe("prototype");
  });

  it("Prototype mode on a wide desktop renders dev+prototype as flat tabs (no dropdown)", async () => {
    window.innerWidth = 1300; // above the 1100px DESKTOP breakpoint
    const el = await mountNav({ uiMode: UiMode.Prototype });

    expect(el.shadowRoot.querySelector("sl-dropdown")).toBeNull();
    const texts = tabTexts(el);
    expect(texts).toContain(BUILD);
    expect(texts).toContain(PROTOTYPE);

    el.activeTab = "prototype";
    await el.updateComplete;
    const active = el.shadowRoot.querySelectorAll(".tab.active");
    expect(active).toHaveLength(1);
    expect(active[0].textContent).toContain(PROTOTYPE);
  });

  it("mobile: hamburger toggles the menu and choosing an item navigates and closes it", async () => {
    window.innerWidth = 500; // <= 600px MOBILE breakpoint
    const el = await mountNav({ activeTab: "transactions" });

    expect(el.shadowRoot.querySelector(".mobile-menu-dropdown")).toBeNull();
    (el.shadowRoot.querySelector(".hamburger-menu") as HTMLElement).click();
    await el.updateComplete;

    const menu = el.shadowRoot.querySelector(".mobile-menu-dropdown");
    expect(menu).not.toBeNull();
    const items = Array.from(menu!.querySelectorAll(".mobile-menu-item")) as HTMLElement[];
    const networksItem = items.find(i => (i.textContent || "").includes(NETWORKS))!;
    expect(networksItem).toBeTruthy();

    networksItem.click();
    await el.updateComplete;

    expect(pageMock.navigations).toEqual(["/admin"]);
    expect(el.activeTab).toBe("admin");
    // Selecting a tab closes the mobile menu.
    expect(el.shadowRoot.querySelector(".mobile-menu-dropdown")).toBeNull();
  });

  it("inside a network shows the HoloFuel icon, and clicking it goes home", async () => {
    const el = await mountNav({ activeTab: "admin" });
    const mark = el.shadowRoot.querySelector("#unyt-logo") as HTMLElement;

    expect(mark.getAttribute("name")).toBe("holofuel-icon");
    expect(iconExists("unyt", mark.getAttribute("name"))).toBe(true);

    mark.click();
    await el.updateComplete;
    // Outside Tauri there is no dashboard, so home is the transactions view.
    expect(pageMock.navigations).toEqual(["/transactions"]);
    expect(el.activeTab).toBe("transactions");
  });

  it("inside a network of a Circulo release keeps the Circulo logo", async () => {
    vi.stubEnv("VITE_IS_CIRCULO_RELEASE", "true");
    try {
      const el = await mountNav({ activeTab: "transactions" });
      expect(el.shadowRoot.querySelector("#circulo-logo")?.getAttribute("name")).toBe(
        "circulo-logo"
      );
      expect(el.shadowRoot.querySelector("#unyt-logo")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("navigation-bar: dashboard header controls (identicon + check-updates)", () => {
  // identicon-component paints onto a canvas during render; happy-dom has none, so give it an
  // absorbing 2D-context stub (same pattern as network-dashboard.test.ts).
  const canvasCtxStub: any = new Proxy(
    {},
    {
      get: (t: any, p: string | symbol) =>
        p === "then" ? undefined : (t[p] ??= () => canvasCtxStub),
      set: () => true,
    }
  );
  (globalThis.HTMLCanvasElement.prototype as any).getContext = () => canvasCtxStub;

  afterEach(() => {
    document.body.innerHTML = "";
    runCheckMock.mockReset();
    // Drop any per-test stub of the connection pubkey + reset health so the
    // real getter (null until a client exists) governs the next test.
    delete (connectionService as any).myPubKeyB64;
    connectionService.connectionHealth.set("connecting");
  });

  async function mountNav(props: Record<string, unknown>) {
    const el: any = document.createElement("navigation-bar");
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }

  it("renders the download button immediately left of the identicon (both from the passed key), and the button emits open-update-check", async () => {
    const el = await mountNav({ isDashboard: true, dashboardAgentKey: "uhCAk_boot" });

    const right = el.shadowRoot.querySelector(".right-section");
    const download = right.querySelector('[data-testid="unyt-check-updates"]') as HTMLButtonElement;
    const identicon = right.querySelector("identicon-component");
    expect(download).toBeTruthy();
    expect(identicon?.getAttribute("pubkey")).toBe("uhCAk_boot");
    // Download precedes the identicon in DOM order → sits to its left in the flex row.
    expect(
      download.compareDocumentPosition(identicon!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // The button no longer runs the check itself — it opens the shell's update modal (which
    // owns the fresh check + result) via a composed, bubbling event. No hover-title hint.
    const events: CustomEvent[] = [];
    el.addEventListener("open-update-check", (e: CustomEvent) => events.push(e));
    download.click();
    expect(events).toHaveLength(1);
    expect(events[0]!.bubbles).toBe(true);
    expect(events[0]!.composed).toBe(true);
    expect(runCheckMock).not.toHaveBeenCalled();
    expect(download.getAttribute("title")).toBe("Check for updates");
  });

  it("keeps the Unyt logo on the dashboard, where no network is open", async () => {
    const el = await mountNav({ isDashboard: true });
    const mark = el.shadowRoot.querySelector("#unyt-logo");
    expect(mark?.getAttribute("name")).toBe("logo");
    expect(iconExists("unyt", mark?.getAttribute("name"))).toBe(true);
  });

  it("uses the passed dashboard key only as a fallback — a resolved client key wins", async () => {
    const el = await mountNav({ isDashboard: true, dashboardAgentKey: "uhCAk_boot" });
    expect(el.shadowRoot.querySelector("identicon-component")?.getAttribute("pubkey")).toBe(
      "uhCAk_boot"
    );
    el.agentKey = "uhCAk_client";
    await el.updateComplete;
    expect(el.shadowRoot.querySelector("identicon-component")?.getAttribute("pubkey")).toBe(
      "uhCAk_client"
    );
  });

  it("onboarding start page (onboardingCard) hides the check-updates button but keeps the identicon", async () => {
    const el = await mountNav({
      isDashboard: true,
      onboardingCard: true,
      dashboardAgentKey: "uhCAk_boot",
    });
    expect(el.shadowRoot.querySelector('[data-testid="unyt-check-updates"]')).toBeNull();
    expect(el.shadowRoot.querySelector("identicon-component")?.getAttribute("pubkey")).toBe(
      "uhCAk_boot"
    );
  });

  it("dashboard identicon appears reactively once the connection resolves the key (none fed in)", async () => {
    // The post-onboarding app-view navbar is fed NEITHER agentKey nor
    // dashboardAgentKey, so the identicon depends entirely on the live connection.
    // Regression: a one-shot myPubKey read at mount left it blank forever whenever
    // the navbar mounted before the client was ready.
    connectionService.connectionHealth.set("connecting");
    const el = await mountNav({ isDashboard: true });

    // Client not ready yet → no resolvable key → no identicon.
    expect(el.shadowRoot.querySelector("identicon-component")).toBeNull();

    // Client connects: myPubKey becomes readable and health flips → the
    // SignalWatcher re-renders and the identicon paints in place (no remount).
    const resolved = "uhCAk_resolved_key";
    Object.defineProperty(connectionService, "myPubKeyB64", {
      get: () => resolved,
      configurable: true,
    });
    connectionService.connectionHealth.set("connected");
    await el.updateComplete;

    expect(el.shadowRoot.querySelector("identicon-component")?.getAttribute("pubkey")).toBe(
      resolved
    );
  });

  it("an explicit agentKey still wins over the live connection key", async () => {
    Object.defineProperty(connectionService, "myPubKeyB64", {
      get: () => "uhCAk_connection",
      configurable: true,
    });
    connectionService.connectionHealth.set("connected");
    const el = await mountNav({ isDashboard: true, agentKey: "uhCAk_explicit" });
    expect(el.shadowRoot.querySelector("identicon-component")?.getAttribute("pubkey")).toBe(
      "uhCAk_explicit"
    );
  });

  it("latches the identicon: once shown, a transient empty key source can never blank it (monotonic)", async () => {
    const stubKey = (value: string | null) =>
      Object.defineProperty(connectionService, "myPubKeyB64", {
        get: () => value,
        configurable: true,
      });

    // Phase 1 — first resolve: client connected, pubkey readable → identicon paints.
    stubKey("uhCAk_live_key");
    connectionService.connectionHealth.set("connected");
    const el = await mountNav({ isDashboard: true });
    expect(el.shadowRoot.querySelector("identicon-component")?.getAttribute("pubkey")).toBe(
      "uhCAk_live_key"
    );

    // Phase 2 — transient reconnect: the pubkey source momentarily goes empty AND
    // health flips. Un-latched, the resolved key recomputes to "" and the identicon
    // unmounts (a blank header on every reconnect). The latch holds the last non-empty
    // key, so the identicon stays put — this is the hardening under test.
    stubKey(null);
    connectionService.connectionHealth.set("reconnecting");
    await el.updateComplete;
    const identicon = el.shadowRoot.querySelector("identicon-component");
    expect(identicon, "identicon must survive a transient empty key").not.toBeNull();
    expect(identicon?.getAttribute("pubkey")).toBe("uhCAk_live_key");

    // Phase 3 — a NEW non-empty key still advances it (monotonic ⇒ only moves forward,
    // never freezes on the old key or blanks).
    stubKey("uhCAk_new_key");
    connectionService.connectionHealth.set("connected");
    await el.updateComplete;
    expect(el.shadowRoot.querySelector("identicon-component")?.getAttribute("pubkey")).toBe(
      "uhCAk_new_key"
    );
  });
});
