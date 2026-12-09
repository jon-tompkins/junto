// Shared per-ticker view for the MCP tools (get_ticker, get_tickers). One place builds the
// compact technicals row and the voice list, so the batch tool returns exactly what
// get_ticker returns for the same name.
//
// PRIVACY: tickers only (see changes.ts). No trading imports.
import { isScoredInstrument } from '@/lib/instruments';
import type { SourceHitRateRow } from '@/lib/leaderboard';
import { CROWDS } from '@/lib/mcp/guard';
import type { TickerRow } from '@/lib/public-feed/tickers';

const r2 = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);

export function crowdOf(s: TickerRow['social']): (typeof CROWDS)[number] {
  if (!s || s.bull + s.bear < 3) return 'quiet';
  const n = s.net ?? 0;
  return n >= 1 / 3 ? 'bullish' : n <= -1 / 3 ? 'bearish' : 'split';
}

export function compact(r: TickerRow) {
  return {
    ticker: r.ticker,
    label: r.label ?? undefined,
    sector: r.sector,
    industry: r.industry,
    phase: r.phase,
    phase_since: r.phase_since,
    prev_phase: r.prev_phase ?? undefined,
    close: r.close,
    chg_1m_pct: r.r20,
    vs_50d_pct: r.d50,
    vs_200d_pct: r.d200,
    off_high_pct: r.offHigh,
    sector_etf: r.sector_etf,
    sector_phase: r.sector_phase,
    industry_etf: r.industry_etf,
    industry_phase: r.industry_phase,
    crowd: crowdOf(r.social),
    voices: r.social ? { bull: r.social.bull, bear: r.social.bear, neutral: r.social.neutral, smart_bull: r.social.smart_bull, smart_bear: r.social.smart_bear, last: r.social.last } : null,
  };
}

/** A live source_positions row (newest last_mentioned first) for one ticker. */
export interface LivePosition {
  source_id: string;
  stance: string | null;
  since: string | null;
  last_mentioned: string | null;
  conviction: number | null;
  mentions: number | null;
  note: string | null;
  mark_return_pct: number | null;
}

export interface Voice {
  handle: string;
  stance: string | null;
  since: string | null;
  last_mentioned: string | null;
  conviction: number | null;
  mentions: number | null;
  note: string | null;
  return_since_call_pct: number | null;
  smart_money: boolean;
  hit_rate: number | null;
  scored_calls: number;
  avg_alpha_pct: number | null;
}

/**
 * One voice per source (first row wins, so pass rows newest-first), wire/reporter accounts
 * split out, sorted smart money first then by scored sample size.
 */
export function buildVoices(
  ticker: string,
  rows: LivePosition[],
  sources: Map<string, { handle_or_url?: string | null; is_reporter?: boolean | null }>,
  records: Map<string, SourceHitRateRow>,
): { voices: Voice[]; wire: string[] } {
  const voices: Voice[] = [];
  const seen = new Set<string>();
  const wire: string[] = [];
  for (const p of rows) {
    const src = sources.get(p.source_id);
    const handle = String(src?.handle_or_url ?? '').replace(/^@/, '');
    if (!handle) continue;
    if (seen.has(p.source_id)) continue;
    seen.add(p.source_id);
    if (src?.is_reporter) { wire.push(handle); continue; }
    const h = records.get(p.source_id);
    voices.push({
      handle,
      stance: p.stance,
      since: p.since,
      last_mentioned: p.last_mentioned,
      conviction: p.conviction,
      mentions: p.mentions,
      note: p.note,
      return_since_call_pct: isScoredInstrument(ticker, p.since) ? r2(p.mark_return_pct) : null,
      smart_money: !!h?.is_smart_money,
      hit_rate: r3(h?.hit_rate),
      scored_calls: h?.scored ?? 0,
      avg_alpha_pct: r2(h?.avg_alpha_pct),
    });
  }
  voices.sort((x, y) => Number(y.smart_money) - Number(x.smart_money) || y.scored_calls - x.scored_calls);
  return { voices, wire };
}
