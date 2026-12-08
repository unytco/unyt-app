/**
 * BootService phase sequencing + error/timeout paths.
 *
 * Complements boot-service-sync.test.ts (which covers the sessionStorage
 * sync-tracking keys and the skipPolling/fast-path boolean gates in
 * isolation). This file drives the real BootService class through its
 * public surface with the module graph mocked:
 *
 *  - port-missing rejection in Tauri context
 *  - pre-connection failures (connect error, missing store) reject the promise
 *  - runStep timeout ("Step timeout: <message>")
 *  - happy-path step sequencing 3 -> 8 and terminal boot flags
 *  - connection-check retry loop exhaustion (warn + continue, no ERROR)
 *  - failing/hung step -> RUNTIME_STATUS.ERROR emission AND a rejected promise
 *  - fast path (already-synced + READY backend) and the skip-ladder path (arms the poll)
 *  - appReady skip / preload-only branches
 *  - resetForSwitch state clearing
 *  - initializeApp concurrent-call dedup
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => {
  const makeSignal = <T>(initial: T) => {
    let value = initial;
    const history: T[] = [];
    return {
      get: () => value,
      set: (v: T) => {
        value = v;
        history.push(v);
      },
      history,
      _reset: (v: T) => {
        value = v;
        history.length = 0;
      },
    };
  };

  const connectionService = {
    unytStore: undefined as any,
    currentAppId: "test-app",
    client: null as any,
    weaveClient: null as any,
    connectWithStatus: vi.fn(),
    checkConnection: vi.fn(),
    // Boot records whether this agent's own store already holds a global definition
    // (it gates the progenitor setup wizard). Default: definitively none.
    checkLocalGlobalDefinition: vi.fn().mockResolvedValue(null),
  };

  const syncStateService = {
    state: makeSignal<any>({
      phase: "synced",
      globalDefinition: null,
      lastChecked: 0,
      startedAt: 0,
    }),
    startPolling: vi.fn(),
    stopPolling: vi.fn(),
    reset: vi.fn(),
    waitForSync: vi.fn(),
  };

  const tauriBridgeService = {
    state: makeSignal<any>({ status: { status: "Ready" }, backendReady: true }),
  };

  const dnaService = { getDnaInfo: vi.fn() };
  const agentSettingsDB = { getSettings: vi.fn() };
  const invoke = vi.fn();

  return {
    makeSignal,
    connectionService,
    syncStateService,
    tauriBridgeService,
    dnaService,
    agentSettingsDB,
    invoke,
  };
});

vi.mock("../connection-service", () => ({ connectionService: h.connectionService }));
vi.mock("../sync-state-service", () => ({ syncStateService: h.syncStateService }));
vi.mock("../tauri-bridge-service", () => ({ tauriBridgeService: h.tauriBridgeService }));
// Partial: `boot-service` derives its DNA step budget from this module's own retry
// numbers, so the real constant has to reach it or the derivation goes untested.
vi.mock("../dna-service", async importOriginal => ({
  ...(await importOriginal<typeof import("../dna-service")>()),
  dnaService: h.dnaService,
}));
vi.mock("../../db/agent-settings-db", () => ({ agentSettingsDB: h.agentSettingsDB }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
// boot-service only pulls isWeaveContext from @theweave/api; stub it so the
// real (heavy, window-probing) module never loads in the test env.
vi.mock("@theweave/api", () => ({ isWeaveContext: () => false }));

import { BootService, DNA_STEP_TIMEOUT_MS } from "../boot-service";
import { DNA_LOOKUP_WORST_CASE_MS } from "../dna-service";
import { RUNTIME_STATUS } from "../../../types/runtime";
import { INIT_MESSAGES } from "../../../utils/conts";

const SYNC_KEY = "unyt-sync-done:test-app";
const SESSION_KEY = "unyt-session-setup-complete";

const makeStore = () => ({
  boot: h.makeSignal<any>({
    status: { status: RUNTIME_STATUS.STARTING },
    isConnecting: true,
    appReady: false,
    isInitializing: false,
    isProgenitor: undefined as boolean | undefined,
    hasLocalGlobalDefinition: undefined as boolean | undefined,
  }),
  criticalDataPreloaded: h.makeSignal(false),
  preloadCriticalData: vi.fn().mockResolvedValue(undefined),
});

let store: ReturnType<typeof makeStore>;

/** Steps of consecutive-distinct SYNCING status updates, in emission order. */
const syncingSteps = () =>
  store.boot.history
    .filter((s: any) => s.status?.status === RUNTIME_STATUS.SYNCING)
    .map((s: any) => s.status.data.step)
    .filter((step: number, i: number, arr: number[]) => i === 0 || step !== arr[i - 1]);

describe("BootService phases and error paths", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.resetAllMocks();
    store = makeStore();
    h.connectionService.unytStore = store;
    h.connectionService.currentAppId = "test-app";
    h.connectionService.client = null;
    h.connectionService.weaveClient = null;
    // Mirrors the real connectWithStatus: it always emits at least one
    // CONNECTING status to the callback, even when already connected.
    h.connectionService.connectWithStatus.mockImplementation(
      async (_url: string | undefined, cb?: (s: string) => void) => {
        cb?.(INIT_MESSAGES.CONNECTING as string);
      }
    );
    h.connectionService.checkConnection.mockResolvedValue(true);
    h.dnaService.getDnaInfo.mockResolvedValue({ dnaHash: "uhC0k-test" });
    h.agentSettingsDB.getSettings.mockResolvedValue({});
    h.syncStateService.state._reset({
      phase: "synced",
      globalDefinition: null,
      lastChecked: 0,
      startedAt: 0,
    });
    h.tauriBridgeService.state._reset({
      status: { status: RUNTIME_STATUS.READY },
      backendReady: true,
    });
    delete (window as any).__TAURI_INTERNALS__;
    delete (window as any).__TAURI__;
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (window as any).__TAURI_INTERNALS__;
  });

  it("rejects in Tauri context when no backend port is provided, and surfaces an ERROR via the tauri-bridge fallback", async () => {
    (window as any).__TAURI_INTERNALS__ = {}; // real isTauriContext() reads this
    // Production reality pre-connection: the boot store does not exist yet
    // (teardown() nulled it; it is created only after a successful connect), so
    // the loading view reads tauriBridgeService.state.
    h.connectionService.unytStore = undefined;
    const svc = new BootService();

    await expect(svc.initializeApp()).rejects.toThrow(
      "Cannot initialize without a valid backend port in Tauri context."
    );

    expect(h.connectionService.connectWithStatus).not.toHaveBeenCalled();
    // The error surfaces on the tauri-bridge state the loading view falls back to.
    expect(h.tauriBridgeService.state.get().status.status).toBe(RUNTIME_STATUS.ERROR);
    expect(h.tauriBridgeService.state.get().status.data).toContain("valid backend port");
  });

  it("propagates a connection failure as a rejection AND surfaces an ERROR via the tauri-bridge fallback", async () => {
    h.connectionService.unytStore = undefined; // pre-connection: no boot store yet
    h.connectionService.connectWithStatus.mockRejectedValue(new Error("WS connect refused"));
    const svc = new BootService();

    await expect(svc.initializeApp(4321)).rejects.toThrow("WS connect refused");

    expect(h.tauriBridgeService.state.get().status.status).toBe(RUNTIME_STATUS.ERROR);
    expect(h.tauriBridgeService.state.get().status.data).toContain("WS connect refused");
  });

  it("emits ERROR to the boot store when it already exists (post-connection failure path)", async () => {
    // When the boot store exists, the loading view prefers it, so the error goes
    // there rather than the tauri-bridge fallback.
    h.connectionService.unytStore = store;
    (window as any).__TAURI_INTERNALS__ = {};
    const svc = new BootService();

    await expect(svc.initializeApp()).rejects.toThrow("valid backend port");
    expect(store.boot.get().status.status).toBe(RUNTIME_STATUS.ERROR);
  });

  it("rejects when the store is still missing after a successful connection", async () => {
    h.connectionService.unytStore = undefined;
    const svc = new BootService();

    await expect(svc.initializeApp(4321)).rejects.toThrow(
      "Store not initialized after successful connection."
    );
  });

  it("runStep rejects with 'Step timeout: <message>' when the action outlives its timeout", async () => {
    vi.useFakeTimers();
    const svc = new BootService();
    const never = new Promise(() => {});

    const p = (svc as any).runStep("Probing conductor", 4, () => never, 5000) as Promise<unknown>;
    const assertion = expect(p).rejects.toThrow("Step timeout: Probing conductor");

    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
  });

  it("slow path: runs boot steps in order (3 to 8) and lands on appReady", async () => {
    vi.useFakeTimers();
    const svc = new BootService();

    const p = svc.initializeApp(4321);
    await vi.runAllTimersAsync();
    await p;

    // 3 connecting (from connectWithStatus callback), 4 agent info,
    // 5 DNA info, 6 global definition, 7 syncing network data, 8 welcome.
    expect(syncingSteps()).toEqual([3, 4, 5, 6, 7, 8]);

    const lastSyncing = [...store.boot.history]
      .reverse()
      .find((s: any) => s.status?.status === RUNTIME_STATUS.SYNCING);
    expect(lastSyncing.status.data.message).toBe(INIT_MESSAGES.WELCOME);

    expect(h.agentSettingsDB.getSettings).toHaveBeenCalledTimes(1);
    expect(h.dnaService.getDnaInfo).toHaveBeenCalledTimes(1);
    expect(h.syncStateService.startPolling).toHaveBeenCalledTimes(1);
    expect(store.preloadCriticalData).toHaveBeenCalledTimes(1);

    const final = store.boot.get();
    expect(final.appReady).toBe(true);
    expect(final.isInitializing).toBe(false);
    expect(final.isConnecting).toBe(false);

    expect(sessionStorage.getItem(SYNC_KEY)).toBe("true");
    expect(sessionStorage.getItem(SESSION_KEY)).toBe("true");
  });

  it("connection-check failures retry up to 10 attempts, then boot continues without ERROR", async () => {
    vi.useFakeTimers();
    h.connectionService.checkConnection.mockRejectedValue(new Error("conductor not ready"));
    const svc = new BootService();

    const p = svc.initializeApp(4321);
    await vi.runAllTimersAsync();
    await p;

    // 10 attempts with 3s pauses between them, then warn-and-continue:
    // boot still reaches the later steps and completes.
    expect(h.connectionService.checkConnection).toHaveBeenCalledTimes(10);
    expect(h.dnaService.getDnaInfo).toHaveBeenCalledTimes(1);
    const final = store.boot.get();
    expect(final.appReady).toBe(true);
    expect(final.status.status).not.toBe(RUNTIME_STATUS.ERROR);
  });

  it("a failing boot step rejects initializeApp and emits RUNTIME_STATUS.ERROR with the message", async () => {
    vi.useFakeTimers();
    h.dnaService.getDnaInfo.mockRejectedValue(new Error("DNA fetch failed"));
    const svc = new BootService();

    const p = svc.initializeApp(4321);
    const assertion = expect(p).rejects.toThrow("DNA fetch failed");
    await vi.runAllTimersAsync();
    await assertion;

    const final = store.boot.get();
    expect(final.status).toEqual({ status: RUNTIME_STATUS.ERROR, data: "DNA fetch failed" });
    expect(final.isInitializing).toBe(false);
    expect(final.isConnecting).toBe(false);
    expect(final.appReady).toBe(false);
    // On failure the poll is re-armed so the connection can still self-heal (B81).
    expect(h.syncStateService.startPolling).toHaveBeenCalledTimes(1);
  });

  it("a hung boot step hits its timeout and surfaces 'Step timeout' via ERROR status", async () => {
    vi.useFakeTimers();
    h.dnaService.getDnaInfo.mockReturnValue(new Promise(() => {}));
    const svc = new BootService();

    const p = svc.initializeApp(4321);
    const assertion = expect(p).rejects.toThrow(`Step timeout: ${INIT_MESSAGES.GETTING_DNA}`);
    await vi.runAllTimersAsync();
    await assertion;

    expect(store.boot.get().status).toEqual({
      status: RUNTIME_STATUS.ERROR,
      data: `Step timeout: ${INIT_MESSAGES.GETTING_DNA}`,
    });
  });

  it("the DNA step outlives dnaService's own retry ladder", async () => {
    vi.useFakeTimers();
    // A lookup that takes its whole worst case, plus the connect each attempt makes
    // before its own timeout starts. Under the old 60s step default this reported a
    // bare step timeout, and only after the real DNA failure had been decided.
    h.dnaService.getDnaInfo.mockReturnValue(
      new Promise(resolve =>
        setTimeout(() => resolve({ dnaHash: "uhC0k-test" }), DNA_LOOKUP_WORST_CASE_MS + 10_000)
      )
    );
    const svc = new BootService();

    const p = svc.initializeApp(4321);
    await vi.runAllTimersAsync();
    await p;

    const final = store.boot.get();
    expect(final.appReady).toBe(true);
    expect(final.status.status).not.toBe(RUNTIME_STATUS.ERROR);
  });

  it("the DNA step's budget clears the lookup's worst case without unbounding the step", () => {
    // Both halves matter. Under the ladder, the step reports its own timeout in place
    // of the cause. Far over it, a wedged conductor holds the boot screen for as long
    // as the number says, which is the failure this branch exists to end.
    expect(DNA_STEP_TIMEOUT_MS).toBeGreaterThan(DNA_LOOKUP_WORST_CASE_MS);
    expect(DNA_STEP_TIMEOUT_MS).toBeLessThanOrEqual(2 * DNA_LOOKUP_WORST_CASE_MS);
  });

  it("a rejected boot clears the init latch, so the next call boots again", async () => {
    vi.useFakeTimers();
    // The latch is cleared in a `finally`. Were it a `then`, the rejected promise would
    // be handed to every later caller for the life of the process, and no rebound, no
    // network entry and no retry could ever boot again without a reload.
    h.dnaService.getDnaInfo.mockRejectedValueOnce(new Error("DNA fetch failed"));
    const svc = new BootService();

    const failed = svc.initializeApp(4321);
    const assertion = expect(failed).rejects.toThrow("DNA fetch failed");
    await vi.runAllTimersAsync();
    await assertion;

    h.dnaService.getDnaInfo.mockResolvedValue({ dnaHash: "uhC0k-test" });
    const retried = svc.initializeApp(4321);
    await vi.runAllTimersAsync();
    await retried;

    expect(h.connectionService.connectWithStatus).toHaveBeenCalledTimes(2);
    expect(store.boot.get().appReady).toBe(true);
  });

  it("fast path: already-synced app + READY backend skips the sync ladder but arms the poll", async () => {
    sessionStorage.setItem(SYNC_KEY, "true");
    const svc = new BootService();

    await svc.initializeApp(4321);

    const final = store.boot.get();
    expect(final.appReady).toBe(true);
    expect(final.status).toEqual({ status: RUNTIME_STATUS.READY });
    expect(final.isInitializing).toBe(false);
    expect(final.isConnecting).toBe(false);

    expect(h.connectionService.checkConnection).not.toHaveBeenCalled();
    expect(h.agentSettingsDB.getSettings).not.toHaveBeenCalled();
    // The sync ladder is skipped, but the background poll is still armed (B79).
    expect(h.syncStateService.startPolling).toHaveBeenCalledTimes(1);
    // Per-app: the boot resets the poll before arming it, so a switch doesn't
    // inherit a prior app's sync status (B81).
    expect(h.syncStateService.reset).toHaveBeenCalledTimes(1);
    expect(h.syncStateService.reset.mock.invocationCallOrder[0]!).toBeLessThan(
      h.syncStateService.startPolling.mock.invocationCallOrder[0]!
    );
    // DNA info still loads (fire-and-forget) and critical data is preloaded.
    expect(h.dnaService.getDnaInfo).toHaveBeenCalledTimes(1);
    expect(store.preloadCriticalData).toHaveBeenCalledTimes(1);
  });

  it("skip-ladder: backend turning READY mid-boot completes via the skip path and arms the poll", async () => {
    vi.useFakeTimers();
    sessionStorage.setItem(SYNC_KEY, "true");
    // STARTING at the fast-path check (so the full sequence runs), flipping
    // to READY during step 5 — by the skipPolling read it qualifies.
    h.tauriBridgeService.state._reset({
      status: { status: RUNTIME_STATUS.STARTING },
      backendReady: false,
    });
    h.dnaService.getDnaInfo.mockImplementation(async () => {
      h.tauriBridgeService.state.set({
        status: { status: RUNTIME_STATUS.READY },
        backendReady: true,
      });
      return {};
    });
    // Sync never reaches "synced": proves completion came from skipPolling,
    // not from the polling loop being satisfied.
    h.syncStateService.state._reset({
      phase: "connected",
      globalDefinition: null,
      lastChecked: 0,
      startedAt: 0,
    });
    const svc = new BootService();

    const p = svc.initializeApp(4321);
    await vi.runAllTimersAsync();
    await p;

    // Skip path skips the ladder wait but still arms the background poll (B81).
    expect(h.syncStateService.startPolling).toHaveBeenCalledTimes(1);
    const final = store.boot.get();
    expect(final.appReady).toBe(true);
    expect(final.status.status).not.toBe(RUNTIME_STATUS.ERROR);
  });

  it("returns early when the boot state already flags isInitializing", async () => {
    store.boot.set({ ...store.boot.get(), isInitializing: true });
    const svc = new BootService();

    await svc.initializeApp(4321);

    expect(h.agentSettingsDB.getSettings).not.toHaveBeenCalled();
    expect(h.syncStateService.startPolling).not.toHaveBeenCalled();
    expect(store.boot.get().appReady).toBe(false);
  });

  it("appReady skips: full skip when preloaded, preload-only when not", async () => {
    // No status callback here: a real status emission would reset appReady to
    // false in the store (updateStatus's appReady parameter defaults to false)
    // before these branches read it — see the suspected-dead-branch note this
    // documents. With a silent reconnect the branches behave as designed.
    h.connectionService.connectWithStatus.mockResolvedValue(undefined);

    store.boot.set({ ...store.boot.get(), appReady: true });
    store.criticalDataPreloaded.set(true);
    await new BootService().initializeApp(4321);
    expect(store.preloadCriticalData).not.toHaveBeenCalled();
    expect(h.agentSettingsDB.getSettings).not.toHaveBeenCalled();

    store.criticalDataPreloaded.set(false);
    await new BootService().initializeApp(4321);
    expect(store.preloadCriticalData).toHaveBeenCalledTimes(1);
    expect(h.agentSettingsDB.getSettings).not.toHaveBeenCalled();
    expect(h.syncStateService.startPolling).not.toHaveBeenCalled();
  });

  it("resetForSwitch clears session flag, resets sync service, and clears boot flags", () => {
    sessionStorage.setItem(SESSION_KEY, "true");
    sessionStorage.setItem(SYNC_KEY, "true");
    store.boot.set({ ...store.boot.get(), appReady: true, isConnecting: false });
    const svc = new BootService();

    svc.resetForSwitch();

    expect(h.syncStateService.reset).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
    const s = store.boot.get();
    expect(s.appReady).toBe(false);
    expect(s.isInitializing).toBe(false);
    expect(s.isConnecting).toBe(false);
    // Per-app sync keys are intentionally kept (sessionStorage clears on restart),
    // so revisiting an already-synced app can still fast-path.
    expect(sessionStorage.getItem(SYNC_KEY)).toBe("true");

    // When the flags are already clear, the store is not rewritten.
    store.boot.history.length = 0;
    svc.resetForSwitch();
    expect(store.boot.history).toHaveLength(0);
  });

  it("dedupes concurrent initializeApp calls and re-runs a fresh cycle after completion", async () => {
    sessionStorage.setItem(SYNC_KEY, "true"); // fast path keeps this test timer-free
    const svc = new BootService();

    const p1 = svc.initializeApp(4321);
    const p2 = svc.initializeApp(4321);
    expect(p2).toBe(p1);
    await p1;
    expect(h.connectionService.connectWithStatus).toHaveBeenCalledTimes(1);

    // The cached promise is cleared on completion: a later call boots again.
    await svc.initializeApp(4321);
    expect(h.connectionService.connectWithStatus).toHaveBeenCalledTimes(2);
  });
});

/**
 * The tri-state that gates the progenitor setup wizard. `refreshLocalGlobalDefinition`
 * is the only writer of `hasLocalGlobalDefinition`, and the ONE mapping that must never
 * slip is unanswerable -> `undefined`, never `false`: `false` means "this agent has not
 * created a definition" and opens the wizard, so reporting a read that could not run as
 * `false` offers setup to a progenitor who already configured the network.
 */
describe("BootService.refreshLocalGlobalDefinition", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    store = makeStore();
    h.connectionService.unytStore = store;
  });

  const hasLocal = () => store.boot.get().hasLocalGlobalDefinition;

  it("records true when the definition is in this agent's own store", async () => {
    h.connectionService.checkLocalGlobalDefinition.mockResolvedValue({ id: "gd" });
    await new BootService().refreshLocalGlobalDefinition();
    expect(hasLocal()).toBe(true);
  });

  it("records false only on a definitive absence (null)", async () => {
    h.connectionService.checkLocalGlobalDefinition.mockResolvedValue(null);
    await new BootService().refreshLocalGlobalDefinition();
    expect(hasLocal()).toBe(false);
  });

  it("leaves the fact unknown when the read could not answer (undefined)", async () => {
    h.connectionService.checkLocalGlobalDefinition.mockResolvedValue(undefined);
    await new BootService().refreshLocalGlobalDefinition();
    expect(hasLocal()).toBeUndefined();
  });

  it("leaves the fact unknown — and does not throw — when the read itself fails", async () => {
    // It gates a wizard; it must never be able to fail a boot.
    h.connectionService.checkLocalGlobalDefinition.mockRejectedValueOnce(new Error("socket dead"));
    await expect(new BootService().refreshLocalGlobalDefinition()).resolves.toBeUndefined();
    expect(hasLocal()).toBeUndefined();
  });
});
