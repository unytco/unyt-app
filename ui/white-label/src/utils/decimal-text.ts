import type { AmountUnitData, Units } from "../types/transactions";
import { addDecimalStrings } from "./formatters";

const DECIMAL_TEXT = /^\d+(\.\d+)?$/;

/** A number field takes an exponent such as `1e3`, which the network does not read as an amount. */
export function isDecimalText(value: unknown): value is string {
  return typeof value === "string" && DECIMAL_TEXT.test(value);
}

/** Each row's text as it stands, so no float rounding reaches the network. */
export function signedAmounts(rows: readonly AmountUnitData[]): Units {
  const amounts: Units = {};
  for (const { amount, unit, type } of rows) {
    if (!unit) continue;
    const key = String(unit.index);
    const signed = type === "credit" ? amount : `-${amount}`;
    const earlier = amounts[key];
    amounts[key] = earlier === undefined ? signed : addDecimalStrings(earlier, signed);
  }
  return amounts;
}
