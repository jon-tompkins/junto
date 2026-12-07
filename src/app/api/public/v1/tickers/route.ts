import { NextResponse } from 'next/server';
import { getSupabase } from '@/lib/db/client';
import { BENCHMARK_BY_TICKER, industryEtf, sectorEtf } from '@/lib/technicals/universe';
import { getSourceHitRates } from '@/lib/leaderboard';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/public/v1/tickers — every name in the trend universe, flattened for a screener (50kfeet.com/screen):
//   the name's own trend phase, its sector ETF's and industry ETF's phase, and the live stance of tracked
//   (non-wire) voices on it. One row per ticker. Cached 15 min at the edge; phases move once a day.

const LIVE_DAYS = 45;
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

export async function GET() {
  const sb = getSupabase();
  try {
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
      const s = social.get(p.ticker) ?? { bull: 0, bear: 0, neutral: 0, smartBull: 0, smartBear: 0, last: '', seen: new Set<string>() };
      if (s.seen.has(p.source_id)) continue;
      s.seen.add(p.source_id);
      const lean = p.stance === 'bullish' ? 'bull' : p.stance === 'bearish' || p.stance === 'cautious' ? 'bear' : 'neutral';
      s[lean] += 1;
      if (smart.has(p.source_id) && lean === 'bull') s.smartBull += 1;
      if (smart.has(p.source_id) && lean === 'bear') s.smartBear += 1;
      if ((p.last_mentioned ?? '') > s.last) s.last = p.last_mentioned ?? '';
      social.set(p.ticker, s);
    }

    const phaseOf = new Map(tech.map((r) => [r.ticker, r.phase as string | null]));
    const rows = tech.map((r) => {
      const m = r.metrics ?? {};
      const rd = (v: any) => (typeof v === "number" ? Math.round(v * 100) / 100 : null);
      const bench = BENCHMARK_BY_TICKER.get(r.ticker);
      const secEtf = r.sector === 'Crypto' ? 'BTC' : sectorEtf(r.sector); // crypto's "sector" benchmark is BTC
      const indEtf = industryEtf(r.industry);
      const s = social.get(r.ticker);
      const n = s ? s.bull + s.bear : 0;
      return {
        ticker: r.ticker,
        kind: bench?.tier ?? r.kind ?? 'name',
        label: bench?.label ?? null,
        sector: r.sector ?? null,
        industry: r.industry ?? null,
        phase: r.phase ?? null,
        prev_phase: r.prev_phase ?? null,
        phase_since: r.phase_since ?? null,
        as_of: r.as_of ?? null,
        close: rd(m.close),
        r20: m.r20 ?? null,
        r60: m.r60 ?? null,
        d50: m.d50 ?? null,
        d200: m.d200 ?? null,
        offHigh: m.offHigh ?? null,
        sector_etf: secEtf,
        sector_phase: secEtf ? phaseOf.get(secEtf) ?? null : null,
        industry_etf: indEtf,
        industry_phase: indEtf ? phaseOf.get(indEtf) ?? null : null,
        social: s
          ? { bull: s.bull, bear: s.bear, neutral: s.neutral, voices: s.seen.size, net: n ? rd((s.bull - s.bear) / n) : null, smart_bull: s.smartBull, smart_bear: s.smartBear, last: s.last || null }
          : null,
      };
    });

    return NextResponse.json(
      { generated: new Date().toISOString(), liveDays: LIVE_DAYS, rows },
      { headers: { 'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=3600', 'Access-Control-Allow-Origin': '*' } },
    );
  } catch (e: any) {
    console.error('[public/v1/tickers]', e?.message);
    return NextResponse.json({ error: 'Query failed' }, { status: 500 });
  }
}
