import { describe, it, expect, vi } from "vitest";

/**
 * Every value asserted here is one rave_engine `Ledger::charge` would commit: an
 * exact rational multiplied at zfuel precision 6, rounded away from zero, then
 * reduced to `fee_cap`. Float math anywhere in the chain shows up as a mismatch.
 */

import {
  describeUnitFees,
  feeForAmount,
  feeOwedForUnit,
  formatFeePercent,
  formatFeesOwed,
  maxSpendableWithFee,
  unitFeeFor,
} from "../fees";
import { setLocale } from "../../copy/locale-store";
import type { UnitFee } from "../../types/global";
import { unitFee } from "../../__test-utils__/unit-fee";
import type { UnitDetail } from "../../types/lane";
import type { Units } from "../../types/transactions";

const AGENT = "uhCAk_agent";
const OTHER = "uhCAk_other";

describe("unitFeeFor", () => {
  it("returns the entry that prices the unit", () => {
    const zf = unitFee({ unit_index: 0 });
    const hot = unitFee({ unit_index: 1 });

    expect(unitFeeFor([zf, hot], 1, AGENT)).toBe(hot);
  });

  it("a unit with no entry carries no fee", () => {
    expect(unitFeeFor([unitFee({ unit_index: 0 })], 7, AGENT)).toBeNull();
    expect(unitFeeFor([], 0, AGENT)).toBeNull();
    expect(unitFeeFor(undefined, 0, AGENT)).toBeNull();
  });

  it("exemption is per unit: an exempt agent pays nothing here and still pays elsewhere", () => {
    const zf = unitFee({ unit_index: 0, exempt_agents: [AGENT] });
    const hot = unitFee({ unit_index: 1, exempt_agents: [OTHER] });

    expect(unitFeeFor([zf, hot], 0, AGENT)).toBeNull();
    expect(unitFeeFor([zf, hot], 1, AGENT)).toBe(hot);
  });

  it("an entry carrying no exemption list exempts nobody", () => {
    const fee = { ...unitFee(), exempt_agents: undefined } as unknown as UnitFee;

    expect(unitFeeFor([fee], 0, AGENT)).toBe(fee);
  });

  it("an unknown agent is charged, never assumed exempt", () => {
    const zf = unitFee({ exempt_agents: [OTHER] });

    expect(unitFeeFor([zf], 0, null)).toBe(zf);
  });
});

describe("feeForAmount", () => {
  it("charges the percent of the amount", () => {
    expect(feeForAmount("1000", unitFee())).toBe("10");
    expect(
      feeForAmount("1000", unitFee({ spender_pay_percent: { numerator: 3, denominator: 200 } }))
    ).toBe("15");
  });

  it("rounds away from zero, so no spend is too small to be charged", () => {
    expect(feeForAmount("0.000001", unitFee())).toBe("0.000001");
    expect(feeForAmount("0.15", unitFee())).toBe("0.0015");
  });

  it("the cap bounds one transaction, so a bigger spend pays the same", () => {
    const capped = unitFee({ fee_cap: "10" });

    expect(feeForAmount("1000", capped)).toBe("10");
    expect(feeForAmount("2000", capped)).toBe("10");
    expect(feeForAmount("500", capped)).toBe("5");
  });

  it("nothing is charged on nothing", () => {
    expect(feeForAmount("0", unitFee())).toBe("0");
    expect(feeForAmount("-5", unitFee())).toBe("0");
  });

  it("charges everything for an entry the global definition would have refused", () => {
    expect(
      feeForAmount("1000", unitFee({ spender_pay_percent: { numerator: 1, denominator: 0 } }))
    ).toBe("1000");
  });
});

describe("maxSpendableWithFee", () => {
  it("leaves room for the fee instead of offering the whole balance", () => {
    expect(maxSpendableWithFee("1000", unitFee())).toBe("990.099009");
  });

  it("the answer plus its own fee never exceeds the total, and one unit more does", () => {
    const fee = unitFee({ spender_pay_percent: { numerator: 3, denominator: 200 } });
    const max = maxSpendableWithFee("1000", fee);

    const scaled = (v: string) => BigInt(Math.round(Number(v) * 1_000_000));
    expect(scaled(max) + scaled(feeForAmount(max, fee))).toBeLessThanOrEqual(scaled("1000"));

    const overshoot = ((Number(max) * 1_000_000 + 1) / 1_000_000).toFixed(6);
    expect(scaled(overshoot) + scaled(feeForAmount(overshoot, fee))).toBeGreaterThan(
      scaled("1000")
    );
  });

  it("the cap flattens the fee, so the maximum is the total less the cap", () => {
    expect(maxSpendableWithFee("1000", unitFee({ fee_cap: "5" }))).toBe("995");
  });

  it("a cap above the uncapped fee does not change the maximum", () => {
    expect(maxSpendableWithFee("1000", unitFee({ fee_cap: "1000" }))).toBe("990.099009");
  });

  it("a zero percent leaves the whole total spendable", () => {
    expect(
      maxSpendableWithFee(
        "1000",
        unitFee({ spender_pay_percent: { numerator: 0, denominator: 100 } })
      )
    ).toBe("1000");
  });

  it("rounds down to the unit's own precision, which is what it can be spent at", () => {
    expect(maxSpendableWithFee("1000", unitFee(), 2)).toBe("990.09");
    expect(maxSpendableWithFee("1000", unitFee(), 0)).toBe("990");
    expect(maxSpendableWithFee("1000", unitFee(), 6)).toBe("990.099009");
  });

  it("a rounded-down maximum still leaves room for its own fee", () => {
    const fee = unitFee();
    const max = maxSpendableWithFee("1000", fee, 2);
    const scaled = (v: string) => BigInt(Math.round(Number(v) * 1_000_000));

    expect(scaled(max) + scaled(feeForAmount(max, fee))).toBeLessThanOrEqual(scaled("1000"));
  });

  it("nothing spendable stays nothing", () => {
    expect(maxSpendableWithFee("0", unitFee())).toBe("0");
    expect(maxSpendableWithFee("-3", unitFee())).toBe("0");
    expect(maxSpendableWithFee("not a number", unitFee())).toBe("0");
  });

  it("offers nothing for an entry the global definition would have refused", () => {
    const refused = [
      { spender_pay_percent: { numerator: 1, denominator: 0 } },
      { spender_pay_percent: { numerator: 1, denominator: -100 } },
      { spender_pay_percent: { numerator: -1, denominator: 100 } },
      { spender_pay_percent: { numerator: 101, denominator: 100 } },
      { fee_cap: "-5" },
      { fee_cap: "not a number" },
    ];

    for (const overrides of refused) {
      expect(maxSpendableWithFee("1000", unitFee(overrides))).toBe("0");
      expect(feeForAmount("1000", unitFee(overrides))).toBe("1000");
    }
  });
});

describe("formatFeePercent", () => {
  it("renders the exact rational as a percent", () => {
    expect(formatFeePercent({ numerator: 3, denominator: 200 })).toBe("1.5");
    expect(formatFeePercent({ numerator: 1, denominator: 100 })).toBe("1");
    expect(formatFeePercent({ numerator: 0, denominator: 100 })).toBe("0");
    expect(formatFeePercent({ numerator: 1, denominator: 3 })).toBe("33.3333");
  });

  it("writes the decimal with the locale's separator", () => {
    setLocale("nl-NL");
    try {
      expect(formatFeePercent({ numerator: 1, denominator: 200 })).toBe("0,5");
    } finally {
      setLocale("en-US");
    }
  });

  it("shows the raw fraction when it is not a percent at all", () => {
    expect(formatFeePercent({ numerator: 1, denominator: 0 })).toBe("1/0");
    expect(formatFeePercent({ numerator: -1, denominator: 100 })).toBe("-1/100");
  });
});

describe("describeUnitFees", () => {
  const units = [
    { index: 0, unit_symbol: "ZF" },
    { index: 1, unit_symbol: "HOT" },
  ] as unknown as UnitDetail[];

  it("names the unit, the percent, the cap and the collection trigger", () => {
    expect(describeUnitFees([unitFee({ fee_cap: "10" })], units)).toEqual([
      "ZF: 1%, capped at 10, collected at 100",
    ]);
  });

  it("omits the cap when the fee is uncapped", () => {
    expect(describeUnitFees([unitFee()], units)).toEqual(["ZF: 1%, collected at 100"]);
  });

  it("one line per fee-bearing unit, and none at all when nothing is charged", () => {
    expect(
      describeUnitFees([unitFee(), unitFee({ unit_index: 1, fee_trigger: "50" })], units)
    ).toEqual(["ZF: 1%, collected at 100", "HOT: 1%, collected at 50"]);
    expect(describeUnitFees([], units)).toEqual([]);
    expect(describeUnitFees(undefined, units)).toEqual([]);
  });

  it("falls back to the unit index when the unit list has not loaded", () => {
    expect(describeUnitFees([unitFee()], undefined)).toEqual(["Unit 0: 1%, collected at 100"]);
  });
});

const symbolFor = (index: string) => ({ "0": "ZF", "1": "HOT" })[index] ?? `Unit ${index}`;

describe("formatFeesOwed", () => {
  it("refuses a single ZFuel string rather than spreading it per character", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(formatFeesOwed("1.5" as unknown as Units, symbolFor)).toBe("0");
    expect(error).toHaveBeenCalledOnce();

    error.mockRestore();
  });

  it("owing nothing is an empty map", () => {
    expect(formatFeesOwed({}, symbolFor)).toBe("0");
    expect(formatFeesOwed(undefined, symbolFor)).toBe("0");
  });

  it("names every unit owed, in unit-index order", () => {
    expect(formatFeesOwed({ "1": "2", "0": "1.5" }, symbolFor)).toBe("ZF 1.5; HOT 2");
    expect(formatFeesOwed({ "10": "1", "2": "3" }, symbolFor)).toBe("Unit 2 3; Unit 10 1");
  });
});

describe("feeOwedForUnit", () => {
  it("answers what that unit owes", () => {
    expect(feeOwedForUnit({ "0": "1.5", "1": "2" }, "1")).toBe("2");
  });

  it("answers null for a unit owing nothing", () => {
    expect(feeOwedForUnit({ "0": "1.5" }, "1")).toBeNull();
    expect(feeOwedForUnit({}, "0")).toBeNull();
    expect(feeOwedForUnit(undefined, "0")).toBeNull();
  });

  it("answers null for a zero the map should never carry", () => {
    expect(feeOwedForUnit({ "0": "0" }, "0")).toBeNull();
  });

  it("refuses a single ZFuel string rather than reading a character as an amount", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(feeOwedForUnit("1.5" as unknown as Units, "0")).toBeNull();
    expect(error).toHaveBeenCalledOnce();

    error.mockRestore();
  });

  it("refuses a list, whose first element would otherwise read as unit 0's debt", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(feeOwedForUnit(["10"] as unknown as Units, "0")).toBeNull();
    expect(formatFeesOwed(["10"] as unknown as Units, symbolFor)).toBe("0");
    expect(error).toHaveBeenCalledTimes(2);

    error.mockRestore();
  });
});
