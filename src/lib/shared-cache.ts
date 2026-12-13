import { unstable_cache } from 'next/cache';

// Read-mostly aggregates (hit rates, the ticker universe) take 6-10s to build from a full
// scan. Two layers keep the MCP and public feeds fast:
//   1. Next's data cache (shared across Vercel instances, stale-while-revalidate), so a cold
//      lambda doesn't pay the scan. Values must be JSON and stay under the 2MB entry cap.
//   2. A per-instance memo in front of it, so a burst of calls on one warm instance doesn't
//      even round-trip the data cache.
// Outside a Next request (scripts, tests, crons run via tsx) unstable_cache has no
// incrementalCache and throws; we fall back to calling the loader directly.

type Memo<T> = { at: number; value: Promise<T> };

export function sharedCache<T>(key: string, ttlSeconds: number, load: () => Promise<T>): () => Promise<T> {
  const cached = unstable_cache(load, [key], { revalidate: ttlSeconds, tags: [key] });
  let memo: Memo<T> | null = null;
  const viaDataCache = async (): Promise<T> => {
    try {
      return await cached();
    } catch (e) {
      if (e instanceof Error && /incrementalCache missing/.test(e.message)) return load();
      throw e;
    }
  };
  return () => {
    if (!memo || Date.now() - memo.at > ttlSeconds * 1000) {
      const value = viaDataCache();
      const entry: Memo<T> = { at: Date.now(), value };
      memo = entry;
      value.catch(() => {
        if (memo === entry) memo = null;
      });
    }
    return memo.value;
  };
}

// Same two layers, for loaders that take one string argument (a ticker, a handle).
// The argument is part of the data-cache key, and the per-instance memo is a small
// bounded map so a crawler walking every ticker can't grow it without limit.
const MAX_MEMO_KEYS = 500;

export function sharedCacheByArg<T>(
  key: string,
  ttlSeconds: number,
  load: (arg: string) => Promise<T>,
): (arg: string) => Promise<T> {
  const cached = unstable_cache(load, [key], { revalidate: ttlSeconds, tags: [key] });
  const memo = new Map<string, Memo<T>>();
  const viaDataCache = async (arg: string): Promise<T> => {
    try {
      return await cached(arg);
    } catch (e) {
      if (e instanceof Error && /incrementalCache missing/.test(e.message)) return load(arg);
      throw e;
    }
  };
  return (arg: string) => {
    const hit = memo.get(arg);
    if (hit && Date.now() - hit.at <= ttlSeconds * 1000) return hit.value;
    if (memo.size >= MAX_MEMO_KEYS) {
      const oldest = memo.keys().next().value;
      if (oldest !== undefined) memo.delete(oldest);
    }
    const value = viaDataCache(arg);
    const entry: Memo<T> = { at: Date.now(), value };
    memo.delete(arg);
    memo.set(arg, entry);
    value.catch(() => {
      if (memo.get(arg) === entry) memo.delete(arg);
    });
    return value;
  };
}
