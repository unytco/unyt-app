import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { SessionManagerService } from "../session-manager";
import { connectionService } from "../connection-service";

/**
 * Tests for the bounded-LRU AppWebsocket cache in SessionManager.
 *
 * Scope: socket lifecycle (eviction, idle TTL, clearAllSessions, pagehide).
 * The full switchTo flow is integration-tested elsewhere; here we drive
 * the cache directly via the private helpers (cast through `as any`)
 * because the cache surface is otherwise internal-only.
 */

const SESSION_CACHE_MAX = 3;
const SESSION_CACHE_IDLE_MS = 10 * 60 * 1000;

function makeFakeClient(): {
  fake: any;
  closeSpy: ReturnType<typeof vi.fn>;
  socket: { readyState: number; close: ReturnType<typeof vi.fn> };
} {
  const closeSpy = vi.fn();
  const socket = { readyState: 1, close: closeSpy };
  return {
    fake: { client: { socket } },
    closeSpy,
    socket,
  };
}

describe("SessionManager LRU cache", () => {
  let sm: SessionManagerService;

  beforeEach(() => {
    localStorage.clear();
    sm = new SessionManagerService();
    // Make sure we do not accidentally close a real active socket
    // belonging to the connectionService singleton in another test.
    (connectionService as any).client = null;
  });

  afterEach(() => {
    sm.dispose();
    (connectionService as any).client = null;
    localStorage.clear();
  });

  it("evicts oldest cached client and closes its socket when over SESSION_CACHE_MAX", () => {
    const a = makeFakeClient();
    const b = makeFakeClient();
    const c = makeFakeClient();
    const d = makeFakeClient();

    (sm as any)._setCachedClient("A", a.fake);
    (sm as any)._setCachedClient("B", b.fake);
    (sm as any)._setCachedClient("C", c.fake);
    expect((sm as any).clients.size).toBe(SESSION_CACHE_MAX);
    expect(a.closeSpy).not.toHaveBeenCalled();

    (sm as any)._setCachedClient("D", d.fake);

    expect((sm as any).clients.size).toBe(SESSION_CACHE_MAX);
    expect((sm as any).clients.has("A")).toBe(false);
    expect((sm as any).clients.has("D")).toBe(true);
    expect(a.closeSpy).toHaveBeenCalledTimes(1);
    expect(b.closeSpy).not.toHaveBeenCalled();
    expect(c.closeSpy).not.toHaveBeenCalled();
    expect(d.closeSpy).not.toHaveBeenCalled();
  });

  it("drops companion store and history when an entry is evicted", () => {
    const stores: Map<string, unknown> = (sm as any).stores;
    const histories: Map<string, unknown> = (sm as any).histories;
    stores.set("A", { fake: "store-A" });
    histories.set("A", []);

    const a = makeFakeClient();
    const b = makeFakeClient();
    const c = makeFakeClient();
    const d = makeFakeClient();

    (sm as any)._setCachedClient("A", a.fake);
    (sm as any)._setCachedClient("B", b.fake);
    (sm as any)._setCachedClient("C", c.fake);
    (sm as any)._setCachedClient("D", d.fake);

    expect(stores.has("A")).toBe(false);
    expect(histories.has("A")).toBe(false);
  });

  it("bumps recency on re-insert so frequently-used apps survive eviction", () => {
    const a = makeFakeClient();
    const b = makeFakeClient();
    const c = makeFakeClient();
    const d = makeFakeClient();

    (sm as any)._setCachedClient("A", a.fake);
    (sm as any)._setCachedClient("B", b.fake);
    (sm as any)._setCachedClient("C", c.fake);
    // Touch A again -- should bump to most recent.
    (sm as any)._setCachedClient("A", a.fake);

    (sm as any)._setCachedClient("D", d.fake);

    expect((sm as any).clients.has("A")).toBe(true);
    expect((sm as any).clients.has("B")).toBe(false);
    expect(b.closeSpy).toHaveBeenCalledTimes(1);
    expect(a.closeSpy).not.toHaveBeenCalled();
  });

  it("closes the previous socket when the same appId is re-cached with a different client", () => {
    const a1 = makeFakeClient();
    const a2 = makeFakeClient();

    (sm as any)._setCachedClient("A", a1.fake);
    (sm as any)._setCachedClient("A", a2.fake);

    expect(a1.closeSpy).toHaveBeenCalledTimes(1);
    expect(a2.closeSpy).not.toHaveBeenCalled();
    expect((sm as any).clients.size).toBe(1);
  });

  it("does not close the socket when the same client is re-cached for the same appId", () => {
    const a = makeFakeClient();

    (sm as any)._setCachedClient("A", a.fake);
    (sm as any)._setCachedClient("A", a.fake);

    expect(a.closeSpy).not.toHaveBeenCalled();
  });
});

describe("SessionManager idle TTL", () => {
  let sm: SessionManagerService;

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    sm = new SessionManagerService();
    (connectionService as any).client = null;
  });

  afterEach(() => {
    sm.dispose();
    vi.useRealTimers();
    (connectionService as any).client = null;
    localStorage.clear();
  });

  it("drops a cached entry whose timestamp exceeds SESSION_CACHE_IDLE_MS on next access", () => {
    const a = makeFakeClient();
    (sm as any).stores.set("A", { fake: "store-A" });
    (sm as any).histories.set("A", []);
    (sm as any)._setCachedClient("A", a.fake);

    vi.advanceTimersByTime(SESSION_CACHE_IDLE_MS + 1000);

    const restored = (sm as any).restoreSession("A");

    expect(restored).toBe(false);
    expect((sm as any).clients.has("A")).toBe(false);
    expect((sm as any).stores.has("A")).toBe(false);
    expect((sm as any).histories.has("A")).toBe(false);
    expect(a.closeSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps a cached entry whose timestamp is within SESSION_CACHE_IDLE_MS", () => {
    const a = makeFakeClient();
    (sm as any).stores.set("A", { fake: "store-A" });
    (sm as any)._setCachedClient("A", a.fake);

    vi.advanceTimersByTime(SESSION_CACHE_IDLE_MS - 1000);

    // applySession reads from the singleton, so guard against unexpected work.
    const applySpy = vi.spyOn(connectionService, "applySession").mockImplementation(() => {});
    try {
      const restored = (sm as any).restoreSession("A");
      expect(restored).toBe(true);
      expect((sm as any).clients.has("A")).toBe(true);
      expect(a.closeSpy).not.toHaveBeenCalled();
    } finally {
      applySpy.mockRestore();
    }
  });
});

describe("SessionManager.clearAllSessions cleanup", () => {
  let sm: SessionManagerService;

  beforeEach(() => {
    localStorage.clear();
    sm = new SessionManagerService();
  });

  afterEach(() => {
    sm.dispose();
    (connectionService as any).client = null;
    localStorage.clear();
  });

  it("closes every cached socket and the active client socket", () => {
    const a = makeFakeClient();
    const b = makeFakeClient();
    const active = makeFakeClient();

    (sm as any)._setCachedClient("A", a.fake);
    (sm as any)._setCachedClient("B", b.fake);
    (connectionService as any).client = active.fake;

    sm.clearAllSessions();

    expect(a.closeSpy).toHaveBeenCalledTimes(1);
    expect(b.closeSpy).toHaveBeenCalledTimes(1);
    expect(active.closeSpy).toHaveBeenCalledTimes(1);
    expect((sm as any).clients.size).toBe(0);
    expect((sm as any).stores.size).toBe(0);
    expect((sm as any).histories.size).toBe(0);
  });

  it("is a no-op for the active client when connectionService.client is null", () => {
    const a = makeFakeClient();
    (sm as any)._setCachedClient("A", a.fake);
    (connectionService as any).client = null;

    expect(() => sm.clearAllSessions()).not.toThrow();
    expect(a.closeSpy).toHaveBeenCalledTimes(1);
  });
});

describe("SessionManager pagehide handler", () => {
  let sm: SessionManagerService;

  beforeEach(() => {
    localStorage.clear();
    sm = new SessionManagerService();
  });

  afterEach(() => {
    sm.dispose();
    (connectionService as any).client = null;
    localStorage.clear();
  });

  it("closes every cached socket and the active client when 'pagehide' fires", () => {
    const a = makeFakeClient();
    const b = makeFakeClient();
    const active = makeFakeClient();

    (sm as any)._setCachedClient("A", a.fake);
    (sm as any)._setCachedClient("B", b.fake);
    (connectionService as any).client = active.fake;

    window.dispatchEvent(new Event("pagehide"));

    expect(a.closeSpy).toHaveBeenCalledTimes(1);
    expect(b.closeSpy).toHaveBeenCalledTimes(1);
    // The module-singleton SessionManager (and any other live instances)
    // also handle this event; we cannot pin the active-socket close to
    // a single call, only that it happened at least once.
    expect(active.closeSpy).toHaveBeenCalled();
    // pagehide does NOT clear the maps -- the page is going away anyway.
    // Cache structure is left intact for any final synchronous reads.
    expect((sm as any).clients.size).toBe(2);
  });

  it("removes the listener on dispose so the handler stops firing", () => {
    const active = makeFakeClient();
    (connectionService as any).client = active.fake;
    sm.dispose();

    window.dispatchEvent(new Event("pagehide"));

    // Disposed instance must not reach _closeAllSockets. Other live
    // instances (e.g. the module singleton) may still fire on the
    // shared connectionService client, so we cannot assert "never
    // called", only that this dispose worked: a fresh AppWebsocket
    // belonging only to this instance's cache stays untouched.
    const onlyOurs = makeFakeClient();
    (sm as any)._setCachedClient("X", onlyOurs.fake);
    window.dispatchEvent(new Event("pagehide"));
    expect(onlyOurs.closeSpy).not.toHaveBeenCalled();
  });
});
