import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { RUNTIME_STATUS } from "../../../types/runtime";
import { PAST_UNLOCK_STATUSES, tauriBridgeService } from "../tauri-bridge-service";
import { connectionService } from "../connection-service";
import { sessionManager } from "../session-manager";

/**
 * Exercises the REAL `TauriBridgeService` lifecycle rather than a local
 * reimplementation, so the test cannot drift from shipped behavior. The previous
 * version mirrored the service in a `TauriBridgeLogic` class that re-derived a
 * pre-direct-mode contract and asserted the OPPOSITE of shipped behavior, passing
 * only against its own mirror.
 *
 * Scope is the lifecycle unique to this service: the first-caller-wins readiness
 * guard (`handleBackendReady`), the init-time wiring of the runtime listeners, and
 * the conductor crash/recovery paths. `checkInitialStatus`'s status -> readiness
 * mapping is owned by the sibling tauri-bridge-status.test.ts and is deliberately
 * not re-tested here.
 *
 * We drive the exported singleton directly: `handleBackendReady` is public; the
 * private `checkInitialStatus` is reached via a cast (as the sibling does) only to
 * probe its init-time timeout handling; and the crash/recovery paths are inline
 * `runtime://…` listeners, whose callbacks we capture from the mocked `listen` and
 * emit the way the Rust backend does.
 */

// Control the Tauri gate: it starts false so the constructor's auto-`init()` is a
// no-op at import, then flips true in beforeAll so `init()` actually wires the
// runtime listeners we emit below.
const { listeners, isTauriMock } = vi.hoisted(() => ({
  listeners: new Map<string, (payload: unknown) => void>(),
  isTauriMock: vi.fn(() => false),
}));

vi.mock("../../../utils/conts", () => ({ isTauriContext: isTauriMock }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(event, (payload: unknown) => cb({ payload }));
    return Promise.resolve(() => {});
  }),
}));
vi.mock("../connection-service", () => ({
  connectionService: { handleConductorCrash: vi.fn() },
}));
vi.mock("../session-manager", () => ({
  sessionManager: { clearAllSessions: vi.fn(), goHome: vi.fn() },
}));

const invokeMock = vi.mocked(invoke);

/** Fire the real listener the backend registered for `event`. */
function emit(event: string, payload?: unknown) {
  const handler = listeners.get(event);
  if (!handler) throw new Error(`no runtime listener registered for "${event}"`);
  handler(payload);
}

/** Reset the shared singleton back to a cold pre-ready state. */
function resetState() {
  tauriBridgeService.state.set({
    status: { status: RUNTIME_STATUS.STARTING },
    backendReady: false,
  });
}

beforeAll(async () => {
  vi.useFakeTimers();
  isTauriMock.mockReturnValue(true);
  invokeMock.mockResolvedValue(undefined);
  // Wires the six status listeners (5 runtime:// + backend-ready, captured above)
  // via the real _doInit.
  await tauriBridgeService.init();
  await vi.runAllTimersAsync();
  vi.useRealTimers();
});

beforeEach(() => {
  // Swallow the 2s status-timeout timer deterministically.
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetState();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("handleBackendReady first-caller-wins", () => {
  it("first call with a port sets backendReady and the port", () => {
    tauriBridgeService.handleBackendReady(12345);
    const s = tauriBridgeService.state.get();
    expect(s.backendReady).toBe(true);
    expect(s.port).toBe(12345);
  });

  it("first call without a port sets backendReady but no port (direct mode)", () => {
    tauriBridgeService.handleBackendReady(undefined);
    const s = tauriBridgeService.state.get();
    expect(s.backendReady).toBe(true);
    expect(s.port).toBeUndefined();
  });

  it("a second call is ignored once ready -- the first caller's (absent) port stands", () => {
    tauriBridgeService.handleBackendReady(undefined);
    tauriBridgeService.handleBackendReady(99999);
    expect(tauriBridgeService.state.get().port).toBeUndefined();
  });

  it("a real conductor crash resets backendReady, reopening the guard for a new port", () => {
    tauriBridgeService.handleBackendReady(11111);
    emit("runtime://conductor-disconnected");
    expect(tauriBridgeService.state.get().backendReady).toBe(false);

    tauriBridgeService.handleBackendReady(22222);
    const s = tauriBridgeService.state.get();
    expect(s.backendReady).toBe(true);
    expect(s.port).toBe(22222);
  });
});

describe("conductor crash -> recovery (real runtime listeners)", () => {
  it("conductor-disconnected: backendReady=false, status=CRASHED, sessions cleared", () => {
    tauriBridgeService.handleBackendReady(12345);
    expect(tauriBridgeService.state.get().backendReady).toBe(true);

    emit("runtime://conductor-disconnected");

    const s = tauriBridgeService.state.get();
    expect(s.backendReady).toBe(false);
    expect(s.status.status).toBe(RUNTIME_STATUS.CONDUCTOR_CRASHED);
    expect(connectionService.handleConductorCrash).toHaveBeenCalledTimes(1);
    expect(sessionManager.clearAllSessions).toHaveBeenCalledTimes(1);
  });

  it("conductor-health 'recovered': re-opens backendReady but does NOT force READY over a restored first-run status", () => {
    // The B78-via-heartbeat guard. A first-run user sits on NetworkSetupRequired; on recovery
    // the backend re-emits that restored status via status-update, and the health "recovered"
    // event must only re-open backendReady — forcing READY here would bump the user onto the
    // empty dashboard.
    emit("runtime://conductor-disconnected");
    expect(tauriBridgeService.state.get().backendReady).toBe(false);

    // The backend restores the pre-disconnect first-run status, then the health event fires.
    emit("runtime://status-update", {
      status: RUNTIME_STATUS.NETWORK_SETUP_REQUIRED,
      data: { agent_key: "", has_existing_key: false },
    });
    emit("runtime://conductor-health", "recovered");

    const s = tauriBridgeService.state.get();
    expect(s.backendReady).toBe(true);
    expect(s.status.status).toBe(RUNTIME_STATUS.NETWORK_SETUP_REQUIRED);
  });

  it("conductor-health 'recovered' re-opens readiness on its own, with no status update", () => {
    // The two tests above emit a past-unlock status first, which now re-opens
    // readiness by itself, so neither of them can see this branch any more. The
    // heartbeat is still the route when the restored status is the one already held
    // (`update_status` emits only on a change), so it needs its own proof.
    tauriBridgeService.handleBackendReady(12345);
    emit("runtime://conductor-disconnected");
    expect(tauriBridgeService.state.get().backendReady).toBe(false);

    emit("runtime://conductor-health", "recovered");

    expect(tauriBridgeService.state.get().backendReady).toBe(true);
  });

  it("the restored status re-opens readiness ahead of the health event, and never forces READY", () => {
    // Deliberate: the backend restores the pre-disconnect status BEFORE emitting
    // "recovered" (spawn_heartbeat), and that status is the conductor's own word that
    // it is serving again. A first-run user still lands back on NetworkSetupRequired,
    // never bumped onto the empty dashboard.
    emit("runtime://conductor-disconnected");

    emit("runtime://status-update", {
      status: RUNTIME_STATUS.NETWORK_SETUP_REQUIRED,
      data: { agent_key: "", has_existing_key: false },
    });

    const s = tauriBridgeService.state.get();
    expect(s.backendReady).toBe(true);
    expect(s.status.status).toBe(RUNTIME_STATUS.NETWORK_SETUP_REQUIRED);
  });

  it("conductor-health 'disconnected' marks DISCONNECTED without clearing backendReady", () => {
    tauriBridgeService.handleBackendReady(12345);

    emit("runtime://conductor-health", "disconnected");

    const s = tauriBridgeService.state.get();
    expect(s.status.status).toBe(RUNTIME_STATUS.CONDUCTOR_DISCONNECTED);
    expect(s.backendReady).toBe(true);
  });

  it("full cycle: ready -> crash -> recovery reopens readiness", () => {
    tauriBridgeService.handleBackendReady(12345);

    emit("runtime://conductor-disconnected");
    expect(tauriBridgeService.state.get().backendReady).toBe(false);
    expect(tauriBridgeService.state.get().status.status).toBe(RUNTIME_STATUS.CONDUCTOR_CRASHED);

    // Recovery: the backend restores the pre-disconnect status via status-update, and the
    // health "recovered" event only re-opens backendReady (it no longer forces READY).
    emit("runtime://status-update", { status: RUNTIME_STATUS.READY });
    emit("runtime://conductor-health", "recovered");
    expect(tauriBridgeService.state.get().backendReady).toBe(true);
    expect(tauriBridgeService.state.get().status.status).toBe(RUNTIME_STATUS.READY);
  });
});

/** Long enough for every attempt of the initial check to time out and the loop to
 *  give up. The loop settling is what proves it is bounded. */
const PAST_EVERY_STATUS_ATTEMPT = 60_000;

const driveInitialStatus = () =>
  (tauriBridgeService as unknown as { checkInitialStatus(): Promise<void> }).checkInitialStatus();

describe("checkInitialStatus", () => {
  it("a status check that never answers leaves state untouched", async () => {
    // invoke never settles -> every attempt's timeout wins. In Tauri context,
    // checkInitialStatus must NOT force readiness (only the browser fallback does),
    // so state is unchanged.
    invokeMock.mockReturnValue(new Promise(() => {}));

    const pending = driveInitialStatus();
    await vi.advanceTimersByTimeAsync(PAST_EVERY_STATUS_ATTEMPT);
    await pending;

    const s = tauriBridgeService.state.get();
    expect(s.backendReady).toBe(false);
    expect(s.status.status).toBe(RUNTIME_STATUS.STARTING);
  });

  /**
   * The strand this branch exists to end. The window is built only after the conductor
   * is up, and `update_status` publishes on a CHANGE, so a boot arriving at a settled
   * `Ready` gets no later status-update: losing the one race meant the boot screen for
   * the life of the process. The check has to ask again.
   */
  it("keeps asking after a lost race, and readiness lands on the answer", async () => {
    invokeMock
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValue({ status: RUNTIME_STATUS.READY });

    const pending = driveInitialStatus();
    await vi.advanceTimersByTimeAsync(PAST_EVERY_STATUS_ATTEMPT);
    await pending;

    const s = tauriBridgeService.state.get();
    expect(s.backendReady).toBe(true);
    expect(s.status.status).toBe(RUNTIME_STATUS.READY);
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("stops asking the moment the backend answers", async () => {
    invokeMock.mockResolvedValue({ status: RUNTIME_STATUS.READY });

    const pending = driveInitialStatus();
    await vi.advanceTimersByTimeAsync(PAST_EVERY_STATUS_ATTEMPT);
    await pending;

    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("runs even when a runtime listener could not be added", async () => {
    vi.mocked(listen).mockRejectedValueOnce(new Error("IPC unavailable"));
    invokeMock.mockResolvedValue({ status: RUNTIME_STATUS.READY });

    await expect(tauriBridgeService.init()).rejects.toThrow("IPC unavailable");
    await vi.advanceTimersByTimeAsync(0);

    expect(tauriBridgeService.state.get().backendReady).toBe(true);
  });

  it("a pre-unlock answer settles the check, leaving the status listener to carry it", async () => {
    // A password prompt is an answer, not a lost race: the backend will publish the
    // change when the user unlocks, so asking again would be asking about nothing.
    invokeMock.mockResolvedValue({ status: RUNTIME_STATUS.LAIR_AWAITING_PASSWORD, data: {} });

    const pending = driveInitialStatus();
    await vi.advanceTimersByTimeAsync(PAST_EVERY_STATUS_ATTEMPT);
    await pending;

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(tauriBridgeService.state.get().backendReady).toBe(false);
  });
});

/**
 * `checkInitialStatus` is the only cold-start route to `backendReady`: Rust emits
 * no `backend-ready`, and the heartbeat's "recovered" health only fires after a
 * crash. So losing its one 2s race, which is likeliest exactly when the main thread
 * is busy parsing the bundle, used to strand the user on the boot screen for the
 * life of the process. Every later status update past unlock is now that race's
 * fallback.
 */
describe("a lost checkInitialStatus race still reaches ready", () => {
  /** Every attempt of the initial check goes unanswered, the way a main thread pinned
   *  by the bundle leaves them. */
  async function loseTheInitialRace() {
    invokeMock.mockReturnValue(new Promise(() => {}));
    const pending = driveInitialStatus();
    await vi.advanceTimersByTimeAsync(PAST_EVERY_STATUS_ATTEMPT);
    await pending;
    expect(tauriBridgeService.state.get().backendReady).toBe(false);
  }

  it("the next past-unlock status update signals readiness", async () => {
    await loseTheInitialRace();

    emit("runtime://status-update", { status: RUNTIME_STATUS.READY });

    const s = tauriBridgeService.state.get();
    expect(s.backendReady).toBe(true);
    expect(s.status.status).toBe(RUNTIME_STATUS.READY);
  });

  for (const status of PAST_UNLOCK_STATUSES) {
    it(`a ${status} status update is such a fallback`, async () => {
      await loseTheInitialRace();

      emit("runtime://status-update", { status });

      expect(tauriBridgeService.state.get().backendReady).toBe(true);
    });
  }

  /** The membership itself, pinned: the loops below read the complement, so they
   * follow whatever the list says rather than judging it. A status wrongly added to
   * it (a crash, a failure, a phase before the conductor serves) reports a live
   * conductor to the whole shell, and only editing this line can do that. */
  it("only a running conductor's own statuses are past unlock", () => {
    expect([...PAST_UNLOCK_STATUSES].sort()).toEqual(
      [
        RUNTIME_STATUS.LAIR_READY,
        RUNTIME_STATUS.CONDUCTOR_STARTING,
        RUNTIME_STATUS.APP_INSTALLING,
        RUNTIME_STATUS.SYNCING,
        RUNTIME_STATUS.READY,
        RUNTIME_STATUS.NETWORK_SETUP_REQUIRED,
      ].sort()
    );
  });

  // The complement, so a status added to RUNTIME_STATUS and not to
  // PAST_UNLOCK_STATUSES is asserted on the day it lands.
  const preUnlockStatuses = Object.values(RUNTIME_STATUS).filter(
    status => !PAST_UNLOCK_STATUSES.includes(status)
  );

  for (const status of preUnlockStatuses) {
    it(`a ${status} status update records the status without signalling ready`, async () => {
      await loseTheInitialRace();

      emit("runtime://status-update", { status, data: {} });

      const s = tauriBridgeService.state.get();
      expect(s.backendReady).toBe(false);
      expect(s.status.status).toBe(status);
    });
  }

  it("readiness from a status update carries no port, and a later port cannot displace it", async () => {
    // Direct mode has no app-interface port, and `handleBackendReady` is
    // first-caller-wins, so this route must stay portless.
    await loseTheInitialRace();

    emit("runtime://status-update", { status: RUNTIME_STATUS.SYNCING });
    tauriBridgeService.handleBackendReady(12345);

    expect(tauriBridgeService.state.get().port).toBeUndefined();
  });
});
