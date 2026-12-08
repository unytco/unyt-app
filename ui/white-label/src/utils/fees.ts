/**
 * Every amount here is a decimal string scaled to BigInt, never a JS number: the DNA
 * computes the charge as an exact rational at zfuel's default precision, so float
 * math would disagree with what is committed.
 */

import type { Fraction, UnitFee } from "../types/global";
import type { UnitDetail } from "../types/lane";
import type { Units } from "../types/transactions";
import { getDecimalSeparator, trimTrailingZeros, unitSymbol } from "./formatters";

/** zfuel scales an amount to `Precision::DEFAULT` before multiplying by a Fraction. */
const FEE_PRECISION = 6;
const SCALE = 10n ** BigInt(FEE_PRECISION);

const PERCENT_DECIMALS = 4;

export const NO_UNIT_FEES = "No fee";

function parseScaled(value: string | null | undefined): bigint | null {
  const trimmed = (value ?? "").trim();
  const signed = /^[+-]/.test(trimmed);
  const digits = signed ? trimmed.slice(1) : trimmed;
  if (!/^\d*(\.\d*)?$/.test(digits) || digits === "" || digits === ".") return null;
  const [whole = "", fraction = ""] = digits.split(".");
  const padded = (fraction + "0".repeat(FEE_PRECISION)).slice(0, FEE_PRECISION);
  const scaled = BigInt(whole || "0") * SCALE + BigInt(padded);
  return trimmed.startsWith("-") ? -scaled : scaled;
}

function fromScaled(units: bigint): string {
  const negative = units < 0n;
  const abs = (negative ? -units : units).toString().padStart(FEE_PRECISION + 1, "0");
  const split = abs.length - FEE_PRECISION;
  const out = trimTrailingZeros(`${abs.slice(0, split)}.${abs.slice(split)}`);
  return negative ? `-${out}` : out;
}

/** Everything the global-definition validator refuses a percent for. */
function isUnusablePercent(percent: Fraction): boolean {
  return (
    !Number.isInteger(percent?.numerator) ||
    !Number.isInteger(percent?.denominator) ||
    percent.denominator <= 0 ||
    percent.numerator < 0 ||
    percent.numerator > percent.denominator
  );
}

/** An entry that cannot be priced: an unusable percent, or a cap `parseScaled`
 * answers null for. Callers fail toward charging rather than toward free, since a
 * negative cap left to run yields a negative fee and offers the whole balance. */
function isUnpriceable(fee: UnitFee): boolean {
  if (isUnusablePercent(fee.spender_pay_percent)) return true;
  if (fee.fee_cap === null || fee.fee_cap === undefined) return false;
  const cap = parseScaled(fee.fee_cap);
  return cap === null || cap < 0n;
}

function feeScaled(amountScaled: bigint, fee: UnitFee): bigint {
  const product = amountScaled * BigInt(fee.spender_pay_percent.numerator);
  const denominator = BigInt(fee.spender_pay_percent.denominator);
  const quotient = product / denominator;
  const remainder = product % denominator;
  // Mirrors `ZFuel * Fraction`, which rounds away from zero on any remainder.
  const charged = remainder === 0n ? quotient : remainder > 0n ? quotient + 1n : quotient - 1n;
  const cap = parseScaled(fee.fee_cap);
  return cap !== null && charged > cap ? cap : charged;
}

/** The fee collector is exempt on every unit too, but by the collection agreement's
 * authorized executor rather than by anything the entry carries. Reading that would
 * cost a fetch, and leaving it out only ever under-offers that one agent. */
export function unitFeeFor(
  unitFees: UnitFee[] | undefined,
  unitIndex: number,
  agent: string | null
): UnitFee | null {
  const fee = unitFees?.find(entry => entry.unit_index === unitIndex);
  if (!fee) return null;
  if (agent && fee.exempt_agents?.includes(agent)) return null;
  return fee;
}

export function feeForAmount(amount: string, fee: UnitFee): string {
  const amountScaled = parseScaled(amount);
  if (amountScaled === null || amountScaled <= 0n) return "0";
  if (isUnpriceable(fee)) return fromScaled(amountScaled);
  return fromScaled(feeScaled(amountScaled, fee));
}

/**
 * Binary search rather than a closed form, which the cap would not survive once it
 * flattens the fee.
 *
 * `precision` is the unit's own: an amount carrying more decimals than its unit
 * defines is refused where it is spent.
 */
export function maxSpendableWithFee(total: string, fee: UnitFee, precision?: number): string {
  const totalScaled = parseScaled(total);
  if (totalScaled === null || totalScaled <= 0n) return "0";
  if (isUnpriceable(fee)) return "0";

  let low = 0n;
  let high = totalScaled;
  while (low < high) {
    const mid = (low + high + 1n) / 2n;
    if (mid + feeScaled(mid, fee) <= totalScaled) low = mid;
    else high = mid - 1n;
  }
  const step = stepFor(precision);
  return fromScaled((low / step) * step);
}

function stepFor(precision: number | undefined): bigint {
  if (precision === undefined || !Number.isInteger(precision) || precision >= FEE_PRECISION) {
    return 1n;
  }
  return 10n ** BigInt(FEE_PRECISION - Math.max(0, precision));
}

/** Display only: truncated to four decimals, where the rational is exact. */
export function formatFeePercent(percent: Fraction): string {
  if (isUnusablePercent(percent)) return `${percent?.numerator}/${percent?.denominator}`;
  const scale = 10n ** BigInt(PERCENT_DECIMALS);
  const scaled = (BigInt(percent.numerator) * 100n * scale) / BigInt(percent.denominator);
  const whole = scaled / scale;
  const fraction = (scaled % scale).toString().padStart(PERCENT_DECIMALS, "0").replace(/0+$/, "");
  return fraction ? `${whole}${getDecimalSeparator()}${fraction}` : `${whole}`;
}

export function describeUnitFees(
  unitFees: UnitFee[] | undefined,
  units: UnitDetail[] | undefined
): string[] {
  return (unitFees ?? []).map(fee => {
    const cap = fee.fee_cap ? `, capped at ${fee.fee_cap}` : "";
    const percent = formatFeePercent(fee.spender_pay_percent);
    return `${unitSymbol(units, fee.unit_index)}: ${percent}%${cap}, collected at ${fee.fee_trigger}`;
  });
}

/** A ledger from a conductor still on the predecessor DNA answers one ZFuel string
 * rather than a map. Reading that as one would yield an amount per character. */
function asFeeMap(fees: Units | undefined): Units | null {
  if (fees === undefined) return {};
  if (typeof fees !== "object" || fees === null || Array.isArray(fees)) {
    console.error("fees_owed is not a map of unit to amount:", fees);
    return null;
  }
  return fees;
}

/** The DNA keeps the map free of zero entries, so an empty map is owing nothing. */
export function formatFeesOwed(
  fees: Units | undefined,
  symbolFor: (unitIndex: string) => string
): string {
  const map = asFeeMap(fees);
  if (map === null) return "0";
  const entries = Object.entries(map);
  if (entries.length === 0) return "0";
  return entries
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([unitIndex, amount]) => `${symbolFor(unitIndex)} ${amount}`)
    .join("; ");
}

/** The units a fee names, in unit-index order. The map carries no zero entries, so
 * one is a fee that was never charged. */
export function feeEntries(fee: Units | undefined): [string, string][] {
  return (Object.entries(fee ?? {}) as [string, string][])
    .filter(([, amount]) => amount && Number.parseFloat(amount) !== 0)
    .sort((a, b) => Number.parseInt(a[0], 10) - Number.parseInt(b[0], 10));
}

/** What this amount would be charged on this unit, or null when it is charged
 * nothing. Display only: the DNA prices what it commits. */
export function chargeOn(
  unitFees: UnitFee[] | undefined,
  unitIndex: number,
  amount: string,
  agent: string | null
): string | null {
  const fee = unitFeeFor(unitFees, unitIndex, agent);
  if (!fee) return null;
  const charged = feeForAmount(amount, fee);
  return charged === "0" ? null : charged;
}

export function feeOwedForUnit(fees: Units | undefined, unitIndex: string): string | null {
  const owed = asFeeMap(fees)?.[unitIndex];
  if (!owed || Number.parseFloat(owed) === 0) return null;
  return owed;
}
