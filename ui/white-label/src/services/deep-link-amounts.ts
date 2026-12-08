import { getSheetRateText } from "../constants/fiat-currencies";
import type { ConversionSheetExt } from "../types/conversion";
import type { UnitDetail } from "../types/lane";
import { isDecimalText } from "../utils/decimal-text";
import { trimTrailingZeros } from "../utils/formatters";
import type { Side } from "./deep-link-grammar";

export const MAX_SHEET_AGE_HOURS = 3;
const MAX_SHEET_AGE_MICROSECONDS = MAX_SHEET_AGE_HOURS * 3_600_000_000;

/** A value that the network cannot use, such as an unknown unit. */
export type ValueProblem = { value: string; reason: string };

export type FilledAmount = {
  amount: string; // exact decimal text
  unit: UnitDetail;
  price?: {
    value: string;
    currency: string;
    rate: string; // currency per unit, exact decimal text
    sheetTime: number; // microseconds since the Unix epoch
  };
};

export type SideFill = { rows: FilledAmount[] } | { problem: ValueProblem };

export type TradeFill = { give: FilledAmount[]; get: FilledAmount[] } | { problem: ValueProblem };

export type ResolveContext = {
  units: readonly UnitDetail[];
  /** The network's latest sheet, the only source of a unit price and a rate. */
  sheet: ConversionSheetExt | null;
  nowMicros: number;
  monetaryOnly: boolean;
};

/** `digits / 10^places` */
type Decimal = { digits: bigint; places: number };

export function resolveSide(side: Side, context: ResolveContext): SideFill {
  switch (side.kind) {
    case "empty":
      return { rows: [] };
    case "amounts":
      return fillAmounts(side.amounts, context);
    case "price":
      return fillPrice(side, context);
  }
}

/** The parser compares symbols as written, so only here, after matching, do two symbols that
 * differ in letter case show as one unit on both sides. */
export function resolveTrade(give: Side, get: Side, context: ResolveContext): TradeFill {
  const given = resolveSide(give, context);
  if ("problem" in given) return given;
  const got = resolveSide(get, context);
  if ("problem" in got) return got;
  const shared = got.rows.find(row =>
    given.rows.some(other => other.unit.index === row.unit.index)
  );
  if (shared) return problem(shared.unit.unit_symbol, "unit-on-both-sides");
  return { give: given.rows, get: got.rows };
}

function fillAmounts(
  amounts: { value: string; unit: string }[],
  context: ResolveContext
): SideFill {
  const rows: FilledAmount[] = [];
  for (const { value, unit: symbol } of amounts) {
    const unit = linkableUnit(symbol, context);
    if ("problem" in unit) return unit;
    if (rows.some(row => row.unit.index === unit.detail.index)) {
      return problem(symbol, "unit-repeated");
    }
    const amount = positiveDecimal(value);
    if (amount === null) return problem(`${value} ${symbol}`, "bad-number");
    if (amount.places > unit.precision) return problem(`${value} ${symbol}`, "too-many-decimals");
    rows.push({ amount: decimalText(amount), unit: unit.detail });
  }
  return { rows };
}

function fillPrice(side: Extract<Side, { kind: "price" }>, context: ResolveContext): SideFill {
  const unit = linkableUnit(side.unit, context);
  if ("problem" in unit) return unit;
  const price = positiveDecimal(side.value);
  if (price === null) return problem(`${side.value} ${side.currency}`, "bad-number");
  const { sheet } = context;
  if (!sheet) return problem(`${side.value} ${side.currency}`, "no-price-table");
  const age = context.nowMicros - sheet.timestamp;
  if (!(age <= MAX_SHEET_AGE_MICROSECONDS)) return problem(String(age), "price-table-too-old");

  // The sheet lookup trims, and folds case beyond ASCII, so alone it matches a code with
  // whitespace around it or a lookalike letter in it.
  const rateText = /^[A-Za-z]+$/.test(side.currency)
    ? getSheetRateText(sheet, side.currency)
    : null;
  if (rateText === null) return problem(side.currency, "currency-not-in-price-table");
  const rate = positiveDecimal(rateText);
  if (rate === null) return problem(side.currency, "bad-rate");
  const unitPriceText = sheet.entry.data[String(unit.detail.index)]?.current_price;
  if (unitPriceText === undefined) return problem(side.unit, "no-unit-price");
  const unitPrice = positiveDecimal(unitPriceText);
  if (unitPrice === null) return problem(side.unit, "bad-unit-price");

  const perUnit = {
    digits: rate.digits * unitPrice.digits,
    places: rate.places + unitPrice.places,
  };
  return {
    rows: [
      {
        amount: decimalText(divideRoundingUp(price, perUnit, unit.precision)),
        unit: unit.detail,
        price: {
          value: decimalText(price),
          currency: side.currency.toUpperCase(),
          rate: decimalText(perUnit),
          sheetTime: sheet.timestamp,
        },
      },
    ],
  };
}

function problem(value: string, reason: string): { problem: ValueProblem } {
  return { problem: { value, reason } };
}

/** Matching runs over every unit before the type check, so a symbol that names a rated unit
 * exactly never falls through to a monetary unit that differs from it only in letter case. */
function linkableUnit(
  symbol: string,
  { units, monetaryOnly }: ResolveContext
): { detail: UnitDetail; precision: number } | { problem: ValueProblem } {
  const folded = units.filter(unit => unit.unit_symbol.toLowerCase() === symbol.toLowerCase());
  const detail =
    units.find(unit => unit.unit_symbol === symbol) ??
    (folded.length === 1 ? folded[0] : undefined);
  if (!detail) return problem(symbol, folded.length > 1 ? "ambiguous-unit" : "unknown-unit");
  const type = detail.unit_type;
  if ("MonetaryUnit" in type) return { detail, precision: type.MonetaryUnit.precision };
  if (!("MeasurementUnit" in type)) return problem(symbol, "unit-not-linkable");
  if (monetaryOnly) return problem(symbol, "unit-not-monetary");
  return { detail, precision: type.MeasurementUnit.precision };
}

/** Trailing zeros after the point do not count as places. */
function positiveDecimal(text: unknown): Decimal | null {
  if (!isDecimalText(text)) return null;
  const [whole, written = ""] = text.split(".");
  const fraction = written.replace(/0+$/, "");
  const digits = BigInt(`${whole}${fraction}`);
  return digits > 0n ? { digits, places: fraction.length } : null;
}

function decimalText({ digits, places }: Decimal): string {
  const text = digits.toString().padStart(places + 1, "0");
  if (places === 0) return text;
  const split = text.length - places;
  return trimTrailingZeros(`${text.slice(0, split)}.${text.slice(split)}`);
}

/** Rounding up, so the payee gets at least the price. */
function divideRoundingUp(dividend: Decimal, divisor: Decimal, places: number): Decimal {
  const numerator = dividend.digits * 10n ** BigInt(divisor.places + places);
  const denominator = divisor.digits * 10n ** BigInt(dividend.places);
  const quotient = numerator / denominator;
  return { digits: numerator % denominator === 0n ? quotient : quotient + 1n, places };
}
