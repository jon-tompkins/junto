// Refresh order for the technicals cron. Pure so it can be tested.
//
// A name that returns no bars never gets its updated_at bumped, so plain "stalest first"
// parks every dead symbol at the head of the queue forever. Each lookup that fails burns
// up to ~22s of timeouts, so ~280 dead names were enough to eat the whole 240s budget
// every run from Dec 17 on, and ~1.5k live names stopped refreshing.
//
// Order instead:
//   0. benchmarks (market/sector/industry ETFs)
//   1. names that refresh normally (updated within CHRONIC_LAG of the median name),
//      stalest first
//   2. the tail: never-written names, then names that keep failing. Never-written names
//      rotate daily so the same dead symbols don't always go first and new names still
//      get a turn.

export const CHRONIC_LAG_MS = 2 * 864e5;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  // murmur3 finalizer: plain FNV barely reorders when only the day changes.
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export function refreshOrder(
  tickers: string[],
  updatedAt: (t: string) => string | null | undefined,
  isBenchmark: (t: string) => boolean,
  day: string = new Date().toISOString().slice(0, 10),
): string[] {
  const times = tickers
    .filter((t) => !isBenchmark(t))
    .map((t) => updatedAt(t))
    .filter((u): u is string => !!u)
    .map((u) => new Date(u).getTime())
    .sort((a, b) => a - b);
  const median = times.length ? times[Math.floor(times.length / 2)] : 0;

  const tier = (t: string) => {
    if (isBenchmark(t)) return 0;
    const u = updatedAt(t);
    if (!u) return 2;
    return new Date(u).getTime() < median - CHRONIC_LAG_MS ? 3 : 1;
  };
  return tickers
    .map((t) => ({ t, k: tier(t), u: updatedAt(t) ?? '' }))
    .sort((a, b) => {
      if (a.k !== b.k) return a.k - b.k;
      if (a.k === 2) return hash(day + a.t) - hash(day + b.t);
      return a.u.localeCompare(b.u);
    })
    .map((x) => x.t);
}
