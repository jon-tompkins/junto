// Portfolio rollups split by money type. "live" = real money (mandate.mode === 'live',
// which includes Hyperliquid); everything else is paper. Display only.

export type MoneyGroup = 'paper' | 'live';

export interface GroupRollup {
  total_capital: number;
  total_equity: number | null;
  total_cash: number | null;
  cash_pct: number | null;
  total_realized_pnl: number;
  total_unrealized_pnl: number;
  mandate_count: number;
}

export function moneyGroup(m: { mode?: string | null }): MoneyGroup {
  return m.mode === 'live' ? 'live' : 'paper';
}

// Stable key for the underlying broker account so two mandates on one account
// don't double-count its equity/cash.
export function accountKey(m: any): string {
  if (m.broker === 'hyperliquid') return `h:${m.hl_wallet_address || m.id}`;
  if (m.account_kind === 'managed') return `m:${m.alpaca_account_id || m.id}`;
  return `a:${m.alpaca_key_id || m.id}`;
}

export function rollupGroups(
  mandates: any[],
  snap: (id: string) => { equity: number | null; cash: number | null; unrealized: number | null; realized?: number },
): Record<MoneyGroup, GroupRollup> {
  const mk = () => ({ cap: 0, eq: 0, cash: 0, has: false, real: 0, unreal: 0, n: 0, seen: new Set<string>() });
  const acc = { paper: mk(), live: mk() };
  for (const m of mandates) {
    const g = acc[moneyGroup(m)];
    const s = snap(m.id);
    g.n++;
    g.cap += Number(m.capital_allotted_usd) || 0;
    g.real += s.realized || 0;
    if (s.unrealized != null) g.unreal += s.unrealized;
    const key = accountKey(m);
    if (!g.seen.has(key)) {
      g.seen.add(key);
      if (s.equity != null) { g.eq += s.equity; g.has = true; }
      if (s.cash != null) g.cash += s.cash;
    }
  }
  const out = (g: ReturnType<typeof mk>): GroupRollup => ({
    total_capital: g.cap,
    total_equity: g.has ? g.eq : null,
    total_cash: g.has ? g.cash : null,
    cash_pct: g.has && g.eq > 0 ? (g.cash / g.eq) * 100 : null,
    total_realized_pnl: g.real,
    total_unrealized_pnl: g.unreal,
    mandate_count: g.n,
  });
  return { paper: out(acc.paper), live: out(acc.live) };
}
