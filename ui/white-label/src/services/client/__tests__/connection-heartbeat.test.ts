import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConnectionService } from "../connection-service";
import { CONNECTION_LOST_MESSAGE, isConnectionError } from "../../dht-retry";
// @ts-expect-error - Vite handles ?raw imports
import connectionServiceSource from "../connection-service.ts?raw";

/**
 * The shipped desktop/Android app connects in direct mode: `AppWebsocket.connect()`
 * takes the `isTauriHolochain()` branch and hands back a client whose transport is a
 * `TauriAppTransport`, which carries the App API over Tauri IPC and holds exactly two
 * fields, `command` and `unsubscribeSignals`. There is no socket to inspect, here or
 * in the app, so a liveness probe that reads one sees a dead connection forever.
 */
function tauriTransport() {
  return { command: "plugin:holochain|app_request", unsubscribeSignals: () => {} };
}

const neverSettles = () => new Promise<never>(() => {});

function makeDirectModeClient(overrides: Record<string, unknown> = {}) {
  return {
    myPubKey: new Uint8Array(39).fill(1),
    client: tauriTransport(),
    appInfo: vi.fn(async () => ({ installed_app_id: "unyt" })),
    callZome: vi.fn(neverSettles),
    on: () => () => {},
    ...overrides,
  } as any;
}

/** A websocket-mode client, for the half of the contract that still owns a socket. */
function makeSocketClient(readyState: number) {
  return makeDirectModeClient({
    client: { socket: { readyState, url: "ws://127.0.0.1:1234", close: () => {} } },
  });
}

const CALL_PARAMS = {
  role_name: "alliance",
  zome_name: "transactor",
  fn_name: "get_ledger",
  payload: null,
};

/** Start a real zome call through `processZomeCall` and leave it in flight,
 * returning the reasons it is rejected with. */
function startInFlightCall(svc: ConnectionService) {
  const rejections: unknown[] = [];
  const settled = new Promise((resolve, reject) => {
    void (svc as any).processZomeCall(CALL_PARAMS, "call-1", resolve, (e: unknown) => {
      rejections.push(e);
      reject(e);
    });
  });
  settled.catch(() => {});
  return rejections;
}

describe("heartbeat liveness over a transport with no socket", () => {
  let svc: ConnectionService;

  beforeEach(() => {
    vi.useFakeTimers();
    svc = new ConnectionService();
  });

  afterEach(() => {
    (svc as any)._stopHeartbeat();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("does not read direct mode as a dropped connection", async () => {
    svc.client = makeDirectModeClient();
    svc.connectionHealth.set("connected");
    const dropped = vi.spyOn(svc as any, "_handleUnexpectedDisconnect");
    const rejections = startInFlightCall(svc);
    await vi.advanceTimersByTimeAsync(0);

    (svc as any)._startHeartbeat();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(dropped).not.toHaveBeenCalled();
    expect(svc.connectionHealth.get()).toBe("connected");
    expect(rejections).toEqual([]);
  });

  it("pings every beat, because the ping is all direct mode has", async () => {
    const client = makeDirectModeClient();
    svc.client = client;
    svc.connectionHealth.set("connected");
    const dropped = vi.spyOn(svc as any, "_handleUnexpectedDisconnect");
    (svc as any)._startHeartbeat();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(client.appInfo).toHaveBeenCalledTimes(1);
    expect(dropped).not.toHaveBeenCalled();
    expect(svc.connectionHealth.get()).toBe("connected");
  });

  it("pings every other beat when a socket carries the verdict in between", async () => {
    const client = makeSocketClient(1);
    svc.client = client;
    svc.connectionHealth.set("connected");
    (svc as any)._startHeartbeat();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.appInfo).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.appInfo).toHaveBeenCalledTimes(1);
  });

  it("declares a drop only once the conductor has missed enough pings in a row", async () => {
    svc.client = makeDirectModeClient({
      appInfo: vi.fn(async () => {
        throw new Error("conductor gone");
      }),
    });
    svc.connectionHealth.set("connected");
    const dropped = vi
      .spyOn(svc as any, "_handleUnexpectedDisconnect")
      .mockImplementation(() => {});

    (svc as any)._startHeartbeat();

    // The ping gives up after 10s, which a conductor busy with gossip can exceed
    // while the connection is perfectly alive. One miss says "degraded", not
    // "gone": tearing down here throws away a live session and everything queued
    // behind it.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(dropped).not.toHaveBeenCalled();
    expect(svc.connectionHealth.get()).toBe("degraded");

    await vi.advanceTimersByTimeAsync(30_000);
    expect(dropped).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(dropped).toHaveBeenCalled();
    expect(svc.connectionHealth.get()).toBe("degraded");
  });

  it("forgets the failures a ping that finally answers was counting", async () => {
    let answer = false;
    svc.client = makeDirectModeClient({
      appInfo: vi.fn(async () => {
        if (!answer) throw new Error("conductor busy");
        return { installed_app_id: "unyt" };
      }),
    });
    svc.connectionHealth.set("connected");
    const dropped = vi
      .spyOn(svc as any, "_handleUnexpectedDisconnect")
      .mockImplementation(() => {});
    (svc as any)._startHeartbeat();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(svc.connectionHealth.get()).toBe("degraded");

    answer = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(svc.connectionHealth.get()).toBe("connected");

    // The count restarts, so a stall recovered from does not bring the next one
    // one beat closer to a teardown.
    answer = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dropped).not.toHaveBeenCalled();
  });

  it("a ping still in flight when the connection is replaced tears down nothing", async () => {
    // The reconnect case, not the session case: a drop stops the heartbeat and
    // the reconnect starts it again, all inside the 10s the outstanding ping
    // still has to answer in. Its verdict belongs to the connection that is gone.
    let failPing: (e: Error) => void = () => {};
    let leaveInFlight = false;
    svc.client = makeDirectModeClient({
      appInfo: vi.fn(() =>
        leaveInFlight
          ? new Promise((_, reject) => (failPing = reject))
          : Promise.reject(new Error("conductor busy"))
      ),
    });
    svc.connectionHealth.set("connected");
    const dropped = vi
      .spyOn(svc as any, "_handleUnexpectedDisconnect")
      .mockImplementation(() => {});
    (svc as any)._startHeartbeat();

    await vi.advanceTimersByTimeAsync(60_000);
    leaveInFlight = true;
    await vi.advanceTimersByTimeAsync(30_000);

    // What a reconnect does: stop, install the new client, start again.
    (svc as any)._stopHeartbeat();
    const reconnected = makeDirectModeClient();
    svc.client = reconnected;
    (svc as any)._startHeartbeat();
    svc.connectionHealth.set("connected");

    failPing(new Error("conductor gone"));
    await vi.advanceTimersByTimeAsync(0);

    expect(dropped).not.toHaveBeenCalled();
    expect(svc.connectionHealth.get()).toBe("connected");
  });

  it("a ping still in flight when the session changes tears down nothing", async () => {
    let failPing: (e: Error) => void = () => {};
    let leaveInFlight = false;
    svc.client = makeDirectModeClient({
      appInfo: vi.fn(() =>
        leaveInFlight
          ? new Promise((_, reject) => (failPing = reject))
          : Promise.reject(new Error("conductor busy"))
      ),
    });
    svc.connectionHealth.set("connected");
    const dropped = vi
      .spyOn(svc as any, "_handleUnexpectedDisconnect")
      .mockImplementation(() => {});
    (svc as any)._startHeartbeat();

    // Two beats have already gone unanswered, so the next failed ping is the one
    // that would declare the drop.
    await vi.advanceTimersByTimeAsync(60_000);
    leaveInFlight = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(dropped).not.toHaveBeenCalled();

    // _stopHeartbeat cannot cancel a ping already in flight, so the teardown and
    // the fresh connect land while that third ping is still outstanding.
    svc.teardown();
    const reconnected = makeDirectModeClient();
    svc.client = reconnected;

    failPing(new Error("conductor gone"));
    await vi.advanceTimersByTimeAsync(0);

    // Its verdict belongs to the session that ended, so it must not null the
    // client of the one that replaced it.
    expect(dropped).not.toHaveBeenCalled();
    expect(svc.client).toBe(reconnected);
  });

  it("still declares a drop when a socket exists and is closed", async () => {
    svc.client = makeSocketClient(3);
    svc.connectionHealth.set("connected");
    const dropped = vi
      .spyOn(svc as any, "_handleUnexpectedDisconnect")
      .mockImplementation(() => {});
    (svc as any)._startHeartbeat();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(dropped).toHaveBeenCalled();
  });

  it("leaves an open socket alone", async () => {
    svc.client = makeSocketClient(1);
    svc.connectionHealth.set("connected");
    const dropped = vi.spyOn(svc as any, "_handleUnexpectedDisconnect");
    (svc as any)._startHeartbeat();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(dropped).not.toHaveBeenCalled();
    expect(svc.connectionHealth.get()).toBe("connected");
  });
});

describe("the in-flight call slot belongs to the call that is in flight", () => {
  let svc: ConnectionService;

  beforeEach(() => {
    vi.useFakeTimers();
    svc = new ConnectionService();
  });

  afterEach(() => {
    (svc as any)._stopHeartbeat();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("forgets the agent identity when the session is torn down", () => {
    svc.client = makeDirectModeClient();
    expect(svc.myPubKeyB64).toBeTruthy();

    svc.teardown();

    // A different app means a different agent, so the cached key is wrong rather
    // than momentarily unavailable.
    expect(svc.myPubKeyB64).toBeNull();
  });

  it("keeps the agent identity through an outage", () => {
    svc.client = makeDirectModeClient();
    const key = svc.myPubKeyB64;

    svc.handleConductorCrash();

    expect(svc.myPubKeyB64).toBe(key);
  });

  it("a settling older call does not clear the newer call's handler", async () => {
    let releaseFirst: (v: unknown) => void = () => {};
    svc.client = makeDirectModeClient({
      callZome: vi
        .fn()
        .mockImplementationOnce(() => new Promise(resolve => (releaseFirst = resolve)))
        .mockImplementationOnce(neverSettles),
    });
    svc.connectionHealth.set("connected");

    const first = startInFlightCall(svc);
    await vi.advanceTimersByTimeAsync(0);

    // A drop abandons the first call and frees the slot; the reconnect hands
    // back a client and the next call installs its own handler.
    const client = svc.client;
    (svc as any)._handleUnexpectedDisconnect();
    svc.client = client;
    svc.connectionHealth.set("connected");
    const second = startInFlightCall(svc);
    await vi.advanceTimersByTimeAsync(0);

    svc.queuedZomeCall.set({ id: "call-2" } as any);

    // The first call's underlying request finally settles, long after it was
    // abandoned. It must touch none of the second call's state.
    releaseFirst(null);
    await vi.advanceTimersByTimeAsync(0);

    expect(svc.queuedZomeCall.get()?.id).toBe("call-2");

    svc.handleConductorCrash();

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect((second[0] as Error).message).toBe("Conductor crashed");
  });
});

describe("the retry classifier and the reason it matches", () => {
  it("recognises the reason an abandoned call is given", () => {
    // These live 900 lines apart. If the wording drifts, every connection-drop
    // retry stops happening and nothing else would say so.
    expect(isConnectionError(new Error(CONNECTION_LOST_MESSAGE))).toBe(true);
  });

  it("recognises what the client library and the browser say", () => {
    expect(isConnectionError(new Error("WebSocket is not open: readyState 3"))).toBe(true);
    expect(isConnectionError(new Error("socket hang up"))).toBe(true);
    expect(isConnectionError(new Error("Client is not connected"))).toBe(true);
    expect(isConnectionError(new Error("Failed to fetch"))).toBe(true);
  });

  it("leaves a call that reached the conductor alone", () => {
    // Retrying a timed-out mutation could commit it twice.
    expect(isConnectionError(new Error("Zome call timeout: create_accept"))).toBe(false);
    expect(isConnectionError(new Error("Link does not exist"))).toBe(false);
    expect(isConnectionError(undefined)).toBe(false);
  });
});

describe("the connection layer names no transport in what the user reads", () => {
  it("abandons a call with a reason that does not mention a websocket", () => {
    expect(CONNECTION_LOST_MESSAGE).toBeTruthy();
    expect(CONNECTION_LOST_MESSAGE).not.toMatch(/websocket/i);
  });

  it("throws no error whose message mentions a websocket", () => {
    const thrown = [
      ...(connectionServiceSource as string).matchAll(/new Error\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g),
    ].map(m => m[2] as string);
    expect(thrown.length).toBeGreaterThan(0);
    expect(thrown.filter(m => /websocket/i.test(m))).toEqual([]);
  });
});
