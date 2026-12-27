import { getSupabase } from '@/lib/db/client';
import { alpacaForMandate } from './client';
import { getOpenTrades, updateTrade, addJournalEntry } from './db';
import { sliceUnrealized } from './pnl';
import type { Mandate } from './types';

// Stable key for the underlying broker account (dedupe shared accounts).
export function acctKey(m: any): string {
  if (m.broker === 'hyperliquid') return `h:${m.hl_wallet_address || m.id}`;
  if (m.account_kind === 'managed') return `m:${m.alpaca_account_id || m.id}`;
  return `a:${m.alpaca_key_id || m.id}`;
}

function escapeHtml(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fmtUsd(n: number): string {
  const sign = n < 0 ? '-' : '+';
  return `${sign}$${Math.abs(n).toFixed(2)}`;
}

// Commands run inside a mandate's Telegram group only see the mandate(s) bound
// to that group; in a DM (or an unbound chat) they see all of the user's.
// Old paused/archived mandates still bound to the group are dropped when an
// active one is bound, so a bare /pause targets the live mandate.
export function scopeToChat<T extends { telegram_chat_id?: string | null; status?: string }>(mandates: T[], chatId?: number | string | null): T[] {
  if (chatId == null) return mandates;
  const bound = mandates.filter((m) => m.telegram_chat_id != null && String(m.telegram_chat_id) === String(chatId));
  if (!bound.length) return mandates;
  const active = bound.filter((m) => m.status === 'active');
  return active.length ? active : bound;
}

export async function loadUserMandates(userId: string, opts: { activeOnly?: boolean; chatId?: number | string | null } = {}): Promise<Mandate[]> {
  const q = getSupabase().from('trading_mandates').select('*').eq('user_id', userId);
  if (opts.activeOnly) q.eq('status', 'active');
  const { data } = await q;
  return scopeToChat((data || []) as Mandate[], opts.chatId);
}

// /pnl — realized today / 7d / all-time + total unrealized across all mandates.
export interface PnlSummary {
  realizedToday: number; realized7d: number; realizedAll: number;
  unrealized: number; equity: number | null;
  closedCount: number; wins: number;
  recent: Array<{ ticker: string; side: string; pnl: number; exitAt: string | null }>;
}

export async function computePnl(userId: string, chatId?: number | string | null): Promise<PnlSummary | null> {
  const mandates = await loadUserMandates(userId, { chatId });
  if (!mandates.length) return null;

  const ids = mandates.map(m => m.id);
  const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const sinceToday = new Date(); sinceToday.setHours(0, 0, 0, 0);

  const { data: closed } = await getSupabase()
    .from('trades')
    .select('realized_pnl_usd, exit_at, mandate_id, ticker, side')
    .in('mandate_id', ids)
    .eq('status', 'closed');

  let realizedToday = 0, realized7d = 0, realizedAll = 0, wins = 0;
  for (const t of (closed || []) as any[]) {
    const pnl = Number(t.realized_pnl_usd) || 0;
    realizedAll += pnl;
    if (pnl > 0) wins++;
    if (t.exit_at && t.exit_at >= since7d) realized7d += pnl;
    if (t.exit_at && new Date(t.exit_at) >= sinceToday) realizedToday += pnl;
  }

  // Open slices per mandate for per-slice unrealized (broker blends shared names).
  const { data: openRows } = await getSupabase()
    .from('trades')
    .select('mandate_id, ticker, entry_price, qty, side')
    .in('mandate_id', ids)
    .eq('status', 'open');
  const slicesByMandate = new Map<string, Array<{ sym: string; entry: number; qty: number; side: string }>>();
  for (const t of (openRows || []) as any[]) {
    const arr = slicesByMandate.get(t.mandate_id) || [];
    arr.push({ sym: String(t.ticker).toUpperCase(), entry: Number(t.entry_price) || 0, qty: Number(t.qty) || 0, side: t.side });
    slicesByMandate.set(t.mandate_id, arr);
  }

  let totalUnrealized = 0;
  let totalEquity = 0;
  let equityKnown = false;
  const seenAccounts = new Set<string>();
  await Promise.all(mandates.map(async (m) => {
    try {
      const alp = alpacaForMandate(m);
      const [acct, positions] = await Promise.all([
        alp.getAccount().catch(() => null),
        alp.getPositions().catch(() => []),
      ]);
      // Equity is account-level — count each underlying account once.
      const key = acctKey(m);
      if (acct && !seenAccounts.has(key)) { seenAccounts.add(key); totalEquity += Number(acct.equity) || 0; equityKnown = true; }
      // Unrealized is per-slice off the shared mark.
      const markBySym = new Map<string, number>();
      for (const p of positions) markBySym.set(String(p.symbol).toUpperCase(), Number(p.current_price) || 0);
      for (const sl of slicesByMandate.get(m.id) || []) totalUnrealized += sliceUnrealized(sl.side, sl.entry, sl.qty, markBySym.get(sl.sym) || 0);
    } catch { /* skip */ }
  }));

  const recent = ((closed || []) as any[])
    .filter((t) => t.exit_at)
    .sort((a, b) => String(b.exit_at).localeCompare(String(a.exit_at)))
    .slice(0, 6)
    .map((t) => ({ ticker: String(t.ticker).toUpperCase(), side: t.side, pnl: Number(t.realized_pnl_usd) || 0, exitAt: t.exit_at }));

  return {
    realizedToday, realized7d, realizedAll, unrealized: totalUnrealized,
    equity: equityKnown ? totalEquity : null,
    closedCount: (closed || []).length, wins, recent,
  };
}

export async function buildPnlMessage(userId: string, chatId?: number | string | null): Promise<string> {
  const p = await computePnl(userId, chatId);
  if (!p) return '<b>No mandates.</b>';
  const lines = [
    '<b>📈 P&amp;L</b>',
    '',
    `Today realized:    <b>${fmtUsd(p.realizedToday)}</b>`,
    `7d realized:       <b>${fmtUsd(p.realized7d)}</b>`,
    `All-time realized: <b>${fmtUsd(p.realizedAll)}</b>`,
    `Unrealized (open): <b>${fmtUsd(p.unrealized)}</b>`,
  ];
  if (p.equity != null) lines.push(`Equity:            <b>$${p.equity.toFixed(2)}</b>`);
  return lines.join('\n');
}

// /mandates — list with status, mode, open count, capital.
export async function buildMandatesMessage(userId: string, chatId?: number | string | null): Promise<string> {
  const mandates = await loadUserMandates(userId, { chatId });
  if (!mandates.length) return '<b>No mandates.</b>';

  const ids = mandates.map(m => m.id);
  const { data: trades } = await getSupabase()
    .from('trades')
    .select('mandate_id, status')
    .in('mandate_id', ids)
    .in('status', ['open', 'pending']);
  const openByMandate = new Map<string, number>();
  for (const t of (trades || []) as any[]) {
    openByMandate.set(t.mandate_id, (openByMandate.get(t.mandate_id) || 0) + 1);
  }

  const lines = ['<b>📋 Mandates</b>', ''];
  for (const m of mandates) {
    const open = openByMandate.get(m.id) || 0;
    const statusEmoji = m.status === 'active' ? '🟢' : m.status === 'paused' ? '⏸️' : '🗄️';
    lines.push(`${statusEmoji} <b>${escapeHtml(m.name)}</b>  <i>${m.mode}</i>`);
    lines.push(`   ${open} open · $${Number(m.capital_allotted_usd).toFixed(0)} cap · ${m.status}`);
  }
  return lines.join('\n');
}

// /pause <name> · /resume <name> — set status by case-insensitive prefix match.
export async function setMandateStatus(
  userId: string,
  query: string,
  newStatus: 'active' | 'paused',
  chatId?: number | string | null,
): Promise<string> {
  const mandates = await loadUserMandates(userId, { chatId });
  if (!mandates.length) return 'No mandates to update.';

  const q = query.trim().toLowerCase();
  // In a group bound to a single mandate, a bare /pause or /resume targets it.
  if (!q && mandates.length !== 1) return `Usage: <code>/${newStatus === 'paused' ? 'pause' : 'resume'} &lt;mandate name&gt;</code>`;

  const matches = q ? mandates.filter(m => m.name.toLowerCase().includes(q)) : mandates;
  if (matches.length === 0) return `No mandate matches "${escapeHtml(query)}".`;
  if (matches.length > 1) {
    return `Ambiguous — "${escapeHtml(query)}" matches: ${matches.map(m => m.name).join(', ')}`;
  }

  const m = matches[0];
  if (m.status === newStatus) return `<b>${escapeHtml(m.name)}</b> is already ${newStatus}.`;

  const { error } = await getSupabase()
    .from('trading_mandates')
    // Resuming re-baselines the daily-loss gate, or it would trip again at once.
    .update({ status: newStatus, updated_at: new Date().toISOString(), ...(newStatus === 'active' ? { day_start_date: null, daily_loss_tripped_at: null } : {}) })
    .eq('id', m.id);
  if (error) return `❌ ${error.message}`;

  const verb = newStatus === 'paused' ? '⏸️ Paused' : '▶️ Resumed';
  return `${verb} <b>${escapeHtml(m.name)}</b>.`;
}

// Kill switch: pause every active mandate the user owns; with `flatten`, also
// market-close all open HL positions on them. Resume individually with /resume.
export async function killAll(userId: string, flatten: boolean, chatId?: number | string | null): Promise<string> {
  const mandates = (await loadUserMandates(userId, { chatId })).filter((m) => m.status === 'active');
  if (!mandates.length) return 'No active mandates — nothing to stop.';
  await getSupabase().from('trading_mandates').update({ status: 'paused', updated_at: new Date().toISOString() }).in('id', mandates.map((m) => m.id));
  const lines: string[] = [];
  for (const m of mandates) {
    let note = 'paused';
    if (flatten && m.broker === 'hyperliquid') {
      const { flattenMandate } = await import('./autopilot');
      const closed = await flattenMandate(m as any, 'kill switch');
      note += closed.length ? ` · closed ${closed.join(', ')}` : ' · nothing open';
    }
    lines.push(`• <b>${escapeHtml(m.name)}</b> — ${note}`);
  }
  return `🛑 <b>Kill switch</b>${flatten ? ' (flatten)' : ''}\n${lines.join('\n')}\n\nExchange stops stay live${flatten ? '' : ' on open positions'}. /resume &lt;name&gt; to restart.`;
}

// Match one of the user's mandates by id-prefix (names collide; ids don't). The
// web shows the exact `/bind <id>` command to copy, so users never type a UUID.
async function matchMandateById(userId: string, idArg: string): Promise<{ ok: true; m: any } | { ok: false; msg: string }> {
  const id = idArg.trim().toLowerCase();
  if (!id) return { ok: false, msg: 'Usage: <code>/bind &lt;mandate-id&gt;</code> — copy the exact command from the mandate page (Settings → Telegram).' };
  const { data: mandates } = await getSupabase().from('trading_mandates').select('id, name, user_id, pending_tg_chat_id').eq('user_id', userId);
  const matches = (mandates || []).filter((m: any) => String(m.id).toLowerCase().startsWith(id));
  if (matches.length === 0) return { ok: false, msg: `No mandate of yours matches id <code>${escapeHtml(idArg)}</code>. Copy the bind command from the mandate page.` };
  if (matches.length > 1) return { ok: false, msg: 'Ambiguous id — use more characters.' };
  return { ok: true, m: matches[0] };
}

// /bind <mandate-id> in a group: RECORD a pending binding (does not activate). The
// owner confirms it via the inline button or on the web mandate page.
export async function requestMandateBind(userId: string, idArg: string, chatId: number, chatTitle: string | null):
  Promise<{ text: string; replyMarkup?: import('@/lib/telegram/client').InlineKeyboardMarkup }> {
  const r = await matchMandateById(userId, idArg);
  if (!r.ok) return { text: r.msg };
  const m = r.m;
  const { error } = await getSupabase().from('trading_mandates').update({
    pending_tg_chat_id: String(chatId),
    pending_tg_chat_title: chatTitle || null,
    pending_tg_requested_at: new Date().toISOString(),
  }).eq('id', m.id);
  if (error) return { text: `❌ ${error.message}` };
  const base = (process.env.NEXTAUTH_URL || 'https://myjunto.xyz').replace(/\/$/, '');
  return {
    text: `🔗 <b>Bind requested</b> — ${escapeHtml(m.name)} → this chat.\n\n` +
      `⚠️ Not active yet. For security, you must approve this from your logged-in account: open the mandate on myjunto.xyz → Settings → <b>Confirm bind</b>.\n\n` +
      `This makes sure only the signed-in owner can route cards to a chat.`,
    replyMarkup: { inline_keyboard: [[
      { text: '🌐 Open mandate to confirm', url: `${base}/trading/${m.id}` },
    ]] },
  };
}

// Bind confirmation is intentionally WEB-ONLY (logged-in owner approves on the
// mandate page) — see the PATCH confirm_binding path. No Telegram-side confirm,
// so possessing a mandate id can never activate routing from chat alone.

// /unbind <mandate-id> — clear routing (back to DM). Low-risk removal, immediate.
export async function unbindMandate(userId: string, idArg: string): Promise<string> {
  const r = await matchMandateById(userId, idArg);
  if (!r.ok) return r.msg.replace('/bind', '/unbind');
  await getSupabase().from('trading_mandates').update({ telegram_chat_id: null, pending_tg_chat_id: null, pending_tg_chat_title: null, updated_at: new Date().toISOString() }).eq('id', r.m.id);
  return `✅ <b>${escapeHtml(r.m.name)}</b> unbound — cards go back to your DM.`;
}

// /close <ticker> — market-close any open trades in this ticker across all mandates.
export async function closeTickerCommand(userId: string, ticker: string, chatId?: number | string | null): Promise<string> {
  const sym = ticker.trim().toUpperCase().replace(/^\$/, '');
  if (!sym) return 'Usage: <code>/close TICKER</code>';

  const mandates = await loadUserMandates(userId, { chatId });
  if (!mandates.length) return 'No mandates.';

  const results: string[] = [];
  for (const m of mandates) {
    const open = await getOpenTrades(m.id);
    const matching = open.filter(t => t.ticker.toUpperCase() === sym && t.status === 'open');
    if (!matching.length) continue;

    try {
      const alp = alpacaForMandate(m);
      // Release held shares first (open protective orders block a position DELETE
      // with 403 "insufficient qty available"). Cancel this symbol's open orders,
      // let the hold release, then market-close.
      const openOrders = await alp.listOpenOrders().catch(() => [] as any[]);
      let cancelled = 0;
      for (const o of openOrders) {
        if ((o.symbol || '').toUpperCase() === sym) { try { await alp.cancelOrder(o.id); cancelled++; } catch { /* ignore */ } }
      }
      if (cancelled > 0) await new Promise((r) => setTimeout(r, 2000));
      await alp.closePosition(sym);
      for (const t of matching) {
        // HL: leave the row open — the monitor sees the position vanish and
        // finalizes it with the real exit fill, P/L and fees (setting 'closed'
        // here dropped all three). Other brokers keep the direct close.
        if (m.broker !== 'hyperliquid') await updateTrade(t.id, { status: 'closed' });
        await addJournalEntry({
          tradeId: t.id,
          kind: 'exit',
          content: `[market-closed via Telegram /close ${sym}]`,
        });
      }
      if (m.broker === 'hyperliquid') {
        const { finalizeClosedNow } = await import('./monitor');
        await finalizeClosedNow(m as any, matching.map((t) => t.id), { note: `closed via /close ${sym}` });
      }
      results.push(`✅ ${escapeHtml(m.name)}: closed ${matching.length} ${sym} (${matching.reduce((s, t) => s + Number(t.qty), 0)} sh)`);
    } catch (err: any) {
      results.push(`❌ ${escapeHtml(m.name)}: ${(err?.message || 'broker error').slice(0, 150)}`);
    }
  }

  if (!results.length) return `No open ${escapeHtml(sym)} position found.`;
  return results.join('\n');
}

// /ticks — last 5 tick runs across user's mandates, with errors flagged.
export async function buildTicksMessage(userId: string, chatId?: number | string | null): Promise<string> {
  const mandates = await loadUserMandates(userId, { chatId });
  if (!mandates.length) return '<b>No mandates.</b>';

  const ids = mandates.map(m => m.id);
  const { data: ticks } = await getSupabase()
    .from('trading_tick_runs')
    .select('mandate_id, window, tweets_reviewed, signals_extracted, trades_proposed, monitored_closed, errors, created_at')
    .in('mandate_id', ids)
    .order('created_at', { ascending: false })
    .limit(8);

  if (!ticks || !ticks.length) return '<b>No tick runs yet.</b>';

  const nameById = new Map(mandates.map(m => [m.id, m.name]));
  const lines = ['<b>⏱ Recent ticks</b>', ''];
  for (const t of ticks as any[]) {
    const when = new Date(t.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const errs = Array.isArray(t.errors) && t.errors.length ? ` <b>· ${t.errors.length} errors</b>` : '';
    lines.push(`<b>${escapeHtml(nameById.get(t.mandate_id) || '?')}</b> ${t.window} — ${when}`);
    lines.push(`   ${t.tweets_reviewed}t · ${t.signals_extracted}s · ${t.trades_proposed} proposed · ${t.monitored_closed} closed${errs}`);
  }
  return lines.join('\n');
}
