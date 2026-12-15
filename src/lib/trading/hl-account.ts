// Hyperliquid account-level view: balance over time, money in/out, and P/L.
// Read-only (public info endpoint, wallet address only).
//
// Balance is HL's whole-account value (perps + spot, incl. spot USDC used as
// perp collateral). Net deposited at any point = balance − P/L since the start
// of the window, so the gap between the two lines on the chart is the P/L.
// Deposit/withdrawal totals come from the non-funding ledger, valued in USD at
// the time of each transfer.

export const BALANCE_RANGES = ['1D', '7D', '30D', 'All'] as const;
export type BalanceRange = (typeof BALANCE_RANGES)[number];
// [ms, balance usd, net deposited usd]
export type BalancePoint = [number, number, number];

export interface Transfer { t: number; kind: 'deposit' | 'withdrawal'; usd: number; token: string }

export interface HlAccount {
  balance: number;          // latest whole-account value
  pnl: number;              // all-time account P/L (HL's own number)
  deposited: number;
  withdrawn: number;
  netDeposited: number;     // deposited − withdrawn
  transfers: Transfer[];    // oldest first
  firstActivity: number | null; // ms of the wallet's first deposit/withdrawal
  ranges: Record<BalanceRange, BalancePoint[]>;
}

const RANGE_KEY: Record<BalanceRange, string> = { '1D': 'day', '7D': 'week', '30D': 'month', All: 'allTime' };

function infoUrl(mode?: string | null): string {
  return mode === 'live' ? 'https://api.hyperliquid.xyz/info' : 'https://api.hyperliquid-testnet.xyz/info';
}

async function hlInfo<T>(mode: string | null | undefined, body: Record<string, unknown>): Promise<T> {
  const r = await fetch(infoUrl(mode), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`HL ${body.type} ${r.status}`);
  return r.json() as Promise<T>;
}

// One ledger entry → a deposit/withdrawal for `wallet`, or null when it moves
// nothing in or out (perp↔spot class moves, sends to self, gas, vault moves,
// zero-value airdrops).
export function classifyLedger(entry: any, wallet: string): Transfer | null {
  const d = entry?.delta || {};
  const me = wallet.toLowerCase();
  const t = Number(entry?.time) || 0;
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  switch (d.type) {
    case 'deposit':
      return num(d.usdc) > 0 ? { t, kind: 'deposit', usd: num(d.usdc), token: 'USDC' } : null;
    case 'withdraw':
      return num(d.usdc) > 0 ? { t, kind: 'withdrawal', usd: num(d.usdc) + num(d.fee), token: 'USDC' } : null;
    case 'spotTransfer':
    case 'send':
    case 'internalTransfer':
    case 'subAccountTransfer': {
      const from = String(d.user || '').toLowerCase();
      const to = String(d.destination || '').toLowerCase();
      if (from === to) return null;
      const usd = d.usdcValue != null ? num(d.usdcValue) : num(d.usdc);
      if (usd <= 0) return null;
      const token = String(d.token || 'USDC');
      if (to === me) return { t, kind: 'deposit', usd, token };
      if (from === me) return { t, kind: 'withdrawal', usd: usd + (d.feeToken === 'USDC' || !d.feeToken ? num(d.fee) : 0), token };
      return null;
    }
    default:
      return null;
  }
}

// Pair balance with P/L by timestamp; net deposited = balance − P/L since the
// window start (pnl rebased to 0 so it matches the P/L chart).
export function balanceSeries(accountValueHistory: Array<[number, string]>, pnlHistory: Array<[number, string]>): BalancePoint[] {
  if (!accountValueHistory?.length) return [];
  const pnl = (pnlHistory || []).map(([t, v]) => [Number(t), Number(v)] as [number, number]).sort((a, b) => a[0] - b[0]);
  const base = pnl.length ? pnl[0][1] : 0;
  let j = 0;
  return accountValueHistory.map(([t, v]) => {
    const ts = Number(t);
    while (j + 1 < pnl.length && pnl[j + 1][0] <= ts) j++;
    const p = pnl.length && pnl[j][0] <= ts ? pnl[j][1] - base : 0;
    const bal = Number(v) || 0;
    return [ts, bal, bal - p] as BalancePoint;
  });
}

async function ledger(wallet: string, mode?: string | null): Promise<any[]> {
  const out: any[] = [];
  let start = 0;
  for (let page = 0; page < 10; page++) {
    const rows = await hlInfo<any[]>(mode, { type: 'userNonFundingLedgerUpdates', user: wallet, startTime: start });
    if (!Array.isArray(rows) || !rows.length) break;
    out.push(...rows);
    if (rows.length < 500) break;
    start = Number(rows[rows.length - 1].time) + 1;
  }
  // Same hash can appear twice across page edges.
  const seen = new Set<string>();
  return out.filter((r) => { const k = `${r.hash}:${r.time}:${r.delta?.type}:${r.delta?.token}:${r.delta?.amount}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

export async function getHlAccount(wallet: string, mode?: string | null): Promise<HlAccount> {
  const [portfolio, rows] = await Promise.all([
    hlInfo<Array<[string, any]>>(mode, { type: 'portfolio', user: wallet }),
    ledger(wallet, mode),
  ]);
  const byKey = new Map<string, any>(portfolio);
  const ranges = {} as Record<BalanceRange, BalancePoint[]>;
  for (const r of BALANCE_RANGES) {
    const k = byKey.get(RANGE_KEY[r]) || {};
    ranges[r] = balanceSeries(k.accountValueHistory || [], k.pnlHistory || []);
  }
  const all = byKey.get('allTime') || {};
  const lastOf = (h: Array<[number, string]> | undefined) => (h?.length ? Number(h[h.length - 1][1]) || 0 : 0);
  const transfers = rows.map((e) => classifyLedger(e, wallet)).filter((x): x is Transfer => !!x).sort((a, b) => a.t - b.t);
  const deposited = transfers.filter((x) => x.kind === 'deposit').reduce((s, x) => s + x.usd, 0);
  const withdrawn = transfers.filter((x) => x.kind === 'withdrawal').reduce((s, x) => s + x.usd, 0);
  return {
    balance: lastOf(all.accountValueHistory),
    pnl: lastOf(all.pnlHistory),
    deposited, withdrawn, netDeposited: deposited - withdrawn,
    transfers,
    firstActivity: transfers.length ? transfers[0].t : null,
    ranges,
  };
}
