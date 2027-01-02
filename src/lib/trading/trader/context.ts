// What the trader knows when you talk to it: the live book, its record, the
// playbook and what it passed on. Read-only. A section that fails to load says
// so, because "unavailable" and "nothing there" lead to very different advice.
import { getSupabase } from '@/lib/db/client';
import { getTechnicals } from '@/lib/technicals/read';
import { alpacaForMandate } from '../client';
import { loadRosterBook, type RosterBook } from '../consensus';
import { getClosedTrades, getJournalEntriesForTrades, getOpenTrades, getRecentTickRuns, type TradeRow } from '../db';
import { hlPerps } from '../hl-perps';
import { reasonBucket } from '../activity-check';
import { buildScorecardBlock } from '../trader-scorecard';
import { isTrailing, trailPricePct } from '../trailing-stops';
import { profitLockEnabled, profitLockPlan, riskPerTradePct } from '../profit-lock';
import type { Mandate } from '../types';

const usd = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
const hoursAgo = (iso: string | null, now = Date.now()) => (iso ? `${((now - Date.parse(iso)) / 3_600_000).toFixed(1)}h ago` : 'unknown');

export async function section(title: string, load: () => Promise<string>): Promise<string> {
  try {
    return `## ${title}\n${(await load()) || '(none)'}`;
  } catch (err) {
    console.error(`[trader context] ${title}`, err);
    return `## ${title}\nUNAVAILABLE right now (failed to load). Do not treat this as empty.`;
  }
}

export function settingsText(m: Mandate): string {
  const lines = [
    `Broker ${m.broker}, ${m.mode} money, execution ${m.execution_mode}, status ${m.status}`,
    `Max position ${m.max_position_pct}% of equity${m.broker === 'hyperliquid' ? ' as margin' : ''}, daily loss limit ${m.daily_loss_limit_pct}%`,
  ];
  if (m.broker === 'hyperliquid') {
    lines.push(`Leverage per position up to ${m.hl_max_leverage}x, total leverage cap ${m.max_total_leverage ?? 'none'}x, max ${m.max_new_positions_per_day ?? 'unlimited'} new positions a day, coin cooldown ${m.coin_cooldown_hours ?? 0}h, max chase past the traders' entry ${m.max_entry_chase_pct ?? 'n/a'}%`);
    if (profitLockEnabled(m)) {
      const plan = profitLockPlan(m);
      const risk = riskPerTradePct();
      lines.push(`Stop ${plan.stopPct.toFixed(1)}% from entry in price terms. Once a trade is up ${plan.armPct.toFixed(1)}% the stop trails ${plan.lockPct.toFixed(1)}% behind the best price (profit lock). Nothing tightens when the copied trader exits`);
      if (risk > 0) lines.push(`Position size is capped so one stop costs at most ${risk}% of the account`);
    } else if (isTrailing(m)) {
      const exit = Number(m.trailing_stop_exit_pct) || 0;
      lines.push(`Trailing stop ${trailPricePct(m, Number(m.trailing_stop_pct)).toFixed(1)}% in price terms${exit ? `, tightened to ${trailPricePct(m, exit).toFixed(1)}% once the copied trader exits` : ''}`);
    }
  }
  if (m.decide_mode === 'take_all') lines.push('This sleeve takes every signal that passes the code gates. No judgement step reads the playbook, so playbook edits would change nothing here.');
  return lines.map((l) => `- ${l}`).join('\n');
}

export function recordText(closed: Pick<TradeRow, 'side' | 'realized_pnl_usd' | 'exit_at'>[], now = Date.now()): string {
  const known = closed.filter((t) => t.realized_pnl_usd != null);
  const line = (label: string, rows: typeof known) => {
    const pnl = rows.reduce((s, t) => s + Number(t.realized_pnl_usd), 0);
    const wins = rows.filter((t) => Number(t.realized_pnl_usd) > 0).length;
    return `- ${label}: ${rows.length} trades, ${wins} winners, ${usd(pnl)}`;
  };
  const within = (d: number) => known.filter((t) => t.exit_at && now - Date.parse(t.exit_at) <= d * 86_400_000);
  const out = [line('all time', known), line('last 30 days', within(30)), line('last 7 days', within(7)),
    line('longs', known.filter((t) => t.side === 'long')), line('shorts', known.filter((t) => t.side === 'short'))];
  const best = [...known].sort((a, b) => Number(b.realized_pnl_usd) - Number(a.realized_pnl_usd))[0];
  if (best && known.length > 1) out.push(line('all time without the single best trade', known.filter((t) => t !== best)));
  if (known.length < closed.length) out.push(`- ${closed.length - known.length} closed trades have no recorded result and are left out`);
  return `${out.join('\n')}\nRealized results as recorded; fees and funding may not be included.`;
}

export function rosterText(book: RosterBook, limit = 15): string {
  const sum = (xs: { value: number }[]) => xs.reduce((s, x) => s + x.value, 0);
  return [...book.entries()]
    .map(([coin, b]) => ({ coin, l: b.long.length, s: b.short.length, lv: sum(b.long), sv: sum(b.short) }))
    .sort((a, b) => b.l + b.s - (a.l + a.s) || b.lv + b.sv - (a.lv + a.sv))
    .slice(0, limit)
    .map((r) => `- ${r.coin}: ${r.l} long ($${(r.lv / 1e6).toFixed(2)}M) vs ${r.s} short ($${(r.sv / 1e6).toFixed(2)}M)`)
    .join('\n');
}

async function bookText(m: Mandate): Promise<string> {
  if (m.broker === 'hyperliquid' && m.hl_wallet_address) {
    const p = await hlPerps(m.hl_wallet_address, m.mode);
    const head = `Equity ${usd(p.collateral)}, exposure ${usd(p.notional)} (${p.effective_leverage.toFixed(2)}x), free collateral ${usd(p.free_collateral)}`;
    return [head, ...p.positions.map((x: any) =>
      `- ${x.coin} ${x.side} ${usd(x.value)} at ${x.leverage}x, entry ${x.entry}, now ${x.mark.toPrecision(5)}, unrealized ${usd(x.unrealized_pnl)}, stop ${x.stop_px ? `${x.stop_px} (${x.stop_away_pct?.toFixed(1)}% away)` : 'NONE FOUND'}, liquidation ${x.liq_px ?? 'n/a'}`)].join('\n');
  }
  const broker = alpacaForMandate(m as any);
  const [acct, pos] = await Promise.all([broker.getAccount(), broker.getPositions()]);
  return [`Account equity ${usd(Number(acct.equity))} (the account may be shared with other strategies)`, ...pos.map((x: any) =>
    `- ${x.symbol} ${x.side} qty ${x.qty}, entry ${x.avg_entry_price}, now ${x.current_price}, unrealized ${usd(Number(x.unrealized_pl))}`)].join('\n');
}

export async function buildTraderContext(m: Mandate, others: Mandate[]): Promise<string> {
  const now = Date.now();
  const parts = await Promise.all([
    section('Settings (enforced by code, the playbook cannot change them)', async () => settingsText(m)),
    section('Live book', () => bookText(m)),
    section('Why each open trade is on', async () => {
      const open = await getOpenTrades(m.id);
      const j = await getJournalEntriesForTrades(open.map((t) => t.id), ['entry']);
      return open.map((t) => `- ${t.ticker} ${t.side} [${t.status}], opened ${hoursAgo(t.entry_at, now)}: ${String(j.find((e: any) => e.trade_id === t.id)?.content || 'no thesis recorded').slice(0, 500)}`).join('\n');
    }),
    section('Track record', async () => recordText(await getClosedTrades(m.id, 1000), now)),
    section('Last 20 closed trades', async () => {
      const closed = await getClosedTrades(m.id, 20);
      const j = await getJournalEntriesForTrades(closed.map((t) => t.id), ['post_mortem']);
      return closed.map((t) => `- ${t.ticker} ${t.side}, closed ${hoursAgo(t.exit_at, now)}, ${t.realized_pnl_usd == null ? 'result unknown' : usd(Number(t.realized_pnl_usd))}: ${String(j.find((e: any) => e.trade_id === t.id)?.content || '').slice(0, 220)}`).join('\n');
    }),
    section('Signals in the last 7 days', async () => {
      const { data, error } = await getSupabase().from('trading_signals')
        .select('ticker, direction, conviction, decision, decision_reason, tick_at').eq('mandate_id', m.id)
        .gte('tick_at', new Date(now - 7 * 86_400_000).toISOString()).order('tick_at', { ascending: false }).limit(1000);
      if (error) throw new Error(error.message);
      const rows = (data || []) as any[];
      const counts = new Map<string, number>();
      for (const r of rows) { const b = reasonBucket(r.decision, r.decision_reason); counts.set(b, (counts.get(b) || 0) + 1); }
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, n]) => `- ${n}x ${k}`);
      const latest = rows.slice(0, 20).map((r) => `- ${hoursAgo(r.tick_at, now)} ${r.ticker} ${r.direction} conviction ${r.conviction}: ${r.decision}${r.decision_reason ? ` (${String(r.decision_reason).slice(0, 160)})` : ''}`);
      return rows.length ? `${rows.length} signals. Outcomes:\n${top.join('\n')}\nMost recent:\n${latest.join('\n')}` : '';
    }),
    section('Last engine runs', async () => (await getRecentTickRuns(m.id, 3)).map((r: any) => `- ${hoursAgo(r.created_at, now)}: ${r.signals_extracted} signals, ${r.trades_proposed} trades${r.errors?.length ? `, errors: ${String(r.errors).slice(0, 200)}` : ''}${r.note ? ` (${String(r.note).slice(0, 160)})` : ''}`).join('\n')),
    ...(m.broker === 'hyperliquid' ? [
      section('How signals worked out, including ones we passed on', async () => (await buildScorecardBlock(m.id)).trim()),
      ...(m.junto_id ? [section('What the followed traders hold now', async () => {
        const book = await loadRosterBook(m.junto_id!);
        if (!book.size) throw new Error('no fresh roster snapshot'); // a whole roster holding nothing means stale data
        return rosterText(book);
      })] : []),
    ] : []),
    section('Price trend', async () => {
      const open = await getOpenTrades(m.id);
      const names = [...new Set([...open.map((t) => t.ticker), ...(m.broker === 'hyperliquid' ? ['BTC', 'ETH'] : ['SPY', 'QQQ'])])];
      const t = await getTechnicals(names);
      return names.map((n) => { const r = t.get(n); return r ? `- ${r.ticker}: ${r.phase}${r.phase_since ? ` since ${r.phase_since}` : ''} (as of ${r.as_of})` : `- ${n}: no chart data`; }).join('\n');
    }),
    section('Lessons learned so far', async () => (m.use_learnings ? m.learnings || '' : 'Learning is switched off for this strategy.')),
    section('Other strategies on this account', async () => others.map((o) => `- ${o.name}: ${o.broker}, ${o.mode}, ${o.execution_mode}`).join('\n')),
  ]);
  return `# Strategy: ${m.name}\nTime now: ${new Date(now).toISOString()}\n\n## Playbook (the guidelines, exact text)\n${m.guidelines || '(empty)'}\n\n${parts.join('\n\n')}`;
}
