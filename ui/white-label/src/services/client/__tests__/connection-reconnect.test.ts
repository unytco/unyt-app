import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AppWebsocket } from "@holochain/client";
import { WeaveClient } from "@theweave/api";
import { Signal } from "@tnesh-stack/signals";
import { ConnectionService, connectionService } from "../connection-service";
import { signalBus } from "../signal-bus";
import { transferInRequestsDB } from "../../db/transfer-in-requests-db";
import { globalDefinitionService } from "../../components/global-definition-service";
import { laneService } from "../../components/admin/lane-service";
import { agreementService } from "../../components/agreement/agreement-service";
import { codeTemplateService } from "../../components/code-template-service";
import { transactionService } from "../../components/transaction-service";
import { dnaService } from "../dna-service";
import { answering } from "../../../__test-utils__/zome-calls";
import {
  IN_FORCE,
  IN_FORCE_AGREEMENT,
  LANE_ID,
  PENDING,
  PENDING_AGREEMENT,
  inForceAnswers,
  laneWithNewest,
} from "../../../__test-utils__/lane-in-force";

// An in-memory stand-in that answers like the real table, so a read reflects the
// writes before it. Sequencing the answers by hand instead would let a test pass
// against an order the database can never produce.
vi.mock("../../db/transfer-in-requests-db", () => {
  const rows = new Map<string, any>();
  return {
    transferInRequestsDB: {
      rows,
      addTransferInRequest: vi.fn(async (request: any) => {
        rows.set(request.id, { ...request });
        return request.id;
      }),
      getUnfiledTransferInRequests: vi.fn(async () =>
        [...rows.values()].filter(row => row.status === "pending" && row.lane_id == null)
      ),
      setTransferInRequestLane: vi.fn(async (id: string, lane_id: string) => {
        const row = rows.get(id);
        if (row) row.lane_id = lane_id;
      }),
    },
  };
});

/** The rows the stand-in above is holding. */
const storedRequests = () => (transferInRequestsDB as any).rows as Map<string, any>;

/**
 * These drive the real `ConnectionService` through a real drop and a real
 * reconnect, against a fake `AppWebsocket.connect`. Nothing here re-implements a
 * transition in the test file: deleting the reconnect scheduling, the signal
 * re-attach or the refetch step makes them fail.
 */

/** The shipped app's transport: Tauri IPC, no socket, and a `close()` that drops
 * its subscription to the plugin's signal bridge. */
function makeClient(name: string) {
  const listeners = new Set<(signal: any) => void>();
  const transport = { command: "plugin:holochain|app_request", close: vi.fn() };
  return {
    name,
    myPubKey: new Uint8Array(39).fill(1),
    client: transport,
    transport,
    appInfo: vi.fn(async () => ({ installed_app_id: "unyt" })),
    callZome: vi.fn(async () => null),
    on: vi.fn((_event: string, cb: (signal: any) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }),
    emitSignal: (signal: any) => [...listeners].forEach(cb => cb(signal)),
    listenerCount: () => listeners.size,
  } as any;
}

/** Stands in for UnytStore so the tests never build the real one: it is the six
 * signals' owner, not part of what a reconnect is. */
function makeStoreStub() {
  return {
    boot: new Signal.State({ appReady: true }),
    criticalDataPreloaded: new Signal.State(true),
    preloadCriticalData: vi.fn(async () => {}),
    transferInRequests: { refresh: vi.fn(async () => {}) },
  };
}

/** The payload the conductor sends when someone asks to transfer in. */
function transferInSignal(id: string, contractAddress: string) {
  return {
    value: {
      payload: {
        type: "transfer_in_request",
        id,
        mirroring_agent_address: "agent",
        amount: { "0": "5" },
        contract_address: contractAddress,
      },
    },
  };
}

function spyOnConnect() {
  return vi.spyOn(AppWebsocket, "connect");
}

/** Give the real lane lookup enough to resolve `contractAddress` to `laneId`,
 * and hand back the lane read so a test can count how often it ran. */
function resolveLaneTo(laneId: string, contractAddress: string) {
  vi.spyOn(globalDefinitionService, "getCurrentGlobalDefinition").mockResolvedValue(null);
  vi.spyOn(agreementService, "getAgreementSimple").mockResolvedValue({
    code_template_id: "template-1",
  } as any);
  vi.spyOn(codeTemplateService, "getCodeTemplateSimple").mockResolvedValue({
    agreement_definition_input: {
      properties: {
        ui_properties: { properties: { transfer_in: { contract_address: contractAddress } } },
      },
    },
  } as any);
  vi.spyOn(laneService, "laneInForce").mockImplementation(async lane => lane);
  return vi.spyOn(laneService, "getAllLanes").mockResolvedValue([
    {
      basic_properties: { id: laneId },
      definition: { rave_agreements: { bridging_agreement: "agreement-1" } },
    },
  ] as any);
}

describe("recovering from a drop", () => {
  let svc: ConnectionService;
  let connectSpy: ReturnType<typeof spyOnConnect>;
  let store: ReturnType<typeof makeStoreStub>;

  beforeEach(() => {
    vi.useFakeTimers();
    (window as any).__HC_TAURI_HOLOCHAIN__ = { INSTALLED_APP_ID: "unyt" };
    connectSpy = spyOnConnect();
    svc = new ConnectionService();
    store = makeStoreStub();
    svc.unytStore = store as any;
    storedRequests().clear();
    vi.mocked(transferInRequestsDB.addTransferInRequest).mockClear();
    vi.mocked(transferInRequestsDB.setTransferInRequestLane).mockClear();
  });

  afterEach(() => {
    svc.teardown();
    signalBus.release();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (window as any).__HC_TAURI_HOLOCHAIN__;
    delete (window as any).__WEAVE_API__;
  });

  /** Connect once and hand back the client that answered. */
  async function connectOnce(name: string) {
    const client = makeClient(name);
    connectSpy.mockResolvedValueOnce(client);
    await svc.connect();
    return client;
  }

  /** Drop the connection and let the automatic reconnect run to completion. */
  async function dropAndReconnect(name: string) {
    const client = makeClient(name);
    connectSpy.mockResolvedValueOnce(client);
    (svc as any)._handleUnexpectedDisconnect();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(0);
    return client;
  }

  describe("one connection at a time", () => {
    it("a boot connect and a queued call's connect open one connection between them", async () => {
      let release: (client: any) => void = () => {};
      connectSpy.mockImplementationOnce(
        () =>
          new Promise<any>(resolve => {
            release = resolve;
          })
      );

      const viaQueue = svc.connect();
      const viaBoot = svc.connectWithStatus();
      const client = makeClient("only");
      release(client);
      await vi.advanceTimersByTimeAsync(0);

      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(await viaQueue).toBe(client);
      expect(await viaBoot).toBe(client);
    });

    it("a caller that joins a connect in flight still gets its retry updates", async () => {
      // Boot passes the callback that writes "Connecting… (Attempt N)" on screen.
      // Losing it because a zome call's connect got in first would take that
      // line off the boot screen for the whole of a slow connect.
      const statuses: string[] = [];
      connectSpy.mockRejectedValueOnce(new Error("conductor not up"));
      connectSpy.mockResolvedValueOnce(makeClient("second"));

      const viaQueue = svc.connect();
      const viaBoot = svc.connectWithStatus(undefined, status => statuses.push(status));
      await vi.advanceTimersByTimeAsync(2000);
      await Promise.all([viaQueue, viaBoot]);

      expect(statuses.length).toBeGreaterThan(1);
    });

    it("a loop that outlives its slot does not clear the connect that replaced it", async () => {
      // teardown, a crash and a call's retry all null the slot from outside while
      // a loop is still backing off. A loop that then cleared whatever it found
      // would drop the newer connect's slot and let a third caller start a second
      // loop beside it.
      let failFirst: (error: Error) => void = () => {};
      connectSpy.mockImplementationOnce(
        () =>
          new Promise<any>((_, reject) => {
            failFirst = reject;
          })
      );
      const abandoned = svc.connect();
      abandoned.catch(() => {});

      (svc as any).connectionPromise = null;
      let releaseSecond: (client: any) => void = () => {};
      connectSpy.mockImplementationOnce(
        () =>
          new Promise<any>(resolve => {
            releaseSecond = resolve;
          })
      );
      const current = svc.connect();

      // Terminal, so the abandoned loop settles here rather than backing off.
      failFirst(new Error("no url provided and not in a launcher environment"));
      await vi.advanceTimersByTimeAsync(0);

      // The slot must still be the newer one's, so a third caller joins it
      // rather than opening a connection of its own.
      const third = svc.connect();
      releaseSecond(makeClient("current"));
      await vi.advanceTimersByTimeAsync(0);

      expect(connectSpy).toHaveBeenCalledTimes(2);
      expect(await third).toBe(await current);
    });

    it("the automatic reconnect joins a connect already in flight", async () => {
      await connectOnce("first");
      connectSpy.mockClear();

      (svc as any)._handleUnexpectedDisconnect();

      // The sync poll reaches connect() during the two seconds before the
      // reconnect timer fires. Both end at `this.client = await connect()`, so
      // whichever settled last would orphan the other's transport.
      let release: (client: any) => void = () => {};
      connectSpy.mockImplementationOnce(
        () =>
          new Promise<any>(resolve => {
            release = resolve;
          })
      );
      const viaPoll = svc.connect();

      await vi.advanceTimersByTimeAsync(2000);
      const second = makeClient("second");
      release(second);
      await viaPoll;
      await vi.advanceTimersByTimeAsync(0);

      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(svc.client).toBe(second);
    });
  });

  describe("signals after a reconnect", () => {
    it("a subscription taken on the first connection follows the app onto the second", async () => {
      const first = await connectOnce("first");
      // Exactly how a store signal subscribes, and while the FIRST client is the
      // current one: the store captures its client at construction and never
      // learns about a reconnect.
      const received: number[] = [];
      const unsubscribe = signalBus.subscribe((signal: any) => {
        received.push(signal.id);
      });

      first.emitSignal({ id: 1 });
      expect(received).toEqual([1]);

      const second = await dropAndReconnect("second");
      expect(svc.client).toBe(second);

      second.emitSignal({ id: 2 });
      expect(received).toEqual([1, 2]);

      unsubscribe();
    });

    it("the connection it left behind stops delivering", async () => {
      const first = await connectOnce("first");
      const received: number[] = [];
      const unsubscribe = signalBus.subscribe((signal: any) => {
        received.push(signal.id);
      });

      await dropAndReconnect("second");

      first.emitSignal({ id: 99 });
      expect(received).toEqual([]);
      expect(first.listenerCount()).toBe(0);
      // The plugin's signal bridge holds a subscription per transport and returns
      // an unlisten nobody else calls, so a transport left open goes on decoding
      // and re-emitting every signal for the life of the window.
      expect(first.transport.close).toHaveBeenCalled();

      unsubscribe();
    });

    it("one signal reaches a handler once, however many reconnects it has lived through", async () => {
      await connectOnce("first");
      const handler = vi.fn();
      const unsubscribe = signalBus.subscribe(handler);

      await dropAndReconnect("second");
      const third = await dropAndReconnect("third");

      third.emitSignal({ id: 1 });

      expect(handler).toHaveBeenCalledTimes(1);
      unsubscribe();
    });

    it("files a transfer in request arriving after a reconnect, exactly once", async () => {
      // The production handler, not a stand-in: this is the one that would have
      // gone deaf if the old transport were unsubscribed without the store's
      // subscriptions being re-pointed, and would have fired N+1 times if they
      // were re-pointed without the old transport being unsubscribed.
      resolveLaneTo("lane-1", "0xabc");

      await connectOnce("first");
      const third = await dropAndReconnect("second").then(() => dropAndReconnect("third"));

      third.emitSignal({
        value: {
          payload: {
            type: "transfer_in_request",
            id: "request-9",
            mirroring_agent_address: "agent",
            amount: { "0": "5" },
            contract_address: "0xabc",
          },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);

      expect(transferInRequestsDB.addTransferInRequest).toHaveBeenCalledTimes(1);
      expect(vi.mocked(transferInRequestsDB.addTransferInRequest).mock.calls[0]![0]).toMatchObject({
        id: "request-9",
        lane_id: "lane-1",
      });
    });

    it("logs a signal by its zome and type, never by what it carries", async () => {
      resolveLaneTo("lane-1", "0xabc");
      const logs = (["log", "debug", "info"] as const).map(level => vi.spyOn(console, level));
      const client = await connectOnce("first");

      const signal = transferInSignal("request-7", "0xabc");
      signal.value.payload.mirroring_agent_address = "the-requester-address";
      client.emitSignal({ value: { zome_name: "transactor", ...signal.value } });
      await vi.advanceTimersByTimeAsync(0);

      const logged = JSON.stringify(logs.flatMap(spy => spy.mock.calls));
      expect(logged).toContain('{"zome":"transactor","type":"transfer_in_request"}');
      expect(logged).not.toContain("the-requester-address");
    });

    it("leaves Moss's applet client alone, because that connection is not ours", async () => {
      (window as any).__WEAVE_API__ = {};
      const first = makeClient("applet-first");
      const second = makeClient("applet-second");
      const weave = vi
        .spyOn(WeaveClient, "connect")
        .mockResolvedValue({ renderInfo: { type: "applet-view", appletClient: first } } as any);

      await svc.connect();
      expect(signalBus.attachedClient).toBe(first);

      weave.mockResolvedValue({
        renderInfo: { type: "applet-view", appletClient: second },
      } as any);
      (svc as any)._handleUnexpectedDisconnect();
      await vi.advanceTimersByTimeAsync(2000);
      await vi.advanceTimersByTimeAsync(0);

      expect(svc.client).toBe(second);
      // Unsubscribed, as always. Not closed: Moss owns this one, and closing it
      // would take down the applet's connection with it.
      expect(first.listenerCount()).toBe(0);
      expect(first.transport.close).not.toHaveBeenCalled();
    });

    it("a session change takes its handlers with it", async () => {
      // A store handler left registered would take the NEXT network's signals
      // into the store this session is discarding.
      await connectOnce("first");
      signalBus.subscribe(vi.fn());
      expect(signalBus.handlerCount).toBeGreaterThan(0);

      svc.teardown();

      expect(signalBus.handlerCount).toBe(0);
    });

    it("the transfer in listener is registered once, not once per connect", async () => {
      const before = signalBus.handlerCount;

      await connectOnce("first");
      await dropAndReconnect("second");
      await dropAndReconnect("third");

      expect(signalBus.handlerCount - before).toBe(1);
    });
  });

  describe("data after a reconnect", () => {
    it("refetches, because a fetch that failed during the outage arms no retry", async () => {
      await connectOnce("first");
      const cleared = vi.spyOn(laneService, "clearCache");
      store.preloadCriticalData.mockClear();

      await dropAndReconnect("second");

      expect(cleared).toHaveBeenCalled();
      expect(store.preloadCriticalData).toHaveBeenCalledTimes(1);
    });

    it("refetches however the connection came back, not only through the drop timer", async () => {
      await connectOnce("first");
      store.preloadCriticalData.mockClear();

      // What a write that hit a connection error leaves behind: no client, and a
      // health that says the connection is down. The next call's connect() is
      // what brings it back, and it never goes near the reconnect timer.
      svc.client = null;
      svc.connectionHealth.set("reconnecting");
      connectSpy.mockResolvedValueOnce(makeClient("second"));
      await svc.connect();
      await vi.advanceTimersByTimeAsync(0);

      expect(store.preloadCriticalData).toHaveBeenCalledTimes(1);
    });

    it("does not refetch on the connect that opens the session", async () => {
      // Boot fetches everything straight after this connect, so a refetch here
      // would be the same work twice on every launch.
      expect(svc.connectionHealth.get()).toBe("connecting");
      await connectOnce("first");
      await vi.advanceTimersByTimeAsync(0);

      expect(store.preloadCriticalData).not.toHaveBeenCalled();
    });

    it("does not carry the health it ended on into the next session", async () => {
      // `degraded` now lasts beats rather than a tick, and the footer reads it as
      // a connection in trouble, so a session that ends inside that window would
      // start the next one's boot claiming one.
      await connectOnce("first");
      svc.connectionHealth.set("degraded");

      svc.teardown();

      expect(svc.connectionHealth.get()).toBe("connecting");
    });

    it("leaves the boot latch alone, so no shell drops back to the boot screen", async () => {
      await connectOnce("first");
      const latched = vi.spyOn(store.boot, "set");

      await dropAndReconnect("second");

      expect(latched).not.toHaveBeenCalled();
      expect(store.boot.get().appReady).toBe(true);
      // And the store itself is the same one, so nothing re-seeds its signals.
      expect(svc.unytStore).toBe(store);
    });

    it("refiles a request that arrived before its lane could be resolved", async () => {
      // The whole path: the signal lands while the lane list is still empty, so
      // the request is filed under no lane, which every view reads as the
      // fallback one. Nothing used to ask again.
      const noLanes = resolveLaneTo("lane-1", "0xabc");
      noLanes.mockResolvedValue([]);

      const first = await connectOnce("first");
      first.emitSignal(transferInSignal("request-1", "0xabc"));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.mocked(transferInRequestsDB.addTransferInRequest).mock.calls[0]![0]).toMatchObject({
        lane_id: null,
      });

      // The lanes arrive, and the drop is what asks again.
      resolveLaneTo("lane-1", "0xabc");

      await dropAndReconnect("second");
      await vi.advanceTimersByTimeAsync(0);

      expect(storedRequests().get("request-1").lane_id).toBe("lane-1");
      expect(store.transferInRequests.refresh).toHaveBeenCalled();
    });

    it("leaves a request this session never saw alone", async () => {
      // One transfer in database serves every network in the window. A row left
      // over from another network cannot be re-resolved against the lane list of
      // the one that is open now: the same contract address can belong to a
      // different lane there.
      storedRequests().set("from-another-network", {
        id: "from-another-network",
        mirroring_agent_address: "agent",
        amount: { "0": "5" },
        contract_address: "0xabc",
        timestamp: 1,
        status: "pending",
        lane_id: null,
      });
      resolveLaneTo("lane-1", "0xabc");

      await connectOnce("first");
      await dropAndReconnect("second");
      await vi.advanceTimersByTimeAsync(0);

      expect(transferInRequestsDB.setTransferInRequestLane).not.toHaveBeenCalled();
    });

    it("leaves a request that was acted on after it arrived alone", async () => {
      // Its lane is no longer what anything reads it by, and re-stamping it would
      // move a settled request under a different lane in the history.
      const noLanes = resolveLaneTo("lane-1", "0xabc");
      noLanes.mockResolvedValue([]);
      const first = await connectOnce("first");
      first.emitSignal(transferInSignal("request-1", "0xabc"));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);

      storedRequests().get("request-1").status = "dismissed";
      resolveLaneTo("lane-1", "0xabc");

      await dropAndReconnect("second");
      await vi.advanceTimersByTimeAsync(0);

      expect(transferInRequestsDB.setTransferInRequestLane).not.toHaveBeenCalled();
    });

    it("drops every cache the app could still be serving from", async () => {
      await connectOnce("first");
      const cleared = [
        vi.spyOn(transactionService, "clearCache"),
        vi.spyOn(agreementService, "clearCache"),
        vi.spyOn(laneService, "clearCache"),
        vi.spyOn(globalDefinitionService, "clearCache"),
        vi.spyOn(codeTemplateService, "clearCache"),
        vi.spyOn(dnaService, "clearCache"),
        vi.spyOn(svc, "clearLaneContractAddressCache"),
      ];

      await dropAndReconnect("second");

      for (const spy of cleared) expect(spy).toHaveBeenCalled();
    });

    it("waits for boot's own preload rather than racing it", async () => {
      // Both runs share the store's one preload timeout handle, and a second run
      // started mid-boot orphans the first's.
      await connectOnce("first");
      store.criticalDataPreloaded.set(false);
      store.preloadCriticalData.mockClear();

      await dropAndReconnect("second");

      expect(store.preloadCriticalData).not.toHaveBeenCalled();
    });

    it("a refetch that fails leaves the reconnect itself reported as a success", async () => {
      await connectOnce("first");
      store.preloadCriticalData.mockRejectedValue(new Error("conductor said no"));

      const second = await dropAndReconnect("second");

      expect(svc.client).toBe(second);
      expect(svc.connectionHealth.get()).toBe("connected");
    });
  });

  describe("the lane a transfer in request is filed under", () => {
    /** Resolve a lane with nothing in the app able to answer, so every lookup misses. */
    function withNoLaneData() {
      vi.spyOn(globalDefinitionService, "getCurrentGlobalDefinition").mockResolvedValue(null);
      return vi.spyOn(laneService, "getAllLanes").mockResolvedValue([]);
    }

    it("asks again after a miss, because a miss usually means the lanes had not loaded", async () => {
      const lanes = withNoLaneData();

      expect(await (svc as any).determineLaneFromContractAddress("0xabc")).toBeNull();
      expect(lanes).toHaveBeenCalledTimes(1);

      // Straight away, the answer stands: the point of the cache is that a burst
      // of signals does not re-run the whole lookup.
      expect(await (svc as any).determineLaneFromContractAddress("0xabc")).toBeNull();
      expect(lanes).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(60_000);
      expect(await (svc as any).determineLaneFromContractAddress("0xabc")).toBeNull();
      expect(lanes).toHaveBeenCalledTimes(2);
    });

    it("files a request under the lane whose bridge in force takes it, while an edit is pending", async () => {
      vi.spyOn(globalDefinitionService, "getCurrentGlobalDefinition").mockResolvedValue(null);
      vi.spyOn(laneService, "getAllLanes").mockResolvedValue([laneWithNewest(PENDING)]);
      vi.spyOn(connectionService, "enqueueZomeCall").mockImplementation(
        answering(inForceAnswers({ [PENDING]: IN_FORCE }))
      );
      // Each bridge deposits to a contract named after it, so an address names its bridge.
      vi.spyOn(agreementService, "getAgreementSimple").mockImplementation(
        async (id: string) => ({ code_template_id: id }) as any
      );
      vi.spyOn(codeTemplateService, "getCodeTemplateSimple").mockImplementation(
        async (id: string) =>
          ({
            agreement_definition_input: {
              properties: {
                ui_properties: { properties: { transfer_in: { contract_address: `0x${id}` } } },
              },
            },
          }) as any
      );

      expect(await (svc as any).determineLaneFromContractAddress(`0x${IN_FORCE_AGREEMENT}`)).toBe(
        LANE_ID
      );
      expect(
        await (svc as any).determineLaneFromContractAddress(`0x${PENDING_AGREEMENT}`)
      ).toBeNull();
    });

    it("holds a resolved lane for good", async () => {
      const lanes = resolveLaneTo("lane-1", "0xabc");

      expect(await (svc as any).determineLaneFromContractAddress("0xabc")).toBe("lane-1");
      vi.advanceTimersByTime(10 * 60_000);
      expect(await (svc as any).determineLaneFromContractAddress("0xabc")).toBe("lane-1");
      expect(lanes).toHaveBeenCalledTimes(1);
    });
  });
});
