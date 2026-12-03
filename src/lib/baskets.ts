// Shared basket types, validation and wallet-auth message format (client + server).
export interface BasketLeg { market: string; side: 'long' | 'short'; weight: number }
export interface Basket {
  id?: string; owner?: string; symbol: string; description: string;
  legs: BasketLeg[]; drift_pct: number; is_public: boolean;
}

export const authMessage = (owner: string, exp: number) => `myjunto baskets access for ${owner.toLowerCase()} until ${exp}`;
export const AUTH_TTL_MS = 7 * 24 * 3600 * 1000;

/** Returns an error string, or null if valid. */
export function validateBasket(b: Basket): string | null {
  if (!/^[A-Za-z0-9._-]{2,16}$/.test(b.symbol)) return 'Symbol must be 2-16 letters/numbers.';
  if ((b.description ?? '').length > 280) return 'Description is max 280 characters.';
  if (!Array.isArray(b.legs) || b.legs.length < 1 || b.legs.length > 20) return 'Add 1-20 legs.';
  for (const l of b.legs) {
    if (!l.market) return 'Every leg needs a market.';
    if (l.side !== 'long' && l.side !== 'short') return 'Every leg needs a side.';
    if (!(l.weight > 0)) return 'Every weight must be above 0.';
  }
  if (new Set(b.legs.map((l) => l.market.toLowerCase())).size !== b.legs.length) return 'Each market can only appear once.';
  const total = b.legs.reduce((s, l) => s + l.weight, 0);
  if (Math.abs(total - 100) > 0.01) return `Weights must total 100% (currently ${+total.toFixed(2)}%).`;
  if (!(b.drift_pct > 0 && b.drift_pct <= 100)) return 'Rebalance drift must be between 0 and 100%.';
  return null;
}
