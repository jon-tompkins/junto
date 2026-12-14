/**
 * Per-handle since_time for the scheduled Apify pull.
 *
 * Apify bills per tweet returned, so a fixed 2h look-back on a 30-60 min cadence
 * paid for most tweets two to four times. Each handle now resumes from the start
 * of the last run that was collected for it, minus a small overlap for tweets X
 * search indexes late. A failed or still-pending run does not move the mark, so
 * the next pull reaches back over the gap on its own.
 */
export interface PullRun {
  started_at: string;
  error: string | null;
  handle_source_map: Record<string, string>;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Re-read this much before the previous run's start, for late-indexed tweets. */
export const PULL_OVERLAP_MS = 15 * MIN;
/** Look-back after a run that completed with a note: handles failed to store, or a near-empty result. */
export const PARTIAL_RETRY_MS = 2 * HOUR;
/** Outage catch-up never reaches back further than this. */
export const MAX_LOOKBACK_MS = 48 * HOUR;
/** Look-back for a source that has never been pulled. */
export const FIRST_PULL_LOOKBACK_MS = 7 * 24 * HOUR;

const clean = (h: string) => h.replace('@', '').toLowerCase();

/**
 * @param runs completed runs started within MAX_LOOKBACK_MS, any order
 * @returns ISO since date keyed by lowercase handle without "@"
 */
export function pullSinceByHandle(
  sources: { handle_or_url: string; updated_at?: string | null }[],
  runs: PullRun[],
  now = Date.now(),
): Record<string, string> {
  const good = new Map<string, number>();
  const partial = new Map<string, number>();
  for (const run of runs) {
    const started = new Date(run.started_at).getTime();
    if (!Number.isFinite(started)) continue;
    const into = run.error ? partial : good;
    for (const h of Object.keys(run.handle_source_map ?? {})) {
      const key = clean(h);
      into.set(key, Math.max(into.get(key) ?? 0, started));
    }
  }

  const floor = now - MAX_LOOKBACK_MS;
  const out: Record<string, string> = {};
  for (const s of sources) {
    const key = clean(s.handle_or_url);
    const lastGood = good.get(key) ?? 0;
    const lastPartial = partial.get(key) ?? 0;
    let since: number;
    if (!s.updated_at && !lastGood && !lastPartial) {
      since = now - FIRST_PULL_LOOKBACK_MS;
    } else {
      since = Math.max(floor, lastGood - PULL_OVERLAP_MS);
      // We don't know which handles a partial run lost. Retry over a bounded
      // window so one permanently failing handle can't grow everyone's to 48h.
      if (lastPartial > lastGood) {
        since = Math.max(since, Math.min(now - PARTIAL_RETRY_MS, lastPartial - PULL_OVERLAP_MS));
      }
    }
    out[key] = new Date(since).toISOString();
  }
  return out;
}
