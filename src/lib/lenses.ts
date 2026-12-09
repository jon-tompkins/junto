import { getSupabase } from '@/lib/db/client';
import { getCachedSourceHitRates } from '@/lib/leaderboard';
import { isScoredInstrument } from '@/lib/instruments';
import { getTickerRows } from '@/lib/public-feed/tickers';
import { isPositionActive } from '@/lib/position-freshness';
import { SECTOR_JUNTO_OWNER } from '@/lib/sector-smart-money';
import { collapseThemeRows } from '@/lib/positions/theme-keys';

// A lens = anything that selects signal: a junto (set of voices), the HL Top Traders decision engine,
// or a saved screen. Consumed via the MCP connector today; alerts / mandates / curator credit later.
// See docs/LENSES-ROADMAP.md.

export const HL_MANDATE_ID = 'd05f43e2-82c9-4ce0-aaed-f38311bb90bd';

export type ScreenPreset = Record<string, unknown>;
export const SCREEN_LENSES: Record<string, { name: string; description: string; args: ScreenPreset }> = {
  'screen:breakouts-crowd-bullish': {
    name: 'Breakouts the crowd likes',
    description: 'Names breaking out or running where tracked voices lean bullish.',
    args: { phase: ['breaking_out', 'running'], crowd: ['bullish'], kind: 'name' },
  },
  'screen:bottoming-crowd-bullish': {
    name: 'Bottoming with believers',
    description: 'Downtrends losing steam (bottoming) where voices lean bullish. Early-turn candidates.',
    args: { phase: ['bottoming'], crowd: ['bullish'], kind: 'name' },
  },
  'screen:fresh-turns-up': {
    name: 'Fresh turns up',
    description: 'Names that turned to breaking out / running / bottoming in the last 5 days.',
    args: { phase: ['breaking_out', 'running', 'bottoming'], turned_within_days: 5, kind: 'name', sort: 'voices' },
  },
  'screen:crowded-and-rolling': {
    name: 'Crowd bullish, chart rolling over',
    description: 'Voices still bullish but the trend is rolling over or dropping. Watch for capitulation.',
    args: { phase: ['rolling_over', 'dropping'], crowd: ['bullish'], kind: 'name' },
  },
  'screen:smart-money-views': {
    name: 'Smart money has a view',
    description: 'Every name where a smart-money voice holds a live stance.',
    args: { smart_money_only: true },
  },
};

export type LensSummary = {
  id: string;
  kind: 'junto' | 'engine' | 'screen';
  name: string;
  description: string | null;
  curator: string;
  members?: number;
  tags?: string[];
};

export async function listLenses(): Promise<LensSummary[]> {
  const sb = getSupabase();
  const { data: juntos, error } = await sb
    .from('juntos')
    .select('id, name, description, owner_id, interest_tags, junto_sources(count)')
    .eq('is_public', true);
  if (error) throw new Error(error.message);
  const out: LensSummary[] = ((juntos ?? []) as any[]).map((j) => ({
    id: `junto:${j.id}`,
    kind: 'junto',
    name: j.name,
    description: j.description ?? null,
    curator: j.owner_id === SECTOR_JUNTO_OWNER ? 'myjunto (auto-ranked)' : 'myjunto',
    members: j.junto_sources?.[0]?.count ?? undefined,
    tags: j.interest_tags ?? [],
  }));
  out.push({
    id: 'engine:hl-top-traders',
    kind: 'engine',
    name: 'HL Top Traders decision engine',
    description:
      "Signals from the top Hyperliquid wallets, run through myjunto's AI decision engine. Each signal shows what the engine decided (traded or skipped and why) and its forward return.",
    curator: 'myjunto (auto)',
  });
  for (const [id, s] of Object.entries(SCREEN_LENSES)) out.push({ id, kind: 'screen', name: s.name, description: s.description, curator: 'myjunto' });
  return out;
}

const cutoff = (days: number) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);

/** Recent calls by a junto's voices, newest first, with the name's trend phase and each voice's record. */
export async function juntoSignals(juntoId: string, days: number, limit: number) {
  const sb = getSupabase();
  const { data: j, error } = await sb.from('juntos').select('id, name, is_public, junto_sources(source_id)').eq('id', juntoId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!j || !(j as any).is_public) throw new Error('Unknown lens');
  const ids = ((j as any).junto_sources ?? []).map((x: any) => x.source_id);
  if (!ids.length) return { lens: `junto:${juntoId}`, name: (j as any).name, signals: [] };
  const [posRes, srcRes, hits, rows] = await Promise.all([
    sb.from('source_positions')
      .select('source_id, ticker, stance, since, last_mentioned, conviction, note, mark_return_pct, asset_class')
      .in('source_id', ids)
      .gte('last_mentioned', cutoff(days))
      .order('last_mentioned', { ascending: false })
      .limit(limit),
    sb.from('sources').select('id, handle_or_url').in('id', ids),
    getCachedSourceHitRates(1).catch(() => []),
    getTickerRows().catch(() => []),
  ]);
  if (posRes.error) throw new Error(posRes.error.message);
  const handle = new Map(((srcRes.data ?? []) as any[]).map((s) => [s.id, String(s.handle_or_url).replace(/^@/, '')]));
  const rec = new Map(hits.map((h) => [h.source_id, h]));
  const tick = new Map(rows.map((r) => [r.ticker, r]));
  const fresh = cutoff(days);
  return {
    lens: `junto:${juntoId}`,
    name: (j as any).name,
    window_days: days,
    signals: collapseThemeRows(((posRes.data ?? []) as any[]).filter((p) => isPositionActive(p))).map((p) => {
      const h = rec.get(p.source_id);
      const t = tick.get(p.ticker);
      return {
        voice: handle.get(p.source_id) ?? null,
        ticker: p.ticker,
        stance: p.stance,
        new_call: (p.since ?? '') >= fresh,
        since: p.since,
        last_mentioned: p.last_mentioned,
        conviction: p.conviction,
        note: p.note,
        return_since_call_pct: isScoredInstrument(p.ticker, p.since) ? p.mark_return_pct : null,
        ticker_phase: t?.phase ?? null,
        sector_phase: t?.sector_phase ?? null,
        voice_smart_money: !!h?.is_smart_money,
        voice_hit_rate: h?.hit_rate ?? null,
        voice_alpha_pct: h?.avg_alpha_pct ?? null,
      };
    }),
  };
}

/** HL Top Traders engine: signals, the engine's decision, and forward returns (shadow ledger). */
export async function hlSignals(days: number, limit: number) {
  const { data, error } = await getSupabase()
    .from('trading_signal_outcomes')
    .select('ticker, direction, conviction, kind, trader, decision, tick_at, entry_px, ret_1h, ret_4h, ret_24h, ret_48h, mfe_pct, mae_pct, complete')
    .eq('mandate_id', HL_MANDATE_ID)
    .gte('tick_at', new Date(Date.now() - days * 864e5).toISOString())
    .order('tick_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as any[];
  const scored = rows.filter((r) => r.ret_24h != null);
  const hit = scored.filter((r) => r.ret_24h > 0).length;
  return {
    lens: 'engine:hl-top-traders',
    name: 'HL Top Traders decision engine',
    window_days: days,
    note: 'ret_* are directional % returns after the signal (positive = the signal was right). decision = what the engine did.',
    summary: { signals: rows.length, scored_24h: scored.length, hit_rate_24h: scored.length ? hit / scored.length : null },
    signals: rows,
  };
}
