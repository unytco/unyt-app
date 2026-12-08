import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  __resetFxRateState,
  fetchFxRate,
  getCachedFxRate,
  isIsoCurrencyCode,
  referenceUnitCode,
  requestFallbackRate,
} from "../fx-rates-service";
import { seedFxRate } from "../../__test-utils__/fx-rate-cache";

/**
 * Regression coverage for B95: the pair-based FX fallback fired against a stale
 * endpoint (CORS-blocked) and was handed the reference unit's display glyph
 * ("$") instead of an ISO code (404). See fx-rates-service.ts + the callers
 * (ledger-status, agent-dropdown, multi-amount-unit-input, select-unit,
 * transaction-view).
 */
describe("fx-rates-service", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    __resetFxRateState();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Lets an attempt reach its `finally`, which is what a render would react to. */
  const attemptSettled = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

  describe("fetchFxRate", () => {
    it("hits the frankfurter.dev/v1 endpoint (not the stale .app host) and returns the parsed rate", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: async () => ({ rates: { EUR: 0.9 } }),
      });

      const rate = await fetchFxRate("USD", "EUR");

      expect(rate).toBe(0.9);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const url = String(fetchMock.mock.calls[0]![0]);
      expect(url).toContain("https://api.frankfurter.dev/v1/latest");
      expect(url).not.toContain("frankfurter.app");
      expect(url).toContain("from=USD");
      expect(url).toContain("to=EUR");
    });

    it("degrades gracefully for a display glyph, returning null with no request", async () => {
      const rate = await fetchFxRate("$", "EUR");

      expect(rate).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("degrades gracefully for a currency name, returning null with no request", async () => {
      const rate = await fetchFxRate("US Dollar", "EUR");

      expect(rate).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("short-circuits identical codes to 1 without a request", async () => {
      const rate = await fetchFxRate("USD", "USD");

      expect(rate).toBe(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("getCachedFxRate", () => {
    it("returns null for a non-ISO input rather than a stale/garbage key", () => {
      expect(getCachedFxRate("$", "EUR")).toBeNull();
    });

    it("returns 1 for identical codes", () => {
      expect(getCachedFxRate("USD", "USD")).toBe(1);
    });
  });

  describe("referenceUnitCode", () => {
    it("resolves the sheet's USD reference glyph to the ISO code", () => {
      // pricing_oracle emits the reference unit as { symbol: "$", name: "US Dollar" };
      // referenceUnitCode reads only the symbol glyph and resolves it to the ISO code.
      expect(referenceUnitCode({ symbol: "$" })).toBe("USD");
    });

    it("passes a real 3-letter code straight through (uppercased)", () => {
      expect(referenceUnitCode({ symbol: "EUR" })).toBe("EUR");
      expect(referenceUnitCode({ symbol: "usd" })).toBe("USD");
    });

    it("defaults to USD when the symbol is missing or empty", () => {
      expect(referenceUnitCode(undefined)).toBe("USD");
      expect(referenceUnitCode(null)).toBe("USD");
      expect(referenceUnitCode({ symbol: "" })).toBe("USD");
    });
  });

  /**
   * A render is what asks and an answer is what drives the next render, so a guard that forgot an
   * attempt would put the app in a loop against api.frankfurter.dev for as long as the component
   * stayed on screen. Every count below is the number of requests that reached it.
   */
  describe("requestFallbackRate", () => {
    it("asks once for a pair nothing has cached, and says when the attempt is over", async () => {
      fetchMock.mockRejectedValue(new Error("offline"));
      const onSettled = vi.fn();

      requestFallbackRate("USD", "CHF", onSettled);
      await attemptSettled();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]![0])).toContain("from=USD&to=CHF");
      expect(onSettled).toHaveBeenCalledTimes(1);
    });

    it("asks for nothing, and reports nothing, when the rate is already cached", async () => {
      seedFxRate("USD->CHF", 0.88);
      const onSettled = vi.fn();

      requestFallbackRate("USD", "CHF", onSettled);
      await attemptSettled();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
    });

    it("asks once however many renders ask it to", async () => {
      fetchMock.mockRejectedValue(new Error("offline"));

      for (let render = 0; render < 10; render += 1) {
        requestFallbackRate("USD", "CHF", () => {});
      }
      await attemptSettled();

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("tells every caller waiting on the one request they share", async () => {
      fetchMock.mockRejectedValue(new Error("offline"));
      const first = vi.fn();
      const second = vi.fn();

      requestFallbackRate("USD", "CHF", first);
      requestFallbackRate("USD", "CHF", second);
      await attemptSettled();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
    });

    it("does not ask again, or report again, on the render its own failed attempt caused", async () => {
      fetchMock.mockRejectedValue(new Error("offline"));
      const first = vi.fn();
      const second = vi.fn();

      requestFallbackRate("USD", "CHF", first);
      await attemptSettled();
      requestFallbackRate("USD", "CHF", second);
      await attemptSettled();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).not.toHaveBeenCalled();
    });

    it("holds the pair it asked for, not every pair", async () => {
      fetchMock.mockRejectedValue(new Error("offline"));
      vi.spyOn(performance, "now").mockReturnValue(5_000);
      const franc = vi.fn();
      const krona = vi.fn();

      requestFallbackRate("USD", "CHF", franc);
      requestFallbackRate("USD", "SEK", krona);
      await attemptSettled();

      expect(fetchMock.mock.calls.map(call => new URL(String(call[0])).search)).toEqual([
        "?from=USD&to=CHF",
        "?from=USD&to=SEK",
      ]);
      expect(franc).toHaveBeenCalledTimes(1);
      expect(krona).toHaveBeenCalledTimes(1);
    });

    it("asks again for a pair that failed once the retry floor has passed", async () => {
      fetchMock.mockRejectedValue(new Error("offline"));
      const now = vi.spyOn(performance, "now").mockReturnValue(5_000);

      requestFallbackRate("USD", "CHF", () => {});
      await attemptSettled();
      now.mockReturnValue(5_000 + 60_001);
      requestFallbackRate("USD", "CHF", () => {});
      await attemptSettled();

      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("stops asking for good once an attempt answers, floor or no floor", async () => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ rates: { CHF: 0.88 } }) });
      const now = vi.spyOn(performance, "now").mockReturnValue(5_000);

      requestFallbackRate("USD", "CHF", () => {});
      await attemptSettled();
      now.mockReturnValue(5_000 + 600_000);
      requestFallbackRate("USD", "CHF", () => {});
      await attemptSettled();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(getCachedFxRate("USD", "CHF")).toBe(0.88);
    });

    it("never asks about a pair the API cannot be given", async () => {
      const onSettled = vi.fn();

      requestFallbackRate("$", "CHF", onSettled);
      await attemptSettled();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
    });

    it("asks nothing to convert a currency into itself", async () => {
      const onSettled = vi.fn();

      requestFallbackRate("USD", "usd", onSettled);
      await attemptSettled();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
    });
  });

  describe("the cached rate's lifetime", () => {
    const A_DAY_MS = 24 * 60 * 60 * 1000;

    const STORED_AT = 1_000_000_000_000;

    it("stops serving a rate a day after it was stored, without an app restart", () => {
      seedFxRate("USD->JPY", 100, STORED_AT);
      vi.spyOn(Date, "now").mockReturnValue(STORED_AT + A_DAY_MS - 1);
      expect(getCachedFxRate("USD", "JPY")).toBe(100);

      vi.mocked(Date.now).mockReturnValue(STORED_AT + A_DAY_MS + 1);

      expect(getCachedFxRate("USD", "JPY")).toBeNull();
    });

    it("ages each pair on its own, so storing one rate does not revive another", () => {
      seedFxRate("USD->JPY", 100, STORED_AT);
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ rates: { CHF: 0.88 } }) });
      vi.spyOn(Date, "now").mockReturnValue(STORED_AT + A_DAY_MS - 1_000);

      return fetchFxRate("USD", "CHF").then(() => {
        vi.mocked(Date.now).mockReturnValue(STORED_AT + A_DAY_MS + 1);

        expect(getCachedFxRate("USD", "CHF")).toBe(0.88);
        expect(getCachedFxRate("USD", "JPY")).toBeNull();
      });
    });

    it("serves nothing stamped in a future the device has since corrected", () => {
      seedFxRate("USD->JPY", 100, STORED_AT + A_DAY_MS);
      vi.spyOn(Date, "now").mockReturnValue(STORED_AT);

      expect(getCachedFxRate("USD", "JPY")).toBeNull();
    });

    it("serves nothing behind a stored rate it cannot read", () => {
      localStorage.setItem(
        "unyt_fx_rate_pair_cache",
        JSON.stringify({
          "USD->JPY": 100,
          "USD->CHF": { rate: 0.88, savedAt: "not a time" },
          "USD->GBP": { rate: "0.8", savedAt: Date.now() },
          "USD->SEK": { rate: -1, savedAt: Date.now() },
          "USD->NOK": { rate: 0, savedAt: Date.now() },
        })
      );
      __resetFxRateState();

      for (const code of ["JPY", "CHF", "GBP", "SEK", "NOK"]) {
        expect(getCachedFxRate("USD", code)).toBeNull();
      }
    });
  });

  describe("isIsoCurrencyCode", () => {
    it("accepts three-letter alpha codes (case-insensitive)", () => {
      expect(isIsoCurrencyCode("USD")).toBe(true);
      expect(isIsoCurrencyCode("eur")).toBe(true);
    });

    it("rejects glyphs, names, and malformed codes", () => {
      expect(isIsoCurrencyCode("$")).toBe(false);
      expect(isIsoCurrencyCode("US Dollar")).toBe(false);
      expect(isIsoCurrencyCode("US")).toBe(false);
      expect(isIsoCurrencyCode("USDT")).toBe(false);
      expect(isIsoCurrencyCode("")).toBe(false);
      expect(isIsoCurrencyCode(null)).toBe(false);
      expect(isIsoCurrencyCode(undefined)).toBe(false);
    });
  });
});
