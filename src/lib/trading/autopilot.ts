// Autopilot for Hyperliquid mandates: the hard risk gates that make unattended
// trading safe, plus the sizing/filters every wallet-copy entry goes through.
//
//   execution_mode  approval  — every entry and exit needs a Telegram tap
//                   auto_exit — exits (close suggestions) run automatically;
//                               entries still need approval
//                   full_auto — entries and exits run automatically
//
// Gates: daily-loss flatten+pause (auto modes only), total exposure cap, entry
// filters (coin volume, chase, per-day cap, per-coin cooldown) and sqrt-of-
// notional sizing for wallet-copy signals.
import { getSupabase } from '@/lib/db/client';
import { sendTelegramMessage } from '@/lib/telegram/client';
import { getUserTelegramChatId } from '@/lib/telegram/link';
import { alpacaForMandate } from './client';
import { addJournalEntry } from './db';
import { maxPositionMargin } from './profit-lock';
import type { Mandate } from './types';
import { isEarlyEntry, earlyRunBlock } from './early-entry';

const INFO = { paper: 'https://api.hyperliquid-testnet.xyz/info', live: 'https://api.hyperliquid.xyz/info' };
const ADDR_RE = /address\/(0x[0-9a-fA-F]{40})/;

async function info(mode: 'paper' | 'live', body: unknown): Promise<any> {
  const r = await fetch(INFO[mode], { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
  if (!r.ok) throw new Error(`HL info ${r.status}`);
  return r.json();
}

export const WALLET_STATE_MAX_AGE_MS = 60 * 60_000;

export const autoExits = (m: Mandate) => m.execution_mode === 'auto_exit' || m.execution_mode === 'full_auto';
export const autoEntries = (m: Mandate) => m.execution_mode === 'full_auto';
/** Brokers/modes allowed to execute unattended: Hyperliquid (own gates) and Alpaca PAPER only. */
export const autoCapable = (m: Mandate) => m.broker === 'hyperliquid' || (m.broker === 'alpaca' && m.mode === 'paper');
/**
 * Alpaca mandates of the same user may share one broker account (slice model).
 * Closing is symbol-wide there (DELETE /positions + cancel every exit order), so
 * auto entries/exits stand down to a human tap when another of the user's Alpaca
 * mandates holds the same ticker.
 */
export async function tickerHeldByOtherAlpacaMandate(m: Mandate, ticker: string): Promise<boolean> {
  const sb = getSupabase();
  const { data: siblings } = await sb.from('trading_mandates').select('id')
    .eq('user_id', m.user_id).eq('broker', 'alpaca').neq('id', m.id);
  const ids = (siblings ?? []).map((r: { id: string }) => r.id);
  if (!ids.length) return false;
  const { count } = await sb.from('trades').select('id', { count: 'exact', head: true })
    .in('mandate_id', ids).eq('ticker', ticker.toUpperCase()).in('status', ['pending', 'submitted', 'open']);
  return (count ?? 0) > 0;
}

/** Alpaca paper auto-entry cap when max_new_positions_per_day isn't set. */
export const ALPACA_AUTO_DEFAULT_DAILY_ENTRIES = 3;

export async function notifyMandate(mandate: Mandate, text: string): Promise<void> {
  const chat = mandate.telegram_chat_id || (await getUserTelegramChatId(mandate.user_id));
  if (chat) await sendTelegramMessage(chat, text).catch(() => {});
}

// ── Flatten: cancel every exit order and market-close every open position.
export async function flattenMandate(mandate: Mandate, reason: string): Promise<string[]> {
  const client = alpacaForMandate(mandate);
  const supabase = getSupabase();
  const { data: open } = await supabase.from('trades').select('id, ticker, side').eq('mandate_id', mandate.id).eq('status', 'open');
  const orders = await client.listOpenOrders().catch(() => [] as any[]);
  const closed: string[] = [];
  const closedIds: string[] = [];
  for (const t of open || []) {
    const sym = String(t.ticker).toUpperCase();
    for (const o of orders.filter((x: any) => String(x.symbol).toUpperCase() === sym)) {
      try { await client.cancelOrder(o.id); } catch { /* already gone */ }
    }
    try {
      await client.closePosition(sym);
      closed.push(sym);
      closedIds.push(t.id);
      await addJournalEntry({ tradeId: t.id, kind: 'daily', content: `[auto-flattened: ${reason}]` });
    } catch (e: any) {
      await addJournalEntry({ tradeId: t.id, kind: 'daily', content: `[auto-flatten FAILED: ${String(e?.message).slice(0, 160)}]` });
    }
  }
  if (closedIds.length) {
    const { finalizeClosedNow } = await import('./monitor');
    await finalizeClosedNow(mandate, closedIds, { note: `auto-flattened: ${reason}` });
  }
  return closed;
}

// ── Daily loss gate. Snapshots equity at the first check of each UTC day; if
// equity falls daily_loss_limit_pct below it, flatten everything and pause.
// Hitting the daily-loss limit pauses NEW entries (and position adds) for this
// long. Open positions are left to their native trailing stops — no flatten.
export const DAILY_LOSS_PAUSE_HOURS = 10;
export const entriesPaused = (m: Pick<Mandate, 'entries_paused_until'>): boolean =>
  !!m.entries_paused_until && new Date(m.entries_paused_until).getTime() > Date.now();

export async function checkDailyLoss(mandate: Mandate): Promise<{ tripped: boolean; lossPct: number | null }> {
  const limit = Number(mandate.daily_loss_limit_pct);
  if (mandate.broker !== 'hyperliquid' || !(limit > 0)) return { tripped: false, lossPct: null };
  const acct = await alpacaForMandate(mandate).getAccount();
  const equity = Number(acct.equity);
  if (!(equity > 0)) return { tripped: false, lossPct: null };
  const today = new Date().toISOString().slice(0, 10);
  const supabase = getSupabase();
  if (mandate.day_start_date !== today || !(Number(mandate.day_start_equity) > 0)) {
    await supabase.from('trading_mandates').update({ day_start_equity: equity, day_start_date: today }).eq('id', mandate.id);
    mandate.day_start_equity = equity;
    mandate.day_start_date = today;
    return { tripped: false, lossPct: 0 };
  }
  const start = Number(mandate.day_start_equity);
  const lossPct = ((start - equity) / start) * 100;
  // Enforced only when the mandate trades unattended; in approval mode the
  // limit stays advisory (the human is the gate) so tight legacy limits don't
  // suddenly flatten books.
  if (mandate.execution_mode === 'approval') return { tripped: false, lossPct };
  if (lossPct < limit) return { tripped: false, lossPct };

  // Already paused this window: nothing more to do (and don't re-alert).
  if (entriesPaused(mandate)) return { tripped: false, lossPct };

  const reason = `daily loss ${lossPct.toFixed(1)}% ≥ limit ${limit}% (equity $${start.toFixed(0)} → $${equity.toFixed(0)})`;
  const until = new Date(Date.now() + DAILY_LOSS_PAUSE_HOURS * 3_600_000).toISOString();
  await supabase.from('trading_mandates').update({ entries_paused_until: until, daily_loss_tripped_at: new Date().toISOString() }).eq('id', mandate.id);
  mandate.entries_paused_until = until;
  await notifyMandate(mandate, `⏸ <b>${mandate.name}</b>: daily loss limit hit — ${reason}.\nNo new entries or adds for ${DAILY_LOSS_PAUSE_HOURS}h (until ${until.slice(11, 16)} UTC). Open positions stay on their trailing stops.`);
  return { tripped: false, lossPct };
}

// ── Entry context: everything the per-decision gate needs, loaded once per tick.
export interface EntryContext {
  equity: number;
  openNotional: number;
  entriesToday: number;
  lastEntryByCoin: Map<string, number>;
  dayVolume: Map<string, number>;
  prevDayPx?: Map<string, number>; // price 24h ago per coin (early-entry run check)
  walletPositions: Map<string, any[]>; // address -> positions snapshot
  ownByCoin?: Map<string, OwnPosition>; // this mandate's own open positions
  lastEventWinExit?: Map<string, boolean>; // coin's latest trade event was a profitable exit
}

/**
 * Coin cooldown applies after ANY exit (Dec 31 2026 data check, reverting the
 * win-exit carve-out from #275): first same-side signal <8h after a WIN exit was a
 * coin flip (48% hit, median 24h −0.45%, median drawdown −4.2%, 43% past −5%) —
 * i.e. chop. Kept as a function so the policy is one place.
 */
export function cooldownApplies(_lastEventWasWinExit: boolean | undefined): boolean {
  return true;
}

export interface OwnPosition { side: 'long' | 'short'; notional: number; upl: number }

/**
 * Cooldown top-up (Jon, Dec 31 2026): the per-coin cooldown exists to stop us
 * following traders who keep chasing a name on a LOSING trade. So inside the
 * cooldown we still allow a same-side add when our own position is flat-or-green
 * and below max size; the add is capped to the room left. Losing, opposite side,
 * or no position (e.g. just stopped out) → stays blocked.
 */
export function cooldownTopUpRoom(own: OwnPosition | undefined, side: 'long' | 'short', maxMarginUsd: number, leverage: number): { room: number } | { blocked: string } {
  if (!own) return { blocked: 'no open position' };
  if (own.side !== side) return { blocked: `holding ${own.side}` };
  if (own.upl < 0) return { blocked: 'position losing' };
  const room = maxMarginUsd - own.notional / Math.max(1, leverage);
  if (room < maxMarginUsd * 0.1) return { blocked: 'at max size' };
  return { room };
}

export async function loadEntryContext(mandate: Mandate, equity: number, positions: any[]): Promise<EntryContext> {
  const supabase = getSupabase();
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data: recent } = await supabase
    .from('trades')
    .select('ticker, created_at, exit_at, status, realized_pnl_usd')
    .eq('mandate_id', mandate.id)
    .or(`created_at.gte.${since},exit_at.gte.${since}`)
    .in('status', ['open', 'submitted', 'closed', 'pending']);
  const today = new Date().toISOString().slice(0, 10);
  const lastEntryByCoin = new Map<string, number>();
  const lastEventWinExit = new Map<string, boolean>();
  let entriesToday = 0;
  for (const t of recent || []) {
    // Cooldown runs from the coin's last entry OR exit, whichever is later, so a
    // stop-out isn't followed by an immediate re-entry into the same coin.
    const ts = Math.max(new Date(t.created_at).getTime(), t.exit_at ? new Date(t.exit_at).getTime() : 0);
    const sym = String(t.ticker).toUpperCase();
    if (t.status !== 'pending' && String(t.created_at).slice(0, 10) === today) entriesToday++;
    if (ts >= (lastEntryByCoin.get(sym) || 0)) lastEventWinExit.set(sym, !!t.exit_at && t.status === 'closed' && Number(t.realized_pnl_usd) > 0);
    lastEntryByCoin.set(sym, Math.max(lastEntryByCoin.get(sym) || 0, ts));
  }
  // Fail CLOSED: if HL meta or wallet state can't be loaded, throw — the tick
  // then skips entries this round rather than trading with the filters off.
  const dayVolume = new Map<string, number>();
  const [meta, ctxs] = await info(mandate.mode, { type: 'metaAndAssetCtxs' });
  const prevDayPx = new Map<string, number>();
  (meta?.universe || []).forEach((a: any, i: number) => {
    dayVolume.set(String(a.name).toUpperCase(), Number(ctxs?.[i]?.dayNtlVlm) || 0);
    const p = Number(ctxs?.[i]?.prevDayPx);
    if (p > 0) prevDayPx.set(String(a.name).toUpperCase(), p);
  });
  if (dayVolume.size === 0) throw new Error('HL meta returned an empty universe');
  const walletPositions = new Map<string, any[]>();
  const { data: states, error: stErr } = await supabase.from('hl_wallet_state').select('address, positions, updated_at');
  if (stErr) throw new Error(`hl_wallet_state: ${stErr.message}`);
  // Snapshots older than this are ignored (treated as unknown → entry rejected).
  const maxAge = WALLET_STATE_MAX_AGE_MS;
  // Only this mandate's roster: hl_wallet_state also holds wallets tracked for other juntos, which
  // must not count toward aligned holders / copied notional.
  const roster = mandate.junto_id ? await (await import('./rebalance')).rosterAddresses(mandate.junto_id) : null;
  for (const s of states || []) {
    if (Date.now() - new Date(s.updated_at).getTime() > maxAge) continue;
    if (roster && !roster.has(String(s.address).toLowerCase())) continue;
    walletPositions.set(String(s.address).toLowerCase(), (s.positions as any[]) || []);
  }
  const openNotional = positions.reduce((n: number, p: any) => n + Math.abs(Number(p.market_value) || 0), 0);
  const ownByCoin = new Map<string, OwnPosition>();
  for (const p of positions) {
    const sym = String(p.symbol).toUpperCase();
    const prev = ownByCoin.get(sym);
    const side = p.side === 'short' ? 'short' : 'long';
    ownByCoin.set(sym, { side, notional: (prev?.notional || 0) + Math.abs(Number(p.market_value) || 0), upl: (prev?.upl || 0) + (Number(p.unrealized_pl) || 0) });
  }
  return { equity, openNotional, entriesToday, lastEntryByCoin, lastEventWinExit, dayVolume, prevDayPx, walletPositions, ownByCoin };
}

// sqrt sizing: the copied traders' combined notional in this coin+side, scaled
// so a $ref position gets full size, smaller ones (hedges) proportionally less.
// Floor 0.5: stacked on conviction sizing, a 0.2 floor made copies too small.
export function sqrtWeight(copiedNotional: number, ref: number): number {
  if (!(copiedNotional > 0) || !(ref > 0)) return 1;
  return Math.min(1, Math.max(0.5, Math.sqrt(copiedNotional / ref)));
}

// Conviction-tier sizing for HL copy mandates: the model scores conviction
// (1-5) and code turns it into a fraction of the max position (margin), rather
// than the model picking dollars (it anchored small).
export function convictionFraction(conviction: number): number {
  if (conviction >= 5) return 1;
  if (conviction >= 4) return 0.85;
  if (conviction >= 3) return 0.7;
  return 0.5;
}

export interface EntryVerdict { ok: boolean; reason?: string; weight: number; copiedNotional: number; alignedHolders?: number; topUp?: { roomMargin: number }; consensusChase?: { movedPct: number; scale: number; holders: number; ratio: number } }

// Strong-consensus chase allowance (Jon, Dec 31 2026, after ZEC ran +29% while
// every long signal hit the 2% chase gate): when 3+ roster wallets hold the
// coin on our side and they outweigh the opposite side ≥2:1 in notional, allow
// entries up to CONSENSUS_CHASE_PCT past the traders' entry, at reduced size.
export const CONSENSUS_CHASE_PCT = 10;
export const CONSENSUS_MIN_HOLDERS = 3;
export const CONSENSUS_MIN_RATIO = 2;
export const CONSENSUS_CHASE_SIZE = 0.5;

/** Roster notional on each side of a coin (dust excluded). */
export function sideNotional(walletPositions: Map<string, any[]>, coin: string): { long: number; short: number } {
  let long = 0, short = 0;
  for (const positions of walletPositions.values()) {
    const p = (positions || []).find((x) => String(x.coin).toUpperCase() === coin);
    if (!p) continue;
    const v = Math.abs(Number(p.positionValue) || 0);
    if (v < MIN_ALIGNED_USD) continue;
    if (Number(p.szi) > 0) long += v; else if (Number(p.szi) < 0) short += v;
  }
  return { long, short };
}

/** Pure: may a chase-gated entry go ahead under the strong-consensus allowance? */
export function consensusChaseOk(movedPct: number, alignedHolders: number, aligned: number, opposing: number): { ok: boolean; ratio: number } {
  const ratio = opposing > 0 ? aligned / opposing : Infinity;
  return { ok: movedPct <= CONSENSUS_CHASE_PCT && alignedHolders >= CONSENSUS_MIN_HOLDERS && aligned > 0 && ratio >= CONSENSUS_MIN_RATIO, ratio };
}

// Single-trader entries are allowed but at reduced size (Jon, Dec 10 2026):
// when only one tracked wallet holds the coin+side, halve the margin.
export const SINGLE_TRADER_SIZE = 0.5;
export function singleTraderScale(alignedHolders: number): number {
  return alignedHolders <= 1 ? SINGLE_TRADER_SIZE : 1;
}

// How many fresh roster snapshots hold coin on this side (dust under MIN_ALIGNED_USD doesn't count).
export const MIN_ALIGNED_USD = 1_000;
export function countAlignedHolders(walletPositions: Map<string, any[]>, coin: string, side: 'long' | 'short'): number {
  let n = 0;
  for (const positions of walletPositions.values()) {
    const p = (positions || []).find((x) => String(x.coin).toUpperCase() === coin);
    if (!p || p.positionValue != null && Math.abs(Number(p.positionValue)) < MIN_ALIGNED_USD) continue;
    if (side === 'long' ? Number(p.szi) > 0 : Number(p.szi) < 0) n++;
  }
  return n;
}

// Chase reference = the copied traders' LATEST add, not their average entry
// (Jon, Dec 31 2026): a whale that opened at $780 and added at $940 today made us
// look 8-10% late even when we reacted in minutes. The latest "burst" = open fills
// within ADD_BURST_MS of the most recent one, VWAP'd.
export const ADD_LOOKBACK_MS = 48 * 3_600_000;
export const ADD_BURST_MS = 60 * 60_000;

/** Pure: VWAP of the most recent burst of open fills for coin+side, or null. */
export function latestAddRef(fills: { coin: string; dir: string; px: any; sz: any; time: number }[], coin: string, side: 'long' | 'short', now = Date.now()): { px: number; time: number } | null {
  const want = side === 'long' ? 'open long' : 'open short';
  const adds = fills.filter((f) => String(f.coin).toUpperCase() === coin.toUpperCase() && String(f.dir).toLowerCase() === want && now - f.time <= ADD_LOOKBACK_MS && Number(f.px) > 0 && Number(f.sz) > 0);
  if (!adds.length) return null;
  const last = Math.max(...adds.map((f) => f.time));
  const burst = adds.filter((f) => last - f.time <= ADD_BURST_MS);
  const sz = burst.reduce((n, f) => n + Number(f.sz), 0);
  const px = burst.reduce((n, f) => n + Number(f.px) * Number(f.sz), 0) / sz;
  return { px, time: last };
}

/** Latest add price across the copied wallets (hypurrscan links); null if none in the lookback. Wallet fills are mainnet. */
export async function copiedLatestAddPx(sourceUrls: string[], coin: string, side: 'long' | 'short'): Promise<number | null> {
  const wallets = [...new Set(sourceUrls.map((u) => ADDR_RE.exec(u)?.[1]?.toLowerCase()).filter((a): a is string => !!a))];
  let best: { px: number; time: number } | null = null;
  for (const w of wallets) {
    const fills = await info('live', { type: 'userFillsByTime', user: w, startTime: Date.now() - ADD_LOOKBACK_MS, aggregateByTime: true });
    const r = latestAddRef(Array.isArray(fills) ? fills : [], coin, side);
    if (r && (!best || r.time > best.time)) best = r;
  }
  return best ? best.px : null;
}

// Per-decision gate for HL entries. `price` = live mark; `marginUsd` = the
// engine's margin budget before weighting; `leverage` = mandate cap.
export function gateEntry(
  mandate: Mandate,
  ctx: EntryContext,
  decision: { ticker: string; side: 'long' | 'short'; source_urls: string[] },
  price: number,
  marginUsd: number,
  leverage: number,
  latestAddPx?: number | null,
): EntryVerdict {
  const coin = decision.ticker.toUpperCase();
  const wallets = decision.source_urls.map((u) => ADDR_RE.exec(u)?.[1]?.toLowerCase()).filter((a): a is string => !!a);
  const holders = wallets
    .map((w) => (ctx.walletPositions.get(w) || []).find((p) => String(p.coin).toUpperCase() === coin && (decision.side === 'long' ? p.szi > 0 : p.szi < 0)))
    .filter(Boolean) as any[];
  const copiedNotional = holders.reduce((n, p) => n + (Number(p.positionValue) || 0), 0);
  const isWalletCopy = wallets.length > 0;
  // A wallet-copy entry must still be backed by a fresh snapshot showing a
  // copied trader in this coin+side. Otherwise sizing (weight 1) and the chase
  // check would silently fall back to "full size, no check".
  if (isWalletCopy && holders.length === 0) {
    return { ok: false, reason: `no fresh wallet snapshot shows a copied trader holding ${coin} ${decision.side}`, weight: 0, copiedNotional: 0 };
  }
  const weight = isWalletCopy ? sqrtWeight(copiedNotional, Number(mandate.sizing_ref_notional_usd) || 1_000_000) : 1;
  const alignedHolders = countAlignedHolders(ctx.walletPositions, coin, decision.side);
  let consensusChase: EntryVerdict['consensusChase'];
  let topUp: EntryVerdict['topUp'];
  const verdict = (ok: boolean, reason?: string): EntryVerdict => ({ ok, reason, weight, copiedNotional, alignedHolders, consensusChase, topUp });

  // Hard ticker allow/block lists (decide.ts only filters the signals the model
  // sees; the model's output isn't trusted to respect them).
  if (mandate.allowed_tickers?.length && !mandate.allowed_tickers.map((t) => t.toUpperCase()).includes(coin)) return verdict(false, `${coin} not in allowed tickers`);
  if (mandate.blocked_tickers?.length && mandate.blocked_tickers.map((t) => t.toUpperCase()).includes(coin)) return verdict(false, `${coin} is blocked`);

  const maxDay = Number(mandate.max_new_positions_per_day);
  if (maxDay > 0 && ctx.entriesToday >= maxDay) return verdict(false, `daily entry cap (${maxDay}) reached`);

  const cooldownH = Number(mandate.coin_cooldown_hours);
  const last = ctx.lastEntryByCoin.get(coin);
  if (cooldownH > 0 && last && Date.now() - last < cooldownH * 3_600_000 && cooldownApplies(ctx.lastEventWinExit?.get(coin))) {
    const maxMargin = maxPositionMargin(mandate, ctx.equity);
    const t = cooldownTopUpRoom(ctx.ownByCoin?.get(coin), decision.side, maxMargin, leverage);
    if ('blocked' in t) return verdict(false, `${coin} cooldown (${cooldownH}h; ${t.blocked})`);
    topUp = { roomMargin: t.room };
  }

  const minVol = Number(mandate.min_coin_volume_usd);
  const vol = ctx.dayVolume.get(coin);
  if (minVol > 0 && vol == null) return verdict(false, `${coin} 24h volume unknown`);
  if (minVol > 0 && vol != null && vol < minVol) return verdict(false, `${coin} 24h volume $${(vol / 1e6).toFixed(1)}M < $${(minVol / 1e6).toFixed(0)}M`);

  // Early-entry sleeve: skip coins that already ran >6% our way in 24h.
  if (isEarlyEntry(mandate)) {
    const block = earlyRunBlock(decision.side, price, ctx.prevDayPx?.get(coin));
    if (block) return verdict(false, `${coin} ${block}`);
  }

  // Chase check: price already ran away from the copied traders' entry.
  const chase = Number(mandate.max_entry_chase_pct);
  if (chase > 0 && holders.length) {
    // Prefer the copied traders' latest add; fall back to their size-weighted average entry.
    const avgEntry = holders.reduce((n, p) => n + Number(p.entryPx || 0) * Number(p.positionValue || 0), 0) / Math.max(1e-9, copiedNotional);
    const wEntry = latestAddPx && latestAddPx > 0 ? latestAddPx : avgEntry;
    const refLabel = latestAddPx && latestAddPx > 0 ? "traders' latest add" : "traders' entry";
    if (wEntry > 0) {
      const moved = decision.side === 'long' ? (price - wEntry) / wEntry * 100 : (wEntry - price) / wEntry * 100;
      if (moved > chase) {
        const sides = sideNotional(ctx.walletPositions, coin);
        const aligned = decision.side === 'long' ? sides.long : sides.short;
        const opposing = decision.side === 'long' ? sides.short : sides.long;
        const cc = consensusChaseOk(moved, alignedHolders, aligned, opposing);
        if (!cc.ok) return verdict(false, `price already ${moved.toFixed(1)}% past ${refLabel} (max ${chase}%; consensus ${alignedHolders} holders, ${Number.isFinite(cc.ratio) ? cc.ratio.toFixed(1) : '∞'}:1)`);
        consensusChase = { movedPct: moved, scale: CONSENSUS_CHASE_SIZE, holders: alignedHolders, ratio: cc.ratio };
      }
    }
  }

  // Total exposure cap: open notional + this order ≤ max_total_leverage × equity.
  const maxLev = Number(mandate.max_total_leverage);
  if (maxLev > 0 && ctx.equity > 0) {
    const orderNotional = marginUsd * weight * leverage * (consensusChase ? consensusChase.scale : 1);
    if (ctx.openNotional + orderNotional > maxLev * ctx.equity) {
      return verdict(false, `exposure cap: $${(ctx.openNotional + orderNotional).toFixed(0)} > ${maxLev}x equity ($${(maxLev * ctx.equity).toFixed(0)})`);
    }
  }
  return verdict(true);
}

// ── Volatility / liquidity / ladder gates (Dec 8, after the ZETA stop-out:
// a thin coin swung 40% in 4 minutes, our 5% trail sat inside the noise, and
// the copied whale was laddering into the move with no stop at all).
export const TAPE_MINUTES = 15;
export const VOL_STOP_MULT = 1.5;      // stop ≥ 1.5× the recent 15m high-low range
export const MAX_VOL_STOP_PCT = 25;    // needing a wider stop than this = too wild, skip
export const MAX_DEAD_MINUTES = 3;     // zero-volume 1m bars in the window = thin market
export const LADDER_MIN_ADD_MINUTES = 3; // trader added in ≥3 distinct minutes recently…
export const LADDER_QUIET_MS = 5 * 60_000; // …and the last add was within 5 min → flagged on the entry

export interface Tape { rangePct: number; deadMinutes: number; bars: number }

/** Pure: 1m candles → range % of last close + dead-minute count (missing bars count as dead). */
export function summarizeTape(candles: { h: any; l: any; c: any; v: any }[], minutes = TAPE_MINUTES): Tape {
  if (!candles.length) return { rangePct: Infinity, deadMinutes: minutes, bars: 0 };
  const hi = Math.max(...candles.map((c) => Number(c.h)));
  const lo = Math.min(...candles.map((c) => Number(c.l)));
  const last = Number(candles[candles.length - 1].c);
  const dead = candles.filter((c) => !(Number(c.v) > 0)).length + Math.max(0, minutes - candles.length);
  return { rangePct: last > 0 ? ((hi - lo) / last) * 100 : Infinity, deadMinutes: dead, bars: candles.length };
}

export async function loadTape(mode: 'paper' | 'live', coin: string, minutes = TAPE_MINUTES): Promise<Tape> {
  const now = Date.now();
  // Last `minutes` CLOSED-or-current bars; HL returns zero-volume bars for quiet minutes.
  const candles = await info(mode, { type: 'candleSnapshot', req: { coin, interval: '1m', startTime: now - minutes * 60_000, endTime: now } });
  return summarizeTape(Array.isArray(candles) ? candles.slice(-minutes) : [], minutes);
}

export interface VolPlan { ok: boolean; reason?: string; stopPct: number; scale: number }

/**
 * Pure: widen the stop to clear recent noise, shrink size so the $ at risk
 * stays what `basePct` would have risked. Thin or too-wild tape → skip.
 */
export function planVolStop(basePct: number, tape: Tape): VolPlan {
  if (tape.deadMinutes >= MAX_DEAD_MINUTES) {
    return { ok: false, reason: `thin market: ${tape.deadMinutes}/${TAPE_MINUTES} dead 1m bars`, stopPct: basePct, scale: 0 };
  }
  const need = VOL_STOP_MULT * tape.rangePct;
  if (!(need > basePct)) return { ok: true, stopPct: basePct, scale: 1 };
  if (need > MAX_VOL_STOP_PCT) {
    return { ok: false, reason: `too volatile: 15m range ${tape.rangePct.toFixed(1)}% needs a ${need.toFixed(0)}% stop (max ${MAX_VOL_STOP_PCT}%)`, stopPct: basePct, scale: 0 };
  }
  return { ok: true, stopPct: Number(need.toFixed(2)), scale: basePct / need };
}

/** Pure: is a copied trader still actively scaling into this coin+side? */
export function ladderInProgress(fills: { coin: string; dir: string; time: number }[], coin: string, side: 'long' | 'short', now = Date.now()): { ladder: boolean; addMinutes: number; lastAddMs: number | null } {
  const want = side === 'long' ? 'open long' : 'open short';
  const adds = fills.filter((f) => String(f.coin).toUpperCase() === coin.toUpperCase() && String(f.dir).toLowerCase() === want && now - f.time <= TAPE_MINUTES * 60_000);
  const minutes = new Set(adds.map((f) => Math.floor(f.time / 60_000)));
  const lastAddMs = adds.length ? Math.max(...adds.map((f) => f.time)) : null;
  const ladder = minutes.size >= LADDER_MIN_ADD_MINUTES && lastAddMs != null && now - lastAddMs < LADDER_QUIET_MS;
  return { ladder, addMinutes: minutes.size, lastAddMs };
}

/** Any copied wallet (hypurrscan links) still laddering into coin+side? Wallet fills are always mainnet. */
export async function copiedTraderLaddering(sourceUrls: string[], coin: string, side: 'long' | 'short'): Promise<string | null> {
  const wallets = [...new Set(sourceUrls.map((u) => ADDR_RE.exec(u)?.[1]?.toLowerCase()).filter((a): a is string => !!a))];
  for (const w of wallets) {
    const fills = await info('live', { type: 'userFillsByTime', user: w, startTime: Date.now() - TAPE_MINUTES * 60_000, aggregateByTime: true });
    const r = ladderInProgress(Array.isArray(fills) ? fills : [], coin, side);
    if (r.ladder) return `${w.slice(0, 8)} still scaling in (adds in ${r.addMinutes} of last ${TAPE_MINUTES} min) `;
  }
  return null;
}

/** Whole-sleeve kill switch: equity below capital_allotted × (1 − max_drawdown_pct). */
export function drawdownTripped(m: Pick<Mandate, 'max_drawdown_pct' | 'capital_allotted_usd'>, equity: number): boolean {
  const dd = Number(m.max_drawdown_pct);
  const base = Number(m.capital_allotted_usd);
  if (!(dd > 0) || !(base > 0) || !(equity > 0)) return false;
  return equity < base * (1 - dd / 100);
}
