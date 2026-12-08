import type { ConversionSheetExt } from "../types/conversion";
import { referenceUnitCode, requestFallbackRate } from "../services/fx-rates-service";

export interface ReferenceCurrencyOption {
  code: string;
  name: string;
  source: "sheet" | "fallback";
}

export interface ReferenceCurrencyState {
  options: ReferenceCurrencyOption[];
  editable: boolean;
  source: "sheet" | "fallback-usd";
}

function normalizeCode(code: string | undefined | null): string {
  return (code ?? "").trim().toUpperCase();
}

export function buildReferenceCurrencyState(
  sheet: ConversionSheetExt | null,
  selectedCode: string
): ReferenceCurrencyState {
  if (!sheet?.entry?.reference_unit) {
    return {
      options: [{ code: "USD", name: "US Dollar", source: "fallback" }],
      editable: false,
      source: "fallback-usd",
    };
  }

  const normalizedSelected = normalizeCode(selectedCode) || "USD";
  const seen = new Set<string>();
  const options: ReferenceCurrencyOption[] = [];

  // The on-chain reference unit carries a display glyph ("$"), never an ISO code;
  // resolve it to a real code so it dedupes against the listed fiats below (a raw
  // "$" would never match "USD", emitting a duplicate "USD (API fallback)" option).
  const refCode = referenceUnitCode(sheet.entry.reference_unit);
  const refName = sheet.entry.reference_unit.name || refCode;
  seen.add(refCode);
  options.push({ code: refCode, name: refName, source: "sheet" });

  for (const rate of sheet.entry.forex_rates ?? []) {
    const code = normalizeCode(rate.symbol);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    options.push({
      code,
      name: rate.name || code,
      source: "sheet",
    });
  }

  if (!seen.has(normalizedSelected)) {
    options.push({
      code: normalizedSelected,
      name: `${normalizedSelected} (API fallback)`,
      source: "fallback",
    });
  }

  return { options, editable: true, source: "sheet" };
}

export function getSheetRateText(
  sheet: ConversionSheetExt | null,
  targetCode: string
): string | null {
  if (!sheet?.entry?.reference_unit) return null;
  const normalizedTarget = normalizeCode(targetCode);
  if (!normalizedTarget) return null;

  const referenceCode = referenceUnitCode(sheet.entry.reference_unit);
  if (normalizedTarget === referenceCode) return "1";

  const match = (sheet.entry.forex_rates ?? []).find(
    rate => normalizeCode(rate.symbol) === normalizedTarget
  );
  return match ? match.rate : null;
}

export function getSheetRateToCurrency(
  sheet: ConversionSheetExt | null,
  targetCode: string
): number | null {
  const rate = getSheetRateText(sheet, targetCode);
  if (rate === null) return null;
  const parsed = Number.parseFloat(rate);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * The sheet-shaped way in: a rate is asked for only when the sheet cannot answer, and
 * `requestFallbackRate` decides whether a request goes out at all. `getSheetRateToCurrency` throws
 * on a sheet it cannot read, so a caller that must not lose its render reads the sheet itself and
 * calls `requestFallbackRate` directly, as ledger-status does.
 */
export function requestFallbackRateForSheet(
  sheet: ConversionSheetExt | null,
  targetCode: string,
  onSettled: () => void
): void {
  if (!sheet?.entry?.reference_unit) return;
  if (getSheetRateToCurrency(sheet, targetCode) != null) return;
  requestFallbackRate(referenceUnitCode(sheet.entry.reference_unit), targetCode, onSettled);
}

export function convertFromSheetReference(
  valueInSheetReference: number,
  sheet: ConversionSheetExt | null,
  targetCode: string
): number | null {
  const rate = getSheetRateToCurrency(sheet, targetCode);
  if (rate == null) return null;
  return valueInSheetReference * rate;
}

export function getCurrencyDisplayName(sheet: ConversionSheetExt | null, code: string): string {
  if (!sheet?.entry?.reference_unit) return code;
  const normalizedCode = normalizeCode(code);
  const refCode = referenceUnitCode(sheet.entry.reference_unit);
  if (normalizedCode === refCode) return sheet.entry.reference_unit.name || normalizedCode;
  const match = (sheet.entry.forex_rates ?? []).find(
    rate => normalizeCode(rate.symbol) === normalizedCode
  );
  return match?.name || normalizedCode;
}
