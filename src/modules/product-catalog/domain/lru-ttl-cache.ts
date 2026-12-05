/**
 * Bounded In-Memory LRU + TTL Cache (2026 Industry Standard).
 *
 * Uses JavaScript `Map` insertion order for O(1) recency tracking:
 * - On cache hit (not expired): refreshes recency via `delete` + `set`.
 * - On capacity overflow: evicts only the single least-recently-used entry
 *   (or expired entries first), preventing full-cache `.clear()` stampedes
 *   against PostgreSQL (SYNC-02 / CAT-15).
 */
export interface LruCacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

export class LruTtlCache<T> {
  private readonly store = new Map<string, LruCacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly nowProvider: () => number;

  constructor(maxEntries = 200, nowProvider: () => number = () => Date.now()) {
    if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
      throw new RangeError('maxEntries must be a positive integer');
    }
    this.maxEntries = maxEntries;
    this.nowProvider = nowProvider;
  }

  get size(): number {
    return this.store.size;
  }

  get(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;

    if (this.nowProvider() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }

    // Refresh recency (move to most-recently-used tail)
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlSeconds = 30): void {
    const now = this.nowProvider();
    const expiresAt = now + Math.max(0, ttlSeconds) * 1000;

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.evictExpiredOrOldest(now);
    }

    this.store.set(key, { value, expiresAt });
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  private evictExpiredOrOldest(now: number): void {
    // First opportunistically prune any expired entries from the head
    for (const [k, entry] of this.store.entries()) {
      if (now > entry.expiresAt) {
        this.store.delete(k);
        if (this.store.size < this.maxEntries) {
          return;
        }
      } else {
        // Only scan until capacity is freed; fallback to oldest entry below
        break;
      }
    }

    if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
  }
}
