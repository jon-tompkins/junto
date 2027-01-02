// Account equity / free cash for a Hyperliquid wallet.
//
// Unified-account and portfolio-margin wallets keep ONE collateral pool: the
// spot USDC balance. Its `total` already carries perp P&L (it moves tick for
// tick with unrealized P&L), and `hold` is the slice currently backing perp
// positions. HL's docs: "For API users, unified account and portfolio margin
// show all balances and holds in the spot clearinghouse state. Individual perp
// dex user states are not meaningful."
//
// The old formula (perp accountValue + spot total − hold) is only right at the
// instant of a settlement. Between settlements the perp accountValue and the
// spot total BOTH move with unrealized P&L, so a fast move was counted twice —
// a −3.5% drop read as −7%, which tripped the daily-loss pause early (Jan 1
// 2027: true loss 6.3–7.7%, limit 10%, tripped) and mis-sized entries.
//
// Standard (non-unified) wallets keep perp and spot separate, so there we still
// add the perp account value to the free spot USDC.
export interface HlBalances {
  perpAccountValue: number;
  perpWithdrawable: number;
  spotUsdcTotal: number;
  spotUsdcHold: number;
  // null = mode unknown (lookup failed) → legacy formula.
  unified: boolean | null;
}

export function isUnifiedAbstraction(mode: unknown): boolean {
  return mode === 'unifiedAccount' || mode === 'portfolioMargin';
}

export function hlAccountTotals(b: HlBalances): { equity: number; cash: number } {
  const total = Math.max(0, Number(b.spotUsdcTotal) || 0);
  const hold = Math.max(0, Number(b.spotUsdcHold) || 0);
  const free = Math.max(0, total - hold);
  if (b.unified) return { equity: total, cash: free };
  const perp = Number(b.perpAccountValue) || 0;
  return { equity: perp + free, cash: (Number(b.perpWithdrawable) || 0) + free };
}
