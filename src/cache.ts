interface CacheEntry {
  data: Record<string, unknown>[];
  expiresAt: number;
}

const DEFAULT_TTL_MS = 60_000;
const MAX_ENTRIES = 100;

export class QueryCache {
  private store = new Map<string, CacheEntry>();
  private ttlMs: number;

  constructor(ttlMs: number = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  get(query: string): Record<string, unknown>[] | null {
    const entry = this.store.get(query);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.store.delete(query);
      return null;
    }

    return entry.data;
  }

  set(query: string, data: Record<string, unknown>[]): void {
    if (this.store.size >= MAX_ENTRIES) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(query, {
      data,
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }

  stats(): { entries: number; maxEntries: number; ttlMs: number } {
    return {
      entries: this.store.size,
      maxEntries: MAX_ENTRIES,
      ttlMs: this.ttlMs,
    };
  }
}
