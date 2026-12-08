import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Unit tests for the pure number/ledger formatters. The locale store is the
 * only mocked boundary — pinned to "en-US" so separator assertions are
 * deterministic, with a controllable setter that re-fires the numeral locale
 * subscription (mirroring the real subscribe contract) for the de-DE block.
 */

const localeState = vi.hoisted(() => {
  const listeners = new Set<(l: string) => void>();
  return {
    current: "en-US",
    listeners,
    set(l: string) {
      this.current = l;
      for (const fn of listeners) fn(l);
    },
  };
});

vi.mock("../../copy/locale-store", () => ({
  getLocale: () => localeState.current,
  setLocale: (l: string) => localeState.set(l),
  subscribe: (fn: (l: string) => void) => {
    localeState.listeners.add(fn);
    fn(localeState.current);
    return () => localeState.listeners.delete(fn);
  },
}));

import {
  formatNumber,
  formatNumberSignificant,
  formatNumberExact,
  abbreviateNumber,
  getDecimalSeparator,
  getThousandsSeparator,
  unitByIndex,
  unitSymbol,
} from "../formatters";
import type { UnitDetail } from "../../types/lane";

describe("formatNumber (en-US)", () => {
  it("formats zero without decimals", () => {
    expect(formatNumber(0)).toBe("0");
  });

  it("inserts thousands separators into large integers", () => {
    expect(formatNumber(1234567)).toBe("1,234,567");
  });

  it("keeps the natural decimal places when no precision is given", () => {
    expect(formatNumber(1234.5)).toBe("1,234.5");
  });

  it("accepts numeric strings", () => {
    expect(formatNumber("1234.5")).toBe("1,234.5");
  });

  it("rounds (does not truncate) to an explicit precision", () => {
    expect(formatNumber(1234.567, 2)).toBe("1,234.57");
  });

  it("keeps trailing zeros when an explicit precision is given", () => {
    expect(formatNumber(1.5, 4)).toBe("1.5000");
  });

  it("formats as an integer for precision 0", () => {
    expect(formatNumber(1234.4, 0)).toBe("1,234");
  });

  it("returns non-numeric input verbatim", () => {
    expect(formatNumber("not-a-number")).toBe("not-a-number");
  });

  it("rounds the decimal digits, not the binary double", () => {
    expect(formatNumber(0.615, 2)).toBe("0.62");
    expect(formatNumber(0.009, 2)).toBe("0.01");
  });

  it("rounds a value too large to scale by its precision", () => {
    // Scaling this by 10^2 lands past 2^53, where the deciding digit is no longer there to read.
    expect(formatNumber(8185708820819.8545, 2)).toBe("8,185,708,820,819.85");
  });

  it("carries a rounded 9 into the column above it", () => {
    expect(formatNumber(0.999, 2)).toBe("1.00");
    expect(formatNumber(9.999, 2)).toBe("10.00");
    expect(formatNumber(99.99, 1)).toBe("100.0");
    expect(formatNumber(999999.5, 0)).toBe("1,000,000");
  });

  it("settles a tie toward +Infinity, so a negative half rounds toward zero", () => {
    expect(formatNumber(0.005, 2)).toBe("0.01");
    expect(formatNumber(-0.005, 2)).toBe("0.00");
    expect(formatNumber(-0.615, 2)).toBe("-0.61");
    expect(formatNumber(2.5, 0)).toBe("3");
    expect(formatNumber(-2.5, 0)).toBe("-2");
  });

  it("takes a whole number of decimals from a precision that carries a fraction", () => {
    // A unit's precision comes from its DNA properties unvalidated, and a fractional one used to
    // slice the digits at a fractional index, moving the decimal point.
    expect(formatNumber(1234.5678, 2.5)).toBe("1,234.57");
    expect(formatNumber(1.5, 2.5)).toBe("1.50");
  });

  it("caps a precision too large to pad the value out to", () => {
    expect(formatNumber(1.5, Infinity)).toBe("1.5" + "0".repeat(99));
    expect(formatNumber(1.5, 1e7)).toBe("1.5" + "0".repeat(99));
  });

  it("hands back a value that is not a finite number instead of formatting one", () => {
    expect(formatNumber(NaN, 2)).toBe("NaN");
    expect(formatNumber(Infinity, 2)).toBe("Infinity");
  });

  it("shows a fiat amount below a cent as zero at 2 decimals", () => {
    expect(formatNumber(5e-7, 2)).toBe("0.00");
    expect(formatNumber(9.99e-7, 2)).toBe("0.00");
    expect(formatNumber(1e-20, 2)).toBe("0.00");
  });

  it("drops the sign of a negative amount that rounds to zero", () => {
    expect(formatNumber(-5e-7, 2)).toBe("0.00");
    expect(formatNumber(-1234.5678, 2)).toBe("-1,234.57");
  });

  it("keeps every significant digit either side of the 1e-6 exponent boundary", () => {
    expect(formatNumber(0.000001)).toBe("0.000001");
    expect(formatNumber(9.99e-7)).toBe("0.000000999");
    expect(formatNumber(1e-7)).toBe("0.0000001");
    expect(formatNumber(-1e-7)).toBe("-0.0000001");
  });

  it("spells out values at and beyond the 1e21 exponent boundary", () => {
    expect(formatNumber(1e21)).toBe("1,000,000,000,000,000,000,000");
    expect(formatNumber(1e21, 2)).toBe("1,000,000,000,000,000,000,000.00");
    expect(formatNumber(1.5e22)).toBe("15,000,000,000,000,000,000,000");
  });
});

describe("formatNumberSignificant (en-US)", () => {
  it("caps decimals then trims trailing zeros", () => {
    expect(formatNumberSignificant(1.5, 4)).toBe("1.5");
  });

  it("trims a whole-number decimal tail entirely (separator included)", () => {
    expect(formatNumberSignificant(2, 4)).toBe("2");
  });

  it("behaves like formatNumber when no cap is given", () => {
    expect(formatNumberSignificant(1234.5)).toBe("1,234.5");
  });

  it("caps a sub-cent amount at zero rather than losing it", () => {
    expect(formatNumberSignificant(5e-7, 2)).toBe("0");
    expect(formatNumberSignificant(5e-7)).toBe("0.0000005");
  });
});

describe("formatNumberExact (en-US)", () => {
  it("returns '0' for an empty string", () => {
    expect(formatNumberExact("")).toBe("0");
  });

  it("adds locale separators via pure string manipulation", () => {
    expect(formatNumberExact("1234567.891")).toBe("1,234,567.891");
  });

  it("preserves digits beyond IEEE-754 double precision (no parseFloat)", () => {
    // 9007199254740993 is not representable as a double; parseFloat would corrupt it.
    expect(formatNumberExact("9007199254740993.123")).toBe("9,007,199,254,740,993.123");
  });

  it("truncates to precision without rounding", () => {
    expect(formatNumberExact("0.999999", 2)).toBe("0.99");
    expect(formatNumberExact("1234.56789", 2)).toBe("1,234.56");
  });

  it("formats negative values with separators intact", () => {
    expect(formatNumberExact("-1234.5")).toBe("-1,234.5");
  });

  it("precision 0 truncates the decimals without a dangling separator", () => {
    expect(formatNumberExact("1234.567", 0)).toBe("1,234");
  });
});

describe("separator getters", () => {
  afterEach(() => localeState.set("en-US"));

  it("en-US uses '.' decimal and ',' thousands", () => {
    expect(getDecimalSeparator()).toBe(".");
    expect(getThousandsSeparator()).toBe(",");
  });

  it("de-DE swaps them: ',' decimal and '.' thousands", () => {
    localeState.set("de-DE");
    expect(getDecimalSeparator()).toBe(",");
    expect(getThousandsSeparator()).toBe(".");
  });
});

describe("abbreviateNumber (en-US)", () => {
  it("returns the full value untouched when it fits in maxChars", () => {
    expect(abbreviateNumber(999, 10)).toEqual({
      display: "999",
      full: "999",
      abbreviated: false,
    });
  });

  it("omits the '≈' prefix when the abbreviation is exact", () => {
    expect(abbreviateNumber(10000, 4)).toEqual({
      display: "10k",
      full: "10,000",
      abbreviated: true,
    });
  });

  it("prefixes '≈' when the abbreviation loses precision", () => {
    expect(abbreviateNumber(100234567, 8)).toEqual({
      display: "≈100.23m",
      full: "100,234,567",
      abbreviated: true,
    });
  });

  it("prefers trimming trailing decimal zeros over abbreviating when that fits", () => {
    expect(abbreviateNumber(1234.5, 7, 3)).toEqual({
      display: "1,234.5",
      full: "1,234.500",
      abbreviated: false,
    });
  });

  it("shows a sub-cent amount that fits in full", () => {
    expect(abbreviateNumber(5e-7, 10)).toEqual({
      display: "0.0000005",
      full: "0.0000005",
      abbreviated: false,
    });
  });

  it("abbreviates a sub-cent amount that does not fit as an approximate zero", () => {
    expect(abbreviateNumber(5e-7, 3)).toEqual({
      display: "≈0",
      full: "0.0000005",
      abbreviated: true,
    });
  });

  it("rounds a value up into the thousands without reaching for a tier", () => {
    expect(abbreviateNumber(999.999, 4)).toEqual({
      display: "≈1,000",
      full: "999.999",
      abbreviated: true,
    });
  });

  it("gives up on a value past every abbreviation tier rather than showing NaN", () => {
    const digits = "1,000,000,000,000,000,000,000,000,000,000,000";
    expect(abbreviateNumber(1e33, 6)).toEqual({
      display: digits,
      full: digits,
      abbreviated: true,
    });
  });
});

describe("locale-aware formatting (de-DE)", () => {
  beforeEach(() => localeState.set("de-DE"));
  afterEach(() => localeState.set("en-US"));

  it("formatNumber emits German separators", () => {
    expect(formatNumber(1234.5)).toBe("1.234,5");
  });

  it("formatNumberExact converts the '.'-decimal input string to German separators", () => {
    expect(formatNumberExact("1234.5")).toBe("1.234,5");
  });

  it("formatNumber rounds to a precision with the German decimal comma", () => {
    expect(formatNumber(1234.5678, 2)).toBe("1.234,57");
    expect(formatNumber(5e-7, 2)).toBe("0,00");
    expect(formatNumber(1e-7)).toBe("0,0000001");
  });

  it("abbreviateNumber abbreviates in German too", () => {
    expect(abbreviateNumber(1500000, 4)).toEqual({
      display: "1,5m",
      full: "1.500.000",
      abbreviated: true,
    });
  });
});

describe("unitByIndex / unitSymbol", () => {
  const units = [
    { index: 0, unit_symbol: "ZF" },
    { index: 1, unit_symbol: "HOT" },
  ] as unknown as UnitDetail[];

  it("resolves a number index as well as the string key a UnitMap carries", () => {
    expect(unitByIndex(1, units)?.unit_symbol).toBe("HOT");
    expect(unitByIndex("1", units)?.unit_symbol).toBe("HOT");
    expect(unitByIndex("HOT", units)).toBeUndefined();
  });

  it("a unit list that has not loaded resolves to nothing", () => {
    expect(unitByIndex(0, undefined)).toBeUndefined();
    expect(unitSymbol(undefined, 0)).toBe("Unit 0");
  });

  it("names the unit, or its coerced index when the unit is unknown", () => {
    expect(unitSymbol(units, 0)).toBe("ZF");
    expect(unitSymbol(units, "07")).toBe("Unit 7");
  });
});
