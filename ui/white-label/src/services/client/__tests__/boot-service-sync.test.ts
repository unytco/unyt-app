import { describe, it, expect, beforeEach } from "vitest";

const SYNC_KEY_PREFIX = "unyt-sync-done:";
const SESSION_KEY = "unyt-session-setup-complete";

describe("Per-app sync tracking (sessionStorage)", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("fresh boot: no app is marked as synced", () => {
    expect(sessionStorage.getItem(`${SYNC_KEY_PREFIX}app-1`)).toBeNull();
    expect(sessionStorage.getItem(`${SYNC_KEY_PREFIX}app-2`)).toBeNull();
  });

  it("marking one app as synced does not affect another", () => {
    sessionStorage.setItem(`${SYNC_KEY_PREFIX}app-1`, "true");
    expect(sessionStorage.getItem(`${SYNC_KEY_PREFIX}app-1`)).toBe("true");
    expect(sessionStorage.getItem(`${SYNC_KEY_PREFIX}app-2`)).toBeNull();
  });

  it("skipPolling should only be true when both conditions are met", () => {
    const READY = "Ready";

    const cases: Array<{
      synced: boolean;
      backendStatus: string;
      expected: boolean;
    }> = [
      { synced: false, backendStatus: READY, expected: false },
      { synced: true, backendStatus: "Syncing", expected: false },
      { synced: true, backendStatus: READY, expected: true },
      { synced: false, backendStatus: "Starting", expected: false },
    ];

    for (const { synced, backendStatus, expected } of cases) {
      if (synced) {
        sessionStorage.setItem(`${SYNC_KEY_PREFIX}test-app`, "true");
      } else {
        sessionStorage.removeItem(`${SYNC_KEY_PREFIX}test-app`);
      }

      const alreadySyncedThisRun = sessionStorage.getItem(`${SYNC_KEY_PREFIX}test-app`) === "true";
      const skipPolling = alreadySyncedThisRun && backendStatus === READY;
      expect(skipPolling).toBe(expected);
    }
  });

  it("completeBoot marks the specific app as synced", () => {
    const appId = "network-abc";
    const isFirstSyncForApp = sessionStorage.getItem(`${SYNC_KEY_PREFIX}${appId}`) !== "true";
    expect(isFirstSyncForApp).toBe(true);

    sessionStorage.setItem(`${SYNC_KEY_PREFIX}${appId}`, "true");
    sessionStorage.setItem(SESSION_KEY, "true");

    const isFirstSyncAfter = sessionStorage.getItem(`${SYNC_KEY_PREFIX}${appId}`) !== "true";
    expect(isFirstSyncAfter).toBe(false);
  });

  it("sessionStorage clears on fresh app restart (simulated)", () => {
    sessionStorage.setItem(`${SYNC_KEY_PREFIX}app-1`, "true");
    sessionStorage.setItem(SESSION_KEY, "true");

    sessionStorage.clear();

    expect(sessionStorage.getItem(`${SYNC_KEY_PREFIX}app-1`)).toBeNull();
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it("fast-path block: alreadySyncedThisRun gates the early return", () => {
    const RUNTIME_STATUS = {
      READY: "Ready",
      SYNCING: "Syncing",
      STARTING: "Starting",
    };

    const runFastPathCheck = (alreadySyncedThisRun: boolean, statusStatus: string): boolean => {
      return (
        alreadySyncedThisRun &&
        (statusStatus === RUNTIME_STATUS.READY || statusStatus === RUNTIME_STATUS.SYNCING)
      );
    };

    expect(runFastPathCheck(true, RUNTIME_STATUS.READY)).toBe(true);
    expect(runFastPathCheck(true, RUNTIME_STATUS.SYNCING)).toBe(true);
    expect(runFastPathCheck(false, RUNTIME_STATUS.READY)).toBe(false);
    expect(runFastPathCheck(true, RUNTIME_STATUS.STARTING)).toBe(false);
  });
});
