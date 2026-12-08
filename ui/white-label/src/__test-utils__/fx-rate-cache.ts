import { __resetFxRateState } from "../services/fx-rates-service";

const CACHE_KEY = "unyt_fx_rate_pair_cache";

/**
 * Puts one rate in the store the FX service reads, stamped at `savedAt` so a test can decide how
 * old it is, and drops whatever the service already held in memory.
 */
export function seedFxRate(pair: string, rate: number, savedAt: number = Date.now()): void {
  localStorage.setItem(CACHE_KEY, JSON.stringify({ [pair]: { rate, savedAt } }));
  __resetFxRateState();
}
