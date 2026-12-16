// /balance — account money view per mandate: balance, deposits, withdrawals,
// account P/L, plus the bot's own trade stats. Read-only.
import { getSupabase } from '@/lib/db/client';
import { alpacaForMandate } from './client';
import { getHlAccount, type HlAccount } from './hl-account';
import { acctKey, loadUserMandates } from './telegram-commands';
import type { Mandate } from './types';

const esc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = (n: number) => `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n < 0 ? '−' : '+'}${money(n)}`;
const day = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });

export interface TradeStats {
  closed: number; wins: number; losses: number; realized: number;
  avgWin: number; avgLoss: number; profitFactor: number | null;
  best: { ticker: string; pnl: number } | null; worst: { ticker: string; pnl: number } | null;
  realized7d: number; realized30d: number;
  longPnl: number; shortPnl: number; open: number;
}

export function tradeStats(rows: Array<{ status: string; realized_pnl_usd: any; exit_at: string | null; ticker: string; side: string }>, now = Date.now()): TradeStats {
  const closed = rows.filter((r) => r.status === 'closed');
  const pnls = closed.map((r) => ({ p: Number(r.realized_pnl_usd) || 0, r }));
  const winsArr = pnls.filter((x) => x.p > 0), lossArr = pnls.filter((x) => x.p < 0);
  const grossWin = winsArr.reduce((s, x) => s + x.p, 0), grossLoss = -lossArr.reduce((s, x) => s + x.p, 0);
  const since = (d: number) => pnls.filter((x) => x.r.exit_at && new Date(x.r.exit_at).getTime() >= now - d * 864e5).reduce((s, x) => s + x.p, 0);
  const sorted = [...pnls].sort((a, b) => b.p - a.p);
  const pick = (x?: { p: number; r: any }) => (x ? { ticker: String(x.r.ticker).toUpperCase(), pnl: x.p } : null);
  const isShort = (s: string) => /short|sell/i.test(s);
  return {
    closed: closed.length, wins: winsArr.length, losses: lossArr.length,
    realized: grossWin - grossLoss,
    avgWin: winsArr.length ? grossWin / winsArr.length : 0,
    avgLoss: lossArr.length ? grossLoss / lossArr.length : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    best: sorted.length && sorted[0].p > 0 ? pick(sorted[0]) : null,
    worst: sorted.length && sorted[sorted.length - 1].p < 0 ? pick(sorted[sorted.length - 1]) : null,
    realized7d: since(7), realized30d: since(30),
    longPnl: pnls.filter((x) => !isShort(x.r.side)).reduce((s, x) => s + x.p, 0),
    shortPnl: pnls.filter((x) => isShort(x.r.side)).reduce((s, x) => s + x.p, 0),
    open: rows.filter((r) => r.status === 'open').length,
  };
}

export function statsLines(s: TradeStats): string[] {
  if (!s.closed && !s.open) return ['<i>No bot trades yet.</i>'];
  const rate = s.closed ? Math.round((s.wins / s.closed) * 100) : 0;
  const out = [
    `<b>Bot trades</b>  ${s.closed} closed · ${s.wins}W/${s.losses}L (${rate}%) · ${s.open} open`,
    `Realized  <b>${signed(s.realized)}</b>  ·  7d ${signed(s.realized7d)}  ·  30d ${signed(s.realized30d)}`,
  ];
  if (s.closed) {
    out.push(`Avg win ${signed(s.avgWin)} · avg loss ${signed(-s.avgLoss)}${s.profitFactor != null ? ` · profit factor ${s.profitFactor.toFixed(2)}` : ''}`);
    out.push(`Longs ${signed(s.longPnl)} · shorts ${signed(s.shortPnl)}`);
    const bw = [s.best && `best ${s.best.ticker} ${signed(s.best.pnl)}`, s.worst && `worst ${s.worst.ticker} ${signed(s.worst.pnl)}`].filter(Boolean);
    if (bw.length) out.push(bw.join(' · '));
  }
  return out;
}

export function hlLines(a: HlAccount, mandateCreatedAt?: string | null): string[] {
  const lines = [
    `Balance  <b>${money(a.balance)}</b>`,
    `Deposited ${money(a.deposited)} (${a.transfers.filter((t) => t.kind === 'deposit').length}) · withdrawn ${money(a.withdrawn)} (${a.transfers.filter((t) => t.kind === 'withdrawal').length})`,
    `Net in  ${money(a.netDeposited)}  →  account P&amp;L <b>${signed(a.pnl)}</b>${a.netDeposited > 0 ? ` (${a.pnl >= 0 ? '+' : '−'}${Math.abs((a.pnl / a.netDeposited) * 100).toFixed(1)}%)` : ''}`,
  ];
  const last = a.transfers[a.transfers.length - 1];
  if (last) lines.push(`Last ${last.kind}: ${money(last.usd)}${last.token !== 'USDC' ? ` in ${esc(last.token)}` : ''} on ${day(last.t)}`);
  const created = mandateCreatedAt ? new Date(mandateCreatedAt).getTime() : null;
  if (created && a.firstActivity && a.firstActivity < created - 7 * 864e5) {
    lines.push(`<i>Wallet was funded ${day(a.firstActivity)}, before this mandate (${day(created)}), so account P&amp;L includes earlier activity.</i>`);
  }
  return lines;
}

export interface BalanceGroup {
  mandates: Mandate[];
  broker: string; mode: string;
  hl: HlAccount | null;           // Hyperliquid account history (null for Alpaca)
  equity: number | null;          // Alpaca balance when hl is null
  error: string | null;
  stats: Array<{ name: string; stats: TradeStats }>;
}

/** Everything /balance shows, one entry per broker account (shared accounts grouped). */
export async function loadBalanceGroups(userId: string, chatId?: number | string | null): Promise<BalanceGroup[]> {
  const mandates = (await loadUserMandates(userId, { chatId })).filter((m) => m.status !== 'archived');
  if (!mandates.length) return [];

  const { data: rows } = await getSupabase()
    .from('trades')
    .select('mandate_id, status, realized_pnl_usd, exit_at, ticker, side')
    .in('mandate_id', mandates.map((m) => m.id))
    .in('status', ['open', 'closed']);
  const byMandate = new Map<string, any[]>();
  for (const r of (rows || []) as any[]) byMandate.set(r.mandate_id, [...(byMandate.get(r.mandate_id) || []), r]);

  // Group mandates sharing one broker account so balances aren't double-counted.
  const groups = new Map<string, Mandate[]>();
  for (const m of mandates) groups.set(acctKey(m), [...(groups.get(acctKey(m)) || []), m]);

  return Promise.all([...groups.values()].map(async (ms) => {
    const m = ms[0];
    const g: BalanceGroup = {
      mandates: ms, broker: m.broker, mode: m.mode, hl: null, equity: null, error: null,
      stats: ms.map((x) => ({ name: x.name, stats: tradeStats(byMandate.get(x.id) || []) })),
    };
    try {
      if (m.broker === 'hyperliquid' && m.hl_wallet_address) g.hl = await getHlAccount(m.hl_wallet_address, m.mode);
      else g.equity = Number((await alpacaForMandate(m).getAccount()).equity) || 0;
    } catch (e: any) {
      g.error = String(e?.message || e).slice(0, 120);
    }
    return g;
  }));
}

export async function buildBalanceMessage(userId: string, chatId?: number | string | null): Promise<string> {
  const groups = await loadBalanceGroups(userId, chatId);
  if (!groups.length) return '<b>No mandates.</b>';
  const blocks = groups.map((g) => {
    const ms = g.mandates, m = ms[0];
    const out = [`<b>💼 ${ms.map((x) => esc(x.name)).join(' + ')}</b>  <i>${m.broker} · ${m.mode}</i>`];
    if (g.error) out.push(`⚠️ Account data unavailable: ${esc(g.error)}`);
    else if (g.hl) out.push(...hlLines(g.hl, (m as any).created_at));
    else {
      out.push(`Balance  <b>${money(g.equity || 0)}</b>${ms.length > 1 ? ' <i>(shared account)</i>' : ''}`);
      out.push(`<i>Deposit/withdrawal history is Hyperliquid-only for now${m.mode === 'paper' ? ' (paper account)' : ''}.</i>`);
    }
    for (const x of g.stats) {
      if (ms.length > 1) out.push(`<u>${esc(x.name)}</u>`);
      out.push(...statsLines(x.stats));
    }
    return out.join('\n');
  });
  return blocks.join('\n\n') + '\n\n<i>Account P&amp;L is the exchange\'s number (incl. unrealized, fees, funding). Bot trades = closed trades this app placed.</i>';
}
