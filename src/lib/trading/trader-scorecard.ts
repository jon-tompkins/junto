// Evidence block built from the shadow ledger (trading_signal_outcomes): how every
// signal — traded or rejected — actually performed 24h later, sliced by trader,
// signal type and conviction. Fed to the decide step and the weekly learnings.
import { getSupabase } from '@/lib/db/client';

const DAYS = 45;
const MIN_N = 8;

interface Row {
  signal_id: string; ticker: string; direction: string; conviction: number | null; kind: string | null;
  trader: string | null; decision: string | null; tick_at: string; ret_24h: number | null; mae_pct: number | null;
}

interface Agg { n: number; hits: number; sum: number; mae: number }
const agg = (rows: Row[]): Agg => {
  const v = rows.filter((r) => r.ret_24h != null);
  return {
    n: v.length,
    hits: v.filter((r) => (r.ret_24h as number) > 0).length,
    sum: v.reduce((a, r) => a + (r.ret_24h as number), 0),
    mae: v.reduce((a, r) => a + (r.mae_pct ?? 0), 0),
  };
};
const fmt = (a: Agg) =>
  `n=${a.n}${a.n < MIN_N ? ' (thin)' : ''} hit ${a.n ? Math.round((100 * a.hits) / a.n) : 0}% avg24h ${a.n ? (a.sum / a.n).toFixed(2) : '0.00'}% avgWorstDrawdown ${a.n ? (a.mae / a.n).toFixed(1) : '0.0'}%`;

/** Most DISTINCT coins one trader signalled in the same direction inside any 96h window (a basket, not repeated adds on one coin). */
export function maxCluster(rows: Row[]): { n: number; direction: string } {
  let best = { n: 0, direction: '' };
  for (const dir of ['long', 'short']) {
    const ev = rows.filter((r) => r.direction === dir).map((r) => ({ t: Date.parse(r.tick_at), c: r.ticker })).sort((a, b) => a.t - b.t);
    for (let i = 0, j = 0; i < ev.length; i++) {
      while (ev[i].t - ev[j].t > 96 * 3_600_000) j++;
      const n = new Set(ev.slice(j, i + 1).map((e) => e.c)).size;
      if (n > best.n) best = { n, direction: dir };
    }
  }
  return best;
}

export async function buildScorecardBlock(mandateId: string): Promise<string> {
  const sb = getSupabase();
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const { data } = await sb
    .from('trading_signal_outcomes')
    .select('signal_id,ticker,direction,conviction,kind,trader,decision,tick_at,ret_24h,mae_pct')
    .eq('mandate_id', mandateId).gte('tick_at', since).limit(2000);
  const rows = (data || []) as Row[];
  if (rows.filter((r) => r.ret_24h != null).length < MIN_N) return '';

  // Realized P&L of the trades we actually took from each trader's signals.
  const ids = rows.map((r) => r.signal_id);
  const { data: sigTrades } = await sb.from('trading_signals').select('id,trade_id').in('id', ids).not('trade_id', 'is', null);
  const tradeBySig = new Map<string, string>((sigTrades || []).map((s: any) => [s.id, s.trade_id]));
  const tids = Array.from(new Set(tradeBySig.values()));
  const pnlByTrade = new Map<string, number>();
  if (tids.length) {
    const { data: tr } = await sb.from('trades').select('id,realized_pnl_usd,status').in('id', tids).eq('status', 'closed');
    for (const t of (tr || []) as any[]) if (t.realized_pnl_usd != null) pnlByTrade.set(t.id, Number(t.realized_pnl_usd));
  }

  const lines: string[] = [];
  const by = (f: (r: Row) => string) => {
    const m = new Map<string, Row[]>();
    for (const r of rows) { const k = f(r); (m.get(k) || m.set(k, []).get(k)!).push(r); }
    return m;
  };
  for (const [k, v] of Array.from(by((r) => `${r.kind === 'catch_up' ? 'catch-up' : 'event'} ${r.direction}`)).sort())
    lines.push(`- ${k}: ${fmt(agg(v))}`);
  for (const [k, v] of Array.from(by((r) => `conviction ${r.conviction ?? '?'}`)).sort())
    lines.push(`- ${k}: ${fmt(agg(v))}`);

  const traders = Array.from(by((r) => r.trader || '')).filter(([k]) => k)
    .map(([k, v]) => ({ k, v, a: agg(v) })).filter((t) => t.a.n >= 3).sort((a, b) => b.a.n - a.a.n).slice(0, 12);
  const traderLines: string[] = [];
  const warn: string[] = [];
  for (const t of traders) {
    const traded = t.v.filter((r) => tradeBySig.has(r.signal_id));
    const pnl = traded.reduce((s, r) => s + (pnlByTrade.get(tradeBySig.get(r.signal_id)!) ?? 0), 0);
    traderLines.push(`- ${t.k}: ${fmt(t.a)}; we followed ${traded.length}, realized $${pnl.toFixed(0)}`);
    const c = maxCluster(t.v);
    if (c.n >= 4) warn.push(`${t.k} sent ${c.n} different coins ${c.direction} inside 96h — treat as one correlated basket, not ${c.n} independent signals`);
  }

  return `\n\nShadow-ledger evidence — forward 24h directional return of EVERY signal this mandate saw (traded or not), last ${DAYS}d. This is evidence, not rules: n<${MIN_N} is noise, past hit-rates can flip, and one-directional market regimes flatter that side (e.g. shorts in a downtrend).\n${lines.join('\n')}\n\nPer-trader (signals attributed to that wallet):\n${traderLines.join('\n') || '- not enough data'}${warn.length ? `\n\nCorrelation warnings:\n${warn.map((w) => `- ${w}`).join('\n')}` : ''}`;
}
