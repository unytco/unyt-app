import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Unit tests for SyncStateService — the single DHT-sync polling loop.
 * connection-service and agreement-service are mocked (vi.hoisted + vi.mock);
 * the real SyncStateService singleton runs under fake timers so phase
 * transitions, per-phase backoff, the 30s reconnect threshold, and
 * waitForSync are all driven deterministically.
 */

const { checkConnectionMock, checkGlobalDefinitionMock, connectMock, getAgreementSimpleMock } =
  vi.hoisted(() => ({
    checkConnectionMock: vi.fn(),
    checkGlobalDefinitionMock: vi.fn(),
    connectMock: vi.fn(),
    getAgreementSimpleMock: vi.fn(),
  }));

vi.mock("../connection-service", () => ({
  connectionService: {
    checkConnection: checkConnectionMock,
    checkGlobalDefinition: checkGlobalDefinitionMock,
    connect: connectMock,
  },
}));

vi.mock("../../components/agreement/agreement-service", () => ({
  agreementService: {
    getAgreementSimple: getAgreementSimpleMock,
  },
}));

import { syncStateService, type SyncState } from "../sync-state-service";

// Mirrors the constants in sync-state-service.ts.
const INTERVAL_SYNCED_MS = 150_000;
const INTERVAL_SYNCING_MS = 3_000;
const INTERVAL_DISCONNECTED_MS = 5_000;
const RECONNECT_THRESHOLD_MS = 30_000;

const CREDIT_LIMIT_ID = "uhCEk_credit_limit_agreement";
const GLOBAL_DEF = {
  system_rave_agreements: { compute_credit_limit: CREDIT_LIMIT_ID },
} as any;

/** Drain the microtask chain of an in-flight _poll (awaits on resolved mocks). */
async function flushPoll() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Advance fake time, then let any polls fired at the boundary finish. */
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await flushPoll();
}

describe("SyncStateService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    checkConnectionMock.mockReset().mockResolvedValue(true);
    checkGlobalDefinitionMock.mockReset().mockResolvedValue(GLOBAL_DEF);
    getAgreementSimpleMock.mockReset().mockResolvedValue({ id: CREDIT_LIMIT_ID });
    connectMock.mockReset().mockResolvedValue(undefined);
    syncStateService.reset();
  });

  afterEach(() => {
    syncStateService.reset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("startPolling / stopPolling", () => {
    it("runs an immediate poll, stamps startedAt, and is idempotent", async () => {
      vi.setSystemTime(1_000_000);
      syncStateService.startPolling();
      syncStateService.startPolling(); // second call must be a no-op
      await flushPoll();

      expect(checkConnectionMock).toHaveBeenCalledTimes(1);
      const state = syncStateService.state.get();
      expect(state.startedAt).toBe(1_000_000);
      expect(state.lastChecked).toBe(1_000_000);
      expect(state.phase).toBe("synced");
      // Exactly one scheduled next poll — no doubled loop.
      expect(vi.getTimerCount()).toBe(1);
    });

    it("stopPolling clears the pending poll timer and halts the loop", async () => {
      syncStateService.startPolling();
      await flushPoll();
      expect(checkConnectionMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(1);

      syncStateService.stopPolling();
      expect(vi.getTimerCount()).toBe(0);

      await advance(INTERVAL_SYNCED_MS * 3);
      expect(checkConnectionMock).toHaveBeenCalledTimes(1); // no further polls
    });
  });

  describe("phase transitions", () => {
    it("reports disconnected when the connection check returns false or throws", async () => {
      checkConnectionMock.mockResolvedValue(false);
      syncStateService.startPolling();
      await flushPoll();

      let state = syncStateService.state.get();
      expect(state.phase).toBe("disconnected");
      expect(state.detail).toBe("Checking connection to conductor...");
      expect(checkGlobalDefinitionMock).not.toHaveBeenCalled();

      // Note: the real checkConnection never rejects (it catches internally and
      // returns false), so this branch is defensive — asserting _poll's actual
      // handling if it ever does.
      checkConnectionMock.mockRejectedValue(new Error("socket gone"));
      await advance(INTERVAL_DISCONNECTED_MS);
      state = syncStateService.state.get();
      expect(state.phase).toBe("disconnected");
      expect(state.detail).toBe("Connection check failed. Retrying...");
    });

    it("stays connected while the global definition is missing or incomplete", async () => {
      checkGlobalDefinitionMock.mockResolvedValue(null);
      syncStateService.startPolling();
      await flushPoll();

      let state = syncStateService.state.get();
      expect(state.phase).toBe("connected");
      expect(state.detail).toBe("Waiting for global definition from network");
      expect(getAgreementSimpleMock).not.toHaveBeenCalled();

      // After >2 min without a definition the detail switches to the long-wait copy.
      await advance(2 * 60 * 1000 + INTERVAL_SYNCING_MS);
      state = syncStateService.state.get();
      expect(state.phase).toBe("connected");
      expect(state.detail).toBe(
        "Connected to peers. Waiting for network configuration data. This is normal for new or restarting networks."
      );

      // Definition present but missing the credit-limit agreement id.
      checkGlobalDefinitionMock.mockResolvedValue({ system_rave_agreements: {} } as any);
      await advance(INTERVAL_SYNCING_MS);
      state = syncStateService.state.get();
      expect(state.phase).toBe("connected");
      expect(state.detail).toBe("Global definition missing credit limit agreement");
      expect(getAgreementSimpleMock).not.toHaveBeenCalled();
    });

    it("walks disconnected → syncing → synced as connection, definition, and agreement checks pass", async () => {
      const updates: Array<{ phase: string; detail: string | undefined }> = [];
      const realSet = syncStateService.state.set.bind(syncStateService.state);
      vi.spyOn(syncStateService.state, "set").mockImplementation((v: SyncState) => {
        updates.push({ phase: v.phase, detail: v.detail });
        realSet(v);
      });

      checkConnectionMock.mockResolvedValue(false);
      syncStateService.startPolling();
      await flushPoll();
      expect(syncStateService.state.get().phase).toBe("disconnected");

      // Connection restored, but the credit-limit agreement hasn't gossiped yet.
      checkConnectionMock.mockResolvedValue(true);
      getAgreementSimpleMock.mockResolvedValue({ id: "some-other-agreement" });
      await advance(INTERVAL_DISCONNECTED_MS);
      let state = syncStateService.state.get();
      expect(state.phase).toBe("syncing");
      expect(state.globalDefinition).toBe(GLOBAL_DEF);
      expect(state.detail).toBe("Syncing agreement data...");
      expect(getAgreementSimpleMock).toHaveBeenCalledWith(CREDIT_LIMIT_ID);
      // The transient "checking" update was emitted before the agreement check.
      expect(updates).toContainEqual({
        phase: "syncing",
        detail: "Checking global definition...",
      });

      // Agreement arrives — id matches the definition's credit-limit id.
      getAgreementSimpleMock.mockResolvedValue({ id: CREDIT_LIMIT_ID });
      await advance(INTERVAL_SYNCING_MS);
      state = syncStateService.state.get();
      expect(state.phase).toBe("synced");
      expect(state.detail).toBeUndefined(); // detail cleared once synced
    });

    it("keeps phase synced on transient sync-check errors (and falls back to connected otherwise)", async () => {
      syncStateService.startPolling();
      await flushPoll();
      expect(syncStateService.state.get().phase).toBe("synced");

      checkGlobalDefinitionMock.mockRejectedValue(new Error("transient zome error"));
      await advance(INTERVAL_SYNCED_MS);
      let state = syncStateService.state.get();
      expect(state.phase).toBe("synced"); // no flap back to syncing
      expect(state.detail).toContain("Sync check error");

      // From a non-synced phase the same error falls back to "connected".
      syncStateService.reset();
      checkGlobalDefinitionMock.mockResolvedValue(GLOBAL_DEF);
      getAgreementSimpleMock.mockResolvedValue({ id: "stale" });
      syncStateService.startPolling();
      await flushPoll();
      expect(syncStateService.state.get().phase).toBe("syncing");

      getAgreementSimpleMock.mockRejectedValue(new Error("agreement fetch failed"));
      await advance(INTERVAL_SYNCING_MS);
      state = syncStateService.state.get();
      expect(state.phase).toBe("connected");
      expect(state.detail).toContain("Sync check error");
    });
  });

  describe("reconnection threshold", () => {
    it("triggers connectionService.connect() after >30s disconnected and resumes the poll on success", async () => {
      checkConnectionMock.mockResolvedValue(false);
      checkGlobalDefinitionMock.mockResolvedValue(null);
      syncStateService.startPolling();
      await flushPoll(); // poll at t=0 starts the disconnected clock

      // Polls at 5..30s: disconnectedFor <= threshold (strictly-greater check).
      await advance(RECONNECT_THRESHOLD_MS);
      expect(connectMock).not.toHaveBeenCalled();
      expect(syncStateService.state.get().phase).toBe("disconnected");

      // Poll at t=35s: 35s > 30s — active reconnection kicks in.
      await advance(INTERVAL_DISCONNECTED_MS);
      expect(connectMock).toHaveBeenCalledTimes(1);
      // A successful reconnect falls through to the definition check in the
      // same poll (no re-check of checkConnection), ending up "connected".
      expect(syncStateService.state.get().phase).toBe("connected");
      expect(checkGlobalDefinitionMock).toHaveBeenCalledTimes(1);
    });

    it("stays disconnected when the reconnect fails and retries on the next poll", async () => {
      checkConnectionMock.mockResolvedValue(false);
      connectMock.mockRejectedValue(new Error("conductor down"));
      syncStateService.startPolling();
      await flushPoll();

      await advance(RECONNECT_THRESHOLD_MS + INTERVAL_DISCONNECTED_MS);
      expect(connectMock).toHaveBeenCalledTimes(1);
      const state = syncStateService.state.get();
      expect(state.phase).toBe("disconnected");
      expect(state.detail).toBe("Connection to conductor lost. Attempting to reconnect...");
      expect(checkGlobalDefinitionMock).not.toHaveBeenCalled();

      // Still past the threshold on the next poll — it attempts connect again.
      await advance(INTERVAL_DISCONNECTED_MS);
      expect(connectMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("backoff scheduling", () => {
    it("schedules the next poll 150s out when synced", async () => {
      syncStateService.startPolling();
      await flushPoll();
      expect(syncStateService.state.get().phase).toBe("synced");
      expect(checkConnectionMock).toHaveBeenCalledTimes(1);

      await advance(INTERVAL_SYNCED_MS - 1);
      expect(checkConnectionMock).toHaveBeenCalledTimes(1);
      await advance(1);
      expect(checkConnectionMock).toHaveBeenCalledTimes(2);
    });

    it("schedules 3s while syncing and 5s while disconnected", async () => {
      // syncing → 3s
      getAgreementSimpleMock.mockResolvedValue({ id: "some-other-agreement" });
      syncStateService.startPolling();
      await flushPoll();
      expect(syncStateService.state.get().phase).toBe("syncing");
      expect(checkConnectionMock).toHaveBeenCalledTimes(1);
      await advance(INTERVAL_SYNCING_MS - 1);
      expect(checkConnectionMock).toHaveBeenCalledTimes(1);
      await advance(1);
      expect(checkConnectionMock).toHaveBeenCalledTimes(2);

      // disconnected → 5s
      syncStateService.reset();
      checkConnectionMock.mockClear().mockResolvedValue(false);
      syncStateService.startPolling();
      await flushPoll();
      expect(syncStateService.state.get().phase).toBe("disconnected");
      expect(checkConnectionMock).toHaveBeenCalledTimes(1);
      await advance(INTERVAL_DISCONNECTED_MS - 1);
      expect(checkConnectionMock).toHaveBeenCalledTimes(1);
      await advance(1);
      expect(checkConnectionMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("waitForSync", () => {
    it("resolves true immediately when already synced (no waiter timer)", async () => {
      syncStateService.startPolling();
      await flushPoll();
      expect(syncStateService.state.get().phase).toBe("synced");

      await expect(syncStateService.waitForSync()).resolves.toBe(true);
      expect(vi.getTimerCount()).toBe(1); // only the poll timer — fast path schedules nothing
    });

    it("resolves true once polling reaches synced", async () => {
      getAgreementSimpleMock.mockResolvedValue({ id: "stale" });
      syncStateService.startPolling();
      await flushPoll();
      expect(syncStateService.state.get().phase).toBe("syncing");

      let resolved: boolean | null = null;
      syncStateService.waitForSync(60_000).then(v => {
        resolved = v;
      });

      // Waiter checks at 0.5s/1.5s — still syncing.
      await advance(1_500);
      expect(resolved).toBeNull();

      // Next poll (t=3s) flips to synced; the waiter's next check observes it.
      getAgreementSimpleMock.mockResolvedValue({ id: CREDIT_LIMIT_ID });
      await advance(INTERVAL_SYNCING_MS);
      expect(syncStateService.state.get().phase).toBe("synced");
      await advance(1_000);
      expect(resolved).toBe(true);
    });

    it("resolves false (does not reject) after the timeout while unsynced", async () => {
      // Polling never started — phase stays "disconnected".
      // NB: the JSDoc says it "rejects after the given timeout"; the actual
      // behavior is resolve(false). Asserting the real behavior here.
      let resolved: boolean | null = null;
      syncStateService.waitForSync(2_000).then(v => {
        resolved = v;
      });

      await advance(2_400); // checks at 0.5s and 1.5s — still within the timeout
      expect(resolved).toBeNull();
      await advance(200); // check at 2.5s exceeds the 2s timeout
      expect(resolved).toBe(false);
    });
  });

  describe("stop/start race", () => {
    it("stop/start while a poll is in flight leaves only one poll chain running", async () => {
      checkConnectionMock.mockResolvedValue(false);
      syncStateService.startPolling(); // poll A suspends awaiting checkConnection
      syncStateService.stopPolling(); // poll A already passed its top guard
      syncStateService.startPolling(); // poll B starts a fresh chain (new epoch)
      await flushPoll();
      // Both A and B issued their first checkConnection before suspending; A's is
      // wasted but harmless.
      expect(checkConnectionMock).toHaveBeenCalledTimes(2);

      // Fixed: _poll re-checks its epoch after every await, so the stale chain A
      // bails without scheduling. Only B's chain survives — one poll per 5s
      // interval and exactly one cancellable timer.
      checkConnectionMock.mockClear();
      await advance(INTERVAL_DISCONNECTED_MS);
      expect(checkConnectionMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(1);
    });

    it("stopPolling settles in-flight waitForSync promises (resolve false, not hang)", async () => {
      // Disconnected → never reaches synced; a waiter is in flight when polling stops.
      checkConnectionMock.mockResolvedValue(false);
      let resolved: boolean | null = null;
      syncStateService.startPolling();
      const wait = syncStateService.waitForSync(60_000).then(v => {
        resolved = v;
      });
      await advance(600); // arm the waiter's first check
      expect(resolved).toBeNull();

      syncStateService.stopPolling();
      await wait;
      expect(resolved).toBe(false);
    });

    it("concurrent waitForSync calls each settle independently", async () => {
      checkConnectionMock.mockResolvedValue(false);
      const results: boolean[] = [];
      syncStateService.startPolling();
      const a = syncStateService.waitForSync(60_000).then(v => results.push(v));
      const b = syncStateService.waitForSync(60_000).then(v => results.push(v));
      await advance(600);

      syncStateService.stopPolling(); // settles both, not just the last-registered
      await Promise.all([a, b]);
      expect(results).toEqual([false, false]);
    });
  });
});
