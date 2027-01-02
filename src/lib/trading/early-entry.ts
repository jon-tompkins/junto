// Early-entry sleeve (Jon, Jan 2 2027). Runs on the Take-All A/B mandate with
// real money, as a test of "catch more of the run-up" ideas from the Jan 2027
// deep dive (state/hl-deep-dive-2027-01.md in the ops workspace):
//   - copy a trader's FIRST open only (fresh opens +0.63%/trade vs adds ≈ 0)
//   - skip a coin already up >6% in our direction over 24h (42% vs 68% win)
//   - start at half size; full size when 2+ roster wallets hold the same side
//   - add the rest once the trade reaches the profit-lock arm level (+5% at
//     10x); rebalance.ts already adds when more roster traders pile in
// Cooldown 0 and majors blocked are mandate settings, not code.
// Kill switch: HL_EARLY_ENTRY=off → the sleeve falls back to plain take-all.
import type { Mandate } from './types';

export const EARLY_ENTRY_MANDATES = new Set<string>([
  '28ba099e-0213-447f-b150-35aad7433e24', // HL Take-All (A/B)
]);
export const EARLY_MAX_RUN_PCT = 6;
export const EARLY_START_FRACTION = 0.5;
export const EARLY_CONSENSUS_HOLDERS = 2;
export const EARLY_PROFIT_ADD_TAG = 'profit add';
// An open older than this isn't "early" any more. Jan 2 2027: the first tick after
// unpausing copied four opens 1–11h old from the 24h lookback; all four stopped out.
export const EARLY_MAX_EVENT_AGE_MS = 90 * 60_000;

export function isEarlyEntry(m: Pick<Mandate, 'id' | 'broker'>): boolean {
  if (m.broker !== 'hyperliquid' || !EARLY_ENTRY_MANDATES.has(m.id)) return false;
  return !/^(off|0|false|no)$/i.test((process.env.HL_EARLY_ENTRY || '').trim());
}

/** Only fresh opens (and flips, which are a fresh open on the other side) trigger entries. */
export function earlyEventAllowed(kind: string): boolean {
  return kind === 'opened' || kind === 'flipped' || kind === 'closed' || kind === 'decreased';
}

/** Is an entry event fresh enough to copy? Exits/trims are always let through. */
export function earlyEventFresh(kind: string, detectedAt: string, now = Date.now()): boolean {
  if (kind === 'closed' || kind === 'decreased') return true;
  const t = Date.parse(detectedAt);
  return Number.isFinite(t) && now - t <= EARLY_MAX_EVENT_AGE_MS;
}

/** % the price moved in the trade's direction over 24h; null if unknown. */
export function run24hPct(side: 'long' | 'short', price: number, prevDayPx: number | null | undefined): number | null {
  if (!(price > 0) || !(Number(prevDayPx) > 0)) return null;
  const chg = (price / Number(prevDayPx) - 1) * 100;
  return side === 'long' ? chg : -chg;
}

/** Reason to skip, or null. Unknown 24h price fails closed. */
export function earlyRunBlock(side: 'long' | 'short', price: number, prevDayPx: number | null | undefined, maxRun = EARLY_MAX_RUN_PCT): string | null {
  const run = run24hPct(side, price, prevDayPx);
  if (run == null) return '24h price change unknown (early-entry fails closed)';
  return run > maxRun ? `already ran ${run.toFixed(1)}% our way in 24h (early-entry max ${maxRun}%)` : null;
}

/** Fraction of the max position to open with. */
export function earlySizeFraction(alignedHolders: number): number {
  return alignedHolders >= EARLY_CONSENSUS_HOLDERS ? 1 : EARLY_START_FRACTION;
}

/** Top the position up to full once it reaches the arm level — once per trade, only if room is meaningful. */
export function profitAddDue(a: { side: string; avgEntry: number; mark: number; armPct: number; curMargin: number; maxMargin: number; alreadyAdded: boolean }): boolean {
  if (a.alreadyAdded || !(a.avgEntry > 0) || !(a.mark > 0) || !(a.armPct > 0)) return false;
  if (!(a.maxMargin > 0) || a.curMargin >= a.maxMargin * 0.8) return false;
  const gain = (a.side === 'short' ? a.avgEntry / a.mark - 1 : a.mark / a.avgEntry - 1) * 100;
  return gain >= a.armPct - 1e-9;
}
