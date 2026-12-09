// Connector (issue #174, M2) — get_tickers: the get_ticker view for up to 50 names in one
// round trip, plus caller-score context and a narrative trend per name.
//
// Batched: a fixed number of queries regardless of how many tickers (no N+1). The two
// expensive aggregates (ticker universe, source hit rates) come from the shared data cache.
//
// PRIVACY: tickers only (see changes.ts). Arguments are logged as a count by the guard;
// nothing per-caller is stored. No trading imports.
import { getSupabase } from '@/lib/db/client';
import { canonicalTicker, tickerIlikeFilter, tickerMatchPatterns } from '@/lib/instruments';
import { isEquityDespiteCrypto } from '@/lib/prices';
import { getCachedSourceHitRates, type SourceHitRateRow } from '@/lib/leaderboard';
import { LIVE_DAYS, getTickerRows } from '@/lib/public-feed/tickers';
import { PHASES } from '@/lib/technicals/phase';
import { buildVoices, compact, type LivePosition, type Voice } from './ticker-view';

export const DEFAULT_VOICES_PER_TICKER = 5;
export const TREND_WEEKS = 8;
/** get_ticker reads at most this many live rows per name; the batch matches it. */
const ROWS_PER_TICKER = 200;
const RELIABLE_MIN_SCORED = 5;
const RELIABLE_TOP_N = 5;
/** Response budget. Voice lists shrink (never counts or trend) until the payload fits. */
export const MAX_RESPONSE_BYTES = 200_000;
const PAGE = 1000;
const MAX_PAGES = 15;

const DAY = 864e5;

async function pages<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message?: string } | null }>, where: string): Promise<T[]> {
  const out: T[] = [];
  for (let p = 0; p < MAX_PAGES; p++) {
    const { data, error } = await q(p * PAGE, p * PAGE + PAGE - 1);
    if (error) throw new Error(`get_tickers ${where}: ${error.message ?? 'db error'}`);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/** Week buckets ending now: index 0 = most recent 7 days. */
export function weekIndex(iso: string | null | undefined, now: number): number {
  if (!iso) return -1;
  const t = Date.parse(iso);
  if (!Number.isFinite(t) || t > now) return -1;
  const i = Math.floor((now - t) / (7 * DAY));
  return i < TREND_WEEKS ? i : -1;
}

/** Phase turns inside the window, from the stored daily phase series (index into PHASES). */
export function phaseTimeline(d: string[] | null | undefined, p: Array<number | null> | null | undefined, fromDay: string): Array<{ phase: string; from: string }> {
  if (!Array.isArray(d) || !Array.isArray(p)) return [];
  const out: Array<{ phase: string; from: string }> = [];
  let before: number | null = null; // phase in force when the window opens
  for (let i = 0; i < d.length; i++) {
    const idx = p[i];
    if (idx == null || !PHASES[idx]) continue;
    if (d[i] < fromDay) { before = idx; continue; }
    const last = out.length ? out[out.length - 1].phase : null;
    if (last == null) {
      if (before != null && before !== idx && d[i] > fromDay) out.push({ phase: PHASES[before], from: fromDay });
      out.push({ phase: PHASES[idx], from: before === idx ? fromDay : d[i] });
    } else if (PHASES[idx] !== last) {
      out.push({ phase: PHASES[idx], from: d[i] });
    }
  }
  if (out.length === 0 && before != null) out.push({ phase: PHASES[before], from: fromDay });
  return out;
}

function reliableVoices(voices: Voice[], records: Map<string, SourceHitRateRow>, handleToId: Map<string, string>) {
  return voices
    .filter((v) => v.scored_calls >= RELIABLE_MIN_SCORED && v.hit_rate != null)
    .map((v) => ({ v, w: records.get(handleToId.get(v.handle) ?? '')?.wilson_score ?? 0 }))
    .sort((a, b) => Number(b.v.smart_money) - Number(a.v.smart_money) || b.w - a.w)
    .slice(0, RELIABLE_TOP_N)
    .map(({ v }) => ({ handle: v.handle, stance: v.stance, smart_money: v.smart_money, hit_rate: v.hit_rate, scored_calls: v.scored_calls, avg_alpha_pct: v.avg_alpha_pct }));
}

export async function getTickers(args: { tickers?: string[]; voices_per_ticker?: number }) {
  const requested = Array.isArray(args.tickers) ? args.tickers : [];
  if (!requested.length) throw new Error('tickers is required');
  const perTicker = Math.min(Math.max(Number.isInteger(args.voices_per_ticker) ? Number(args.voices_per_ticker) : DEFAULT_VOICES_PER_TICKER, 0), 25);
  const now = Date.now();

  // Requested spelling -> canonical key, and every stored spelling (lowercased) -> key.
  const keys: string[] = [];
  const keyOfSpelling = new Map<string, string>();
  const filters: string[] = [];
  for (const r of requested) {
    const key = canonicalTicker(r);
    const pats = tickerMatchPatterns(r);
    const f = tickerIlikeFilter(r);
    if (!key || !pats || !f || keys.includes(key)) continue;
    keys.push(key);
    filters.push(f);
    for (const s of pats) keyOfSpelling.set(s.toLowerCase(), key);
  }
  if (!keys.length) throw new Error('no valid tickers');
  const keyOf = (stored: string | null | undefined) => keyOfSpelling.get(String(stored ?? '').toLowerCase()) ?? keyOfSpelling.get(canonicalTicker(String(stored ?? '')).toLowerCase());
  const anyTicker = filters.join(',');

  const sb = getSupabase();
  const liveCut = new Date(now - LIVE_DAYS * DAY).toISOString().slice(0, 10);
  const trendCut = new Date(now - TREND_WEEKS * 7 * DAY).toISOString();
  const trendDay = trendCut.slice(0, 10);

  const [rows, hits, live, opened, closed, seriesRes] = await Promise.all([
    getTickerRows(),
    getCachedSourceHitRates(20).catch(() => [] as SourceHitRateRow[]),
    pages<LivePosition & { ticker: string }>(
      (a, b) =>
        sb.from('source_positions')
          .select('source_id, ticker, stance, since, last_mentioned, conviction, mentions, note, mark_return_pct')
          .or(anyTicker)
          .gte('last_mentioned', liveCut)
          .order('last_mentioned', { ascending: false })
          .order('source_id')
          .order('ticker')
          .range(a, b),
      'live positions',
    ),
    pages<{ source_id: string; ticker: string; since: string | null }>(
      (a, b) => sb.from('source_positions').select('source_id, ticker, since').or(anyTicker).gte('since', trendDay).order('since').order('source_id').order('ticker').range(a, b),
      'opened calls',
    ),
    pages<{ source_id: string; ticker: string; exit_date: string | null }>(
      (a, b) => sb.from('source_call_outcomes').select('source_id, ticker, exit_date').or(anyTicker).gte('exit_date', trendCut).order('exit_date').order('source_id').order('ticker').range(a, b),
      'closed calls',
    ),
    sb.from('ticker_technicals').select('ticker, d:series->d, p:series->p').in('ticker', keys),
  ]);
  if (seriesRes.error) throw new Error(`get_tickers series: ${seriesRes.error.message}`);

  // source_positions / outcomes have no FK to sources: one lookup for every id we touched.
  const ids = [...new Set([...live, ...opened, ...closed].map((p) => p.source_id))];
  const srcMap = new Map<string, { handle_or_url?: string | null; is_reporter?: boolean | null }>();
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await sb.from('sources').select('id, handle_or_url, is_reporter').in('id', ids.slice(i, i + 300));
    if (error) throw new Error(`get_tickers sources: ${error.message}`);
    for (const s of (data ?? []) as any[]) srcMap.set(s.id, s);
  }
  const isWire = (id: string) => !!srcMap.get(id)?.is_reporter;
  const handleToId = new Map<string, string>();
  for (const [id, s] of srcMap) handleToId.set(String(s.handle_or_url ?? '').replace(/^@/, ''), id);

  const records = new Map(hits.map((h) => [h.source_id, h]));
  const rowByTicker = new Map(rows.map((r) => [r.ticker, r]));
  const seriesBy = new Map(((seriesRes.data ?? []) as any[]).map((s) => [s.ticker, s]));

  const group = <T extends { ticker: string }>(xs: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of xs) {
      const k = keyOf(x.ticker);
      if (!k) continue;
      const list = m.get(k) ?? [];
      list.push(x);
      m.set(k, list);
    }
    return m;
  };
  const liveBy = group(live), openedBy = group(opened), closedBy = group(closed);

  const results = keys.map((t) => {
    const row = rowByTicker.get(t);
    const tickerRows = (liveBy.get(t) ?? []).slice(0, ROWS_PER_TICKER);
    const { voices, wire } = buildVoices(t, tickerRows, srcMap, records);
    const web = `https://www.myjunto.xyz/tickers/${encodeURIComponent(t)}`;
    if (!row && !voices.length) return { ticker: t, found: false as const, web };

    // Narrative trend: phase turns, calls opened/closed per week (non-wire voices), mention velocity.
    const weeks = Array.from({ length: TREND_WEEKS }, (_, i) => ({ week_start: new Date(now - (i + 1) * 7 * DAY).toISOString().slice(0, 10), opened: 0, closed: 0 }));
    for (const o of openedBy.get(t) ?? []) { const i = weekIndex(o.since, now); if (i >= 0 && !isWire(o.source_id)) weeks[i].opened++; }
    for (const c of closedBy.get(t) ?? []) { const i = weekIndex(c.exit_date, now); if (i >= 0 && !isWire(c.source_id)) weeks[i].closed++; }
    let last7 = 0, prior7 = 0;
    for (const v of voices) {
      const i = v.last_mentioned ? Math.floor((now - Date.parse(v.last_mentioned)) / (7 * DAY)) : -1;
      if (i === 0) last7++;
      else if (i === 1) prior7++;
    }
    const s = seriesBy.get(t);
    const insufficient = !row || row.insufficient;
    const base = row && !(insufficient && isEquityDespiteCrypto(t)) ? compact(row) : { ticker: t, phase: null, ...(insufficient ? { note: 'insufficient history' } : {}) };
    return {
      ...base,
      found: true as const,
      live_days: LIVE_DAYS,
      voice_count: voices.length,
      voice_list: voices.slice(0, perTicker),
      wire_mentions: wire.length,
      reliable_voices: reliableVoices(voices, records, handleToId),
      trend: {
        phase_timeline: insufficient ? [] : phaseTimeline(s?.d, s?.p, trendDay),
        calls_by_week: weeks.reverse(),
        voices_mentioning: { last_7d: last7, prior_7d: prior7 },
      },
      web,
    };
  });

  // Hard byte cap: trim voice lists (largest first) until it fits.
  let truncated = false;
  const size = () => Buffer.byteLength(JSON.stringify(results));
  while (size() > MAX_RESPONSE_BYTES) {
    let big: any = null;
    for (const r of results as any[]) if (r.voice_list?.length && (!big || r.voice_list.length > big.voice_list.length)) big = r;
    if (!big) break;
    big.voice_list = big.voice_list.slice(0, Math.floor(big.voice_list.length / 2));
    truncated = true;
  }

  return {
    live_days: LIVE_DAYS,
    trend_weeks: TREND_WEEKS,
    count: results.length,
    ...(truncated ? { truncated: true, note: 'voice_list trimmed to fit the response size cap; call get_ticker for a full list.' } : {}),
    tickers: results,
    supporters_note: 'Unscored retweet supporters are not included here; call get_ticker for one name.',
  };
}
