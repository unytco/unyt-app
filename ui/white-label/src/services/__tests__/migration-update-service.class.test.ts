import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stateful coverage for the MigrationUpdateService CLASS (detection gating /
 * start / stop). The multi-network detection branches and the all-or-nothing
 * show gate are covered in migration-update-service.deps.test.ts; the pure
 * helper in migration-update-service.test.ts.
 *
 * Each test constructs a fresh `new MigrationUpdateService()` (default deps).
 * In this vitest env `getMigrationServiceUrl()` reads the empty
 * import.meta.env.VITE_MIGRATION_SERVICE_URL the suite sets, so runCheck
 * short-circuits before enumerating networks — which is exactly the gating the
 * tests below assert. network-manager is mocked so we can prove it's untouched.
 */

const refreshNetworks = vi.fn();
vi.mock("../client/network-manager", () => ({
  networkManager: {
    refreshNetworks: (...args: unknown[]) => refreshNetworks(...args),
  },
}));

import { MigrationUpdateService, getMigrationServiceUrl } from "../migration-update-service";

function stubFetch(impl: (...args: unknown[]) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => {
  refreshNetworks.mockReset();
  refreshNetworks.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MigrationUpdateService — environment precondition", () => {
  it("getMigrationServiceUrl() is empty in this test env (detection disabled by default)", () => {
    expect(getMigrationServiceUrl()).toBe("");
  });
});

describe("MigrationUpdateService.runCheck — detection gating", () => {
  it("makes NO fetch and leaves state pristine when the router URL is empty", async () => {
    const fetchFn = stubFetch(async () => new Response("{}"));
    const svc = new MigrationUpdateService();
    expect(await svc.runCheck()).toBe("unreachable");
    expect(fetchFn).not.toHaveBeenCalled();
    expect(svc.state.get()).toEqual({
      pending: [],
      show: false,
      everyResponded: false,
      newerBuild: null,
    });
  });

  it("does not enumerate networks when the URL gate is closed", async () => {
    stubFetch(async () => new Response("{}"));
    const svc = new MigrationUpdateService();
    await svc.runCheck();
    expect(refreshNetworks).not.toHaveBeenCalled();
  });

  it("resolves cleanly and keeps state pristine even if a configured fetch would reject", async () => {
    stubFetch(async () => {
      throw new TypeError("network down");
    });
    const svc = new MigrationUpdateService();
    const before = svc.state.get();
    await expect(svc.runCheck()).resolves.toBe("unreachable");
    expect(svc.state.get()).toEqual(before);
  });
});

describe("MigrationUpdateService — start/stop timer lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("start() schedules exactly one interval and runs an immediate check", () => {
    const setSpy = vi.spyOn(globalThis, "setInterval");
    const runSpy = vi.spyOn(MigrationUpdateService.prototype, "runCheck");
    const svc = new MigrationUpdateService();
    svc.start();
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).toHaveBeenCalledTimes(1);
  });

  it("calling start() twice does not stack a second interval", () => {
    const setSpy = vi.spyOn(globalThis, "setInterval");
    const runSpy = vi.spyOn(MigrationUpdateService.prototype, "runCheck");
    const svc = new MigrationUpdateService();
    svc.start();
    svc.start();
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).toHaveBeenCalledTimes(2);
  });

  it("stop() clears the scheduled interval", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const svc = new MigrationUpdateService();
    svc.start();
    svc.stop();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it("the scheduled interval re-invokes runCheck on each poll tick, and stops after stop()", () => {
    const runSpy = vi.spyOn(MigrationUpdateService.prototype, "runCheck");
    const svc = new MigrationUpdateService();
    svc.start();
    expect(runSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30 * 60 * 1000);
    expect(runSpy).toHaveBeenCalledTimes(2);
    svc.stop();
    vi.advanceTimersByTime(30 * 60 * 1000);
    expect(runSpy).toHaveBeenCalledTimes(2);
  });

  it("stop() before start() is a safe no-op", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const svc = new MigrationUpdateService();
    expect(() => svc.stop()).not.toThrow();
    expect(clearSpy).not.toHaveBeenCalled();
  });
});
