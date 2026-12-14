import { loadWalletSignals } from '../extract-wallets';
import { loadCatchUpSignals } from '../catch-up';
import { entriesPaused } from '../autopilot';
import type { Mandate, TickWindow } from '../types';
import type { SignalFeed } from './types';

/** Consensus catch-up entries only make sense when a new entry is possible this
 *  tick. The take-all sleeve trades fresh roster events only. */
export function wantsCatchUps(mandate: Mandate, window: TickWindow): boolean {
  return window !== 'close' && mandate.decide_mode !== 'take_all'
    && !(mandate.broker === 'hyperliquid' && entriesPaused(mandate));
}

/** Position changes by followed Hyperliquid wallets, plus catch-ups for coins we're flat on. */
export const walletFeed: SignalFeed = {
  kind: 'wallets',
  async load(mandate, ctx) {
    const ws = await loadWalletSignals(mandate);
    ctx.onReviewed?.(ws.eventCount);
    let signals = ws.signals;
    const errors: string[] = [];
    if (wantsCatchUps(mandate, ctx.window)) {
      try {
        const freshCoins = new Set(signals.map((x) => x.ticker.toUpperCase()));
        const cu = (await loadCatchUpSignals(mandate, ctx.ownTickers)).filter((x) => !freshCoins.has(x.ticker.toUpperCase()));
        signals = [...signals, ...cu];
      } catch (err: any) { errors.push(`catch_up: ${err.message}`); }
    }
    return { signals, reviewedIds: ws.reviewedEventIds, errors };
  },
};
