import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  couponClaimUrl,
  couponExpiry,
  couponFromClaimUrl,
  couponState,
  fetchCouponStatuses,
  settlementFromRoute,
} from "../claim-coupons";

const BRIDGE = "https://hot-bridge.unyt.dev";
const ROUTE = `${BRIDGE}/api/coupon-status`;

/** A coupon in the orchestrator's shape: signer, signature, then the nine signed context values,
 * whose third is the expiry in unix seconds. */
function coupon(expiry: number | string, tag = "a"): string {
  return ["0xsigner", `0xsig${tag}`, "1", "25", String(expiry), "2", "3", "4", "5", "6", "7"].join(
    ","
  );
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** The coupons each request asked about. */
const requested = () =>
  fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string).coupons);

describe("asking the HOT bridge for coupon status", () => {
  it("posts the coupons to the status route and maps each answer to its coupon", async () => {
    fetchMock.mockResolvedValue(
      json({
        chainId: 1,
        block: 21_000_000,
        results: [
          { status: "redeemed", nonce: "11", expiry: 1 },
          { status: "unredeemed", nonce: "12", expiry: 2 },
          { status: "expired", nonce: null, expiry: 3 },
          { status: "invalid", nonce: null, expiry: null },
        ],
      })
    );

    const answers = await fetchCouponStatuses(["c1", "c2", "c3", "c4"]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(ROUTE);
    expect(init).toMatchObject({ method: "POST", headers: { "Content-Type": "application/json" } });
    expect(JSON.parse(init.body)).toEqual({ coupons: ["c1", "c2", "c3", "c4"] });
    expect([...answers]).toEqual([
      ["c1", "redeemed"],
      ["c2", "unredeemed"],
      ["c3", "expired"],
      ["c4", "invalid"],
    ]);
  });

  it("asks at most twenty coupons a request, each coupon once", async () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { coupons } = JSON.parse(init.body as string) as { coupons: string[] };
      return json({
        results: coupons.map(c => ({ status: c === "c30" ? "redeemed" : "unredeemed" })),
      });
    });
    const coupons = Array.from({ length: 45 }, (_, i) => `c${i}`);

    const answers = await fetchCouponStatuses([...coupons, "c0", "c30"]);

    expect(requested().map(batch => batch.length)).toEqual([20, 20, 5]);
    expect(answers.size).toBe(45);
    expect(answers.get("c30")).toBe("redeemed");
    expect(answers.get("c44")).toBe("unredeemed");
  });

  it("sends nothing when there is nothing to ask", async () => {
    expect((await fetchCouponStatuses([])).size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["answers 502", () => json({ error: "upstream RPC failed" }, 502), /502: upstream RPC failed/],
    ["answers 400", () => json({ error: "too many coupons" }, 400), /400: too many coupons/],
    ["answers too few results", () => json({ results: [] }), /different number/],
    [
      "answers a status it does not define",
      () => json({ results: [{ status: "pending" }] }),
      /pending/,
    ],
    [
      "answers something other than JSON",
      () => new Response("<html>", { status: 200 }),
      /different number/,
    ],
  ])("rejects when the route %s", async (_, reply, message) => {
    fetchMock.mockResolvedValue(reply());

    await expect(fetchCouponStatuses(["c1"])).rejects.toThrow(message);
  });

  it("rejects when the route cannot be reached", async () => {
    fetchMock.mockRejectedValue(new TypeError("Load failed"));

    await expect(fetchCouponStatuses(["c1"])).rejects.toThrow("Load failed");
  });

  /** A request that never answers would hold the watch list's check open, and no later poll
   * could ask again. */
  it("gives up on a request that does not answer within fifteen seconds", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) =>
          init.signal!.addEventListener("abort", () => reject(new Error("aborted")))
        )
    );

    const asking = fetchCouponStatuses(["c1"]);
    const outcome = expect(asking).rejects.toThrow("aborted");
    await vi.advanceTimersByTimeAsync(15_000);

    await outcome;
  });
});

describe("a claim coupon", () => {
  it("is carried whole by its claim URL", () => {
    const c = coupon(1_790_000_000);

    expect(couponClaimUrl(c)).toMatch(/^https:\/\/hot-bridge\.unyt\.dev\/claim\?c=/);
    expect(couponFromClaimUrl(couponClaimUrl(c))).toBe(c);
  });

  it.each([
    "https://example.com/claim?c=abc",
    "https://hot-bridge.unyt.dev/other?c=abc",
    "nonsense",
  ])("is not read from %s", url => {
    expect(couponFromClaimUrl(url)).toBeNull();
  });

  it("names its expiry in its signed context", () => {
    expect(couponExpiry(coupon(1_790_000_000))).toBe(1_790_000_000);
    expect(couponExpiry("abc")).toBeNull();
    expect(couponExpiry(coupon("soon"))).toBeNull();
  });
});

describe("the bridge a build names", () => {
  const MAINNET = "https://bridge.mainnet.example";

  it("is where its claim links go and where it asks for coupon status", async () => {
    vi.stubEnv("VITE_HOT_BRIDGE_URL", `${MAINNET}/`);
    fetchMock.mockResolvedValue(json({ results: [{ status: "unredeemed" }] }));
    const c = coupon(1_790_000_000);

    expect(couponClaimUrl(c)).toBe(`${MAINNET}/claim?c=${encodeURIComponent(c)}`);
    expect(couponFromClaimUrl(`${MAINNET}/claim?c=abc`)).toBe("abc");
    expect(couponFromClaimUrl(`${BRIDGE}/claim?c=abc`)).toBeNull();
    await fetchCouponStatuses([c]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${MAINNET}/api/coupon-status`]);
  });
});

describe("what a coupon shows", () => {
  const NOW = 1_790_000_000_000;
  const future = coupon(1_790_000_000 + 60);
  const past = coupon(1_790_000_000 - 60);

  it("is unredeemed while nothing is recorded and its expiry is ahead", () => {
    expect(couponState(future, undefined, NOW)).toEqual({ kind: "unredeemed" });
  });

  it("is expired once its own expiry has passed, with nothing recorded", () => {
    expect(couponState(past, undefined, NOW)).toEqual({
      kind: "expired",
      expiresAt: 1_790_000_000 - 60,
    });
  });

  it("is redeemed when that is recorded, whatever its expiry", () => {
    expect(couponState(past, "redeemed", NOW)).toEqual({ kind: "redeemed" });
  });

  it("is dismissed when that is recorded", () => {
    expect(couponState(past, "dismissed", NOW)).toEqual({ kind: "dismissed" });
  });

  it("is expired when the bridge said so, even by a clock that runs behind", () => {
    expect(couponState(future, "expired", NOW)).toMatchObject({ kind: "expired" });
  });

  it("is unredeemed when its expiry cannot be read", () => {
    expect(couponState("abc", undefined, NOW)).toEqual({ kind: "unredeemed" });
  });
});

describe("what the bridge's answer settles", () => {
  it("records a redemption and an expiry, and nothing for the rest", () => {
    const c = coupon(1_790_000_000);
    expect(settlementFromRoute("redeemed", c)).toBe("redeemed");
    expect(settlementFromRoute("expired", c)).toBe("expired");
    expect(settlementFromRoute("unredeemed", c)).toBeUndefined();
    expect(settlementFromRoute("invalid", c)).toBeUndefined();
    expect(settlementFromRoute(undefined, c)).toBeUndefined();
  });

  /** The expired line names the date, so an expiry the app cannot read stays unknown. */
  it("records no expiry for a coupon whose date cannot be read", () => {
    expect(settlementFromRoute("expired", "abc")).toBeUndefined();
  });
});
