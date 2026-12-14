import { getSupabase } from '@/lib/db/client';
import { isPositionActive } from '@/lib/position-freshness';
import { canonicalTicker, tickerIlikeFilter } from '@/lib/instruments';
import { classifyTicker, fetchCurrentPrice, isEquityDespiteCrypto } from '@/lib/prices';
import { technicalsMismatch } from './class';
import { stackScore, type Phase, type PhaseMetrics } from './phase';
import { BENCHMARK_BY_TICKER, BENCHMARKS } from './universe';
import type { PhaseSeries } from './series';
import { readMemetics, readNarrative, type MemeRead, type NarrativeRead, type PositionLite } from './sentiment';

export interface TechRow {
  ticker: string;
  kind: string;
  phase: Phase;
  prev_phase: Phase | null;
  phase_since: string | null;
  score: number;
  as_of: string;
  metrics: PhaseMetrics;
  sector: string | null;
  industry: string | null;
  sector_etf: string | null;
  industry_etf: string | null;
  bar_source: string | null;
}

const COLS = 'ticker, kind, phase, prev_phase, phase_since, score, as_of, metrics, sector, industry, sector_etf, industry_etf, bar_source';

export async function getTechnicals(tickers: string[]): Promise<Map<string, TechRow>> {
  const out = new Map<string, TechRow>();
  const uniq = [...new Set(tickers.map((t) => canonicalTicker(t)))];
  if (!uniq.length) return out;
  try {
    const { data } = await getSupabase().from('ticker_technicals').select(COLS).in('ticker', uniq);
    for (const r of (data ?? []) as TechRow[]) {
      if (technicalsMismatch(r.ticker, r)) continue;
      out.set(r.ticker, r);
    }
  } catch {
    /* table missing / transient — callers render nothing */
  }
  return out;
}

/** Trusted (non-reporter) voices' positions on one ticker → narrative + memetics reads. */
export async function getSentiment(ticker: string): Promise<{ narrative: NarrativeRead; memetics: MemeRead } | null> {
  try {
    const supabase = getSupabase();
    const filter = tickerIlikeFilter(ticker);
    if (!filter) return null;
    const { data: pos } = await supabase
      .from('source_positions')
      .select('source_id, stance, conviction, since, last_mentioned')
      .or(filter)
      .limit(2000);
    const rows = (pos ?? []) as PositionLite[];
    const ids = [...new Set(rows.map((p) => p.source_id))];
    let reporters = new Set<string>();
    if (ids.length) {
      const { data: rep } = await supabase.from('sources').select('id').in('id', ids).eq('is_reporter', true);
      reporters = new Set((rep ?? []).map((r: { id: string }) => r.id));
    }
    const real = rows.filter((p) => isPositionActive(p) && !reporters.has(p.source_id));
    const narrative = readNarrative(real);
    return { narrative, memetics: readMemetics(real, narrative) };
  } catch {
    return null;
  }
}

export interface StackTier {
  tier: 'Market' | 'Sector' | 'Industry' | 'Name' | 'Narrative' | 'Memetics';
  ticker: string;
  label: string;
  row: TechRow | null;
  weight: number;
  /** Narrative / memetics tiers have no phase; their −2..+2 score comes from sentiment.ts. */
  score?: number | null;
}

/** Market → sector → industry → the name itself, with a weighted net read. */
export async function getStack(ticker: string): Promise<{
  tiers: StackTier[];
  net: number | null;
  self: TechRow | null;
  narrative: NarrativeRead | null;
  memetics: MemeRead | null;
  /** No phase: the listing does not have MIN_BARS yet, or the stored row was the other asset. */
  insufficient: boolean;
  close: number | null;
} | null> {
  const t = canonicalTicker(ticker);
  const [techMap, sentiment] = await Promise.all([getTechnicals([t]), getSentiment(t)]);
  const self = techMap.get(t) ?? null;
  if (!self) {
    // getTechnicals already dropped a row whose class does not match. A known
    // equity collision (ANT, CVX, CAKE) still gets a price and no phase.
    if (!isEquityDespiteCrypto(t)) return null;
    const close = await fetchCurrentPrice(t).catch(() => null);
    return {
      tiers: [],
      net: null,
      self: null,
      narrative: sentiment?.narrative ?? null,
      memetics: sentiment?.memetics ?? null,
      insufficient: true,
      close,
    };
  }
  const crypto = classifyTicker(t) === 'crypto' || self.sector === 'Crypto';
  const market = crypto ? (t === 'BTC' ? null : 'BTC') : 'SPY';
  const refs = [market, self.sector_etf, self.industry_etf].filter(Boolean) as string[];
  const rows = await getTechnicals(refs);
  const tiers: StackTier[] = [];
  const add = (tier: StackTier['tier'], tk: string | null, weight: number) => {
    if (!tk || tk === t) return;
    tiers.push({ tier, ticker: tk, label: BENCHMARK_BY_TICKER.get(tk)?.label ?? tk, row: rows.get(tk) ?? null, weight });
  };
  add('Market', market, 1);
  add('Sector', self.sector_etf, 1);
  add('Industry', self.industry_etf, 1.5);
  tiers.push({ tier: 'Name', ticker: t, label: `$${t}`, row: self, weight: 2.5 });
  const narrative = sentiment?.narrative ?? null;
  const memetics = sentiment?.memetics ?? null;
  tiers.push({ tier: 'Narrative', ticker: t, label: 'Tracked voices', row: null, weight: 1.5, score: narrative?.score ?? null });
  tiers.push({ tier: 'Memetics', ticker: t, label: 'Attention', row: null, weight: 1, score: memetics?.score ?? null });
  const net = stackScore(tiers.map((x) => ({ weight: x.weight, phase: x.row?.phase ?? null, score: x.score })));
  return { tiers, net, self, narrative, memetics, insufficient: false, close: self.metrics?.close ?? null };
}

export async function getBoard() {
  const supabase = getSupabase();
  const bench = await getTechnicals(BENCHMARKS.map((b) => b.ticker));
  // PostgREST returns at most 1000 rows per request whatever the limit says, so page.
  const names: TechRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('ticker_technicals')
      .select(COLS)
      .eq('kind', 'name')
      .order('ticker')
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    names.push(...((data ?? []) as TechRow[]));
    if ((data ?? []).length < 1000) break;
  }
  const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const { data: changes } = await supabase
    .from('ticker_phase_changes')
    .select('ticker, from_phase, to_phase, as_of')
    .gte('as_of', since)
    .order('as_of', { ascending: false })
    .limit(500);
  const nameRows = names.filter((r) => !technicalsMismatch(r.ticker, r));
  return { bench, names: nameRows, changes: (changes ?? []) as Array<{ ticker: string; from_phase: Phase | null; to_phase: Phase; as_of: string }> };
}

/** One benchmark page: the ETF itself, its tracked member names, and their recent turns.
 *  Members = names mapped to it as sector_etf / industry_etf; BTC → coins (sector 'Crypto');
 *  SPY/QQQ/IWM have no name mapping, so their "members" are the sector + industry ETFs. */
export async function getBenchmarkPage(etf: string, turnDays = 14) {
  const t = etf.toUpperCase();
  const supabase = getSupabase();
  const bench = BENCHMARK_BY_TICKER.get(t);
  if (!bench) return null;
  const self = (await getTechnicals([t])).get(t) ?? null;
  let members: TechRow[] = [];
  let membersAreEtfs = false;
  if (bench.tier === 'market' && t !== 'BTC') {
    membersAreEtfs = true;
    const m = await getTechnicals(BENCHMARKS.filter((b) => b.tier !== 'market').map((b) => b.ticker));
    members = [...m.values()];
  } else {
    let q = supabase.from('ticker_technicals').select(COLS).eq('kind', 'name').limit(3000);
    q = t === 'BTC' ? q.eq('sector', 'Crypto') : bench.tier === 'sector' ? q.eq('sector_etf', t) : q.eq('industry_etf', t);
    const { data } = await q;
    members = ((data ?? []) as TechRow[]).filter((r) => r.ticker !== t && !technicalsMismatch(r.ticker, r));
  }
  let changes: Array<{ ticker: string; from_phase: Phase | null; to_phase: Phase; as_of: string }> = [];
  const tickers = members.map((m) => m.ticker);
  if (tickers.length) {
    const since = new Date(Date.now() - turnDays * 864e5).toISOString().slice(0, 10);
    for (let i = 0; i < tickers.length; i += 300) {
      const { data } = await supabase
        .from('ticker_phase_changes')
        .select('ticker, from_phase, to_phase, as_of')
        .in('ticker', tickers.slice(i, i + 300))
        .gte('as_of', since)
        .order('as_of', { ascending: false })
        .limit(500);
      changes.push(...((data ?? []) as typeof changes));
    }
    changes = changes.sort((a, b) => b.as_of.localeCompare(a.as_of));
  }
  return { bench, self, members, membersAreEtfs, changes };
}

/** Chart series for one ticker (null until the refresh has written it). Kept out of COLS: ~10KB/row. */
export async function getSeries(ticker: string): Promise<PhaseSeries | null> {
  try {
    const { data } = await getSupabase().from('ticker_technicals').select('series, sector').eq('ticker', canonicalTicker(ticker)).maybeSingle();
    const row = data as { series: PhaseSeries | null; sector: string | null } | null;
    if (technicalsMismatch(ticker, row)) return null;
    const s = row?.series;
    return s && Array.isArray(s.c) && s.c.length > 1 ? s : null;
  } catch {
    return null;
  }
}
