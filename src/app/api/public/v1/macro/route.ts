import { NextResponse } from 'next/server';
import { getSupabase } from '@/lib/db/client';
import { BENCHMARK_BY_TICKER } from '@/lib/technicals/universe';
import { getSourceHitRates } from '@/lib/leaderboard';
import { positionActiveSince } from '@/lib/position-freshness';

export const dynamic = 'force-dynamic';

// GET /api/public/v1/macro — the "market from 50k feet" bundle for sibling apps (50kfeet.com):
//   market:  trend phase + compact price series for the macro board (indices, BTC, gold, bonds, dollar, oil)
//   changes: phase turns in the last N days, ranked by tier (market > sector > industry) then analyst coverage
//   macro:   what tracked (non-wire) voices say about each macro instrument, plus the voices themselves
// Cached 15 min at the edge; everything here moves once a day.

const MARKET: Array<{ ticker: string; label: string }> = [
  { ticker: 'SPY', label: 'S&P 500' },
  { ticker: 'QQQ', label: 'Nasdaq 100' },
  { ticker: 'IWM', label: 'Russell 2000' },
  { ticker: 'BTC', label: 'Bitcoin' },
  { ticker: 'GLD', label: 'Gold' },
  { ticker: 'TLT', label: 'Long Treasuries' },
  { ticker: 'UUP', label: 'US Dollar' },
  { ticker: 'USO', label: 'Crude Oil' },
];

// Macro instruments → the asset they express. `invert` = a long here is a bearish read on the asset
// (long VIX = risk-off for equities; long yields = bearish bonds; long SQQQ = bearish Nasdaq).
const INSTRUMENTS: Record<string, { asset: string; invert?: boolean }> = {
  SPY: { asset: 'Equities' }, SPX: { asset: 'Equities' }, ES: { asset: 'Equities' }, DIA: { asset: 'Equities' },
  QQQ: { asset: 'Equities' }, NDX: { asset: 'Equities' }, NQ: { asset: 'Equities' }, TQQQ: { asset: 'Equities' },
  IWM: { asset: 'Equities' }, RUT: { asset: 'Equities' },
  SQQQ: { asset: 'Equities', invert: true }, SPXU: { asset: 'Equities', invert: true },
  VIX: { asset: 'Equities', invert: true }, UVXY: { asset: 'Equities', invert: true },
  TLT: { asset: 'Bonds' }, IEF: { asset: 'Bonds' }, ZB: { asset: 'Bonds' }, ZN: { asset: 'Bonds' },
  TNX: { asset: 'Bonds', invert: true }, US10Y: { asset: 'Bonds', invert: true }, TBT: { asset: 'Bonds', invert: true },
  DXY: { asset: 'Dollar' }, UUP: { asset: 'Dollar' },
  GLD: { asset: 'Gold' }, GOLD: { asset: 'Gold' }, XAU: { asset: 'Gold' }, XAUUSD: { asset: 'Gold' },
  SLV: { asset: 'Silver' }, SILVER: { asset: 'Silver' },
  USO: { asset: 'Oil' }, OIL: { asset: 'Oil' }, CL: { asset: 'Oil' }, WTI: { asset: 'Oil' },
  BTC: { asset: 'Bitcoin' }, IBIT: { asset: 'Bitcoin' },
};
const ASSETS = ['Equities', 'Bonds', 'Dollar', 'Gold', 'Silver', 'Oil', 'Bitcoin'];
const LIVE_DAYS = 45; // a macro stance older than this is history, not a view

const TIER_WEIGHT: Record<string, number> = { market: 1000, sector: 500, industry: 300, name: 0 };

type Pos = { source_id: string; ticker: string; stance: string; last_mentioned: string | null };

export async function GET() {
  const sb = getSupabase();
  try {
    const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
    const liveCut = new Date(Date.now() - LIVE_DAYS * 864e5).toISOString().slice(0, 10);

    const [techRes, chgRes, repRes, macroPosRes, hitRows] = await Promise.all([
      sb.from('ticker_technicals')
        .select('ticker, phase, prev_phase, phase_since, as_of, metrics, series')
        .in('ticker', MARKET.map((m) => m.ticker)),
      sb.from('ticker_phase_changes')
        .select('ticker, from_phase, to_phase, as_of')
        .gte('as_of', since)
        .order('as_of', { ascending: false })
        .limit(1500),
      sb.from('sources').select('id, handle_or_url, display_name, avatar_url, is_reporter'),
      sb.from('source_positions')
        .select('source_id, ticker, stance, last_mentioned')
        .in('ticker', Object.keys(INSTRUMENTS))
        .gte('last_mentioned', liveCut)
        .order('last_mentioned', { ascending: false })
        .limit(5000),
      getSourceHitRates(20).catch(() => []),
    ]);
    const record = new Map(hitRows.map((r) => [r.source_id, r]));

    const sources = new Map<string, { handle: string; name: string | null; avatar: string | null; reporter: boolean }>();
    for (const s of (repRes.data ?? []) as any[]) {
      sources.set(s.id, {
        handle: String(s.handle_or_url || '').replace(/^@/, ''),
        name: s.display_name ?? null,
        avatar: s.avatar_url ?? null,
        reporter: !!s.is_reporter,
      });
    }

    // ── market board ───────────────────────────────────────────────
    const techMap = new Map(((techRes.data ?? []) as any[]).map((r) => [r.ticker, r]));
    const market = MARKET.map(({ ticker, label }) => {
      const r = techMap.get(ticker);
      if (!r) return { ticker, label, phase: null };
      const m = r.metrics ?? {};
      const s = r.series ?? null;
      const n = s?.c?.length ?? 0;
      const tail = (a: any[] | undefined, k = 120) => (a ? a.slice(Math.max(0, n - k)) : []);
      const c = s?.c ?? [];
      const pct = (back: number) => (c.length > back && c[c.length - 1 - back] ? (c[c.length - 1] / c[c.length - 1 - back] - 1) * 100 : null);
      return {
        ticker,
        label,
        phase: r.phase,
        prev_phase: r.prev_phase,
        phase_since: r.phase_since,
        as_of: r.as_of,
        close: m.close ?? null,
        chg1d: pct(1),
        chg5d: pct(5),
        chg20d: m.r20 ?? pct(20),
        d50: m.d50 ?? null,
        d200: m.d200 ?? null,
        offHigh: m.offHigh ?? null,
        spark: { d: tail(s?.d), c: tail(s?.c), s50: tail(s?.s50), s200: tail(s?.s200) },
      };
    });

    // ── phase turns, ranked ────────────────────────────────────────
    // Latest turn per ticker only (a name that flipped twice this week shows where it landed).
    const latest = new Map<string, any>();
    for (const c of (chgRes.data ?? []) as any[]) if (!latest.has(c.ticker)) latest.set(c.ticker, c);
    const changed = [...latest.values()].filter((c) => c.from_phase && c.from_phase !== c.to_phase);
    const tickers = changed.map((c) => c.ticker);

    const coverage = new Map<string, number>();
    const metaMap = new Map<string, any>();
    for (let i = 0; i < tickers.length; i += 200) {
      const chunk = tickers.slice(i, i + 200);
      const [pRes, tRes] = await Promise.all([
        sb.from('source_positions').select('source_id, ticker').in('ticker', chunk).gte('last_mentioned', positionActiveSince()).limit(10000),
        sb.from('ticker_technicals').select('ticker, kind, sector, industry, metrics').in('ticker', chunk),
      ]);
      const seen = new Map<string, Set<string>>();
      for (const p of (pRes.data ?? []) as any[]) {
        if (sources.get(p.source_id)?.reporter) continue;
        if (!seen.has(p.ticker)) seen.set(p.ticker, new Set());
        seen.get(p.ticker)!.add(p.source_id);
      }
      for (const [t, set] of seen) coverage.set(t, set.size);
      for (const t of (tRes.data ?? []) as any[]) metaMap.set(t.ticker, t);
    }
    const changes = changed
      .map((c) => {
        const meta = metaMap.get(c.ticker) ?? {};
        const bench = BENCHMARK_BY_TICKER.get(c.ticker);
        const kind: string = bench?.tier ?? meta.kind ?? 'name';
        const cov = coverage.get(c.ticker) ?? 0;
        return {
          ticker: c.ticker,
          kind,
          label: bench?.label ?? null,
          sector: meta.sector ?? null,
          from: c.from_phase,
          to: c.to_phase,
          as_of: c.as_of,
          close: meta.metrics?.close ?? null,
          r20: meta.metrics?.r20 ?? null,
          coverage: cov,
          rank: (TIER_WEIGHT[kind] ?? 0) + cov,
        };
      })
      .filter((c) => c.kind !== 'name' || c.coverage >= 3)
      .sort((a, b) => b.rank - a.rank || (a.as_of < b.as_of ? 1 : -1))
      .slice(0, 80);

    // ── macro voices ───────────────────────────────────────────────
    const tally: Record<string, { bull: number; bear: number; neutral: number; voices: any[] }> = {};
    for (const a of ASSETS) tally[a] = { bull: 0, bear: 0, neutral: 0, voices: [] };
    const voiceAgg = new Map<string, { calls: number; assets: Set<string>; leans: Record<string, string>; last: string }>();
    const seenPair = new Set<string>();
    for (const p of (macroPosRes.data ?? []) as Pos[]) {
      const src = sources.get(p.source_id);
      const inst = INSTRUMENTS[p.ticker];
      if (!src || src.reporter || !inst) continue;
      const key = `${p.source_id}:${inst.asset}`;
      if (seenPair.has(key)) continue; // one vote per voice per asset (most recent row wins below via sort)
      seenPair.add(key);
      let lean: 'bull' | 'bear' | 'neutral' =
        p.stance === 'bullish' ? 'bull' : p.stance === 'bearish' || p.stance === 'cautious' ? 'bear' : 'neutral';
      if (inst.invert && lean !== 'neutral') lean = lean === 'bull' ? 'bear' : 'bull';
      const t = tally[inst.asset];
      t[lean] += 1;
      t.voices.push({ handle: src.handle, avatar: src.avatar, lean, via: p.ticker, last: p.last_mentioned, smart: !!record.get(p.source_id)?.is_smart_money });
      const v = voiceAgg.get(p.source_id) ?? { calls: 0, assets: new Set<string>(), leans: {}, last: '' };
      v.calls += 1;
      v.assets.add(inst.asset);
      v.leans[inst.asset] = lean;
      if ((p.last_mentioned ?? '') > v.last) v.last = p.last_mentioned ?? '';
      voiceAgg.set(p.source_id, v);
    }
    const macro = ASSETS.map((asset) => {
      const t = tally[asset];
      const n = t.bull + t.bear;
      return {
        asset,
        bull: t.bull,
        bear: t.bear,
        neutral: t.neutral,
        net: n ? (t.bull - t.bear) / n : null,
        voices: t.voices.sort((a, b) => ((a.last ?? '') < (b.last ?? '') ? 1 : -1)).slice(0, 12),
      };
    });
    const voices = [...voiceAgg.entries()]
      .map(([id, v]) => {
        const r = record.get(id);
        return {
          handle: sources.get(id)!.handle,
          avatar: sources.get(id)!.avatar,
          assets: [...v.assets],
          leans: v.leans,
          calls: v.calls,
          last: v.last,
          smart: !!r?.is_smart_money,
          smart_summary: r?.smart_summary ?? null,
          hit_rate: r?.hit_rate ?? null,
          scored: r?.scored ?? 0,
          alpha: r?.avg_alpha_pct ?? null,
        };
      })
      // Smart money first, then breadth of macro coverage, then track-record sample.
      .sort((a, b) => Number(b.smart) - Number(a.smart) || b.assets.length - a.assets.length || b.scored - a.scored || b.calls - a.calls)
      .slice(0, 40);

    return NextResponse.json(
      { generated: new Date().toISOString(), market, changes, macro, voices, liveDays: LIVE_DAYS },
      { headers: { 'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=3600', 'Access-Control-Allow-Origin': '*' } },
    );
  } catch (e: any) {
    console.error('[public/v1/macro]', e?.message);
    return NextResponse.json({ error: 'Query failed' }, { status: 500 });
  }
}
