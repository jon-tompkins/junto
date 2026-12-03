import type { Basket } from '@/lib/baskets';
import type { Market, OrderIntent } from '@/lib/trading/hl-browser';

export const MIN_LEG_USD = 10; // Hyperliquid minimum order value

/** Expand a basket into one order per leg. `flip` inverts every leg (used for "Add to short"). */
export function basketOrders(b: Basket, markets: Market[], margin: number, lev: number, flip: boolean) {
  const by = new Map(markets.map((m) => [m.name.toLowerCase(), m]));
  const total = margin * lev;
  const legs = b.legs.map((l) => {
    const m = by.get(l.market.toLowerCase());
    const usd = (total * l.weight) / 100;
    const isBuy = (l.side === 'long') !== flip;
    return { leg: l, m, usd, isBuy };
  });
  const orders: OrderIntent[] = legs.filter((x) => x.m).map((x) => ({ market: x.m!, isBuy: x.isBuy, usd: x.usd, leverage: lev }));
  return {
    legs, orders, total,
    missing: legs.filter((x) => !x.m).map((x) => x.leg.market),
    small: legs.filter((x) => x.m && x.usd < MIN_LEG_USD).map((x) => x.leg.market),
    maxLev: Math.max(1, Math.min(50, ...legs.map((x) => x.m?.maxLeverage ?? 50))),
    net: legs.reduce((s, x) => s + (x.isBuy ? x.usd : -x.usd), 0),
  };
}
