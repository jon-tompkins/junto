// Stops for Hyperliquid trailing mandates (trailing_stop_pct set).
//
// Default = PROFIT LOCK (see profit-lock.ts): a fixed stop one stop-distance
// from entry plus an exchange-side trailing stop that only starts tracking once
// price has moved one stop-distance in our favour, then follows the best price
// at 0.6 × that distance. Both orders rest on the exchange, so they act tick by
// tick; this pass only repairs missing orders, re-places them after a scale-in
// and records the state on the trade row. Nothing tightens when the copied
// trader exits or leaves the roster.
//
// Legacy (HL_PROFIT_LOCK=off): every open trade's stop trails its high-water
// mark (low-water for shorts) by trailing_stop_pct, tightening to
// trailing_stop_exit_pct once the copied trader exits the position or drops off
// the roster. Stops only ever move tighter after the first application. The HWM
// comes from 15m candles since the last check, so spikes between ticks count.
import { getSupabase } from '@/lib/db/client';
import { alpacaForMandate } from './client';
import { addJournalEntry } from './db';
import type { Mandate } from './types';
import { armPrice, fixedStopPrice, isArmed, lockStopLevel, profitLockEnabled, profitLockPlan, wasArmed } from './profit-lock';

const INFO = { paper: 'https://api.hyperliquid-testnet.xyz/info', live: 'https://api.hyperliquid.xyz/info' };
const STATE_MAX_AGE_MS = 60 * 60_000;
const ADDR_RE = /address\/(0x[0-9a-fA-F]{40})/;

export interface TrailResult { ticker: string; action: string; stop?: number; pct?: number; detail?: string }

async function info(mode: 'paper' | 'live', body: unknown): Promise<any> {
  const res = await fetch(INFO[mode], { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`HL info ${res.status}`);
  return res.json();
}

// Best price (high for longs, low for shorts) since `fromMs`.
async function extremeSince(mode: 'paper' | 'live', coin: string, side: string, fromMs: number): Promise<number | null> {
  const candles = await info(mode, { type: 'candleSnapshot', req: { coin, interval: '15m', startTime: fromMs, endTime: Date.now() } });
  if (!Array.isArray(candles) || !candles.length) return null;
  return side === 'long'
    ? Math.max(...candles.map((c: any) => Number(c.h)))
    : Math.min(...candles.map((c: any) => Number(c.l)));
}

// Trail %s are set on MARGIN (what the position actually loses); the price
// distance is that divided by leverage — 50% at 3x trails price by 16.7%.
export function isTrailing(mandate: Pick<Mandate, 'broker' | 'trailing_stop_pct'>): boolean {
  return mandate.broker === 'hyperliquid' && Number(mandate.trailing_stop_pct) > 0;
}
export function trailPricePct(mandate: Pick<Mandate, 'hl_max_leverage'>, marginPct: number): number {
  return marginPct / Math.max(1, Number(mandate.hl_max_leverage) || 1);
}

export function trailLevel(side: string, hwm: number, pct: number): number {
  return side === 'long' ? hwm * (1 - pct / 100) : hwm * (1 + pct / 100);
}

// Wallets this trade copied, from the entry journal's hypurrscan source links.
async function followedWallets(tradeId: string): Promise<string[]> {
  const { data } = await getSupabase()
    .from('trade_journal_entries')
    .select('source_urls')
    .eq('trade_id', tradeId)
    .eq('kind', 'entry');
  const out = new Set<string>();
  for (const row of data || []) {
    for (const u of (row.source_urls as string[] | null) || []) {
      const m = ADDR_RE.exec(u);
      if (m) out.add(m[1].toLowerCase());
    }
  }
  return [...out];
}

// Is any followed trader still on the roster AND still holding this coin in
// the same direction (per the poller's latest snapshot)?
async function traderStillIn(juntoId: string | null, wallets: string[], coin: string, side: string): Promise<boolean> {
  if (!juntoId || !wallets.length) return true; // nothing to judge against — keep the normal trail
  const supabase = getSupabase();
  const { data: srcs } = await supabase
    .from('junto_sources')
    .select('sources!inner(handle_or_url, type)')
    .eq('junto_id', juntoId)
    .eq('sources.type', 'hyperliquid_wallet');
  const roster = new Set((srcs || []).map((r: any) => String(r.sources.handle_or_url).toLowerCase()));
  const onRoster = wallets.filter((w) => roster.has(w));
  if (!onRoster.length) return false;
  const { data: states } = await supabase.from('hl_wallet_state').select('address, positions, updated_at').in('address', onRoster);
  // Missing or stale snapshot for any followed wallet = we can't tell whether
  // the trader exited. Keep the normal trail rather than tightening on no data.
  const fresh = (states || []).filter((s: any) => Date.now() - new Date(s.updated_at).getTime() <= STATE_MAX_AGE_MS);
  if (fresh.length < onRoster.length) return true;
  return fresh.some((s: any) =>
    ((s.positions as any[]) || []).some((p) => String(p.coin).toUpperCase() === coin.toUpperCase() && (side === 'long' ? p.szi > 0 : p.szi < 0)),
  );
}

export async function trailMandateStops(mandate: Mandate): Promise<TrailResult[]> {
  if (!isTrailing(mandate)) return [];
  // trail_pct on the trade row stores the PRICE distance actually applied.
  const basePct = trailPricePct(mandate, Number(mandate.trailing_stop_pct));
  const exitPct = Number(mandate.trailing_stop_exit_pct) > 0
    ? trailPricePct(mandate, Number(mandate.trailing_stop_exit_pct))
    : basePct;
  const supabase = getSupabase();
  const { data: trades } = await supabase
    .from('trades')
    .select('id, ticker, side, entry_price, entry_at, created_at, stop_price, stop_order_id, trail_hwm, trail_pct, trail_checked_at')
    .eq('mandate_id', mandate.id)
    .eq('status', 'open');
  const lock = profitLockEnabled(mandate);
  // Profit lock still runs with no open trades: it clears trailing orders a
  // closed position left behind.
  if (!trades?.length && !lock) return [];

  const client = alpacaForMandate(mandate);
  // Native HL trailing stops (exchange-side, tick-by-tick) when the driver has
  // them; the app re-places one only when the trail % changes. Falls back to
  // app-managed trailing (hourly replace of a fixed stop) if placement fails.
  const native = typeof (client as any).submitTrailingStop === 'function';
  if (lock && native) return profitLockPass(mandate, trades || [], client);
  if (!trades?.length) return [];
  const results: TrailResult[] = [];
  let liveOrders: any[] = [];
  let positions: any[] = [];
  if (native) {
    [liveOrders, positions] = await Promise.all([
      info(mandate.mode, { type: 'frontendOpenOrders', user: mandate.hl_wallet_address }).catch(() => []),
      client.getPositions().catch(() => []),
    ]);
  }
  for (const t of trades) {
    try {
      const entry = Number(t.entry_price);
      if (!(entry > 0)) { results.push({ ticker: t.ticker, action: 'skip', detail: 'no entry price yet' }); continue; }
      const coin = String(t.ticker).toUpperCase();
      const from = new Date(t.trail_checked_at || t.entry_at || t.created_at).getTime();
      const extreme = await extremeSince(mandate.mode, coin, t.side, from);
      const prevHwm = t.trail_hwm != null ? Number(t.trail_hwm) : entry;
      const hwm = extreme == null ? prevHwm
        : t.side === 'long' ? Math.max(prevHwm, extreme) : Math.min(prevHwm, extreme);

      const stillIn = await traderStillIn(mandate.junto_id, await followedWallets(t.id), coin, t.side);
      const prevPct = t.trail_pct != null ? Number(t.trail_pct) : null;
      // The trade's own trail (set at fill; may be volatility-widened past the
      // mandate default) holds while the trader is in; trader exit tightens to
      // the exit trail, and once tightened it never widens again.
      const pct = !stillIn ? Math.min(exitPct, prevPct ?? Infinity) : prevPct ?? basePct;
      const level = trailLevel(t.side, hwm, pct);
      const cur = t.stop_price != null ? Number(t.stop_price) : null;
      const tighter = cur == null || (t.side === 'long' ? level > cur : level < cur);
      // First application replaces the proposal's fixed stop (may widen it);
      // after that the stop only ratchets tighter.
      const move = prevPct == null || tighter;

      const patch: Record<string, any> = { trail_hwm: hwm, trail_pct: pct, trail_checked_at: new Date().toISOString() };

      if (native) {
        const coinOrders = (liveOrders as any[]).filter((o) => o.coin === coin);
        const isTrail = (o: any) => String(o.orderType || '').toLowerCase().includes('trailing');
        const current = coinOrders.find((o) => String(o.oid) === String(t.stop_order_id));
        const needPlace = prevPct == null || pct < prevPct || !current || !isTrail(current);
        const pos = (positions as any[]).find((x) => String(x.symbol).toUpperCase() === coin);
        if (needPlace && pos && Math.abs(Number(pos.qty)) > 0) {
          try {
            const oid = await (client as any).submitTrailingStop({
              symbol: coin,
              qty: Math.abs(Number(pos.qty)),
              side: t.side === 'long' ? 'sell' : 'buy',
              retracementPct: pct,
            });
            // Retire every other stop on this coin (old fixed stop / old trail).
            for (const o of coinOrders) {
              const ot = String(o.orderType || '').toLowerCase();
              if (String(o.oid) !== oid && o.reduceOnly && (ot.includes('stop') || isTrail(o)) && !ot.includes('take profit')) {
                try { await client.cancelOrder(String(o.oid)); } catch { /* best-effort */ }
              }
            }
            const mark = Number(pos.current_price) || hwm;
            patch.stop_order_id = oid;
            patch.stop_price = trailLevel(t.side, mark, pct);
            patch.trail_hwm = mark; // the exchange trails from placement
            if (prevPct != null && pct < prevPct) {
              await addJournalEntry({ tradeId: t.id, kind: 'note', content: `Copied trader exited or left the roster — native trailing stop tightened to ${Number(mandate.trailing_stop_exit_pct)}% of margin (${pct.toFixed(2)}% price, order ${oid}).` });
            }
            results.push({ ticker: coin, action: prevPct == null || !current ? 'native_trail_set' : 'native_trail_tightened', stop: patch.stop_price, pct });
            await supabase.from('trades').update(patch).eq('id', t.id);
            continue;
          } catch (e) {
            results.push({ ticker: coin, action: 'replace_failed', detail: `native trailingStop failed, app-managed fallback: ${e instanceof Error ? e.message.slice(0, 140) : e}` });
          }
        } else if (!needPlace && current) {
          if (Number(current.triggerPx) > 0) patch.stop_price = Number(current.triggerPx);
          results.push({ ticker: coin, action: 'native_trail_live', stop: patch.stop_price, pct });
          await supabase.from('trades').update(patch).eq('id', t.id);
          continue;
        }
      }

      if (move && (cur == null || Math.abs(level - cur) / cur > 0.001)) {
        patch.stop_price = level;
        if (t.stop_order_id) {
          try {
            const o = await client.replaceOrder(t.stop_order_id, { stop_price: level });
            if (o?.id) patch.stop_order_id = String(o.id);
          } catch (e) {
            // Order gone (filled/cancelled) — the protector re-attaches from stop_price.
            patch.stop_order_id = null;
            results.push({ ticker: coin, action: 'replace_failed', detail: e instanceof Error ? e.message.slice(0, 160) : String(e) });
          }
        }
        if (prevPct != null && pct < prevPct) {
          await addJournalEntry({
            tradeId: t.id,
            kind: 'note',
            content: `Copied trader exited or left the roster — trailing stop tightened to ${Number(mandate.trailing_stop_exit_pct)}% of margin (${pct.toFixed(2)}% price; stop ${level.toPrecision(6)}, best ${hwm.toPrecision(6)}).`,
          });
        }
        results.push({ ticker: coin, action: prevPct == null ? 'trail_set' : pct !== prevPct ? 'trail_tightened' : 'trail_moved', stop: level, pct });
      } else {
        results.push({ ticker: coin, action: 'unchanged', stop: cur ?? undefined, pct });
      }
      await supabase.from('trades').update(patch).eq('id', t.id);
    } catch (e) {
      results.push({ ticker: t.ticker, action: 'error', detail: e instanceof Error ? e.message.slice(0, 160) : String(e) });
    }
  }
  return results;
}

const isTrailOrder = (o: any) => String(o.orderType || '').toLowerCase().includes('trailing');
const isFixedStopOrder = (o: any) => {
  const ot = String(o.orderType || '').toLowerCase();
  return !isTrailOrder(o) && ot.includes('stop') && !ot.includes('take profit');
};
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

// Profit-lock pass. The exchange does the work (fixed stop + trailing stop with
// an activation price, both placed at fill); this keeps that layout intact:
//   - not armed: make sure the fixed stop and the resting trailing order exist
//   - armed:     make sure a trailing order exists (placed now, trailing from
//                the current mark, if the exchange-side one is missing)
//   - after a scale-in: re-place whichever order no longer covers the position
//   - trailing orders left on a coin with no position are cancelled
// The fixed stop is never cancelled here: once the trail is live it sits above
// it, and the exchange drops a position stop when the position closes.
// Positions opened before profit lock (a lone 5% trail) keep that trail and
// gain the fixed stop as a backstop.
async function profitLockPass(mandate: Mandate, trades: any[], client: any): Promise<TrailResult[]> {
  const plan = profitLockPlan(mandate);
  const supabase = getSupabase();
  const results: TrailResult[] = [];

  // No view of the venue = change nothing (never cancel on a failed read).
  let liveOrders: any[];
  let positions: any[];
  try {
    [liveOrders, positions] = await Promise.all([
      info(mandate.mode, { type: 'frontendOpenOrders', user: mandate.hl_wallet_address }),
      client.getPositions(),
    ]);
    if (!Array.isArray(liveOrders) || !Array.isArray(positions)) throw new Error('unexpected venue response');
  } catch (e) {
    return trades.length ? [{ ticker: '*', action: 'skip', detail: `venue state unavailable: ${errText(e)}` }] : [];
  }
  const posByCoin = new Map<string, any>();
  for (const p of positions) if (Math.abs(Number(p.qty)) > 0) posByCoin.set(String(p.symbol).toUpperCase(), p);

  // A fixed stop that closed the position leaves its (never activated) trailing
  // order resting. Clear it so it can't act on a later position in the coin.
  // A coin we still carry an open trade for is left alone: trade row and venue
  // disagree, so it is not ours to tidy here.
  const tradedCoins = new Set(trades.map((t) => String(t.ticker).toUpperCase()));
  for (const o of liveOrders) {
    const coin = String(o.coin).toUpperCase();
    if (!o.reduceOnly || !isTrailOrder(o) || posByCoin.has(coin) || tradedCoins.has(coin)) continue;
    try {
      await client.cancelOrder(String(o.oid));
      results.push({ ticker: coin, action: 'stale_trail_cancelled', detail: `order ${o.oid}` });
    } catch { /* best-effort; retried next tick */ }
  }

  for (const t of trades) {
    try {
      const entry = Number(t.entry_price);
      if (!(entry > 0)) { results.push({ ticker: t.ticker, action: 'skip', detail: 'no entry price yet' }); continue; }
      const coin = String(t.ticker).toUpperCase();
      const pos = posByCoin.get(coin);
      if (!pos) { results.push({ ticker: coin, action: 'skip', detail: 'no live position' }); continue; }
      const qty = Math.abs(Number(pos.qty));
      const exitSide = t.side === 'long' ? 'sell' : 'buy';

      const from = new Date(t.trail_checked_at || t.entry_at || t.created_at).getTime();
      const extreme = await extremeSince(mandate.mode, coin, t.side, from).catch(() => null);
      const prevHwm = t.trail_hwm != null ? Number(t.trail_hwm) : entry;
      const hwm = extreme == null ? prevHwm
        : t.side === 'long' ? Math.max(prevHwm, extreme) : Math.min(prevHwm, extreme);

      const prevPct = t.trail_pct != null && Number(t.trail_pct) > 0 ? Number(t.trail_pct) : null;
      const armedBefore = wasArmed(prevPct, plan);
      const armed = armedBefore || isArmed(t.side, entry, hwm, plan.armPct);
      // The trade's own stop distance (volatility-widened at proposal) wins
      // over the mandate default until the trade is armed.
      const stopPct = !armedBefore && prevPct != null ? prevPct : plan.stopPct;
      const fixedLevel = fixedStopPrice(t.side, entry, stopPct);

      const coinOrders = liveOrders.filter((o) => String(o.coin).toUpperCase() === coin && o.reduceOnly);
      const fixedOrders = coinOrders.filter(isFixedStopOrder);
      const trailOrders = coinOrders.filter(isTrailOrder).sort((a, b) => Number(b.oid) - Number(a.oid));
      // An order protects the position when it covers the whole live size (a
      // scale-in leaves older orders short; size 0 = whole-position order).
      const covers = (o: any) => !(Number(o.sz) > 0) || Number(o.sz) >= qty * 0.99;
      // A fixed stop also has to sit at least as tight as this trade's level
      // (a scale-in that improves the average entry moves it; never loosened).
      const tightEnough = (o: any) => {
        const px = Number(o.triggerPx);
        return px > 0 && (t.side === 'long' ? px >= fixedLevel * 0.998 : px <= fixedLevel * 1.002);
      };
      const goodFixed = fixedOrders.find((o) => covers(o) && tightEnough(o));
      const goodTrail = trailOrders.find(covers);
      let fixedId: string | null = goodFixed ? String(goodFixed.oid) : null;
      let trailId: string | null = goodTrail ? String(goodTrail.oid) : null;
      let trailPlacedNow = false;
      const did: string[] = [];

      // 1) Fixed stop — only needed until the trail is live. New one first,
      // then the ones it replaces.
      if (!armed && !goodFixed) {
        try {
          const o: any = await client.submitOcoExit({ symbol: coin, qty, side: exitSide, stopPrice: fixedLevel, limitPrice: 0, clientOrderId: `lock-${t.id}-${Date.now()}` });
          const stale = new Set(fixedOrders.map((x) => String(x.oid)));
          const newId = String(o?.legs?.[0]?.id || o?.id || '');
          fixedId = newId && !stale.has(newId) ? newId : null;
          for (const oid of stale) { try { await client.cancelOrder(oid); } catch { /* best-effort */ } }
          did.push('fixed stop placed');
        } catch (e) {
          results.push({ ticker: coin, action: 'replace_failed', detail: `fixed stop: ${errText(e)}` });
        }
      }

      // 2) Trailing order: resting behind an activation price until armed, live after.
      if (!goodTrail) {
        try {
          const oid = String(await client.submitTrailingStop({
            symbol: coin,
            qty,
            side: exitSide,
            retracementPct: plan.lockPct,
            ...(armed ? {} : { activationPx: armPrice(t.side, entry, plan.armPct) }),
          }));
          for (const old of trailOrders) {
            if (String(old.oid) !== oid) { try { await client.cancelOrder(String(old.oid)); } catch { /* best-effort */ } }
          }
          trailId = oid;
          trailPlacedNow = true;
          did.push(armed ? 'trailing stop placed (live)' : 'trailing stop placed (resting)');
        } catch (e) {
          results.push({ ticker: coin, action: 'replace_failed', detail: `trailing stop: ${errText(e)}` });
        }
      }

      // 3) Record what protects the position now.
      let stop = fixedLevel;
      if (armed) {
        const better = (a: number, b: number) => (t.side === 'long' ? a > b : a < b);
        const mark = Number(pos.current_price) || hwm;
        const est = trailPlacedNow ? trailLevel(t.side, mark, plan.lockPct) : lockStopLevel(t.side, entry, hwm, stopPct, plan).level;
        const liveTrig = !trailPlacedNow && goodTrail ? Number(goodTrail.triggerPx) : NaN;
        stop = liveTrig > 0 && better(liveTrig, fixedLevel) ? liveTrig : trailId ? est : fixedLevel;
      }
      const patch: Record<string, any> = {
        trail_hwm: hwm,
        trail_pct: armed ? plan.lockPct : stopPct,
        trail_checked_at: new Date().toISOString(),
        stop_price: stop,
      };
      const stopId = armed ? trailId ?? fixedId : fixedId ?? trailId;
      if (stopId) patch.stop_order_id = stopId;

      if (armed && !armedBefore) {
        const moved = (t.side === 'long' ? hwm / entry - 1 : 1 - hwm / entry) * 100;
        await addJournalEntry({
          tradeId: t.id,
          kind: 'note',
          content: `Profit lock armed: best price ${hwm.toPrecision(6)} is +${moved.toFixed(1)}% from entry (arms at +${plan.armPct.toFixed(1)}%). The stop now trails ${plan.lockPct.toFixed(1)}% behind the best price (about ${stop.toPrecision(6)} now).`,
        });
      }
      results.push({
        ticker: coin,
        action: armed && !armedBefore ? 'lock_armed' : did.length ? 'lock_set' : armed ? 'lock_trailing' : 'lock_waiting',
        stop,
        pct: patch.trail_pct,
        detail: did.join(', ') || undefined,
      });
      await supabase.from('trades').update(patch).eq('id', t.id);
    } catch (e) {
      results.push({ ticker: t.ticker, action: 'error', detail: errText(e) });
    }
  }
  return results;
}
