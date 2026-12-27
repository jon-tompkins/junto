import { getAnthropic, HAIKU_MODEL } from '@/lib/synthesis/client';
import { recordCost, anthropicHaikuCostCents } from '@/lib/costs';
import { alpacaForMandate } from './client';
import { getOpenTrades, updateTrade, transitionTrade, addJournalEntry, getJournalEntries } from './db';
import { findPosition } from './asset';
import { enforceSyntheticStops, writeExitAndPostMortem } from './stops';
import { notifyClose } from './close-card';
import { getSupabase } from '@/lib/db/client';
import type { Mandate } from './types';

// For every open trade: detect fills/closes against Alpaca and write a daily
// journal entry. Runs every tick — entries are cheap and the timeline is
// the product.

export async function monitorMandate(mandate: Mandate): Promise<{
  opened: number;
  closed: number;
  journaled: number;
}> {
  const alpaca = alpacaForMandate(mandate);
  const trades = await getOpenTrades(mandate.id);
  let opened = 0;
  let closed = 0;
  let journaled = 0;

  // A failed positions read must NOT look like "no positions": every open trade
  // would be marked closed (and post-mortemed) while the position is still live
  // on the venue. Bail out and retry next tick instead.
  let positions: any[];
  try {
    positions = await alpaca.getPositions();
  } catch (e) {
    console.error('[monitor] getPositions failed — skipping close detection this tick', e);
    return { opened, closed, journaled };
  }

  // Pre-pass: synthetic stop/target enforcement for crypto (no resting broker
  // stop on Alpaca). Flattens breached positions at market; skip them below.
  const synthClosed = new Set(
    (await enforceSyntheticStops(mandate, alpaca, trades, positions)).map((c) => c.tradeId),
  );
  closed += synthClosed.size;

  for (const trade of trades) {
    if (synthClosed.has(trade.id)) continue;

    // Submitted or pending with order ID → check if order filled
    if ((trade.status === 'pending' || trade.status === 'submitted') && trade.alpaca_order_id) {
      try {
        const order = await alpaca.getOrder(trade.alpaca_order_id);
        if (order.status === 'filled') {
          const fillPrice = order.filled_avg_price ? Number(order.filled_avg_price) : null;
          const legs = order.legs || [];
          const stopLeg = legs.find((l: any) => l.order_type === 'stop' || l.type === 'stop');
          const targetLeg = legs.find((l: any) => l.order_type === 'limit' || l.type === 'limit');
          await updateTrade(trade.id, {
            status: 'open',
            entry_price: fillPrice,
            execution_price: fillPrice,
            entry_at: new Date().toISOString(),
            stop_order_id: stopLeg?.id ?? null,
            target_order_id: targetLeg?.id ?? null,
            // Perps: record the leverage cap the order opened at (set just
            // before submit) so the closed-trade view can show collateral.
            ...(mandate.broker === 'hyperliquid'
              ? { leverage: await (await import('./hyperliquid')).hlOpenLeverage(mandate, trade.ticker) }
              : {}),
          });

          // Best-effort: echo the position into analyst profiles
          try {
            const { recordTradeStanceForSources } = await import('./source-stance');
            await recordTradeStanceForSources(trade.id);
          } catch (e) {
            console.error('[monitor] recordTradeStanceForSources failed', e);
          }

          // Attach GTC OCO protection now that position is confirmed
          try {
            const { protectMandate } = await import('./protection');
            await protectMandate(mandate.id);
          } catch (e) {
            console.error('[monitor] protectMandate failed', e);
          }

          opened++;
        } else if (['canceled', 'rejected', 'expired'].includes(order.status)) {
          await transitionTrade(trade.id, 'rejected'); // only from pending/submitted — never clobber an open trade
        }
      } catch {
        // ignore — try again next tick
      }
      continue;
    }

    if (trade.status !== 'open') continue;

    // Backfill entry/execution price if the order filled but we never captured it
    // (e.g. trades from before approval kept them in 'pending' through fill).
    if ((!trade.entry_price || !trade.stop_order_id || !trade.target_order_id) && trade.alpaca_order_id) {
      try {
        const order = await alpaca.getOrder(trade.alpaca_order_id);
        if (order.status === 'filled') {
          const fillPrice = order.filled_avg_price ? Number(order.filled_avg_price) : null;
          const legs = order.legs || [];
          const stopLeg = legs.find((l: any) => l.order_type === 'stop' || l.type === 'stop');
          const targetLeg = legs.find((l: any) => l.order_type === 'limit' || l.type === 'limit');
          const patch: any = {};
          if (!trade.entry_price && fillPrice) {
            patch.entry_price = fillPrice;
            patch.execution_price = fillPrice;
            patch.entry_at = trade.entry_at ?? new Date().toISOString();
            trade.entry_price = fillPrice;
          }
          if (!trade.stop_order_id && stopLeg?.id) patch.stop_order_id = stopLeg.id;
          if (!trade.target_order_id && targetLeg?.id) patch.target_order_id = targetLeg.id;
          if (Object.keys(patch).length > 0) await updateTrade(trade.id, patch);
        }
      } catch {
        // ignore
      }
    }

    const livePosition = findPosition(positions, trade.ticker);

    // Position disappeared = closed (stop/target hit, manual close, etc.)
    if (!livePosition) {
      if (await finalizeVanishedTrade(mandate, trade, alpaca)) closed++;
      continue;
    }

    // Still open — daily journal entry, but only once per UTC day per trade
    const recent = await getJournalEntries(trade.id);
    const today = new Date().toISOString().slice(0, 10);
    const hasTodayDaily = recent.some(
      (e: any) => e.kind === 'daily' && e.created_at.slice(0, 10) === today,
    );
    if (hasTodayDaily) continue;

    await writeDailyEntry(trade.id, livePosition, recent);
    journaled++;
  }

  return { opened, closed, journaled };
}

async function writeDailyEntry(
  tradeId: string,
  position: { symbol: string; current_price: string; unrealized_pl: string; unrealized_plpc: string },
  history: any[],
) {
  const entry = history.find((e) => e.kind === 'entry' && e.content && !e.content.startsWith('['));
  const thesis = entry?.content?.slice(0, 800) || '(no thesis on file)';

  const anthropic = getAnthropic();
  const res = await anthropic.messages.create({
    model: HAIKU_MODEL,
    max_tokens: 400,
    system: `You write daily check-in journal entries for an open trade. Tone: terse, honest, no fluff. 3-5 sentences max. Address: is the thesis still intact, what does today's price action say, any flag worth raising. Never state a day number or invent time-based rules — if the thesis mentions a time limit it is not a mandate rule; just report price action.`,
    messages: [
      {
        role: 'user',
        content: `Entry thesis:\n${thesis}\n\nCurrent state:\nPrice $${position.current_price}, unrealized PnL $${Number(position.unrealized_pl).toFixed(2)} (${(Number(position.unrealized_plpc) * 100).toFixed(2)}%)\n\nPrior daily entries: ${history.filter((h) => h.kind === 'daily').length}\n\nWrite the daily entry.`,
      },
    ],
  });

  // Record inference cost
  const inputTokens = (res as any).usage?.input_tokens ?? 0;
  const outputTokens = (res as any).usage?.output_tokens ?? 0;
  recordCost({
    supplier: 'anthropic',
    operation: 'trading.writeDailyEntry',
    cost_cents: anthropicHaikuCostCents(inputTokens, outputTokens),
    usage_amount: inputTokens + outputTokens,
    usage_unit: 'tokens',
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    metadata: { trade_id: tradeId, model: HAIKU_MODEL },
  });

  const content = res.content
    .filter((b) => b.type === 'text')
    .map((b: any) => b.text)
    .join('')
    .trim();

  await addJournalEntry({ tradeId, kind: 'daily', content });
}

/**
 * Finalize an open trade whose position is gone from the venue: exit price,
 * time, realized P&L (+fees on HL, from the actual closing fills), post-mortem,
 * moot-amendment cleanup and the close card. Returns false if another writer
 * already closed it (transitionTrade is the race guard), so callers can run
 * this alongside the monitor without double posting.
 */
export async function finalizeVanishedTrade(
  mandate: Mandate,
  trade: any,
  alpaca: ReturnType<typeof alpacaForMandate>,
  note = 'stop / exit filled on the exchange',
): Promise<boolean> {
  // Hyperliquid: use the actual closing fills (price/time/PnL net of fees)
  // rather than the current mark, which can be minutes off the real exit.
  const hlFill = await hlCloseFill(mandate, trade);
  const exitPrice = hlFill?.price ?? await alpaca.getLastTrade(trade.ticker);
  const realized = hlFill
    ? hlFill.pnl
    : exitPrice && trade.entry_price
      ? (trade.side === 'long'
          ? (exitPrice - trade.entry_price) * trade.qty
          : (trade.entry_price - exitPrice) * trade.qty)
      : null;
  const won = await transitionTrade(trade.id, 'closed', {
    exit_price: exitPrice,
    exit_at: hlFill?.at ?? new Date().toISOString(),
    realized_pnl_usd: realized,
    ...(hlFill ? { fees_usd: hlFill.fees } : {}),
  });
  if (!won) return false; // another writer (stops/telegram/monitor) already closed it: no double post-mortem
  await writeExitAndPostMortem(trade.id, mandate);
  // Any approval card still waiting on this trade is now moot.
  await getSupabase().from('trade_amendments').update({ status: 'skipped' }).eq('trade_id', trade.id).eq('status', 'pending');
  try {
    const pnl = realized != null ? `${realized >= 0 ? '+' : '-'}$${Math.abs(realized).toFixed(2)}` : 'n/a';
    await notifyClose(mandate, trade, { exitPrice: exitPrice ?? null, pnl: realized, closedAt: hlFill?.at ?? null, closedQty: hlFill?.sz ?? null, caption: `🔔 <b>${mandate.name}</b>: ${trade.ticker} ${String(trade.side).toUpperCase()} closed${exitPrice ? ` @ ${Number(exitPrice) >= 1000 ? Number(exitPrice).toFixed(1) : Number(exitPrice) >= 1 ? Number(exitPrice).toFixed(2) : Number(exitPrice).toPrecision(4)}` : ''} · P&amp;L <b>${pnl}</b>\n<i>${note}</i>` });
  } catch { /* notification is best-effort */ }
  return true;
}

/**
 * Right after the bot itself market-closes Hyperliquid positions, finalize the
 * trade rows immediately instead of waiting for the next monitor tick (which
 * left closed positions showing as open for 15–60 min). Polls positions a few
 * times so the close has time to land; anything still live is left for the
 * monitor. Bookkeeping only — never places or cancels orders. Never throws.
 */
export async function finalizeClosedNow(
  mandate: Mandate,
  tradeIds: string[],
  opts: { tries?: number; delayMs?: number; note?: string } = {},
): Promise<number> {
  if (mandate.broker !== 'hyperliquid' || tradeIds.length === 0) return 0;
  const { tries = 4, delayMs = 1500, note = 'closed by the bot' } = opts;
  let done = 0;
  try {
    const alpaca = alpacaForMandate(mandate);
    let pending = new Set(tradeIds);
    for (let i = 0; i < tries && pending.size > 0; i++) {
      await new Promise((r) => setTimeout(r, delayMs));
      let positions: any[];
      try { positions = await alpaca.getPositions(); } catch { continue; } // failed read ≠ flat
      const open = (await getOpenTrades(mandate.id)).filter((t: any) => pending.has(t.id));
      pending = new Set(open.map((t: any) => t.id)); // drop rows someone else already closed
      for (const trade of open) {
        if (trade.status !== 'open' || findPosition(positions, trade.ticker)) continue;
        // Wait for the closing fill to show up so P&L/fees come from the real exit.
        if (i < tries - 1 && !(await hlCloseFill(mandate, trade))) continue;
        if (await finalizeVanishedTrade(mandate, trade, alpaca, note)) done++;
        pending.delete(trade.id);
      }
    }
  } catch (e) {
    console.error('[monitor] finalizeClosedNow failed — monitor will catch it', e);
  }
  return done;
}

// Actual closing fills for a Hyperliquid trade since entry: size-weighted avg
// price, last fill time, and closedPnl net of fees. Null if unavailable.
async function hlCloseFill(mandate: any, trade: any): Promise<{ price: number; at: string; pnl: number; fees: number; sz: number } | null> {
  if (mandate.broker !== 'hyperliquid' || !mandate.hl_wallet_address) return null;
  try {
    const url = mandate.mode === 'live' ? 'https://api.hyperliquid.xyz/info' : 'https://api.hyperliquid-testnet.xyz/info';
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'userFills', user: mandate.hl_wallet_address }) });
    if (!res.ok) return null;
    const fills = await res.json();
    if (!Array.isArray(fills)) return null;
    const since = new Date(trade.entry_at || trade.created_at).getTime();
    const coin = String(trade.ticker).toUpperCase();
    const closes = fills.filter((f: any) => String(f.coin).toUpperCase() === coin && Number(f.time) >= since && /close/i.test(String(f.dir || '')));
    if (!closes.length) return null;
    const sz = closes.reduce((a: number, f: any) => a + Number(f.sz), 0);
    if (!(sz > 0)) return null;
    const price = closes.reduce((a: number, f: any) => a + Number(f.px) * Number(f.sz), 0) / sz;
    // Fees on EVERY fill for this position (entry, scale-ins/outs, exit) — the
    // entry fill is stamped slightly before entry_at, hence the 2-minute slack.
    const mine = fills.filter((f: any) => String(f.coin).toUpperCase() === coin && Number(f.time) >= since - 120_000);
    const fees = mine.reduce((a: number, f: any) => a + Number(f.fee || 0), 0);
    const pnl = mine.reduce((a: number, f: any) => a + Number(f.closedPnl || 0), 0) - fees;
    const at = new Date(Math.max(...closes.map((f: any) => Number(f.time)))).toISOString();
    return { price, at, pnl, fees, sz };
  } catch { return null; }
}
