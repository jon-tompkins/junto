import { getSupabase } from '@/lib/db/client';
import { canonicalTicker } from '@/lib/instruments';
import { equitySectorFallback } from '@/lib/prices';
import { technicalsMismatch } from '@/lib/technicals/class';
import { BENCHMARK_BY_TICKER, industryEtf, sectorEtf } from '@/lib/technicals/universe';
import { getSourceHitRates } from '@/lib/leaderboard';

// Every name in the trend universe, flattened: own trend phase, sector/industry ETF phase, and the
// live stance of tracked (non-wire) voices. Shared by /api/public/v1/tickers and the MCP connector.

export const LIVE_DAYS = 45;
const PAGE = 1000;

async function all<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 50_000; from += PAGE) {
    const { data, error } = await q(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

export type TickerRow = Awaited<ReturnType<typeof loadTickerRows>>[number];

let memo: { at: number; rows: Promise<any[]> } | null = null;

/** In-process memo (10 min) so a burst of MCP calls doesn't re-scan source_positions each time. */
export function getTickerRows() {
  if (!memo || Date.now() - memo.at > 10 * 60_000) {
    const rows = loadTickerRows();
    memo = { at: Date.now(), rows };
    rows.catch(() => { memo = null; });
  }
  return memo.rows as ReturnType<typeof loadTickerRows>;
}

export async function loadTickerRows() {
  const sb = getSupabase();
    const liveCut = new Date(Date.now() - LIVE_DAYS * 864e5).toISOString().slice(0, 10);
    const [tech, pos, srcRes, hits] = await Promise.all([
      all<any>((a, b) =>
        sb.from('ticker_technicals').select('ticker, kind, sector, industry, phase, prev_phase, phase_since, as_of, metrics').order('ticker').range(a, b),
      ),
      all<any>((a, b) =>
        sb.from('source_positions').select('source_id, ticker, stance, last_mentioned').gte('last_mentioned', liveCut).order('ticker').order('source_id').range(a, b),
      ),
      sb.from('sources').select('id, is_reporter'),
      getSourceHitRates(20).catch(() => []),
    ]);
    const reporter = new Set(((srcRes.data ?? []) as any[]).filter((s) => s.is_reporter).map((s) => s.id));
    const smart = new Set(hits.filter((h) => h.is_smart_money).map((h) => h.source_id));

    // One vote per voice per ticker.
    const social = new Map<string, { bull: number; bear: number; neutral: number; smartBull: number; smartBear: number; last: string; seen: Set<string> }>();
    for (const p of pos) {
      if (reporter.has(p.source_id)) continue;
      const key = canonicalTicker(String(p.ticker || ''));
      const s = social.get(key) ?? { bull: 0, bear: 0, neutral: 0, smartBull: 0, smartBear: 0, last: '', seen: new Set<string>() };
      if (s.seen.has(p.source_id)) continue;
      s.seen.add(p.source_id);
      const lean = p.stance === 'bullish' ? 'bull' : p.stance === 'bearish' || p.stance === 'cautious' ? 'bear' : 'neutral';
      s[lean] += 1;
      if (smart.has(p.source_id) && lean === 'bull') s.smartBull += 1;
      if (smart.has(p.source_id) && lean === 'bear') s.smartBear += 1;
      if ((p.last_mentioned ?? '') > s.last) s.last = p.last_mentioned ?? '';
      social.set(key, s);
    }

    const phaseOf = new Map(tech.map((r) => [r.ticker, r.phase as string | null]));
    const rows = tech.map((r) => {
      const m = r.metrics ?? {};
      const rd = (v: any) => (typeof v === "number" ? Math.round(v * 100) / 100 : null);
      const bench = BENCHMARK_BY_TICKER.get(r.ticker);
      // A stored coin profile for a symbol that now resolves as equity is not served.
      const stale = technicalsMismatch(r.ticker, r);
      const sector = stale ? (equitySectorFallback(r.ticker) ?? null) : (r.sector ?? null);
      const secEtf = stale ? null : (r.sector === 'Crypto' ? 'BTC' : sectorEtf(r.sector)); // crypto's "sector" benchmark is BTC
      const indEtf = stale ? null : industryEtf(r.industry);
      const s = social.get(r.ticker);
      const n = s ? s.bull + s.bear : 0;
      return {
        ticker: r.ticker,
        kind: bench?.tier ?? r.kind ?? 'name',
        label: bench?.label ?? null,
        sector,
        industry: stale ? null : (r.industry ?? null),
        phase: stale ? null : (r.phase ?? null),
        prev_phase: stale ? null : (r.prev_phase ?? null),
        phase_since: stale ? null : (r.phase_since ?? null),
        as_of: stale ? null : (r.as_of ?? null),
        close: stale ? null : rd(m.close),
        r20: stale ? null : (m.r20 ?? null),
        r60: stale ? null : (m.r60 ?? null),
        d50: stale ? null : (m.d50 ?? null),
        d200: stale ? null : (m.d200 ?? null),
        offHigh: stale ? null : (m.offHigh ?? null),
        insufficient: stale,
        sector_etf: secEtf,
        sector_phase: secEtf ? phaseOf.get(secEtf) ?? null : null,
        industry_etf: indEtf,
        industry_phase: indEtf ? phaseOf.get(indEtf) ?? null : null,
        social: s
          ? { bull: s.bull, bear: s.bear, neutral: s.neutral, voices: s.seen.size, net: n ? rd((s.bull - s.bear) / n) : null, smart_bull: s.smartBull, smart_bear: s.smartBear, last: s.last || null }
          : null,
      };
    });

    return rows;
}
