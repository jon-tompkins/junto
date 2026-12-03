// Shadow ledger: marks every logged trading signal (traded or rejected) forward
// against Hyperliquid 5m candles, so the mandate can learn from signals it never
// took. Directional returns: positive = the signal's side was right.
import { getSupabase } from '@/lib/db/client';

const HL_INFO = 'https://api.hyperliquid.xyz/info';
const H = 3_600_000;
const BAR_5M = 5 * 60_000;
const BAR_1H = H;
// HL keeps ~5000 bars per interval: 5m reaches back ~17d, 1h ~200d.
const FIVE_MIN_MAX_AGE = 14 * 24 * H;
const HORIZONS: Array<[string, number]> = [['ret_1h', 1], ['ret_4h', 4], ['ret_24h', 24], ['ret_48h', 48]];
const WINDOW_H = 48;

interface Bar { t: number; o: number; h: number; l: number; c: number }

async function candlesOnce(coin: string, interval: string, from: number, to: number): Promise<Bar[]> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(HL_INFO, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'candleSnapshot', req: { coin, interval, startTime: from, endTime: to } }),
    });
    if (res.status === 429 && attempt < 4) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
    if (!res.ok) throw new Error(`candles ${coin} ${res.status}`);
    const rows = (await res.json()) as any[];
    return (rows || []).map((r) => ({ t: r.t, o: +r.o, h: +r.h, l: +r.l, c: +r.c }));
  }
}

// HL names low-priced coins with a 'k' prefix (kPEPE); tickers may arrive as KPEPE.
async function candles(coin: string, interval: string, from: number, to: number): Promise<Bar[]> {
  const variants = [coin, `k${coin}`, ...(/^K[A-Z]{2,}$/.test(coin) ? [`k${coin.slice(1)}`] : [])];
  let lastErr: unknown = null;
  for (const v of variants) {
    try {
      const b = await candlesOnce(v, interval, from, to);
      if (b.length) return b;
    } catch (e) { lastErr = e; }
  }
  if (lastErr) throw lastErr;
  return [];
}

export function traderFromUrls(urls: string[] | null | undefined): string | null {
  const m = (urls || []).join(' ').match(/0x[0-9a-fA-F]{40}/);
  return m ? m[0].slice(0, 8).toLowerCase() : null;
}

export function signalKind(rationale: string | null | undefined): 'catch_up' | 'event' {
  return /^\s*\[catch-up\]/i.test(rationale || '') ? 'catch_up' : 'event';
}

const dirRet = (dir: 'long' | 'short', entry: number, px: number) =>
  ((dir === 'long' ? px - entry : entry - px) / entry) * 100;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Pure: directional returns/excursions from bars. Exported for tests. */
export function scoreSignal(dir: 'long' | 'short', tickMs: number, bars: Bar[], nowMs: number, barMs = BAR_5M) {
  const i0 = bars.findIndex((b) => b.t + barMs > tickMs);
  // Bars must actually cover the tick; otherwise history was truncated and the entry would be wrong.
  if (i0 < 0 || bars[i0].t > tickMs + barMs) return null;
  const entry = bars[i0].c;
  if (!(entry > 0)) return null;
  const out: { ret_1h: number | null; ret_4h: number | null; ret_24h: number | null; ret_48h: number | null } = { ret_1h: null, ret_4h: null, ret_24h: null, ret_48h: null };
  for (const [key, hrs] of HORIZONS) {
    const target = tickMs + hrs * H;
    if (nowMs < target) continue;
    const b = bars.find((x) => x.t + barMs > target);
    (out as any)[key] = b ? r2(dirRet(dir, entry, b.c)) : null;
  }
  let mfe = 0, mae = 0;
  for (const b of bars.slice(i0)) {
    if (b.t > tickMs + WINDOW_H * H) break;
    const best = dir === 'long' ? dirRet(dir, entry, b.h) : dirRet(dir, entry, b.l);
    const worst = dir === 'long' ? dirRet(dir, entry, b.l) : dirRet(dir, entry, b.h);
    if (best > mfe) mfe = best;
    if (worst < mae) mae = worst;
  }
  return { entry, ...out, mfe_pct: r2(mfe), mae_pct: r2(mae) };
}

export async function trackSignalOutcomes(opts: { mandateId?: string; maxSignals?: number } = {}) {
  const sb = getSupabase();
  const now = Date.now();
  let mq = sb.from('trading_mandates').select('id').eq('broker', 'hyperliquid');
  if (opts.mandateId) mq = mq.eq('id', opts.mandateId);
  const mandateIds = ((await mq).data || []).map((m: any) => m.id);
  if (!mandateIds.length) return { scored: 0, pending: 0 };

  const { data: sigs, error } = await sb
    .from('trading_signals')
    .select('id, mandate_id, ticker, direction, conviction, rationale, source_urls, decision, decision_reason, tick_at')
    .in('mandate_id', mandateIds)
    .lt('tick_at', new Date(now - H).toISOString())
    .order('tick_at', { ascending: false })
    .limit(2000);
  if (error) throw error;
  const all = (sigs || []) as any[];
  const { data: done } = await sb.from('trading_signal_outcomes').select('signal_id').eq('complete', true).in('mandate_id', mandateIds);
  const doneSet = new Set((done || []).map((d: any) => d.signal_id));

  // Catch-up candidate rows are pre-decision duplicates of a later outcome row — drop them when one exists.
  const isCand = (s: any) => /^catch-up candidate/i.test(s.decision_reason || '');
  const todo = all.filter((s) => {
    if (doneSet.has(s.id) || !s.ticker || (s.direction !== 'long' && s.direction !== 'short')) return false;
    if (isCand(s)) {
      const t = Date.parse(s.tick_at);
      const later = all.some((o) => o !== s && o.mandate_id === s.mandate_id && o.ticker === s.ticker && o.direction === s.direction &&
        !isCand(o) && Date.parse(o.tick_at) >= t && Date.parse(o.tick_at) - t < 30 * 60_000);
      if (later) return false;
    }
    return true;
  }).slice(0, opts.maxSignals ?? 400);

  // One candle fetch per coin covering every pending signal for it.
  const byCoin = new Map<string, any[]>();
  for (const s of todo) {
    const k = `${s.ticker}|${now - Date.parse(s.tick_at) > FIVE_MIN_MAX_AGE ? '1h' : '5m'}`;
    (byCoin.get(k) || byCoin.set(k, []).get(k)!).push(s);
  }
  let scored = 0, pending = 0;
  for (const [key, list] of byCoin) {
    const [coin, interval] = key.split('|');
    const barMs = interval === '1h' ? BAR_1H : BAR_5M;
    const ticks = list.map((s) => Date.parse(s.tick_at));
    const from = Math.min(...ticks) - 2 * barMs;
    const to = Math.min(now, Math.max(...ticks) + (WINDOW_H + 1) * H);
    const bars: Bar[] = [];
    let note: string | null = null;
    try {
      // HL caps a candleSnapshot at 5000 bars (~17d of 5m); chunk to stay under.
      const CH = 4000 * barMs;
      for (let a = from; a < to; a += CH) bars.push(...(await candles(coin, interval, a, Math.min(to, a + CH))));
    } catch (e: any) { note = String(e?.message || e).slice(0, 120); }
    for (const s of list) {
      const tickMs = Date.parse(s.tick_at);
      const sc = bars.length ? scoreSignal(s.direction, tickMs, bars, now, barMs) : null;
      const age = now - tickMs;
      const complete = age >= (WINDOW_H + 1) * H || (!sc && age > 72 * H);
      if (!sc && !complete) { pending++; continue; }
      const row = {
        signal_id: s.id, mandate_id: s.mandate_id, ticker: s.ticker, direction: s.direction,
        conviction: s.conviction, kind: signalKind(s.rationale), trader: traderFromUrls(s.source_urls),
        decision: s.decision, tick_at: s.tick_at, complete, note: sc ? null : (note || 'no candles'),
        updated_at: new Date().toISOString(),
        ...(sc ? { entry_px: sc.entry, ret_1h: sc.ret_1h, ret_4h: sc.ret_4h, ret_24h: sc.ret_24h, ret_48h: sc.ret_48h, mfe_pct: sc.mfe_pct, mae_pct: sc.mae_pct } : {}),
      };
      const { error: ue } = await sb.from('trading_signal_outcomes').upsert(row, { onConflict: 'signal_id' });
      if (ue) throw ue;
      scored++;
    }
  }
  return { scored, pending, coins: byCoin.size };
}
