import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";

// Mock the connection-service module so we can inspect the zome-call seams
// (enqueueZomeCall for the local-cell calls; callZome for the queue-bypassing
// check requests).
vi.mock("../client/connection-service", () => ({
  connectionService: {
    enqueueZomeCall: vi.fn(),
    callZome: vi.fn(),
    unytStore: undefined,
  },
}));
// session-manager is only used by switchToNetwork; stub it so importing the
// module under test doesn't pull the real session singleton into the test env.
vi.mock("../client/session-manager", () => ({
  sessionManager: { switchTo: vi.fn() },
}));

import { connectionService } from "../client/connection-service";
import type { UnitDetail } from "../../types/lane";
import { unitByIndex } from "../../utils/formatters";
import {
  previewState,
  previewActiveNetwork,
  closedNetworkPreview,
  prepareClose,
  decodeCheckResponse,
  collectApprovals,
  closeChain,
  isClosed,
  formatBalance,
  type PrepareResult,
  type CheckEvent,
  type CheckVerdict,
  type CollectDeps,
} from "../migration-close-service";

const enqueueZomeCall = connectionService.enqueueZomeCall as ReturnType<typeof vi.fn>;

function notaryRaw(tail: number): Uint8Array {
  const b = new Uint8Array(39);
  b.set([0x84, 0x20, 0x24], 0);
  b[38] = tail;
  return b;
}

describe("migration-close-service", () => {
  beforeEach(() => {
    enqueueZomeCall.mockReset();
  });

  describe("previewState", () => {
    it("calls enqueueZomeCall once with the alliance/transactor preview extern and returns its result", async () => {
      const result = { balances: [], owed: 0 };
      enqueueZomeCall.mockResolvedValueOnce(result);

      const returned = await previewState();

      expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
      expect(enqueueZomeCall).toHaveBeenCalledWith({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "preview_migration_state",
        payload: null,
      });
      expect(returned).toBe(result);
    });
  });

  describe("prepareClose", () => {
    it("drops fees BEFORE building the summary (any later chain activity voids it)", async () => {
      enqueueZomeCall
        .mockResolvedValueOnce("No fees owed") // drop_off_fees
        .mockResolvedValueOnce({
          payload: { chain_top: "top" },
          closing_notaries: [notaryRaw(1), notaryRaw(2)],
          closing_threshold: 2,
        });

      const prep = await prepareClose(encodeHashToBase64(notaryRaw(9)));

      const calls = enqueueZomeCall.mock.calls as any[];
      expect(calls[0][0].fn_name).toBe("drop_off_fees");
      expect(calls[1][0].fn_name).toBe("prepare_closing_summary");
      // The detected target binds the summary — decoded from b64 into the zome payload.
      expect(calls[1][0].payload).toEqual(notaryRaw(9));
      expect(prep.threshold).toBe(2);
      expect(prep.payload).toEqual({ chain_top: "top" });
      expect(prep.notaries).toHaveLength(2);
      expect(prep.notaries[0]!.b64).toBe(encodeHashToBase64(notaryRaw(1)));
      expect(prep.notaries[0]!.raw).toBeInstanceOf(Uint8Array);
    });

    it("throws a clear error when the value network has no closing pair configured", async () => {
      enqueueZomeCall
        .mockResolvedValueOnce("No fees owed")
        .mockResolvedValueOnce({ payload: {}, closing_notaries: [], closing_threshold: 0 });

      await expect(prepareClose(encodeHashToBase64(notaryRaw(9)))).rejects.toThrow(
        /not enabled on this value network/
      );
    });
  });

  describe("decodeCheckResponse", () => {
    it("decodes every serde-tagged CloseCheckResponse variant", () => {
      expect(decodeCheckResponse("Approved")).toEqual({ kind: "approved" });
      expect(decodeCheckResponse({ Warranted: [] })).toEqual({ kind: "warranted" });
      expect(decodeCheckResponse("StateMismatch")).toEqual({ kind: "mismatch" });
      expect(decodeCheckResponse("UnableToVerify")).toEqual({ kind: "unable" });
      expect(decodeCheckResponse("NotAClosingNotary")).toEqual({ kind: "unable" });
      expect(decodeCheckResponse("TargetNotApproved")).toEqual({ kind: "mismatch" });
    });

    it("treats an unknown shape as transient (unable), never as approved", () => {
      expect(decodeCheckResponse(null).kind).toBe("unable");
      expect(decodeCheckResponse({ Surprise: 1 }).kind).toBe("unable");
      expect(decodeCheckResponse({ Signed: { signature: "sig" } }).kind).toBe("unable");
    });
  });

  describe("collectApprovals: the policy engine", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const KEEP_ORDER = () => 0.99; // Fisher–Yates no-swap → registry order preserved

    function prep(n: number, threshold: number): PrepareResult {
      return {
        payload: { chain_top: "top" },
        notaries: Array.from({ length: n }, (_, i) => ({
          raw: notaryRaw(i + 1),
          b64: encodeHashToBase64(notaryRaw(i + 1)),
        })),
        threshold,
      };
    }

    /** A requestCheck mock keyed by notary tail byte → a (delayMs, verdict)
     * script; subsequent calls to the same notary consume subsequent entries. */
    function scriptedRequest(
      script: Record<number, Array<{ delayMs: number; verdict: CheckVerdict | "hang" }>>
    ) {
      const counts: Record<number, number> = {};
      return vi.fn((notary: Uint8Array, _payload: any): Promise<CheckVerdict> => {
        const tail = notary[38]!;
        const i = counts[tail] ?? 0;
        counts[tail] = i + 1;
        const step = script[tail]?.[i] ?? { delayMs: 0, verdict: "hang" as const };
        if (step.verdict === "hang") return new Promise<CheckVerdict>(() => {});
        return new Promise(resolve =>
          setTimeout(() => resolve(step.verdict as CheckVerdict), step.delayMs)
        );
      });
    }

    const realSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

    async function run(
      p: PrepareResult,
      deps: CollectDeps,
      opts = {}
    ): Promise<{ events: CheckEvent[]; finished: Promise<void> }> {
      const events: CheckEvent[] = [];
      const gen = collectApprovals(
        p,
        { perRequestTimeoutMs: 10_000, mismatchBackoffMs: 1_000, ...opts },
        deps
      );
      const finished = (async () => {
        for await (const e of gen) events.push(e);
      })();
      return { events, finished };
    }

    it("collects exactly M approvals from M randomly-selected notaries (seeded rand)", async () => {
      const request = scriptedRequest({
        1: [{ delayMs: 1_000, verdict: { kind: "approved" } }],
        2: [{ delayMs: 2_000, verdict: { kind: "approved" } }],
      });
      const { events, finished } = await run(prep(3, 2), {
        requestCheck: request,
        rand: KEEP_ORDER,
        sleep: realSleep,
      });

      await vi.advanceTimersByTimeAsync(2_100);
      await finished;

      const kinds = events.map(e => e.kind);
      expect(kinds.filter(k => k === "contacted")).toHaveLength(2); // only M contacted, never all N
      expect(kinds.filter(k => k === "approved")).toHaveLength(2);
      expect(request).toHaveBeenCalledTimes(2);
      const approved = events.filter(e => e.kind === "approved") as Extract<
        CheckEvent,
        { kind: "approved" }
      >[];
      expect(approved.map(a => a.notary).sort()).toEqual(
        [encodeHashToBase64(notaryRaw(1)), encodeHashToBase64(notaryRaw(2))].sort()
      );
    });

    it("does NOT substitute a merely-slow notary (just under the per-request timeout)", async () => {
      const request = scriptedRequest({
        1: [{ delayMs: 9_999, verdict: { kind: "approved" } }], // just under 10s
        2: [{ delayMs: 100, verdict: { kind: "approved" } }],
      });
      const { events, finished } = await run(prep(3, 2), {
        requestCheck: request,
        rand: KEEP_ORDER,
        sleep: realSleep,
      });

      await vi.advanceTimersByTimeAsync(10_050);
      await finished;

      expect(events.some(e => e.kind === "replaced")).toBe(false);
      expect(events.filter(e => e.kind === "approved")).toHaveLength(2);
    });

    it("substitutes a timed-out notary with a not-yet-tried one, and a late response is ignored", async () => {
      const request = scriptedRequest({
        1: [{ delayMs: 15_000, verdict: { kind: "approved" } }], // past the 10s timeout
        2: [{ delayMs: 100, verdict: { kind: "approved" } }],
        3: [{ delayMs: 500, verdict: { kind: "approved" } }], // the substitute
      });
      const { events, finished } = await run(prep(3, 2), {
        requestCheck: request,
        rand: KEEP_ORDER,
        sleep: realSleep,
      });

      await vi.advanceTimersByTimeAsync(20_000);
      await finished;

      const replaced = events.find(e => e.kind === "replaced") as Extract<
        CheckEvent,
        { kind: "replaced" }
      >;
      expect(replaced).toBeDefined();
      expect(replaced.notary).toBe(encodeHashToBase64(notaryRaw(1)));
      expect(replaced.substitute).toBe(encodeHashToBase64(notaryRaw(3)));
      const approved = events.filter(e => e.kind === "approved") as Extract<
        CheckEvent,
        { kind: "approved" }
      >[];
      expect(approved.map(a => a.notary).sort()).toEqual(
        [encodeHashToBase64(notaryRaw(2)), encodeHashToBase64(notaryRaw(3))].sort()
      );
      // The late response from notary 1 never becomes a third approved event.
      expect(approved).toHaveLength(2);
    });

    it("substitutes immediately on UnableToVerify", async () => {
      const request = scriptedRequest({
        1: [{ delayMs: 100, verdict: { kind: "unable" } }],
        2: [{ delayMs: 100, verdict: { kind: "approved" } }],
        3: [{ delayMs: 100, verdict: { kind: "approved" } }],
      });
      const { events, finished } = await run(prep(3, 2), {
        requestCheck: request,
        rand: KEEP_ORDER,
        sleep: realSleep,
      });

      await vi.advanceTimersByTimeAsync(1_000);
      await finished;

      expect(events.some(e => e.kind === "replaced")).toBe(true);
      expect(events.filter(e => e.kind === "approved")).toHaveLength(2);
    });

    it("retries the SAME notary with backoff on StateMismatch (DHT lag), then approves", async () => {
      const request = scriptedRequest({
        1: [
          { delayMs: 100, verdict: { kind: "mismatch" } },
          { delayMs: 100, verdict: { kind: "approved" } },
        ],
        2: [{ delayMs: 100, verdict: { kind: "approved" } }],
      });
      const { events, finished } = await run(prep(3, 2), {
        requestCheck: request,
        rand: KEEP_ORDER,
        sleep: realSleep,
      });

      await vi.advanceTimersByTimeAsync(2_000); // 100ms + 1s backoff + 100ms retry
      await finished;

      const retrying = events.find(e => e.kind === "retrying") as Extract<
        CheckEvent,
        { kind: "retrying" }
      >;
      expect(retrying).toBeDefined();
      expect(retrying.notary).toBe(encodeHashToBase64(notaryRaw(1)));
      expect(events.some(e => e.kind === "replaced")).toBe(false); // same notary, not substituted
      expect(events.filter(e => e.kind === "approved")).toHaveLength(2);
    });

    it("substitutes after repeated StateMismatch beyond the retry budget", async () => {
      const mismatch = { delayMs: 10, verdict: { kind: "mismatch" } as CheckVerdict };
      const request = scriptedRequest({
        1: [mismatch, mismatch, mismatch, mismatch], // initial + 3 retries, all mismatch
        2: [{ delayMs: 10, verdict: { kind: "approved" } }],
        3: [{ delayMs: 10, verdict: { kind: "approved" } }],
      });
      const { events, finished } = await run(prep(3, 2), {
        requestCheck: request,
        rand: KEEP_ORDER,
        sleep: realSleep,
      });

      await vi.advanceTimersByTimeAsync(10_000); // 4 attempts + 3 backoffs ≈ 3s+, generous
      await finished;

      expect(events.filter(e => e.kind === "retrying")).toHaveLength(3);
      const replaced = events.find(e => e.kind === "replaced") as Extract<
        CheckEvent,
        { kind: "replaced" }
      >;
      expect(replaced?.substitute).toBe(encodeHashToBase64(notaryRaw(3)));
      expect(events.filter(e => e.kind === "approved")).toHaveLength(2);
    });

    it("Warranted is a hard stop: the ceremony fails immediately", async () => {
      const request = scriptedRequest({
        1: [{ delayMs: 100, verdict: { kind: "warranted" } }],
        2: [{ delayMs: 5_000, verdict: { kind: "approved" } }],
      });
      const { events, finished } = await run(prep(3, 2), {
        requestCheck: request,
        rand: KEEP_ORDER,
        sleep: realSleep,
      });

      await vi.advanceTimersByTimeAsync(200);
      await finished;

      const failed = events.find(e => e.kind === "failed") as Extract<
        CheckEvent,
        { kind: "failed" }
      >;
      expect(failed?.reason).toBe("warranted");
      expect(events.some(e => e.kind === "approved")).toBe(false);
    });

    it("fails as exhausted when the list runs out below M", async () => {
      const request = scriptedRequest({
        1: [{ delayMs: 100, verdict: { kind: "unable" } }], // no substitutes exist (N == M)
        2: [{ delayMs: 200, verdict: { kind: "approved" } }],
      });
      const { events, finished } = await run(prep(2, 2), {
        requestCheck: request,
        rand: KEEP_ORDER,
        sleep: realSleep,
      });

      await vi.advanceTimersByTimeAsync(1_000);
      await finished;

      const failed = events.find(e => e.kind === "failed") as Extract<
        CheckEvent,
        { kind: "failed" }
      >;
      expect(failed?.reason).toBe("exhausted");
    });

    it("has no overall deadline: a long collection (many backoffs) still completes", async () => {
      const mismatch = { delayMs: 1_000, verdict: { kind: "mismatch" } as CheckVerdict };
      const request = scriptedRequest({
        1: [mismatch, mismatch, { delayMs: 60_000 * 4, verdict: { kind: "approved" } }],
        2: [{ delayMs: 60_000 * 5, verdict: { kind: "approved" } }],
      });
      const { events, finished } = await run(
        prep(2, 2),
        { requestCheck: request, rand: KEEP_ORDER, sleep: realSleep },
        { perRequestTimeoutMs: 60_000 * 10 } // generous, configurable
      );

      await vi.advanceTimersByTimeAsync(60_000 * 12); // ~12 minutes of ceremony
      await finished;

      expect(events.filter(e => e.kind === "approved")).toHaveLength(2);
      expect(events.some(e => e.kind === "failed")).toBe(false);
    });

    it("transport errors substitute like a timeout instead of crashing the ceremony", async () => {
      const request = vi
        .fn()
        .mockRejectedValueOnce(new Error("conductor hiccup")) // notary 1
        .mockImplementation(
          () => new Promise(resolve => setTimeout(() => resolve({ kind: "approved" }), 50))
        );
      const { events, finished } = await run(prep(3, 2), {
        requestCheck: request,
        rand: KEEP_ORDER,
        sleep: realSleep,
      });

      await vi.advanceTimersByTimeAsync(500);
      await finished;

      expect(events.some(e => e.kind === "replaced")).toBe(true);
      expect(events.filter(e => e.kind === "approved")).toHaveLength(2);
    });
  });

  describe("closeChain", () => {
    it("submits the payload alone, then reads back the close package", async () => {
      const pkg = { payload: {}, close_action: "ca" };
      enqueueZomeCall
        .mockResolvedValueOnce("close-hash") // close_agent_chain
        .mockResolvedValueOnce(pkg); // get_migration_close_state

      const returned = await closeChain({ chain_top: "top" });

      const calls = enqueueZomeCall.mock.calls as any[];
      expect(calls[0][0].fn_name).toBe("close_agent_chain");
      expect(calls[0][0].payload).toEqual({ chain_top: "top" });
      expect(calls[1][0].fn_name).toBe("get_migration_close_state");
      expect(returned).toBe(pkg);
    });

    it("treats an already-closed chain on retry as success: close rejects, but the existing package is returned", async () => {
      const existing = { payload: {}, close_action: "prior" };
      enqueueZomeCall
        .mockRejectedValueOnce(new Error("Source chain is closed")) // close_agent_chain
        .mockResolvedValueOnce(existing); // isClosed read-back

      const returned = await closeChain({});

      expect(returned).toBe(existing);
    });

    it("rethrows the close error when the chain was never actually closed", async () => {
      enqueueZomeCall
        .mockRejectedValueOnce(new Error("close failed")) // close_agent_chain
        .mockRejectedValueOnce(new Error("No closing state summary found")); // read-back: nothing

      await expect(closeChain({})).rejects.toThrow(/close failed/);
    });

    it("returns null (does not throw) when only the read-back fails, so the destructive close isn't retried", async () => {
      enqueueZomeCall
        .mockResolvedValueOnce("close-hash")
        .mockRejectedValueOnce(new Error("read-back failed"));

      const returned = await closeChain({});

      expect(returned).toBeNull();
    });
  });

  describe("isClosed — the resume probe", () => {
    it("returns the committed package when the chain is closed", async () => {
      const pkg = { payload: {}, close_action: "ca" };
      enqueueZomeCall.mockResolvedValueOnce(pkg);
      expect(await isClosed()).toBe(pkg);
    });

    it("returns null when no close exists (the extern errors)", async () => {
      enqueueZomeCall.mockRejectedValueOnce(new Error("No closing state summary found"));
      expect(await isClosed()).toBeNull();
    });
  });

  describe("previewActiveNetwork", () => {
    // Both reads route through the ACTIVE app, so a network is just a table keyed on fn_name.
    const conductorFor = (balance: Record<string, string>, units: unknown[]) => (args: any) =>
      args.fn_name === "get_global_units_details"
        ? Promise.resolve(units)
        : Promise.resolve({ closing_balance: balance });

    const NET_1_UNITS = [{ index: 0, unit_name: "HOT", unit_symbol: "Ⓤ" }];
    const NET_2_UNITS = [{ index: 0, unit_name: "Care", unit_symbol: "♥" }];

    it("returns the summary plus the active network's units", async () => {
      enqueueZomeCall.mockImplementation(conductorFor({ "0": "5" }, NET_1_UNITS));
      const result = await previewActiveNetwork();
      expect(result.summary).toEqual({ closing_balance: { "0": "5" } });
      expect(result.units).toEqual(NET_1_UNITS);
    });

    it("reads the units of the network it was called on, never the previous one's", async () => {
      // The regression this guards: one network's symbols on another network's balance,
      // directly above an irreversible close.
      enqueueZomeCall.mockImplementation(conductorFor({ "0": "5" }, NET_1_UNITS));
      const first = await previewActiveNetwork();
      expect(formatBalance("5", "0", first.units)).toBe("5 Ⓤ");

      // switchToNetwork(net-2): the active app now answers as the second network.
      enqueueZomeCall.mockImplementation(conductorFor({ "0": "7" }, NET_2_UNITS));
      const second = await previewActiveNetwork();
      expect(formatBalance("7", "0", second.units)).toBe("7 ♥");
      expect(second.units).toEqual(NET_2_UNITS);
    });

    it("degrades to bare amounts when the unit lookup fails, rather than blocking the close", async () => {
      enqueueZomeCall.mockImplementation((args: any) =>
        args.fn_name === "get_global_units_details"
          ? Promise.reject(new Error("conductor unavailable"))
          : Promise.resolve({ closing_balance: { "0": "5" } })
      );
      const result = await previewActiveNetwork();
      expect(result.units).toEqual([]);
      expect(formatBalance("5", "0", result.units)).toBe("5");
    });
  });

  describe("closedNetworkPreview — the resume path's summary", () => {
    const UNITS = [{ index: 0, unit_name: "HOT", unit_symbol: "Ⓤ" }];

    it("takes the closing state off the committed package and pairs it with the network's units", async () => {
      enqueueZomeCall.mockResolvedValueOnce(UNITS);
      const result = await closedNetworkPreview({
        payload: { closing_state: { closing_balance: { "0": "1250.75" } } },
        close_action: "ca",
      });
      expect(result.summary).toEqual({ closing_balance: { "0": "1250.75" } });
      expect(formatBalance("1250.75", "0", result.units)).toBe("1,250.75 Ⓤ");
    });

    it("degrades to no summary rather than throwing when the package carries no closing state", async () => {
      enqueueZomeCall.mockResolvedValueOnce(UNITS);
      const result = await closedNetworkPreview({
        payload: {},
        close_action: "ca",
      });
      expect(result.summary).toBeNull();
    });

    it("degrades to bare amounts when the unit lookup fails", async () => {
      enqueueZomeCall.mockRejectedValueOnce(new Error("conductor unavailable"));
      const result = await closedNetworkPreview({
        payload: { closing_state: { closing_balance: { "0": "5" } } },
        close_action: "ca",
      });
      expect(result.units).toEqual([]);
    });
  });

  describe("unitByIndex / formatBalance", () => {
    const units = [
      {
        index: 0,
        unit_name: "HOT",
        unit_symbol: "Ⓤ",
        unit_type: { MonetaryUnit: { precision: 2, is_external: false } },
      },
      {
        index: 1,
        unit_name: "Care",
        unit_symbol: "♥",
        unit_type: { RatedUnit: { summary_function: "Balance" } },
      },
    ] as unknown as UnitDetail[];

    it("resolves a UnitMap key as an index, and a unit name as nothing", () => {
      expect(unitByIndex("0", units)?.unit_name).toBe("HOT");
      expect(unitByIndex("1", units)?.unit_name).toBe("Care");
      expect(unitByIndex("HOT", units)).toBeUndefined();
    });

    it("renders the indexed unit's symbol, never the key", () => {
      expect(formatBalance("1250", "0", units)).toBe("1,250 Ⓤ");
      expect(formatBalance("300", "1", units)).toBe("300 ♥");
    });

    it("passes a within-precision fraction through, with the locale's separators", () => {
      expect(formatBalance("100.5", "0", units)).toBe("100.5 Ⓤ");
      expect(formatBalance("1250.75", "0", units)).toBe("1,250.75 Ⓤ");
    });

    it("truncates the fraction to the unit's own precision (a unit declaring none keeps it all)", () => {
      expect(formatBalance("100.129", "0", units)).toBe("100.12 Ⓤ");
      expect(formatBalance("100.129", "1", units)).toBe("100.129 ♥");
    });

    it("renders the bare amount when the index resolves to nothing", () => {
      expect(formatBalance("42", "0", [])).toBe("42"); // units still loading
      expect(formatBalance("42", "9", units)).toBe("42");
    });

    it("falls back to the unit name when a unit carries no symbol", () => {
      const unnamed = [{ index: 0, unit_name: "HOT", unit_symbol: "" }] as unknown as UnitDetail[];
      expect(formatBalance("7", "0", unnamed)).toBe("7 HOT");
    });
  });
});
