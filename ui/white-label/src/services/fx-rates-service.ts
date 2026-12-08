/**
 * Pair-based fallback FX rates, used only when the conversion sheet's forex data is missing a
 * selected currency.
 */

const CACHE_KEY = "unyt_fx_rate_pair_cache";
const TTL_MS = 24 * 60 * 60 * 1000;
/** A floor under the gap between two attempts at a pair, not a schedule: a render asks. */
const MIN_RETRY_GAP_MS = 60_000;

/**
 * A rate carries the moment it was stored, because one timestamp over the whole map would let a
 * write for any pair extend the life of every other one in it.
 */
type PairRate = { readonly rate: number; readonly savedAt: number };
type PairRateMap = Record<string, PairRate>;

let memoryCache: PairRateMap | null = null;
const inFlight = new Map<string, Promise<unknown>>();
const lastAttemptAt = new Map<string, number>();

function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

const ISO_CODE_RE = /^[A-Z]{3}$/;

/**
 * Frankfurter accepts only ISO 4217 alpha codes, so a display glyph like "$" or a name like
 * "US Dollar" must never reach it.
 */
export function isIsoCurrencyCode(code: string | null | undefined): boolean {
  return code != null && ISO_CODE_RE.test(normalizeCode(code));
}

/**
 * ISO code of a conversion-sheet reference unit. The pricing oracle always emits that unit as USD
 * but carries only its display glyph "$" on chain (pricing_oracle/src/output.rs), never a code, so
 * a real 3-letter code passes through and anything else resolves to "USD", the oracle's
 * definitional reference. An arbitrary glyph is deliberately never guessed at: "$" is ambiguous
 * across USD, CAD and AUD.
 */
export function referenceUnitCode(referenceUnit?: { symbol?: string | null } | null): string {
  const raw = normalizeCode(referenceUnit?.symbol ?? "");
  return isIsoCurrencyCode(raw) ? raw : "USD";
}

function pairKey(from: string, to: string): string {
  return `${normalizeCode(from)}->${normalizeCode(to)}`;
}

function usableRate(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function storedRate(value: unknown): PairRate | null {
  const entry = value as Partial<PairRate> | null;
  const rate = usableRate(entry?.rate);
  const savedAt = entry?.savedAt;
  if (rate == null || typeof savedAt !== "number" || !Number.isFinite(savedAt)) return null;
  return { rate, savedAt };
}

function loadFromStorage(): PairRateMap {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) return {};
    const loaded: PairRateMap = {};
    for (const [pair, value] of Object.entries(parsed)) {
      const entry = storedRate(value);
      if (entry) loaded[pair] = entry;
    }
    return loaded;
  } catch {
    return {};
  }
}

function retainRates(rates: PairRateMap): void {
  memoryCache = rates;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(rates));
  } catch {
    // Ignore storage failures.
  }
}

function getCache(): PairRateMap {
  memoryCache ??= loadFromStorage();
  return memoryCache;
}

export function getCachedFxRate(from: string, to: string): number | null {
  const fromCode = normalizeCode(from);
  const toCode = normalizeCode(to);
  if (!fromCode || !toCode) return null;
  if (fromCode === toCode) return 1;
  // Only ISO codes are ever cached (fetchFxRate rejects non-ISO), so a glyph like "$" can never
  // hit; bail explicitly to keep both entry points uniform.
  if (!isIsoCurrencyCode(fromCode) || !isIsoCurrencyCode(toCode)) return null;

  const entry = getCache()[pairKey(fromCode, toCode)];
  if (!entry) return null;
  // A rate stamped in the future came from a device clock that has since been corrected, and is no
  // more current than an expired one.
  const age = Date.now() - entry.savedAt;
  return age >= 0 && age <= TTL_MS ? entry.rate : null;
}

export async function fetchFxRate(from: string, to: string): Promise<number | null> {
  const fromCode = normalizeCode(from);
  const toCode = normalizeCode(to);
  if (!fromCode || !toCode) return null;
  if (fromCode === toCode) return 1;
  // Frankfurter only understands ISO codes. A display glyph ("$") or name would 404, so degrade
  // gracefully (no request, no console spam) rather than firing a doomed fetch. Callers should
  // pass referenceUnitCode(...) for sheet references.
  if (!isIsoCurrencyCode(fromCode) || !isIsoCurrencyCode(toCode)) return null;

  const url = `https://api.frankfurter.dev/v1/latest?from=${encodeURIComponent(fromCode)}&to=${encodeURIComponent(toCode)}`;

  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`FX API ${response.status}`);
    const payload = (await response.json()) as { rates?: Record<string, number> };
    const rate = payload?.rates?.[toCode];
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
      throw new Error("Invalid FX rate");
    }

    const cache = getCache();
    cache[pairKey(fromCode, toCode)] = { rate, savedAt: Date.now() };
    retainRates(cache);
    return rate;
  } catch (error) {
    console.warn(`FX fallback rate fetch failed (${fromCode}->${toCode}):`, error);
    return getCachedFxRate(fromCode, toCode);
  }
}

/**
 * The guarded way to ask for a rate the conversion sheet cannot supply. A render is what asks and
 * the answer is what drives the next render, so a pair is held whatever the attempt returned: a
 * pair the API refuses would otherwise be asked for again as fast as it answers. The clock is
 * monotonic because a device clock correction would otherwise read as a wait already served.
 *
 * The memory is the module's rather than a caller's, so callers arriving while a request is in
 * flight share it and are all told when it settles. A caller arriving during the gap that follows
 * is told nothing: it has no rate to show either way, and its next render asks again.
 */
export function requestFallbackRate(from: string, to: string, onSettled: () => void): void {
  const fromCode = normalizeCode(from);
  const toCode = normalizeCode(to);
  if (fromCode === toCode) return;
  if (!isIsoCurrencyCode(fromCode) || !isIsoCurrencyCode(toCode)) return;
  if (getCachedFxRate(fromCode, toCode) != null) return;

  const key = pairKey(fromCode, toCode);
  const pending = inFlight.get(key);
  if (pending) {
    void pending.finally(onSettled);
    return;
  }

  const attemptedAt = lastAttemptAt.get(key);
  if (attemptedAt != null && performance.now() - attemptedAt < MIN_RETRY_GAP_MS) return;

  lastAttemptAt.set(key, performance.now());
  // fetchFxRate classifies every failure and resolves, so this catches only a caller that broke the
  // signature. The shared promise above depends on it never rejecting.
  const attempt = fetchFxRate(fromCode, toCode).catch(error =>
    console.error(`The fallback rate request itself failed (${key}):`, error)
  );
  inFlight.set(key, attempt);
  void attempt.finally(() => {
    inFlight.delete(key);
    onSettled();
  });
}

/** In-memory state outlives one test; this drops it, leaving whatever storage holds. */
export function __resetFxRateState(): void {
  memoryCache = null;
  inFlight.clear();
  lastAttemptAt.clear();
}
