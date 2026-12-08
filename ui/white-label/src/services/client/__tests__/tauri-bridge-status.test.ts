import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { RUNTIME_STATUS } from "../../../types/runtime";
import { tauriBridgeService } from "../tauri-bridge-service";

/**
 * Exercises the REAL `TauriBridgeService.checkInitialStatus` rather than a local
 * reimplementation, so the test cannot drift from shipped behavior (the previous
 * version re-derived the logic and asserted a pre-direct-mode contract that the
 * service no longer implements).
 *
 * Direct mode: there is no app-interface port. `checkInitialStatus` signals
 * readiness for every "past unlock" status the instant the conductor reports it,
 * including NETWORK_SETUP_REQUIRED ("conductor up = ready" -- see the in-code
 * comment in tauri-bridge-service.ts). We drive the private method via the
 * exported singleton and assert on its public `state` signal.
 */

// The service's own tauri IPC + sibling services are stubbed so importing it
// stays light and its status logic is driven in isolation.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("../connection-service", () => ({
  connectionService: { handleConductorCrash: vi.fn() },
}));
vi.mock("../session-manager", () => ({
  sessionManager: { clearAllSessions: vi.fn(), goHome: vi.fn() },
}));

const invokeMock = vi.mocked(invoke);

/** Reset the singleton, make `get_runtime_status` report `statusStr`, then run
 *  the real `checkInitialStatus` and return the resulting bridge state. */
async function driveInitialStatus(statusStr: string) {
  tauriBridgeService.state.set({
    status: { status: RUNTIME_STATUS.STARTING },
    backendReady: false,
  });
  invokeMock.mockResolvedValue({ status: statusStr });
  // checkInitialStatus is private; drive the real implementation directly.
  await (
    tauriBridgeService as unknown as { checkInitialStatus(): Promise<void> }
  ).checkInitialStatus();
  return tauriBridgeService.state.get();
}

describe("TauriBridgeService.checkInitialStatus (real service, direct mode)", () => {
  beforeEach(() => {
    // Swallow the 2s status-timeout timer deterministically.
    vi.useFakeTimers();
    invokeMock.mockReset();
    tauriBridgeService.state.set({
      status: { status: RUNTIME_STATUS.STARTING },
      backendReady: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("NETWORK_SETUP_REQUIRED signals ready (conductor up = ready), with no app port", async () => {
    const state = await driveInitialStatus(RUNTIME_STATUS.NETWORK_SETUP_REQUIRED);

    // Direct-mode contract: the previous test asserted the OPPOSITE of this.
    expect(state.backendReady).toBe(true);
    expect(state.status.status).toBe(RUNTIME_STATUS.NETWORK_SETUP_REQUIRED);
    expect(state.port).toBeUndefined();
  });

  const pastUnlockStatuses = [
    RUNTIME_STATUS.LAIR_READY,
    RUNTIME_STATUS.CONDUCTOR_STARTING,
    RUNTIME_STATUS.APP_INSTALLING,
    RUNTIME_STATUS.SYNCING,
    RUNTIME_STATUS.READY,
    RUNTIME_STATUS.NETWORK_SETUP_REQUIRED,
  ];

  for (const status of pastUnlockStatuses) {
    it(`${status} signals ready`, async () => {
      const state = await driveInitialStatus(status);
      expect(state.backendReady).toBe(true);
      expect(state.status.status).toBe(status);
    });
  }

  const preUnlockStatuses = [
    RUNTIME_STATUS.STARTING,
    RUNTIME_STATUS.LAIR_AWAITING_PASSWORD,
    RUNTIME_STATUS.ERROR,
  ];

  for (const status of preUnlockStatuses) {
    it(`${status} does NOT signal ready but still records the status`, async () => {
      const state = await driveInitialStatus(status);
      expect(state.backendReady).toBe(false);
      expect(state.status.status).toBe(status);
    });
  }
});
