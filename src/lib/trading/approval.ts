import { OrderBlockedError } from './live-guard';
import { isMissingAgentError, AGENT_FIX_STEPS } from './hl-agent-check';
import { sendTelegramMessage, type InlineKeyboardMarkup } from '@/lib/telegram/client';
import { getUserTelegramChatId } from '@/lib/telegram/link';
import { sendMandateCard } from '@/lib/telegram/mandate-card';
import { getMandateById, getTradeById, updateTrade, addJournalEntry, updateSignalForTrade, claimTradeForSubmit } from './db';
import { alpacaForMandate } from './client';
import { monitorMandate } from './monitor';
import type { TradeDecision } from './types';

export async function requestApproval(params: {
  userId: string;
  mandateName: string;
  tradeId: string;
  decision: TradeDecision;
  entryPrice: number;
  chatIdOverride?: string | null;
  // For leveraged venues (Hyperliquid): leverage multiplier so the card can
  // show real position size (margin × leverage) and the leveraged P/L impact
  // of the stop/target, not just the raw price move.
  leverage?: number | null;
}): Promise<void> {
  const stopPrice = params.decision.side === 'long'
    ? params.entryPrice * (1 - params.decision.stop_pct / 100)
    : params.entryPrice * (1 + params.decision.stop_pct / 100);
  const targetPrice = params.decision.side === 'long'
    ? params.entryPrice * (1 + params.decision.target_pct / 100)
    : params.entryPrice * (1 - params.decision.target_pct / 100);

  // Leverage-aware sizing + risk. On Hyperliquid decision.notional_usd is the
  // MARGIN committed; the actual position is margin × leverage, and a stop/
  // target price move is amplified by leverage on that margin. Spell both out
  // so a "+20% target" can't be mistaken for the return on capital.
  const lev = params.leverage && params.leverage > 1 ? params.leverage : 1;
  const margin = params.decision.notional_usd;
  const sizeLine = lev > 1
    ? `Size: ~$${(margin * lev).toFixed(0)} notional · $${margin.toFixed(0)} margin · ${lev}x @ ~$${params.entryPrice.toFixed(2)}`
    : `Notional: $${margin.toFixed(0)} @ ~$${params.entryPrice.toFixed(2)}`;
  const noTarget = !(params.decision.target_pct > 0);
  const riskLine = noTarget
    ? `Trailing stop: $${stopPrice.toFixed(2)} (−${params.decision.stop_pct}% px${lev > 1 ? ` · −${(params.decision.stop_pct * lev).toFixed(0)}% on margin` : ''}), ratchets with price\nTarget: none — exits ride the trail`
    : lev > 1
    ? `Stop: $${stopPrice.toFixed(2)} (−${params.decision.stop_pct}% px · −${(params.decision.stop_pct * lev).toFixed(0)}% on margin)\nTarget: $${targetPrice.toFixed(2)} (+${params.decision.target_pct}% px · +${(params.decision.target_pct * lev).toFixed(0)}% on margin)`
    : `Stop: $${stopPrice.toFixed(2)} (-${params.decision.stop_pct}%)  Target: $${targetPrice.toFixed(2)} (+${params.decision.target_pct}%)`;

  const body = `🤖 <b>Trade proposal</b> — ${escapeHtml(params.mandateName)}

<b>${params.decision.side === 'long' ? 'BUY' : 'SHORT'} ${escapeHtml(params.decision.ticker)}</b>${params.decision.sector ? ` (${params.decision.sector})` : ''}
${sizeLine}
${riskLine}
Hold: ~${params.decision.expected_hold_days}d  Conviction: ${params.decision.conviction}/5

<b>Thesis:</b> ${escapeHtml(params.decision.entry_thesis)}

<b>Invalidation:</b> ${escapeHtml(params.decision.invalidation)}${formatSources(params.decision.source_urls)}`;

  const positionUrl = positionPageUrl(params.decision.ticker);

  const sent = await sendMandateCard({
    userId: params.userId,
    chatIdOverride: params.chatIdOverride,
    body,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Approve', callback_data: `trade_approve:${params.tradeId}` },
          { text: '❌ Skip', callback_data: `trade_skip:${params.tradeId}` },
        ],
        [
          { text: `📊 ${params.decision.ticker} on myjunto`, url: positionUrl },
        ],
      ],
    },
  });
  if (!sent) {
    await addJournalEntry({
      tradeId: params.tradeId,
      kind: 'entry',
      content: '[awaiting approval — user has no telegram linked, trade will not auto-submit]',
    });
  }
}

function positionPageUrl(ticker: string): string {
  const base = process.env.NEXTAUTH_URL || 'https://myjunto.xyz';
  return `${base.replace(/\/$/, '')}/positions/${encodeURIComponent(ticker)}`;
}

// Called from the Telegram webhook callback_query handler.
export async function handleApprovalCallback(params: {
  data: string;
  chatId: number;
}): Promise<{ message: string; replyMarkup?: InlineKeyboardMarkup }> {
  // Re-propose: spin up a fresh proposal at current price using the original thesis.
  const repMatch = /^trade_repropose:([0-9a-f-]+)$/i.exec(params.data);
  if (repMatch) {
    const { reproposeTrade } = await import('./repropose');
    const result = await reproposeTrade(repMatch[1]);
    if (!result.ok) return { message: `❌ ${result.error}` };
    return { message: `🔄 Re-proposed ${result.ticker} at $${result.proposalPrice.toFixed(2)} (${result.qty} sh). Check the new proposal above.` };
  }

  const match = /^trade_(approve|skip):([0-9a-f-]+)$/i.exec(params.data);
  if (!match) return { message: 'Unknown action.' };

  const [, action, tradeId] = match;
  const result = action === 'skip'
    ? await skipTrade(tradeId, 'telegram')
    : await approveTrade(tradeId, 'telegram');

  if (result.slippageBlocked) {
    return {
      message: result.message,
      replyMarkup: {
        inline_keyboard: [[
          { text: '🔄 Re-propose now', callback_data: `trade_repropose:${tradeId}` },
        ]],
      },
    };
  }
  return { message: result.message };
}

export interface ActionResult {
  ok: boolean;
  message: string;
  slippageBlocked?: boolean;
}

// Cancel a pending trade. Shared by Telegram callback and web button.
export async function skipTrade(tradeId: string, source: 'telegram' | 'web'): Promise<ActionResult> {
  const trade = await getTradeById(tradeId);
  if (!trade) return { ok: false, message: 'Trade not found.' };
  if (trade.status !== 'pending') return { ok: false, message: `Trade already ${trade.status}.` };

  await updateTrade(tradeId, { status: 'cancelled' });
  await addJournalEntry({
    tradeId,
    kind: 'entry',
    content: `[skipped by user via ${source}]`,
  });
  await updateSignalForTrade(tradeId, { decision: 'user_skipped', decisionReason: 'user_skipped' });
  return { ok: true, message: `Skipped ${trade.ticker}.` };
}

// Approve + submit a pending trade. Shared by Telegram callback and web button.
// Runs the 1% slippage guard against live price before submitting to Alpaca.
// Returns immediately after order submission — sets status to 'submitted'.
// Fill detection + protection attachment happen asynchronously via monitor tick.
export async function approveTrade(tradeId: string, source: 'telegram' | 'web' | 'auto'): Promise<ActionResult> {
  const trade = await getTradeById(tradeId);
  if (!trade) return { ok: false, message: 'Trade not found.' };
  if (trade.status !== 'pending') return { ok: false, message: `Trade already ${trade.status}.` };

  const mandate = await getMandateById(trade.mandate_id);
  if (!mandate) return { ok: false, message: 'Mandate missing.' };

  // SAFETY GATE for Hyperliquid. Execution requires an agent key (else the
  // mandate is suggestion-only). Mainnet (mode='live') additionally requires
  // the ALPACA_ALLOW_LIVE master switch — the same env kill-switch the driver
  // enforces (assertLiveAllowed); flipping it off instantly halts all live
  // execution. Testnet (mode='paper') runs whenever an agent key is present.
  if (mandate.broker === 'hyperliquid') {
    if (!mandate.hl_agent_secret) {
      await updateTrade(tradeId, { status: 'cancelled' });
      await addJournalEntry({ tradeId, kind: 'entry', content: '[HL suggestion-only — no agent key set; not submitted]' });
      return { ok: false, message: `🚧 ${trade.ticker}: suggestion-only — no agent key set for this mandate yet.` };
    }
    if (mandate.mode === 'live' && process.env.ALPACA_ALLOW_LIVE !== 'true') {
      await updateTrade(tradeId, { status: 'cancelled' });
      await addJournalEntry({ tradeId, kind: 'entry', content: '[HL live execution disabled — ALPACA_ALLOW_LIVE not set; not submitted]' });
      return { ok: false, message: `🚧 ${trade.ticker}: live execution is disabled (master switch off).` };
    }
  }

  try {
    const alpaca = alpacaForMandate(mandate);

    // Notional sanity cap (real-money backstop). A position can never sanely
    // exceed the account's full buying power (equity × leverage); if order
    // notional blows past that, it's a sizing bug (cf. the 1-BTC incident),
    // not a real trade — refuse it before it touches the account. HL margin
    // would reject it anyway, but failing loud + early keeps the books clean.
    if (mandate.broker === 'hyperliquid') {
      const px = await alpaca.getLastTrade(trade.ticker).catch(() => null);
      const acct = await alpaca.getAccount().catch(() => null);
      const equity = acct ? Number(acct.equity) : null;
      const lev = Math.max(1, mandate.hl_max_leverage ?? 3);
      if (px && px > 0 && equity && equity > 0) {
        const notional = Number(trade.qty) * px;
        const ceiling = equity * lev * 1.1; // 10% headroom over full deployment
        if (notional > ceiling) {
          await updateTrade(tradeId, { status: 'cancelled' });
          await addJournalEntry({ tradeId, kind: 'entry', content: `[blocked: order notional $${notional.toFixed(0)} exceeds cap $${ceiling.toFixed(0)} (equity $${equity.toFixed(0)} × ${lev}x) — likely sizing bug]` });
          return { ok: false, message: `🛑 Blocked ${trade.ticker}: order size $${notional.toFixed(0)} exceeds the safety cap ($${ceiling.toFixed(0)}). Not submitted.` };
        }
      }
    }

    const proposalPrice = trade.proposal_price ? Number(trade.proposal_price) : null;
    if (proposalPrice && proposalPrice > 0) {
      const livePrice = await alpaca.getLastTrade(trade.ticker).catch(() => null);
      if (livePrice && livePrice > 0) {
        // Only an ADVERSE move should block an entry the user explicitly
        // approved: for a long, price UP means paying more; for a short, price
        // DOWN. A favorable move never blocks. Threshold widened 1% -> 3% — 1%
        // was only ~3¢ on a $3 stock, so normal spread was cancelling legit
        // fills (e.g. GLOO blocked at 1.05%).
        const adverse = trade.side === 'long'
          ? (livePrice - proposalPrice) / proposalPrice
          : (proposalPrice - livePrice) / proposalPrice;
        if (adverse > 0.03) {
          await updateTrade(tradeId, { status: 'cancelled' });
          await addJournalEntry({
            tradeId,
            kind: 'entry',
            content: `[blocked: price moved ${(adverse * 100).toFixed(2)}% against you from proposal ($${proposalPrice.toFixed(2)} → $${livePrice.toFixed(2)}), >3% slippage limit]`,
          });
          return {
            ok: false,
            slippageBlocked: true,
            message: `⚠️ Blocked ${trade.ticker} — price moved ${(adverse * 100).toFixed(2)}% against you (proposal $${proposalPrice.toFixed(2)} → now $${livePrice.toFixed(2)}). Re-propose if you still want in.`,
          };
        }
      }
    }

    // Claim the trade before any Alpaca call so a concurrent Approve click
    // (e.g. user retaps because the Telegram callback ack felt slow) can't
    // double-submit. We stamp a placeholder alpaca_order_id; the real id
    // overwrites it below. If the claim fails, another caller already owns
    // the submission — return idempotently.
    const placeholderOrderId = `pending-${tradeId}`;
    const claimed = await claimTradeForSubmit(tradeId, placeholderOrderId);
    if (!claimed) {
      return { ok: true, message: `Already submitting ${trade.ticker}.` };
    }

    // Entry first (market, day — Alpaca requires day on market orders).
    // We deliberately do NOT submit a bracket here: bracket child legs
    // inherit the parent's TIF=day and expire at market close, leaving the
    // position naked overnight. Instead, the monitor tick will attach a
    // GTC OCO stop+limit after fill confirmation.
    const order = await alpaca.submitMarketOrder({
      symbol: trade.ticker,
      qty: Number(trade.qty),
      side: trade.side === 'long' ? 'buy' : 'sell',
      clientOrderId: `junto-${tradeId}`,
    });

    // Set status to 'submitted' + stamp real order ID, then return immediately.
    // The monitor tick handles fill detection → 'open' status + protection.
    // Capture the entry price the instant we have it: Hyperliquid IOC orders
    // fill on submit and return filled_avg_price, so record it now — otherwise
    // entry_price stays null and realized P/L can't be computed on close.
    // (Alpaca market orders fill async; filled_avg_price is null here and the
    // monitor backfills entry later, so this is a no-op for them.)
    const entryFill = order.filled_avg_price ? Number(order.filled_avg_price) : null;
    await updateTrade(tradeId, {
      alpaca_order_id: order.id,
      status: 'submitted',
      ...(entryFill && entryFill > 0
        ? { entry_price: entryFill, execution_price: entryFill, entry_at: new Date().toISOString() }
        : {}),
    });

    await addJournalEntry({
      tradeId,
      kind: 'entry',
      content: `[approved by user via ${source}, submitted market order_id=${order.id}, awaiting fill — monitor will confirm and attach GTC OCO protection]`,
    });
    await updateSignalForTrade(tradeId, { decision: 'submitted', decisionReason: 'user_approved' });

    // Hyperliquid: attach the stop/target OCO INLINE right now. HL trigger
    // orders are GTC (they don't expire like Alpaca's day-TIF bracket legs), so
    // there's no reason to leave the position naked until the next tick — the
    // protect sweep stays as the backstop. Best-effort: a failure here doesn't
    // fail the approval (the position is open; protect will retry).
    let protectedNote = '';
    // Perps: record the leverage cap the order opened at (set just before
    // submit) so closed trades can show collateral and return on it.
    if (mandate.broker === 'hyperliquid') {
      const { hlOpenLeverage } = await import('./hyperliquid');
      await updateTrade(tradeId, { leverage: await hlOpenLeverage(mandate, trade.ticker) } as any).catch(() => {});
    }
    if (mandate.broker === 'hyperliquid' && trade.stop_price) {
      const exitSide = trade.side === 'long' ? 'sell' : 'buy';
      const qty = Number(order.filled_qty) > 0 ? Number(order.filled_qty) : Number(trade.qty);
      // Trailing mandates: native HL trailing stop at fill. If the exchange
      // rejects it, fall back to a fixed stop; the trail tick retries native.
      const { isTrailing, trailPricePct } = await import('./trailing-stops');
      const { profitLockEnabled, profitLockPlan, fixedStopPrice, armPrice } = await import('./profit-lock');
      if (profitLockEnabled(mandate) && typeof (alpaca as any).submitTrailingStop === 'function') {
        // Profit lock: fixed stop from the fill price, plus a trailing stop that
        // rests on the exchange until price reaches the arm level. Each order
        // is placed on its own; the trail tick re-places whichever is missing.
        const plan = profitLockPlan(mandate);
        const stopPct = Number((trade as any).trail_pct) > 0 ? Number((trade as any).trail_pct) : plan.stopPct;
        const basis = entryFill && entryFill > 0 ? entryFill : null;
        const stopLevel = basis ? fixedStopPrice(trade.side, basis, stopPct) : Number(trade.stop_price);
        const armLevel = basis ? armPrice(trade.side, basis, plan.armPct) : null;
        let fixedId: string | null = null;
        let trailId: string | null = null;
        const notes: string[] = [];
        try {
          const oco = await alpaca.submitOcoExit({ symbol: trade.ticker, qty, side: exitSide, stopPrice: stopLevel, limitPrice: 0, clientOrderId: `protect-${tradeId}` });
          fixedId = String(oco.legs?.[0]?.id || oco.id || '') || null;
          notes.push(`stop ${stopLevel.toPrecision(6)} (${stopPct.toFixed(2)}% from entry)`);
        } catch (e: any) {
          notes.push(`fixed stop failed: ${String(e?.message).slice(0, 120)}`);
        }
        if (armLevel) {
          try {
            trailId = String(await (alpaca as any).submitTrailingStop({ symbol: trade.ticker, qty, side: exitSide, retracementPct: plan.lockPct, activationPx: armLevel }));
            notes.push(`${plan.lockPct.toFixed(2)}% trailing stop resting until ${armLevel.toPrecision(6)} (+${plan.armPct.toFixed(2)}%)`);
          } catch (e: any) {
            notes.push(`trailing stop failed: ${String(e?.message).slice(0, 120)}`);
          }
        }
        // No fixed stop = not protected yet (the trailing order is still
        // resting): leave protectedNote empty so the fixed-stop retry below runs.
        if (fixedId) {
          await updateTrade(tradeId, { status: 'open', stop_order_id: fixedId, target_order_id: null, stop_price: stopLevel, trail_pct: stopPct } as any);
          protectedNote = trailId ? ' (stop + profit-lock trail attached)' : ' (stop attached)';
        }
        await addJournalEntry({ tradeId, kind: 'daily', content: `[profit lock at fill: ${notes.join('; ')}${fixedId && trailId ? '' : ' — the trail tick re-places what is missing'}]` });
      } else if (isTrailing(mandate) && typeof (alpaca as any).submitTrailingStop === 'function') {
        // Per-trade trail (volatility-widened at proposal) wins over the mandate default.
        const pct = Number((trade as any).trail_pct) > 0 ? Number((trade as any).trail_pct) : trailPricePct(mandate, Number(mandate.trailing_stop_pct));
        try {
          const oid = await (alpaca as any).submitTrailingStop({ symbol: trade.ticker, qty, side: exitSide, retracementPct: pct });
          await updateTrade(tradeId, { status: 'open', stop_order_id: oid, target_order_id: null, trail_pct: pct } as any);
          await addJournalEntry({ tradeId, kind: 'daily', content: `[native trailing stop attached inline: ${pct.toFixed(2)}% price retracement, order ${oid}]` });
          protectedNote = ' (native trailing stop attached)';
        } catch (e: any) {
          await addJournalEntry({ tradeId, kind: 'daily', content: `[native trailing stop failed: ${String(e?.message).slice(0, 150)} — attaching fixed stop]` });
        }
      }
      if (!protectedNote) {
        try {
          const oco = await alpaca.submitOcoExit({
            symbol: trade.ticker,
            qty,
            side: exitSide,
            stopPrice: Number(trade.stop_price),
            limitPrice: Number(trade.target_price) || 0, // 0 = stop only
            clientOrderId: `protect-${tradeId}`,
          });
          const legs = oco.legs || [];
          const stopLeg = legs.find((l) => l.type === 'stop' || l.type === 'stop_limit');
          const targetLeg = legs.find((l) => l.type === 'limit');
          await updateTrade(tradeId, {
            status: 'open',
            stop_order_id: stopLeg?.id || null,
            target_order_id: targetLeg?.id || null,
          });
          await addJournalEntry({ tradeId, kind: 'daily', content: `[protection attached inline: stop ${trade.stop_price}, target ${trade.target_price ?? 'none'}]` });
          protectedNote = trade.target_price ? ' (stop+target attached)' : ' (stop attached)';
        } catch (e: any) {
          await addJournalEntry({ tradeId, kind: 'daily', content: `[inline protection failed: ${String(e?.message).slice(0, 150)} — protect tick will retry]` });
        }
      }
    }

    // Alpaca: confirm the fill inline. Market orders on liquid names fill in
    // <1s, so poll briefly then run the monitor to promote submitted -> open and
    // attach GTC OCO protection immediately — instead of leaving the trade
    // looking stuck in 'submitted' until the */15 reconcile cron (the lag that
    // made approved trades feel like they "never went through"). Best-effort:
    // the scheduled reconcile stays as the backstop if the fill is slow.
    if (mandate.broker !== 'hyperliquid') {
      try {
        for (let i = 0; i < 4; i++) {
          await new Promise((r) => setTimeout(r, 1200));
          const o = await alpaca.getOrder(order.id).catch(() => null);
          if (o && (o.status === 'filled' || (o.filled_avg_price && Number(o.filled_avg_price) > 0))) break;
        }
        const mres = await monitorMandate(mandate);
        if (mres.opened > 0) {
          return { ok: true, message: `✅ Filled ${trade.ticker} — position open, stop+target attached.` };
        }
      } catch { /* scheduled reconcile is the backstop */ }
    }

    return { ok: true, message: `📤 Submitted ${trade.ticker} — awaiting fill confirmation.${protectedNote}` };
  } catch (err: any) {
    if (err instanceof OrderBlockedError) {
      // Refused by the live-mode guard BEFORE reaching the venue: nothing was placed.
      await updateTrade(tradeId, { status: 'cancelled' });
      await addJournalEntry({ tradeId, kind: 'entry', content: `[not submitted: ${err.message}]` });
      return { ok: false, message: `🛑 ${trade.ticker}: not submitted — ${err.message.replace(/^Order blocked by live-mode guard /, '')}` };
    }
    // Hyperliquid: a network/timeout error AFTER the order was sent is
    // ambiguous — it may have filled. Only mark rejected on a definitive venue
    // refusal; otherwise leave the claim in place and let the orphan sweep
    // (next tick) adopt the position or clear the ghost.
    // Our API wallet is gone on HL (expired/replaced): HL refused the order,
    // so nothing was placed. Say so plainly instead of "couldn't confirm".
    if (mandate.broker === 'hyperliquid' && isMissingAgentError(err?.message)) {
      await updateTrade(tradeId, { status: 'rejected' });
      await addJournalEntry({ tradeId, kind: 'entry', content: `[not submitted: Hyperliquid API wallet missing (expired/replaced) — ${String(err?.message).slice(0, 200)}]` });
      return { ok: false, message: `🔑 ${trade.ticker}: not placed — this mandate's Hyperliquid trading key has expired or been replaced, so Hyperliquid refused the order. Nothing was opened; stops already on Hyperliquid still work.\n${AGENT_FIX_STEPS}` };
    }
    const definitive = /order rejected|Unknown Hyperliquid asset|No price for|private key|not configured/i.test(String(err?.message));
    if (mandate.broker === 'hyperliquid' && !definitive) {
      await addJournalEntry({ tradeId, kind: 'entry', content: `[submit outcome unknown: ${String(err?.message).slice(0, 200)} — orphan sweep will reconcile against HL]` });
      return { ok: false, message: `⚠️ ${trade.ticker}: couldn't confirm the order (${String(err?.message).slice(0, 120)}). It will be reconciled against Hyperliquid on the next tick — it will be adopted if it filled.` };
    }
    await updateTrade(tradeId, { status: 'rejected' });
    await addJournalEntry({
      tradeId,
      kind: 'entry',
      content: `[approval submitted but broker rejected: ${err.message}]`,
    });
    return { ok: false, message: `❌ Broker rejected: ${err.message?.slice(0, 200)}` };
  }
}

function escapeHtml(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Derive a human label from a source URL: @handle for tweets, a shortened
// 0xabcd…wxyz for wallet/explorer links, else the hostname — never a bare
// "source N", so the reader can see WHO the signal came from at a glance.
function sourceLabel(url: string): string {
  const tw = /(?:x|twitter)\.com\/([^/?#]+)/i.exec(url);
  if (tw) return `@${tw[1]}`;
  // Wallet address anywhere in the path (hypurrscan, etherscan, arbiscan, etc.)
  const addr = /(0x[0-9a-fA-F]{6,})/.exec(url);
  if (addr) {
    const a = addr[1];
    return `${a.slice(0, 6)}…${a.slice(-4)}`;
  }
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'source';
  }
}

function formatSources(urls?: string[]): string {
  if (!urls || urls.length === 0) return '';
  // Dedupe by display label: the same handle/wallet must not render as
  // multiple chips. Several distinct tweets from one author all show
  // "@handle", so collapse to the first. Keep first-seen order.
  const seen = new Set<string>();
  const links: string[] = [];
  for (const url of urls) {
    if (typeof url !== 'string' || !url) continue;
    const label = sourceLabel(url);
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(`<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`);
    if (links.length >= 5) break;
  }
  return links.length ? `\n\n<b>Sources:</b> ${links.join(' · ')}` : '';
}
