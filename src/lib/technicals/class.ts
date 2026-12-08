import { resolveListedClass } from '@/lib/prices';
import { MIN_BARS } from './phase';

export type StoredAssetClass = 'crypto' | 'equity';

/** Sector `Crypto` is the coin profile. Any other sector is an equity profile. */
export function storedAssetClass(row: { sector?: string | null } | null | undefined): StoredAssetClass | null {
  if (!row?.sector) return null;
  return row.sector === 'Crypto' ? 'crypto' : 'equity';
}

/**
 * True when a stored technicals row was built for a different asset than the
 * one we resolve now. Callers must not serve its phase, series, or close.
 */
export function technicalsMismatch(
  ticker: string,
  row: { sector?: string | null } | null | undefined,
  cryptoVote = 0,
): boolean {
  const stored = storedAssetClass(row);
  if (!stored) return false;
  const resolved = resolveListedClass(ticker, cryptoVote);
  if (resolved === 'theme') return false;
  return resolved !== stored;
}

export type ShortHistoryAction = 'clear' | 'skip';

/**
 * Phase needs MIN_BARS. A newly listed equity (ANT has ~13 sessions) cannot
 * be classified yet. If the stored row is the other asset, drop it so the
 * token's phase and series are not left in place until the equity has 60 bars.
 */
export function shortHistoryAction(args: {
  ticker: string;
  barCount: number;
  storedSector: string | null;
  cryptoVote?: number;
}): ShortHistoryAction {
  if (args.barCount >= MIN_BARS) return 'skip';
  if (!technicalsMismatch(args.ticker, { sector: args.storedSector }, args.cryptoVote ?? 0)) return 'skip';
  return 'clear';
}
