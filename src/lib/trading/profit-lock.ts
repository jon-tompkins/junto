// Profit-lock exits + risk-based size cap for Hyperliquid trailing mandates.
//
// Replaces the always-on high-water trail (stop = best price − 5%, tightened to
// 1% when the copied trader left) with:
//
//   1. a FIXED stop one stop-distance from entry (mandate trailing_stop_pct ÷
//      leverage; volatility-widened per trade as before), and
//   2. a trailing stop that only starts once price has moved one stop-distance
//      in our favour ("armed"), then follows the best price at 0.6 × that
//      distance. At the 10x / 50%-of-margin default: stop −5%, arm at +5%,
//      trail 3%, so an armed trade can no longer close below about +1.85%.
//
// Nothing tightens when the copied trader exits or drops off the roster.
//
// Why (deep dive Jan 2027, 123 live entries Oct 16 – Jan 2, replayed on 5m/15m
// candles with fees + slippage): the 5% trail from the high-water mark stopped
// trades out on ordinary pullbacks (median hold 8h vs the traders' ~2 days) and
// the 1% tightened trail closed winners the moment a wallet rotated off the
// roster. Same entries, this rule: +1.73% per trade vs +0.34% actual; paired
// difference +1.38% ± 0.49 (fit Oct–Nov +1.41, validation Dec–Jan +1.33). Any
// tighten-on-trader-exit variant did worse in both periods.
//
// The size cap exists because a full-size position was 1.3 × equity: one 5%
// stop cost 6.5% of the account and two stops hit the 10% daily-loss pause.
// Capping the loss at the stop to RISK_PER_TRADE_PCT of equity halves position
// size at the default stop; in the portfolio replay that cut max drawdown from
// ~38% to ~21% while keeping the per-trade edge.
//
// Kill switches (env): HL_PROFIT_LOCK=off restores the old trail;
// HL_RISK_PER_TRADE_PCT=0 removes the size cap (or set another % to retune it).
import type { Mandate } from './types';

export const ARM_RATIO = 1;
export const LOCK_RATIO = 0.6;
export const RISK_PER_TRADE_PCT = 3.25;

type TrailMandate = Pick<Mandate, 'broker' | 'trailing_stop_pct' | 'hl_max_leverage'>;

export interface LockPlan {
  stopPct: number; // fixed stop, % of price from entry
  armPct: number; // favourable move, % of price, that starts the trail
  lockPct: number; // trail distance once armed, % of price from the best
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const dir = (side: string) => (side === 'short' ? -1 : 1);

export function profitLockEnabled(mandate: TrailMandate): boolean {
  if (mandate.broker !== 'hyperliquid' || !(Number(mandate.trailing_stop_pct) > 0)) return false;
  return !/^(off|0|false|no)$/i.test((process.env.HL_PROFIT_LOCK || '').trim());
}

export function profitLockPlan(mandate: Pick<Mandate, 'trailing_stop_pct' | 'hl_max_leverage'>): LockPlan {
  const stopPct = Number(mandate.trailing_stop_pct) / Math.max(1, Number(mandate.hl_max_leverage) || 1);
  return { stopPct: round4(stopPct), armPct: round4(stopPct * ARM_RATIO), lockPct: round4(stopPct * LOCK_RATIO) };
}

export function fixedStopPrice(side: string, entry: number, stopPct: number): number {
  return entry * (1 - (dir(side) * stopPct) / 100);
}

export function armPrice(side: string, entry: number, armPct: number): number {
  return entry * (1 + (dir(side) * armPct) / 100);
}

// Has the best price since entry reached the arm level?
export function isArmed(side: string, entry: number, best: number, armPct: number): boolean {
  if (!(entry > 0) || !(best > 0)) return false;
  return dir(side) * (best / entry - 1) * 100 >= armPct - 1e-9;
}

// trades.trail_pct stores the distance currently applied: the initial stop
// distance before arming, the (smaller) lock trail after.
export function wasArmed(trailPct: number | null | undefined, plan: LockPlan): boolean {
  return trailPct != null && Number(trailPct) > 0 && Number(trailPct) <= plan.lockPct + 1e-9;
}

// Where the protective stop sits for a given best price: the fixed stop until
// armed, then the better of it and the trail behind the best price.
export function lockStopLevel(side: string, entry: number, best: number, stopPct: number, plan: LockPlan): { level: number; armed: boolean } {
  const fixed = fixedStopPrice(side, entry, stopPct);
  if (!isArmed(side, entry, best, plan.armPct)) return { level: fixed, armed: false };
  const trail = best * (1 - (dir(side) * plan.lockPct) / 100);
  return { level: dir(side) > 0 ? Math.max(fixed, trail) : Math.min(fixed, trail), armed: true };
}

export function riskPerTradePct(): number {
  const raw = (process.env.HL_RISK_PER_TRADE_PCT || '').trim();
  if (!raw) return RISK_PER_TRADE_PCT;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : RISK_PER_TRADE_PCT;
}

// Largest position notional whose loss at the stop stays within the per-trade
// risk budget. null = no cap (disabled, or inputs unusable).
export function riskCapNotional(equity: number, stopPct: number, riskPct = riskPerTradePct()): number | null {
  if (!(riskPct > 0) || !(equity > 0) || !(stopPct > 0)) return null;
  return (equity * riskPct) / stopPct;
}

// Cap a new order's margin so the whole position (what we already hold in the
// coin + this order) stays inside the risk budget.
export function capMarginToRisk(marginUsd: number, a: { equity: number; stopPct: number; leverage: number; heldNotional?: number; riskPct?: number }): { margin: number; capped: boolean; capNotional: number | null } {
  const capNotional = riskCapNotional(a.equity, a.stopPct, a.riskPct);
  if (capNotional == null) return { margin: marginUsd, capped: false, capNotional: null };
  const lev = Math.max(1, a.leverage || 1);
  const room = Math.max(0, capNotional - Math.max(0, a.heldNotional || 0)) / lev;
  return marginUsd > room ? { margin: room, capped: true, capNotional } : { margin: marginUsd, capped: false, capNotional };
}

// Per-position margin ceiling: the mandate's max position, limited by the risk
// budget at the mandate's base stop distance.
export function maxPositionMargin(mandate: Pick<Mandate, 'broker' | 'max_position_pct' | 'trailing_stop_pct' | 'hl_max_leverage'>, equity: number): number {
  const byMandate = (equity * Number(mandate.max_position_pct || 0)) / 100;
  if (mandate.broker !== 'hyperliquid' || !(Number(mandate.trailing_stop_pct) > 0)) return byMandate;
  const cap = riskCapNotional(equity, profitLockPlan(mandate).stopPct);
  return cap == null ? byMandate : Math.min(byMandate, cap / Math.max(1, Number(mandate.hl_max_leverage) || 1));
}
