/**
 * Generic TTL cache with in-flight deduplication and stale-write prevention.
 *
 * Replaces the repeated pattern of:
 *   _cache Map + _inFlight Map + _cacheGen counter + invalidateXCache() + LRU eviction
 * found across transaction-service, agreement-service, code-template-service,
 * global-definition-service, and lane-service.
 */
export class TTLCache<T> {
  private _cache = new Map<string, { data: T; fetchedAt: number }>();
  private _inFlight = new Map<string, Promise<T>>();
  private _gen = 0;

  constructor(
    private readonly _ttlMs: number,
    private readonly _cap?: number
  ) {}

  /** Current generation counter. Callers snapshot this before a fetch. */
  get gen(): number {
    return this._gen;
  }

  /** Return cached value if present and not expired. Promotes entry for LRU. */
  get(key: string): T | undefined {
    const entry = this._cache.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.fetchedAt >= this._ttlMs) {
      this._cache.delete(key);
      return undefined;
    }
    // LRU promotion: delete + re-insert moves entry to end of iteration order
    this._cache.delete(key);
    this._cache.set(key, entry);
    return entry.data;
  }

  /** Return in-flight promise for deduplication, or undefined. */
  getInFlight(key: string): Promise<T> | undefined {
    return this._inFlight.get(key);
  }

  /**
   * Store a fetched value. Skipped if `genSnapshot` differs from current gen
   * (meaning an invalidation occurred while the fetch was in flight).
   * Evicts oldest entries when cap is exceeded.
   */
  set(key: string, data: T, genSnapshot: number): void {
    if (this._gen !== genSnapshot) return;
    this._cache.set(key, { data, fetchedAt: Date.now() });
    if (this._cap != null && this._cache.size > this._cap) {
      const oldest = this._cache.keys().next().value;
      if (oldest) this._cache.delete(oldest);
    }
  }

  /** Register an in-flight promise for dedup. Caller must call `deleteInFlight` in `.finally()`. */
  setInFlight(key: string, promise: Promise<T>): void {
    this._inFlight.set(key, promise);
  }

  /** Remove an in-flight promise (call from `.finally()`). */
  deleteInFlight(key: string): void {
    this._inFlight.delete(key);
  }

  /**
   * Invalidate one key or all entries. Bumps the generation counter
   * and clears matching in-flight promises to prevent stale writes.
   */
  invalidate(key?: string): void {
    this._gen++;
    if (key != null) {
      this._cache.delete(key);
      this._inFlight.delete(key);
    } else {
      this._cache.clear();
      this._inFlight.clear();
    }
  }

  /**
   * Invalidate entries whose keys start with a given prefix.
   * Useful for services that share one _inFlight map across multiple cache namespaces.
   */
  invalidateByPrefix(prefix: string): void {
    this._gen++;
    for (const key of [...this._cache.keys()]) {
      if (key.startsWith(prefix)) this._cache.delete(key);
    }
    for (const key of [...this._inFlight.keys()]) {
      if (key.startsWith(prefix)) this._inFlight.delete(key);
    }
  }
}
