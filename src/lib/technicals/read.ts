import { getSupabase } from '@/lib/db/client';
import { classifyTicker } from '@/lib/prices';
import { stackScore, type Phase, type PhaseMetrics } from './phase';
import { BENCHMARK_BY_TICKER, BENCHMARKS } from './universe';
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
  const uniq = [...new Set(tickers.map((t) => t.toUpperCase()))];
  if (!uniq.length) return out;
  try {
    const { data } = await getSupabase().from('ticker_technicals').select(COLS).in('ticker', uniq);
    for (const r of (data ?? []) as TechRow[]) out.set(r.ticker, r);
  } catch {
    /* table missing / transient — callers render nothing */
  }
  return out;
}

/** Trusted (non-reporter) voices' positions on one ticker → narrative + memetics reads. */
export async function getSentiment(ticker: string): Promise<{ narrative: NarrativeRead; memetics: MemeRead } | null> {
  try {
    const supabase = getSupabase();
    const { data: pos } = await supabase
      .from('source_positions')
      .select('source_id, stance, conviction, since, last_mentioned')
      .eq('ticker', ticker.toUpperCase())
      .limit(2000);
    const rows = (pos ?? []) as PositionLite[];
    const ids = [...new Set(rows.map((p) => p.source_id))];
    let reporters = new Set<string>();
    if (ids.length) {
      const { data: rep } = await supabase.from('sources').select('id').in('id', ids).eq('is_reporter', true);
      reporters = new Set((rep ?? []).map((r: { id: string }) => r.id));
    }
    const real = rows.filter((p) => !reporters.has(p.source_id));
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
} | null> {
  const t = ticker.toUpperCase();
  const [techMap, sentiment] = await Promise.all([getTechnicals([t]), getSentiment(t)]);
  const self = techMap.get(t) ?? null;
  if (!self) return null;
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
  return { tiers, net, self, narrative, memetics };
}

export async function getBoard() {
  const supabase = getSupabase();
  const bench = await getTechnicals(BENCHMARKS.map((b) => b.ticker));
  const { data: names } = await supabase
    .from('ticker_technicals')
    .select(COLS)
    .eq('kind', 'name')
    .order('ticker')
    .limit(5000);
  const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const { data: changes } = await supabase
    .from('ticker_phase_changes')
    .select('ticker, from_phase, to_phase, as_of')
    .gte('as_of', since)
    .order('as_of', { ascending: false })
    .limit(500);
  return { bench, names: (names ?? []) as TechRow[], changes: (changes ?? []) as Array<{ ticker: string; from_phase: Phase | null; to_phase: Phase; as_of: string }> };
}
