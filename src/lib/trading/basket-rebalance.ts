// Pure rebalance planner for auto-rebalancing baskets. No I/O. Decides what (if anything) to trade,
// and — more importantly — when to REFUSE and pause instead of trading.
//
// Model: the basket's gross notional is held constant; weights are restored. Drift is relative per leg
// (|actual − target| / target ≥ drift_pct%). It never opens a leg that isn't held and never flips a leg
// that is on the wrong side: those pause the basket for a human to look at.

import type { BasketLeg } from '@/lib/baskets';
import type { Market, Pos } from './hl-browser';

export const MIN_ORDER_USD = 10;

export interface PlanOrder { market: Market; isBuy: boolean; sizeCoins: number; usd: number; reduceOnly: boolean }
export interface LegState { market: string; side: 'long' | 'short'; weight: number; actual: number; target: number; driftPct: number }
export type Plan =
  | { status: 'ok'; gross: number; legs: LegState[]; maxDrift: number; orders: PlanOrder[]; turnover: number }
  | { status: 'paused'; reason: string; gross: number; legs: LegState[] };

export function planRebalance(
  legs: BasketLeg[], driftPct: number, positions: Pos[], markets: Market[], maxTurnoverUsd: number,
): Plan {
  const byCoin = new Map<string, Pos>();
  for (const p of positions) if (!p.spot) byCoin.set(p.coin, p);
  const mk = new Map(markets.map((m) => [m.name, m]));

  const state: LegState[] = [];
  for (const l of legs) {
    const p = byCoin.get(l.market);
    const sameSide = p && p.side === l.side;
    state.push({ market: l.market, side: l.side, weight: l.weight, actual: sameSide ? p!.notional : 0, target: 0, driftPct: 0 });
  }
  const gross = state.reduce((s, x) => s + x.actual, 0);

  for (const l of legs) {
    const p = byCoin.get(l.market);
    if (!p) return { status: 'paused', reason: `${l.market} is not held — basket was closed or partly closed`, gross, legs: state };
    if (p.side !== l.side) return { status: 'paused', reason: `${l.market} is on the opposite side to the basket`, gross, legs: state };
    if (!mk.get(l.market)) return { status: 'paused', reason: `${l.market} market not found`, gross, legs: state };
  }
  if (!(gross > 0)) return { status: 'paused', reason: 'basket has no open notional', gross, legs: state };

  for (const s of state) {
    s.target = (gross * s.weight) / 100;
    s.driftPct = s.target > 0 ? (Math.abs(s.actual - s.target) / s.target) * 100 : 0;
  }
  const maxDrift = Math.max(...state.map((s) => s.driftPct));
  if (maxDrift < driftPct) return { status: 'ok', gross, legs: state, maxDrift, orders: [], turnover: 0 };

  const orders: PlanOrder[] = [];
  for (const s of state) {
    const delta = s.target - s.actual; // >0: add to the leg, <0: trim it
    const usd = Math.abs(delta);
    if (usd < MIN_ORDER_USD) continue;
    const m = mk.get(s.market)!;
    const grow = delta > 0;
    const sz = usd / m.mid;
    orders.push({ market: m, isBuy: grow === (s.side === 'long'), sizeCoins: sz, usd, reduceOnly: !grow });
  }
  const turnover = orders.reduce((t, o) => t + o.usd, 0);
  if (turnover > maxTurnoverUsd) {
    return { status: 'paused', reason: `rebalance needs $${Math.round(turnover)} of trades, over your $${Math.round(maxTurnoverUsd)} cap`, gross, legs: state };
  }
  // Trims first (they free margin), then adds.
  orders.sort((a, b) => Number(b.reduceOnly) - Number(a.reduceOnly));
  return { status: 'ok', gross, legs: state, maxDrift, orders, turnover };
}
