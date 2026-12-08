import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  MAX_SHEET_AGE_HOURS,
  resolveSide,
  resolveTrade,
  type ResolveContext,
  type SideFill,
} from "../deep-link-amounts";
import type { Side } from "../deep-link-grammar";
import { getCachedFxRate } from "../fx-rates-service";
import { seedFxRate } from "../../__test-utils__/fx-rate-cache";
import { StateSummaryFunction, type UnitDetail, type UnytType } from "../../types/lane";
import type { ConversionSheetExt } from "../../types/conversion";

function unit(index: number, unit_symbol: string, unit_type: UnytType): UnitDetail {
  return {
    index,
    unit_type,
    unit_symbol,
    unit_name: unit_symbol,
    unit_description: "",
    unit_color: "",
  };
}
const monetary = (index: number, symbol: string, precision: number): UnitDetail =>
  unit(index, symbol, { MonetaryUnit: { precision, is_external: false } });

const HF = monetary(0, "HF", 6);
const KG = unit(1, "KG", { MeasurementUnit: { precision: 3 } });
const STARS = unit(2, "STARS", { RatedUnit: { summary_function: StateSummaryFunction.Balance } });
const BADGE = unit(3, "BADGE", { NameableUnit: { dictionary: {}, carry_forward: false } });
const CU = monetary(4, "CU", 2);
const UPPER_AB = monetary(5, "AB", 0);
const LOWER_AB = monetary(6, "ab", 0);
const MIXED_HX = monetary(7, "Hx", 6);
const MIXED_hX = monetary(8, "hX", 6);
const LOWER_STARS = monetary(9, "stars", 0);
const UNITS = [HF, KG, STARS, BADGE, CU, UPPER_AB, LOWER_AB, MIXED_HX, MIXED_hX, LOWER_STARS];

const SHEET_TIME = 1_764_000_000_000_000;
const HOUR = 3_600_000_000;

/** The pricing oracle's shape: the reference unit carries the USD glyph, never a code. */
function sheet(
  prices: Record<string, string> = { "0": "0.0016", "4": "0.1" },
  eurRate = "0.93"
): ConversionSheetExt {
  const data = Object.fromEntries(
    Object.entries(prices).map(([index, current_price]) => [
      index,
      { current_price, volume: "0", net_change: "0", sources: [], contract: null },
    ])
  );
  return {
    hash: "uhCkkSHEET",
    timestamp: SHEET_TIME,
    entry: {
      reference_unit: { symbol: "$", name: "US Dollar" },
      data,
      forex_rates: [{ symbol: "EUR", name: "Euro", rate: eurRate }],
      additional_data: null,
      global_definition: "",
    },
  };
}

function context(overrides: Partial<ResolveContext> = {}): ResolveContext {
  return { units: UNITS, sheet: sheet(), nowMicros: SHEET_TIME, monetaryOnly: false, ...overrides };
}

const amounts = (...written: [string, string][]): Side => ({
  kind: "amounts",
  amounts: written.map(([value, unit]) => ({ value, unit })),
});
const price = (value: string, currency: string, unit: string): Side => ({
  kind: "price",
  value,
  currency,
  unit,
});

function rows(fill: SideFill) {
  if ("problem" in fill) throw new Error(`unusable: ${JSON.stringify(fill.problem)}`);
  return fill.rows;
}

describe("a price becomes an exact amount", () => {
  it("49 USD at 0.0016 USD per HF fills 30625 HF", () => {
    expect(resolveSide(price("49", "USD", "HF"), context())).toEqual({
      rows: [
        {
          amount: "30625",
          unit: HF,
          price: { value: "49", currency: "USD", rate: "0.0016", sheetTime: SHEET_TIME },
        },
      ],
    });
  });

  it("49 EUR at 0.93 EUR per USD fills 32930.107527 HF, rounded up", () => {
    expect(resolveSide(price("49", "eur", "HF"), context())).toEqual({
      rows: [
        {
          amount: "32930.107527",
          unit: HF,
          price: { value: "49", currency: "EUR", rate: "0.001488", sheetTime: SHEET_TIME },
        },
      ],
    });
  });

  it("0.93 USD at 0.1 USD per unit of precision 2 fills 9.3, where float arithmetic gives 9.31", () => {
    expect(Math.ceil((0.93 / 0.1) * 100) / 100).toBe(9.31);
    expect(rows(resolveSide(price("0.93", "USD", "CU"), context()))[0]?.amount).toBe("9.3");
  });

  it(`P1: a sheet exactly ${MAX_SHEET_AGE_HOURS} hours old fills, one microsecond older does not`, () => {
    expect(MAX_SHEET_AGE_HOURS).toBe(3);
    const age = MAX_SHEET_AGE_HOURS * HOUR;
    const side = price("49", "USD", "HF");

    expect(rows(resolveSide(side, context({ nowMicros: SHEET_TIME + age })))).toHaveLength(1);
    expect(resolveSide(side, context({ nowMicros: SHEET_TIME + age + 1 }))).toEqual({
      problem: { value: String(age + 1), reason: "price-table-too-old" },
    });
  });
});

describe("P3: no rate from outside the sheet", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    seedFxRate("USD->JPY", 150);
    fetchMock = vi.fn(async () => {
      throw new Error("no network in a test");
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("a currency the sheet does not list is a value problem while the rate cache holds it", () => {
    expect(getCachedFxRate("USD", "JPY")).toBe(150);

    expect(resolveSide(price("49", "JPY", "HF"), context())).toEqual({
      problem: { value: "JPY", reason: "currency-not-in-price-table" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("amounts the link gives", () => {
  it("fill as exact decimal text in the unit the symbol names", () => {
    expect(
      resolveSide(amounts(["007.50", "HF"], ["1.2300", "CU"], ["3", "KG"]), context())
    ).toEqual({
      rows: [
        { amount: "7.5", unit: HF },
        { amount: "1.23", unit: CU },
        { amount: "3", unit: KG },
      ],
    });
  });

  it("match a symbol exactly, else the one unit that differs only in letter case", () => {
    expect(rows(resolveSide(amounts(["1", "hf"]), context()))[0]?.unit).toBe(HF);
    expect(rows(resolveSide(amounts(["1", "ab"]), context()))[0]?.unit).toBe(LOWER_AB);
    expect(rows(resolveSide(amounts(["1", "AB"]), context()))[0]?.unit).toBe(UPPER_AB);
  });

  it("fill nothing for an empty side, which needs no sheet", () => {
    expect(resolveSide({ kind: "empty" }, context({ sheet: null }))).toEqual({ rows: [] });
  });
});

describe("a trade", () => {
  it("fills both sides when each holds its own unit, also two that differ only in case", () => {
    const fill = resolveTrade(amounts(["1", "AB"]), amounts(["2", "ab"]), context());
    expect(fill).toEqual({
      give: [{ amount: "1", unit: UPPER_AB }],
      get: [{ amount: "2", unit: LOWER_AB }],
    });
  });

  it.each<[string, Side, Side]>([
    ["amounts", amounts(["1", "HF"]), amounts(["2", "hf"])],
    ["a priced give", price("1", "USD", "hf"), amounts(["2", "HF"])],
  ])("refuses one unit on both sides through letter case, with %s", (_, give, get) => {
    expect(resolveTrade(give, get, context())).toEqual({
      problem: { value: "HF", reason: "unit-on-both-sides" },
    });
  });
});

describe("a value the network cannot use names the value", () => {
  const monetaryOnly = context({ monetaryOnly: true });

  it.each<[string, Side, ResolveContext, string, string]>([
    ["an unknown unit", amounts(["1", "ZZ"]), context(), "ZZ", "unknown-unit"],
    [
      "a symbol two units match without case",
      amounts(["1", "HX"]),
      context(),
      "HX",
      "ambiguous-unit",
    ],
    [
      "a rated unit, beside a monetary one in other case",
      amounts(["1", "STARS"]),
      context(),
      "STARS",
      "unit-not-linkable",
    ],
    ["a nameable unit", amounts(["1", "BADGE"]), context(), "BADGE", "unit-not-linkable"],
    ["a priced rated unit", price("1", "USD", "STARS"), context(), "STARS", "unit-not-linkable"],
    [
      "a measurement unit with monetaryOnly",
      amounts(["1", "KG"]),
      monetaryOnly,
      "KG",
      "unit-not-monetary",
    ],
    [
      "a priced measurement unit with monetaryOnly",
      price("1", "USD", "KG"),
      monetaryOnly,
      "KG",
      "unit-not-monetary",
    ],
    [
      "too many decimal places",
      amounts(["1.234", "CU"]),
      context(),
      "1.234 CU",
      "too-many-decimals",
    ],
    [
      "more than 6 decimal places",
      amounts(["0.0000001", "HF"]),
      context(),
      "0.0000001 HF",
      "too-many-decimals",
    ],
    [
      "one unit twice in different letter case",
      amounts(["1", "HF"], ["2", "hf"]),
      context(),
      "hf",
      "unit-repeated",
    ],
    [
      "a number that is not decimal text",
      amounts(["1e3", "HF"]),
      context(),
      "1e3 HF",
      "bad-number",
    ],
    [
      "a currency the sheet does not list",
      price("49", "CHF", "HF"),
      context(),
      "CHF",
      "currency-not-in-price-table",
    ],
    ["a unit with no price", price("49", "USD", "KG"), context(), "KG", "no-unit-price"],
    ["no sheet", price("49", "USD", "HF"), context({ sheet: null }), "49 USD", "no-price-table"],
    [
      "a currency with whitespace around it",
      price("49", "USD\t", "HF"),
      context(),
      "USD\t",
      "currency-not-in-price-table",
    ],
    [
      "a currency that only upper-cases to a code",
      price("49", "u\u017Fd", "HF"),
      context(),
      "u\u017Fd",
      "currency-not-in-price-table",
    ],
    [
      "a sheet with no readable time",
      price("49", "USD", "HF"),
      context({ sheet: { ...sheet(), timestamp: Number.NaN } }),
      "NaN",
      "price-table-too-old",
    ],
  ])("%s", (_, side, resolveContext, value, reason) => {
    expect(resolveSide(side, resolveContext)).toEqual({ problem: { value, reason } });
  });

  describe("P2: a unit price or rate that is zero or not decimal text", () => {
    const unusable = ["0", "0.000", "", "1e-3", "-1", "abc"];

    it.each(unusable)("unit price %j", text => {
      const side = price("49", "USD", "HF");
      expect(resolveSide(side, context({ sheet: sheet({ "0": text }) }))).toEqual({
        problem: { value: "HF", reason: "bad-unit-price" },
      });
    });

    it.each(unusable)("rate %j", text => {
      const side = price("49", "EUR", "HF");
      expect(resolveSide(side, context({ sheet: sheet(undefined, text) }))).toEqual({
        problem: { value: "EUR", reason: "bad-rate" },
      });
    });
  });
});
