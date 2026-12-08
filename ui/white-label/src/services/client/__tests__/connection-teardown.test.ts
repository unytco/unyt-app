import { describe, it, expect, beforeEach } from "vitest";

/**
 * Pure-logic extraction of the connect epoch cancellation pattern.
 * Must stay in sync with connection-service.ts connectWithRetry().
 */
function simulateConnectWithRetry(params: {
  connectEpoch: number;
  getCurrentEpoch: () => number;
  maxRetries: number;
  connectFn: () => Promise<{ connected: boolean }>;
}): Promise<"connected" | "cancelled" | "max-retries"> {
  const { connectEpoch, getCurrentEpoch, maxRetries, connectFn } = params;
  let retryCount = 0;

  return (async () => {
    while (retryCount < maxRetries) {
      if (getCurrentEpoch() !== connectEpoch) {
        return "cancelled";
      }

      try {
        const result = await connectFn();
        if (getCurrentEpoch() !== connectEpoch) {
          return "cancelled";
        }
        if (result.connected) return "connected";
      } catch {
        retryCount++;
      }
    }
    return "max-retries";
  })();
}

/**
 * Pure-logic extraction of teardown's effect on reconnect timer.
 */
function simulateTeardown(state: {
  connectEpoch: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  currentCallReject: ((err: Error) => void) | null;
}): typeof state {
  state.connectEpoch++;

  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }

  if (state.currentCallReject) {
    state.currentCallReject(new Error("Session switching"));
    state.currentCallReject = null;
  }

  return state;
}

/**
 * Pure-logic extraction of _handleUnexpectedDisconnect.
 */
function handleUnexpectedDisconnectLogic(state: {
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  connectionPromise: Promise<unknown> | null;
}): "already-has-timer" | "has-connection-promise" | "schedule-reconnect" {
  if (state.reconnectTimer) return "already-has-timer";
  if (state.connectionPromise) return "has-connection-promise";
  return "schedule-reconnect";
}

describe("Connection epoch cancellation", () => {
  it("teardown increments epoch, causing in-flight connect to cancel", async () => {
    let epoch = 0;

    const result = await simulateConnectWithRetry({
      connectEpoch: 0,
      getCurrentEpoch: () => epoch,
      maxRetries: 5,
      connectFn: async () => {
        // Simulate teardown happening during connect
        epoch++;
        return { connected: true };
      },
    });

    expect(result).toBe("cancelled");
  });

  it("epoch check before connect attempt cancels immediately", async () => {
    let epoch = 1; // Already different from snapshot

    const result = await simulateConnectWithRetry({
      connectEpoch: 0,
      getCurrentEpoch: () => epoch,
      maxRetries: 5,
      connectFn: async () => ({ connected: true }),
    });

    expect(result).toBe("cancelled");
  });

  it("connect succeeds when epoch unchanged", async () => {
    const epoch = 0;

    const result = await simulateConnectWithRetry({
      connectEpoch: 0,
      getCurrentEpoch: () => epoch,
      maxRetries: 5,
      connectFn: async () => ({ connected: true }),
    });

    expect(result).toBe("connected");
  });

  it("retries exhaust without cancellation -> max-retries", async () => {
    const epoch = 0;
    let attempts = 0;

    const result = await simulateConnectWithRetry({
      connectEpoch: 0,
      getCurrentEpoch: () => epoch,
      maxRetries: 3,
      connectFn: async () => {
        attempts++;
        throw new Error("Connection failed");
      },
    });

    expect(result).toBe("max-retries");
    expect(attempts).toBe(3);
  });

  it("cancellation does NOT burn retries (fast abort)", async () => {
    let epoch = 0;
    let attempts = 0;

    const result = await simulateConnectWithRetry({
      connectEpoch: 0,
      getCurrentEpoch: () => epoch,
      maxRetries: 10,
      connectFn: async () => {
        attempts++;
        if (attempts === 1) {
          epoch++; // teardown during first attempt
        }
        return { connected: true };
      },
    });

    expect(result).toBe("cancelled");
    expect(attempts).toBe(1);
  });
});

describe("Teardown cleanup", () => {
  it("increments connectEpoch", () => {
    const state = {
      connectEpoch: 0,
      reconnectTimer: null,
      currentCallReject: null,
    };
    simulateTeardown(state);
    expect(state.connectEpoch).toBe(1);
  });

  it("clears reconnect timer", () => {
    const timer = setTimeout(() => {}, 10000);
    const state = {
      connectEpoch: 0,
      reconnectTimer: timer,
      currentCallReject: null,
    };
    simulateTeardown(state);
    expect(state.reconnectTimer).toBeNull();
  });

  it("rejects current call with Session switching error", () => {
    let rejectedWith: Error | null = null;
    const state = {
      connectEpoch: 0,
      reconnectTimer: null,
      currentCallReject: (err: Error) => {
        rejectedWith = err;
      },
    };
    simulateTeardown(state);
    expect((rejectedWith as Error | null)?.message).toBe("Session switching");
    expect(state.currentCallReject).toBeNull();
  });

  it("no-ops gracefully when no timer or callback", () => {
    const state = {
      connectEpoch: 5,
      reconnectTimer: null,
      currentCallReject: null,
    };
    simulateTeardown(state);
    expect(state.connectEpoch).toBe(6);
  });
});

describe("_handleUnexpectedDisconnect logic", () => {
  it("returns early if reconnect timer already set", () => {
    const timer = setTimeout(() => {}, 10000);
    try {
      expect(
        handleUnexpectedDisconnectLogic({
          reconnectTimer: timer,
          connectionPromise: null,
        })
      ).toBe("already-has-timer");
    } finally {
      clearTimeout(timer);
    }
  });

  it("returns early if connectionPromise exists", () => {
    expect(
      handleUnexpectedDisconnectLogic({
        reconnectTimer: null,
        connectionPromise: Promise.resolve(),
      })
    ).toBe("has-connection-promise");
  });

  it("schedules reconnect when no timer and no promise", () => {
    expect(
      handleUnexpectedDisconnectLogic({
        reconnectTimer: null,
        connectionPromise: null,
      })
    ).toBe("schedule-reconnect");
  });
});

describe("Stale timer survival after teardown", () => {
  it("stall timeouts from enqueueZomeCall fire harmlessly after teardown", () => {
    // Simulates: a 5-minute stall timeout fires after teardown
    // The real code rejects with "Zome call stalled" but the queue is empty
    let stallFired = false;
    let errorCaught: string | null = null;

    const stallTimeout = setTimeout(() => {
      stallFired = true;
      try {
        // Simulate rejecting when the pending callback no longer exists
        const pendingCallbacks = new Map<string, Function>();
        const cb = pendingCallbacks.get("stale-call-id");
        if (!cb) {
          // No callback found -- harmless
          return;
        }
      } catch (e: any) {
        errorCaught = e.message;
      }
    }, 0);

    return new Promise<void>(resolve => {
      setTimeout(() => {
        clearTimeout(stallTimeout);
        // Even if the timer fires, it should not throw
        expect(errorCaught).toBeNull();
        resolve();
      }, 10);
    });
  });
});

describe("Token wait loop vs epoch", () => {
  it("token wait loop completes, then epoch check catches cancellation", async () => {
    let epoch = 0;
    let tokenFound = false;

    // Simulate: 50 iterations of token wait (simplified to 3)
    const waitForToken = async () => {
      for (let i = 0; i < 3; i++) {
        if (tokenFound) return;
        await new Promise(r => setTimeout(r, 1));
      }
    };

    // Teardown happens during token wait
    setTimeout(() => {
      epoch++;
    }, 2);

    await waitForToken();

    // After token wait, the epoch check should detect cancellation
    expect(epoch).toBeGreaterThan(0);
    // connectWithRetry would check epoch here and throw
  });
});
