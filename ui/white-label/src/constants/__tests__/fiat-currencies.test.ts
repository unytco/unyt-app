import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  buildReferenceCurrencyState,
  convertFromSheetReference,
  getCurrencyDisplayName,
  getSheetRateToCurrency,
  requestFallbackRateForSheet,
} from "../fiat-currencies";
import { seedFxRate } from "../../__test-utils__/fx-rate-cache";
import type { ConversionSheetExt } from "../../types/conversion";

/**
 * Regression coverage for the primary-path twin of the FX glyph-vs-code bug.
 * The pricing oracle emits the sheet's reference unit as a display glyph
 * ({ symbol: "$", name: "US Dollar" }, see pricing_oracle/src/output.rs), never
 * an ISO code. These helpers used to compare ISO targets against that raw glyph,
 * so for a USD user `getSheetRateToCurrency(sheet, "USD")` returned null (masked
 * only because the pair-based fallback returns 1), and the reference-currency
 * dropdown listed a duplicate "USD (API fallback)" alongside the real reference.
 * Routing the reference read through `referenceUnitCode(...)` resolves "$" -> "USD".
 */

// Mirrors pricing_oracle output: the reference unit is the USD display glyph;
// forex rates carry real ISO codes.
function usdSheet(): ConversionSheetExt {
  return {
    hash: "uhCkkTESTHASH",
    timestamp: 0,
    entry: {
      reference_unit: { symbol: "$", name: "US Dollar" },
      data: {},
      forex_rates: [
        { symbol: "EUR", name: "Euro", rate: "0.9" },
        { symbol: "GBP", name: "British Pound", rate: "0.8" },
      ],
      additional_data: null,
      global_definition: "",
    },
  };
}

describe("fiat-currencies reference-unit resolution (glyph -> ISO code)", () => {
  describe("getSheetRateToCurrency / convertFromSheetReference", () => {
    it("resolves the USD reference for a USD user without leaning on the fallback (was null)", () => {
      const sheet = usdSheet();
      // The reference glyph "$" resolves to the ISO code "USD", so a USD target
      // matches the reference and yields the identity rate 1, not null.
      expect(getSheetRateToCurrency(sheet, "USD")).toBe(1);
      expect(convertFromSheetReference(100, sheet, "USD")).toBe(100);
    });

    it("still reads a real forex rate for a non-reference currency", () => {
      const sheet = usdSheet();
      expect(getSheetRateToCurrency(sheet, "EUR")).toBe(0.9);
      expect(convertFromSheetReference(100, sheet, "EUR")).toBeCloseTo(90);
    });

    it("returns null for a currency the sheet does not cover", () => {
      expect(getSheetRateToCurrency(usdSheet(), "JPY")).toBeNull();
    });
  });

  describe("buildReferenceCurrencyState", () => {
    it("lists the USD reference once, from the sheet, with no duplicate (API fallback) entry", () => {
      const state = buildReferenceCurrencyState(usdSheet(), "USD");

      const usdOptions = state.options.filter(o => o.code === "USD");
      expect(usdOptions).toHaveLength(1);
      expect(usdOptions[0]).toEqual({ code: "USD", name: "US Dollar", source: "sheet" });

      // No raw "$" glyph option, and no fallback-sourced duplicate of a listed fiat.
      expect(state.options.some(o => o.code === "$")).toBe(false);
      expect(state.options.some(o => o.source === "fallback")).toBe(false);
      expect(state.options.some(o => o.name.includes("(API fallback)"))).toBe(false);

      expect(state.options.map(o => o.code)).toEqual(["USD", "EUR", "GBP"]);
      expect(state.source).toBe("sheet");
      expect(state.editable).toBe(true);
    });

    it("does not duplicate a selected currency already listed in the sheet", () => {
      const state = buildReferenceCurrencyState(usdSheet(), "EUR");
      expect(state.options.filter(o => o.code === "EUR")).toHaveLength(1);
      expect(state.options.some(o => o.source === "fallback")).toBe(false);
    });

    it("still appends an (API fallback) entry for a selected currency the sheet lacks", () => {
      const state = buildReferenceCurrencyState(usdSheet(), "JPY");
      const jpy = state.options.find(o => o.code === "JPY");
      expect(jpy).toEqual({ code: "JPY", name: "JPY (API fallback)", source: "fallback" });
    });

    it("falls back to a single USD option when the sheet has no reference unit", () => {
      const state = buildReferenceCurrencyState(null, "USD");
      expect(state.options).toEqual([{ code: "USD", name: "US Dollar", source: "fallback" }]);
      expect(state.source).toBe("fallback-usd");
      expect(state.editable).toBe(false);
    });
  });

  describe("getCurrencyDisplayName", () => {
    it("names the reference by its ISO code, not the raw glyph", () => {
      expect(getCurrencyDisplayName(usdSheet(), "USD")).toBe("US Dollar");
    });

    it("names a forex-listed currency", () => {
      expect(getCurrencyDisplayName(usdSheet(), "EUR")).toBe("Euro");
    });
  });
});

/**
 * The sheet-shaped way in decides only whether a rate is worth asking for. How often it may be
 * asked for is the rate service's, and covered there.
 */
describe("requestFallbackRateForSheet", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    seedFxRate("USD->JPY", 100);
    fetchMock = vi.fn(async () => {
      throw new Error("no network in a test");
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks for a currency the sheet does not carry", () => {
    requestFallbackRateForSheet(usdSheet(), "CHF", () => {});

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toContain("from=USD&to=CHF");
  });

  it("asks for nothing when the sheet carries the rate itself", () => {
    requestFallbackRateForSheet(usdSheet(), "EUR", () => {});

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for nothing when the rate is already cached", () => {
    requestFallbackRateForSheet(usdSheet(), "JPY", () => {});

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for nothing, and throws nothing, when there is no sheet to convert from", () => {
    expect(() => requestFallbackRateForSheet(null, "CHF", () => {})).not.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
