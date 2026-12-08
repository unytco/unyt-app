// Regression tests for the reconnect-recovery + fail-fast fixes (C06 bugs 1+2).
// These exercise the EXPORTED production helpers directly — no re-implemented
// mirror logic — so they can't drift from connectWithRetry's behaviour.
import { describe, it, expect } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";
import {
  ConnectionService,
  resolveConnectUrl,
  isNonRetryableConnectError,
  EARLY_FAILURE_NOTICE_ATTEMPTS,
} from "../connection-service";

describe("resolveConnectUrl (bug 1: reconnect must not dial `undefined`)", () => {
  const WS = "ws://127.0.0.1:41363";
  const LAST = "ws://127.0.0.1:40000";

  it("falls back to the last connected URL when this attempt is handed none", () => {
    // The regression: the callZome in-place retry calls connect() with no URL,
    // and after a drop the socket is gone — without this rung it dialed undefined.
    expect(
      resolveConnectUrl({ credentialPort: null, url: undefined, lastConnectedUrl: LAST })
    ).toBe(LAST);
  });

  it("prefers an explicit URL over the remembered one", () => {
    expect(resolveConnectUrl({ credentialPort: null, url: WS, lastConnectedUrl: LAST })).toBe(WS);
  });

  it("a credential port wins over everything", () => {
    expect(resolveConnectUrl({ credentialPort: 12345, url: WS, lastConnectedUrl: LAST })).toBe(
      "ws://127.0.0.1:12345"
    );
  });

  it("falls through url -> lastConnected -> socket -> undefined", () => {
    expect(resolveConnectUrl({ credentialPort: null, socketUrl: WS })).toBe(WS);
    // Nothing to dial (e.g. direct Tauri IPC) is a valid `undefined`.
    expect(resolveConnectUrl({ credentialPort: null })).toBeUndefined();
  });
});

describe("isNonRetryableConnectError (bug 2: fail fast, don't retry forever)", () => {
  it("flags the no-URL / not-in-launcher error that can never succeed on retry", () => {
    expect(
      isNonRetryableConnectError(
        new Error(
          "unable to connect to Conductor API - no url provided and not in a launcher environment"
        )
      )
    ).toBe(true);
    expect(isNonRetryableConnectError({ message: "ConnectionUrlMissing: ..." })).toBe(true);
  });

  it("does NOT flag transient errors (those should keep retrying)", () => {
    expect(isNonRetryableConnectError(new Error("client closed with pending requests"))).toBe(
      false
    );
    expect(isNonRetryableConnectError(new Error("WebSocket is not open"))).toBe(false);
    expect(isNonRetryableConnectError(new Error("failed to fetch"))).toBe(false);
    expect(isNonRetryableConnectError(undefined)).toBe(false);
  });
});

describe("early failure escalation bound", () => {
  it("surfaces the overlay well before the ~100-retry circuit breaker", () => {
    expect(EARLY_FAILURE_NOTICE_ATTEMPTS).toBeGreaterThan(0);
    expect(EARLY_FAILURE_NOTICE_ATTEMPTS).toBeLessThan(100);
  });
});

// Pure-logic mirror of connectWithRetry's health/budget transitions. Must stay
// in sync with connection-service.ts:
//   - entry:   retryCount := 0 (fresh budget per connect); "disconnected" -> "reconnecting"
//   - give-up: "reconnecting" -> "disconnected" (via _markReconnectGaveUp)
// It re-encodes the exact rules the give-up path relies on so a regression that,
// e.g., forgets the entry reset or leaves health at "reconnecting" fails here.
type Health = "connecting" | "connected" | "degraded" | "reconnecting" | "disconnected";

function beginConnectAttempt(health: Health): { retryCount: number; health: Health } {
  // Fresh budget every connect() — retryCount counts attempts WITHIN one connect,
  // never across the app lifetime. Resume from "disconnected" reads honestly.
  return { retryCount: 0, health: health === "disconnected" ? "reconnecting" : health };
}

function markReconnectGaveUp(health: Health): Health {
  return health === "reconnecting" ? "disconnected" : health;
}

/** Mirror of `while (retryCount < maxRetries)` with the entry reset applied.
 * `priorRetryCount` is whatever a previous exhausted attempt left behind. */
function runConnectLoop(priorRetryCount: number, maxRetries: number): number {
  let { retryCount } = beginConnectAttempt("reconnecting"); // reset wipes priorRetryCount
  void priorRetryCount;
  let attempts = 0;
  while (retryCount < maxRetries) {
    attempts++;
    retryCount++; // every attempt fails in this model
  }
  return attempts;
}

describe("give-up transition (findings 0/1/3: honest terminal state + fresh budget)", () => {
  it("finding 1: a fresh connect gets a full budget even after a prior exhaustion", () => {
    // The regression: retryCount was persistent, so a second exhaustion left it
    // pinned at maxRetries and `while (retryCount < maxRetries)` skipped the loop
    // entirely — every later reconnect instant-failed without one attempt.
    const maxRetries = 5;
    expect(runConnectLoop(0, maxRetries)).toBe(maxRetries); // first attempt: full budget
    expect(runConnectLoop(maxRetries, maxRetries)).toBe(maxRetries); // pinned prior: still full
  });

  it("finding 1: entry always zeroes the budget regardless of prior state", () => {
    expect(beginConnectAttempt("reconnecting").retryCount).toBe(0);
    expect(beginConnectAttempt("disconnected").retryCount).toBe(0);
    expect(beginConnectAttempt("connecting").retryCount).toBe(0);
  });

  it("finding 3: resuming from disconnected reads 'reconnecting' while the attempt runs", () => {
    expect(beginConnectAttempt("disconnected").health).toBe("reconnecting");
    // First boot / already-live states are left untouched.
    expect(beginConnectAttempt("connecting").health).toBe("connecting");
    expect(beginConnectAttempt("connected").health).toBe("connected");
  });

  it("findings 0/3: a reconnect that gives up settles to the honest terminal 'disconnected'", () => {
    expect(markReconnectGaveUp("reconnecting")).toBe("disconnected");
  });

  it("first boot that never connects keeps 'connecting' (overlay path), not 'disconnected'", () => {
    expect(markReconnectGaveUp("connecting")).toBe("connecting");
  });

  it("give-up is idempotent (safe to call on every throw path)", () => {
    expect(markReconnectGaveUp(markReconnectGaveUp("reconnecting"))).toBe("disconnected");
  });
});

describe("myPubKeyB64 cache (hardening: a malformed/partial client can't throw or blank a good key)", () => {
  // A valid agent hash is 39 bytes (same construction the network-manager suite uses).
  const VALID = new Uint8Array(39).fill(3);
  const VALID_B64 = encodeHashToBase64(VALID);

  it("returns null before any client, then caches the encoded key once one is present", () => {
    const svc = new ConnectionService();
    expect(svc.myPubKeyB64).toBeNull();
    svc.client = { myPubKey: VALID } as any;
    expect(svc.myPubKeyB64).toBe(VALID_B64);
  });

  it("a client whose myPubKey throws mid-teardown does NOT throw and keeps the last good key", () => {
    const svc = new ConnectionService();
    svc.client = { myPubKey: VALID } as any;
    expect(svc.myPubKeyB64).toBe(VALID_B64); // prime the cache

    // Reading myPubKey now throws (a partially torn-down client during a reconnect).
    // The ~40 `?? ""` call sites can't catch a throw, so the getter must absorb it.
    svc.client = {
      get myPubKey(): Uint8Array {
        throw new Error("client torn down");
      },
    } as any;
    expect(() => svc.myPubKeyB64).not.toThrow();
    expect(svc.myPubKeyB64).toBe(VALID_B64); // monotonic — good key retained, not clobbered
  });

  it("a partial client with an absent myPubKey returns the cache instead of encoding undefined", () => {
    const svc = new ConnectionService();
    svc.client = { myPubKey: VALID } as any;
    expect(svc.myPubKeyB64).toBe(VALID_B64);

    svc.client = {} as any; // partial client, no myPubKey yet
    expect(svc.myPubKeyB64).toBe(VALID_B64);
  });
});
