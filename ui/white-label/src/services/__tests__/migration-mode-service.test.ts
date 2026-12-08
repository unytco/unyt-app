import { afterEach, describe, expect, it, vi } from "vitest";
import { connectionService } from "../client/connection-service";
import { MigrationModeService, type MigrationModeDeps } from "../migration-mode-service";

/** In-memory deps: storage spies, a controllable enabled-network list, a
 * scriptable boot probe, and a counted toast. */
function makeDeps(overrides: Partial<MigrationModeDeps> = {}) {
  const saves = { started: 0, closed: [] as string[][] };
  let toasts = 0;
  const deps: MigrationModeDeps = {
    loadStarted: () => false,
    saveStarted: () => {
      saves.started++;
    },
    loadClosed: () => [],
    saveClosed: ids => {
      saves.closed.push(ids);
    },
    listEnabledAppIds: () => [],
    probeActiveClosed: async () => false,
    activeAppId: () => "app-a",
    toast: () => {
      toasts++;
    },
    ...overrides,
  };
  return { deps, saves, toastCount: () => toasts };
}

describe("MigrationModeService — lock derivation", () => {
  it("starts unlocked with clean storage", () => {
    const { deps } = makeDeps();
    const svc = new MigrationModeService(deps);
    expect(svc.state.get()).toEqual({ locked: false, allClosed: false, closedAppIds: [] });
    expect(svc.isLocked()).toBe(false);
  });

  it("restores the lock from a stored started-flag", () => {
    const { deps } = makeDeps({ loadStarted: () => true });
    const svc = new MigrationModeService(deps);
    expect(svc.isLocked()).toBe(true);
    expect(svc.state.get().allClosed).toBe(false);
  });

  it("restores the lock from cached closed observations", () => {
    const { deps } = makeDeps({ loadClosed: () => ["app-a"] });
    const svc = new MigrationModeService(deps);
    expect(svc.isLocked()).toBe(true);
    expect(svc.state.get().closedAppIds).toEqual(["app-a"]);
  });

  it("begin() locks immediately and persists the flag once", () => {
    const { deps, saves } = makeDeps();
    const svc = new MigrationModeService(deps);
    svc.begin();
    expect(svc.isLocked()).toBe(true);
    svc.begin();
    expect(saves.started).toBe(1);
  });

  it("recordClosed() locks, persists, and dedups repeat observations", () => {
    const { deps, saves } = makeDeps();
    const svc = new MigrationModeService(deps);
    svc.recordClosed("app-a");
    expect(svc.isLocked()).toBe(true);
    expect(svc.state.get().closedAppIds).toEqual(["app-a"]);
    svc.recordClosed("app-a");
    expect(saves.closed).toEqual([["app-a"]]);
  });

  it("recordClosed('') is a no-op observation", () => {
    const { deps, saves } = makeDeps();
    const svc = new MigrationModeService(deps);
    svc.recordClosed("");
    expect(svc.isLocked()).toBe(false);
    expect(saves.closed).toEqual([]);
  });
});

describe("MigrationModeService — allClosed", () => {
  it("flips only when every enabled network is observed closed", () => {
    const { deps } = makeDeps({ listEnabledAppIds: () => ["app-a", "app-b"] });
    const svc = new MigrationModeService(deps);
    svc.recordClosed("app-a");
    expect(svc.state.get()).toMatchObject({ locked: true, allClosed: false });
    svc.recordClosed("app-b");
    expect(svc.state.get().allClosed).toBe(true);
  });

  it("an empty enabled list never counts as all-closed", () => {
    // Early boot: observations restored but the network list hasn't loaded yet.
    const { deps } = makeDeps({ loadClosed: () => ["app-a"] });
    const svc = new MigrationModeService(deps);
    expect(svc.state.get()).toMatchObject({ locked: true, allClosed: false });
  });

  it("recompute() picks up a late-arriving network list", () => {
    let enabled: string[] = [];
    const { deps } = makeDeps({
      loadClosed: () => ["app-a"],
      listEnabledAppIds: () => enabled,
    });
    const svc = new MigrationModeService(deps);
    expect(svc.state.get().allClosed).toBe(false);
    enabled = ["app-a"];
    svc.recompute();
    expect(svc.state.get().allClosed).toBe(true);
    // a second network appearing un-closed drops allClosed again
    enabled = ["app-a", "app-b"];
    svc.recompute();
    expect(svc.state.get().allClosed).toBe(false);
  });
});

describe("MigrationModeService — boot derivation", () => {
  it("a positive active-chain probe re-locks a wiped cache", async () => {
    const { deps, saves } = makeDeps({
      probeActiveClosed: async () => true,
      activeAppId: () => "app-active",
    });
    const svc = new MigrationModeService(deps);
    expect(svc.isLocked()).toBe(false);
    await svc.deriveOnBoot();
    expect(svc.isLocked()).toBe(true);
    expect(svc.state.get().closedAppIds).toEqual(["app-active"]);
    expect(saves.closed).toEqual([["app-active"]]);
  });

  it("a negative probe leaves the service unlocked", async () => {
    const { deps } = makeDeps({ probeActiveClosed: async () => false });
    const svc = new MigrationModeService(deps);
    await svc.deriveOnBoot();
    expect(svc.isLocked()).toBe(false);
  });

  it("a failing probe is swallowed (best-effort)", async () => {
    const { deps } = makeDeps({
      probeActiveClosed: async () => {
        throw new Error("conductor unreachable");
      },
    });
    const svc = new MigrationModeService(deps);
    await expect(svc.deriveOnBoot()).resolves.toBeUndefined();
    expect(svc.isLocked()).toBe(false);
  });

  it("never unlocks on a negative probe after a recorded close (one-way)", async () => {
    const { deps } = makeDeps({
      loadClosed: () => ["app-active"],
      probeActiveClosed: async () => false,
      activeAppId: () => "app-active",
    });
    const svc = new MigrationModeService(deps);
    await svc.deriveOnBoot();
    expect(svc.isLocked()).toBe(true);
    expect(svc.state.get().closedAppIds).toEqual(["app-active"]);
  });
});

describe("MigrationModeService — guardAction", () => {
  it("lets actions through when unlocked", () => {
    const { deps, toastCount } = makeDeps();
    const svc = new MigrationModeService(deps);
    expect(svc.guardAction()).toBe(false);
    expect(toastCount()).toBe(0);
  });

  it("blocks actions and shows the notice when locked", () => {
    const { deps, toastCount } = makeDeps();
    const svc = new MigrationModeService(deps);
    svc.begin();
    expect(svc.guardAction()).toBe(true);
    expect(svc.guardAction()).toBe(true);
    expect(toastCount()).toBe(2);
  });

  it("blocks after a chain-derived lock too", () => {
    const { deps, toastCount } = makeDeps();
    const svc = new MigrationModeService(deps);
    svc.recordClosed("app-a");
    expect(svc.guardAction()).toBe(true);
    expect(toastCount()).toBe(1);
  });
});

describe("MigrationModeService — zome-call chokepoint", () => {
  afterEach(() => {
    connectionService.setMutationGate(null);
  });

  function gateRejection(fn_name: string): Error | null {
    return (connectionService as any)._gateRejection(fn_name);
  }

  it("rejects a mutating zome call while locked", async () => {
    const { deps } = makeDeps({ loadStarted: () => true });
    const svc = new MigrationModeService(deps);
    svc.installChokepointGate();
    await expect(
      connectionService.enqueueZomeCall({
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "create_proposal",
        payload: {},
      })
    ).rejects.toThrow(/Migration mode/);
  });

  it("lets the ceremony's own calls and read-only calls through", () => {
    const { deps } = makeDeps({ loadStarted: () => true });
    const svc = new MigrationModeService(deps);
    svc.installChokepointGate();
    for (const fn of [
      "drop_off_fees",
      "prepare_closing_summary",
      "request_close_check",
      "close_agent_chain",
      "get_ledger",
      "whoami",
    ]) {
      expect(gateRejection(fn)).toBeNull();
    }
    expect(gateRejection("create_commitment")).toBeInstanceOf(Error);
  });

  it("does not gate anything while unlocked", () => {
    const { deps } = makeDeps();
    const svc = new MigrationModeService(deps);
    svc.installChokepointGate();
    expect(gateRejection("create_proposal")).toBeNull();
    svc.begin();
    expect(gateRejection("create_proposal")).toBeInstanceOf(Error);
  });
});

describe("MigrationModeService — signal reactivity", () => {
  it("state.set publishes a fresh object on every transition", () => {
    const { deps } = makeDeps({ listEnabledAppIds: () => ["app-a"] });
    const svc = new MigrationModeService(deps);
    const before = svc.state.get();
    svc.recordClosed("app-a");
    const after = svc.state.get();
    expect(after).not.toBe(before);
    expect(after).toMatchObject({ locked: true, allClosed: true });
    expect(vi.isMockFunction(svc.state.get)).toBe(false);
  });
});
