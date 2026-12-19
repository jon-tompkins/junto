import { NextRequest, NextResponse, after } from 'next/server';
import { consumeLinkCode, getUserIdByTelegramChatId, TelegramLinkLookupError } from '@/lib/telegram/link';
import { sendTelegramMessage, sendTelegramPhoto, answerCallbackQuery, editMessageReplyMarkup } from '@/lib/telegram/client';
import { handleApprovalCallback } from '@/lib/trading/approval';
import { handleAmendmentCallback } from '@/lib/trading/amendment';
import { handleTraderCallback, handleTraderMessage, traderQuestion } from '@/lib/trading/trader/telegram';
import { buildPositionsMessage } from '@/lib/trading/positions-command';
import { buildPositionsCard } from '@/lib/trading/positions-card';
import { buildPnlCard } from '@/lib/trading/pnl-card';
import { buildRosterCard } from '@/lib/trading/roster-card';
import { buildBalanceMessage } from '@/lib/trading/balance-command';
import { buildBalanceCard } from '@/lib/trading/balance-card';
import { buildPortfolioCard } from '@/lib/trading/portfolio-card';
import { buildHistoryCard, historyLimit } from '@/lib/trading/history-card';

async function sendPnl(userId: string, chatId: number | string, asText = false): Promise<void> {
  if (!asText) {
    try {
      const card = await buildPnlCard(userId, chatId);
      if (card) { await sendTelegramPhoto(chatId, card.png, card.caption); return; }
    } catch (err) { console.error('[pnl card]', err); }
  }
  await sendTelegramMessage(chatId, await buildPnlMessage(userId, chatId));
}

// Image first; text fallback on render failure or `/balance text`.
async function sendBalance(userId: string, chatId: number | string, asText = false): Promise<void> {
  if (!asText) {
    try {
      const card = await buildBalanceCard(userId, chatId);
      if (card) { await sendTelegramPhoto(chatId, card.png, card.caption); return; }
    } catch (err) { console.error('[balance card]', err); }
  }
  await sendTelegramMessage(chatId, await buildBalanceMessage(userId, chatId));
}

async function sendHistory(userId: string, chatId: number | string, arg: string): Promise<void> {
  try {
    const card = await buildHistoryCard(userId, chatId, historyLimit(arg));
    if (card) { await sendTelegramPhoto(chatId, card.png, card.caption); return; }
    await sendTelegramMessage(chatId, 'No closed trades yet.');
    return;
  } catch (err) { console.error('[history card]', err); }
  await sendTelegramMessage(chatId, await buildBalanceMessage(userId, chatId));
}

async function sendPortfolio(userId: string, chatId: number | string): Promise<void> {
  try {
    const card = await buildPortfolioCard(userId, chatId);
    if (card) { await sendTelegramPhoto(chatId, card.png, card.caption); return; }
  } catch (err) { console.error('[portfolio card]', err); }
  await sendTelegramMessage(chatId, 'No portfolio data yet — no active mandates with equity.');
}

// Image first; text fallback when nothing is open, rendering fails, or `/positions text`.
async function sendPositions(userId: string, chatId: number | string, asText = false): Promise<void> {
  if (!asText) {
    try {
      const card = await buildPositionsCard(userId, chatId);
      if (card) { await sendTelegramPhoto(chatId, card.png, card.caption); return; }
    } catch (err) { console.error('[positions card]', err); }
  }
  await sendTelegramMessage(chatId, await buildPositionsMessage(userId, chatId));
}
import {
  buildPnlMessage,
  buildMandatesMessage,
  setMandateStatus,
  closeTickerCommand,
  buildTicksMessage,
  requestMandateBind,
  unbindMandate,
  killAll,
} from '@/lib/trading/telegram-commands';

export const dynamic = 'force-dynamic';
// Trade approval polls fill for ~30s + protection retry; trader chat replies run
// after the response and can take a minute or two.
export const maxDuration = 300;

// Telegram webhook. Configured via setWebhook during deploy (see
// scripts/setup-telegram-webhook.ts). Handles /start <code> for account linking.
//
// Telegram optionally signs requests via the secret_token header — we verify
// against TELEGRAM_WEBHOOK_SECRET if set.

export async function POST(req: NextRequest) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (secret) {
    const provided = req.headers.get('x-telegram-bot-api-secret-token');
    if (provided !== secret) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  let update: TelegramUpdate;
  try {
    update = (await req.json()) as TelegramUpdate;
  } catch {
    return NextResponse.json({ ok: true });
  }

  try {
    return await handleUpdate(update);
  } catch (err) {
    if (err instanceof TelegramLinkLookupError) {
      console.error('[telegram webhook] db lookup failed', err.message);
      const chatId = update.callback_query?.message?.chat?.id ?? update.message?.chat?.id;
      if (update.callback_query) await answerCallbackQuery(update.callback_query.id, 'Database unavailable').catch(() => {});
      if (chatId) {
        await sendTelegramMessage(chatId, '⚠️ myJunto\'s database is temporarily unavailable, so I can\'t look up your account. Your link is fine — try again shortly.').catch(() => {});
      }
      return NextResponse.json({ ok: true });
    }
    throw err;
  }
}

async function handleUpdate(update: TelegramUpdate): Promise<NextResponse> {
  // Callback queries — inline button presses (trade approvals, etc.)
  if (update.callback_query) {
    const cb = update.callback_query;
    if (cb.data?.startsWith('trade_')) {
      // Ack the callback and strip the inline keyboard immediately so a slow
      // approveTrade (Alpaca submit + 30s fill poll + OCO attach) can't blow
      // past Telegram's ~15s callback deadline, which leaves the button looking
      // unresponsive and tempts the user to double-tap. The real result message
      // goes out as a follow-up below.
      await answerCallbackQuery(cb.id, 'Working…').catch(() => {});
      if (cb.message) {
        await editMessageReplyMarkup(cb.message.chat.id, cb.message.message_id).catch(() => {});
      }
      try {
        const result = await handleApprovalCallback({ data: cb.data, chatId: cb.message?.chat?.id ?? 0 });
        if (cb.message) {
          await sendTelegramMessage(cb.message.chat.id, result.message, { replyMarkup: result.replyMarkup });
        }
      } catch (err: any) {
        console.error('[trade approval]', err);
        if (cb.message) {
          await sendTelegramMessage(cb.message.chat.id, '⚠️ Error processing approval. Check the trade page.').catch(() => {});
        }
      }
    } else if (cb.data?.startsWith('amend_')) {
      try {
        const result = await handleAmendmentCallback({ data: cb.data });
        await answerCallbackQuery(cb.id, result.message);
        if (cb.message) {
          await editMessageReplyMarkup(cb.message.chat.id, cb.message.message_id);
          await sendTelegramMessage(cb.message.chat.id, result.message);
        }
      } catch (err: any) {
        await answerCallbackQuery(cb.id, 'Error processing.');
        console.error('[amend approval]', err);
      }
    } else if (cb.data?.startsWith('trader_')) {
      try {
        const result = await handleTraderCallback(cb.data, cb.from?.id);
        await answerCallbackQuery(cb.id, result.message).catch(() => {});
        if (cb.message && result.done) {
          await editMessageReplyMarkup(cb.message.chat.id, cb.message.message_id).catch(() => {});
          await sendTelegramMessage(cb.message.chat.id, result.message.replace(/&/g, '&amp;').replace(/</g, '&lt;'));
        }
      } catch (err) {
        console.error('[trader callback]', err);
        await answerCallbackQuery(cb.id, 'Error processing. Check the playbook on the site.').catch(() => {});
      }
    } else if (cb.data?.startsWith('menu_')) {
      await answerCallbackQuery(cb.id, 'Loading…').catch(() => {});
      const chatId = cb.message?.chat?.id;
      if (chatId) {
        // Sender first (works in mandate groups), then the chat itself (DMs).
        const userId = (cb.from?.id ? await getUserIdByTelegramChatId(cb.from.id) : null)
          ?? await getUserIdByTelegramChatId(chatId);
        if (!userId) {
          await sendTelegramMessage(chatId, '⚠️ This chat isn\'t linked. Open <a href="https://myjunto.xyz">myjunto.xyz</a> → Settings → Link Telegram.');
        } else {
          try {
            const action = cb.data.slice('menu_'.length);
            let body: string;
            if (action === 'positions') { await sendPositions(userId, chatId); return NextResponse.json({ ok: true }); }
            if (action === 'pnl') { await sendPnl(userId, chatId); return NextResponse.json({ ok: true }); }
            if (action === 'portfolio') { await sendPortfolio(userId, chatId); return NextResponse.json({ ok: true }); }
            if (action === 'balance') { await sendBalance(userId, chatId); return NextResponse.json({ ok: true }); }
            if (action === 'history') { await sendHistory(userId, chatId, ''); return NextResponse.json({ ok: true }); }
            switch (action) {
              case 'positions': body = ''; break;
              case 'pnl':       body = await buildPnlMessage(userId, chatId); break;
              case 'mandates':  body = await buildMandatesMessage(userId, chatId); break;
              case 'balance':   body = await buildBalanceMessage(userId, chatId); break;
              case 'ticks':     body = await buildTicksMessage(userId, chatId); break;
              default:          body = 'Unknown menu action.';
            }
            await sendTelegramMessage(chatId, body);
          } catch (err: any) {
            console.error('[menu]', err);
            await sendTelegramMessage(chatId, `⚠️ Menu action failed: ${err?.message?.slice(0, 200) || 'unknown'}`);
          }
        }
      }
    } else {
      await answerCallbackQuery(cb.id);
    }
    return NextResponse.json({ ok: true });
  }

  const msg = update.message;
  if (!msg?.text || !msg.chat?.id) return NextResponse.json({ ok: true });

  const text = msg.text.trim();
  const chatId = msg.chat.id;
  const username = msg.from?.username;

  const startMatch = /^\/start(?:@\w+)?\s+([A-Z0-9]{4,16})\s*$/i.exec(text);
  if (startMatch) {
    const code = startMatch[1];
    const result = await consumeLinkCode({ code, chatId, username });
    if (result.success) {
      await sendTelegramMessage(
        chatId,
        `✅ <b>Linked.</b>\n\nYour Junto account is now connected. Subscribe to a newsletter and choose Telegram delivery to receive it here.`,
      );
    } else {
      const msgByReason: Record<string, string> = {
        not_found: '❌ That code is invalid. Generate a new one from your Junto dashboard.',
        expired: '⏳ That code has expired. Generate a fresh one from your Junto dashboard.',
        already_used: '⚠️ That code has already been used.',
        lookup_error: '⚠️ Something went wrong on our end. Try again in a minute.',
        update_user_failed: '⚠️ Couldn\'t link your account. Try again or contact support.',
      };
      await sendTelegramMessage(chatId, msgByReason[result.reason] ?? msgByReason.lookup_error);
    }
    return NextResponse.json({ ok: true });
  }

  if (/^\/menu(?:@\w+)?\s*$/i.test(text)) {
    await sendTelegramMessage(
      chatId,
      `<b>📋 Junto menu</b>\n\nTap an action below, or type <code>/help</code> for the full command list.`,
      {
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '📊 Positions', callback_data: 'menu_positions' },
              { text: '💰 P&L',        callback_data: 'menu_pnl' },
              { text: '🗂 Portfolio', callback_data: 'menu_portfolio' },
            ],
            [
              { text: '🎯 Mandates',  callback_data: 'menu_mandates' },
              { text: '⚡ Ticks',      callback_data: 'menu_ticks' },
              { text: '🏦 Balance',    callback_data: 'menu_balance' },
            ],
            [
              { text: '📜 History',   callback_data: 'menu_history' },
            ],
            [
              { text: '🌐 Open dashboard', url: 'https://myjunto.xyz/trading' },
            ],
          ],
        },
      },
    );
    return NextResponse.json({ ok: true });
  }

  // Utility: report this chat's id. Works in groups (slash commands reach the
  // bot even in privacy mode) — used to wire a mandate's telegram_chat_id to a
  // dedicated group/channel.
  if (/^\/(chatid|id)(?:@\w+)?\s*$/i.test(text)) {
    await sendTelegramMessage(
      chatId,
      `This chat's id is:\n<code>${chatId}</code>\n\nGive it to your assistant to route a mandate's trade suggestions here.`,
    );
    return NextResponse.json({ ok: true });
  }

  if (/^\/help(?:@\w+)?\s*$/i.test(text)) {
    await sendTelegramMessage(
      chatId,
      `<b>Junto bot commands</b>\n\n` +
      `/ask &lt;question&gt; — talk strategy with the trader (or just type here in a DM)\n` +
      `/menu — action buttons for common tasks\n` +
      `/positions — open positions + unrealized P&amp;L (image; <code>/positions text</code> for detail)\n` +
      `/portfolio — allocation: equity, exposure %, margin, position weights (image)\n` +
      `/pnl — P&amp;L card: realized today/7d/all-time, equity + open positions\n` +
      `/balance — balance card: deposits/withdrawals, account P&amp;L, trade stats (<code>/balance text</code> for text)\n` +
      `/history — closed trades card, newest first (<code>/history 100</code> for more)\n` +
      `/roster — followed HL traders heat map (positions by coin)\n` +
      `/mandates — list your mandates\n` +
      `/ticks — recent tick-run activity\n` +
      `/pause &lt;name&gt; — pause a mandate\n` +
      `/resume &lt;name&gt; — resume a mandate\n` +
      `/close &lt;ticker&gt; — market-close any open position\n` +
      `/kill — pause ALL active mandates · <code>/kill flatten</code> also closes HL positions\n` +
      `/bind &lt;mandate-id&gt; — (in a group) request routing that mandate's cards here (you confirm)\n` +
      `/unbind &lt;mandate-id&gt; — send its cards back to your DM\n` +
      `/help — this menu\n` +
      `/start — link your Junto account\n\n` +
      `Trade proposals arrive here automatically. Tap ✅ Approve, ❌ Skip, or 🔄 Re-propose on the message itself.`,
    );
    return NextResponse.json({ ok: true });
  }

  // /bind <mandate> (run inside the target group) / /unbind <mandate>. Resolves
  // the user by the SENDER's id (their DM-linked id), not the chat id — so it works
  // from inside a group whose chat id isn't itself linked. Captures the live chat id.
  const bindMatch = /^\/(bind|unbind)(?:@\w+)?(?:\s+(.+))?$/i.exec(text);
  if (bindMatch) {
    const isBind = bindMatch[1].toLowerCase() === 'bind';
    const arg = (bindMatch[2] || '').trim();
    const fromId = msg.from?.id;
    const userId = fromId ? await getUserIdByTelegramChatId(fromId) : null;
    if (!userId) {
      await sendTelegramMessage(chatId, '⚠️ Link your account first: DM the bot <code>/start &lt;code&gt;</code> from myjunto.xyz → Settings → Link Telegram, then run this again.');
      return NextResponse.json({ ok: true });
    }
    try {
      if (isBind) {
        const res = await requestMandateBind(userId, arg, chatId, msg.chat?.title ?? null);
        await sendTelegramMessage(chatId, res.text, { replyMarkup: res.replyMarkup });
      } else {
        await sendTelegramMessage(chatId, await unbindMandate(userId, arg));
      }
    } catch (err: any) {
      await sendTelegramMessage(chatId, `⚠️ ${isBind ? 'Bind' : 'Unbind'} failed: ${err?.message?.slice(0, 200) || 'unknown'}`);
    }
    return NextResponse.json({ ok: true });
  }

  const tradingCmdMatch = /^\/(positions|pnl|balances?|history|portfolio|roster|mandates|ticks|pause|resume|close|kill)(?:@\w+)?(?:\s+(.+))?$/i.exec(text);
  if (tradingCmdMatch) {
    const cmd = tradingCmdMatch[1].toLowerCase();
    const arg = (tradingCmdMatch[2] || '').trim();
    // Resolve by the SENDER's DM-linked id first so commands work inside a
    // mandate group (whose chat id is never itself linked); fall back to the
    // chat id for DMs. Unlinked group members still get the link prompt.
    const userId = (msg.from?.id ? await getUserIdByTelegramChatId(msg.from.id) : null)
      ?? await getUserIdByTelegramChatId(chatId);
    if (!userId) {
      await sendTelegramMessage(
        chatId,
        '⚠️ This chat isn\'t linked to a Junto account yet. Open <a href="https://myjunto.xyz">myjunto.xyz</a> → Settings → Link Telegram.',
      );
      return NextResponse.json({ ok: true });
    }
    try {
      let body: string;
      if (cmd === 'positions') { await sendPositions(userId, chatId, /^text$/i.test(arg)); return NextResponse.json({ ok: true }); }
      if (cmd === 'portfolio') { await sendPortfolio(userId, chatId); return NextResponse.json({ ok: true }); }
      if (cmd === 'roster') {
        const card = await buildRosterCard().catch((e) => { console.error('[roster card]', e); return null; });
        if (card) await sendTelegramPhoto(chatId, card.png, card.caption);
        else await sendTelegramMessage(chatId, 'No roster data yet.');
        return NextResponse.json({ ok: true });
      }
      if (cmd === 'pnl') { await sendPnl(userId, chatId, /^text$/i.test(arg)); return NextResponse.json({ ok: true }); }
      if (cmd === 'history') { await sendHistory(userId, chatId, arg); return NextResponse.json({ ok: true }); }
      if (cmd === 'balance' || cmd === 'balances') { await sendBalance(userId, chatId, /^text$/i.test(arg)); return NextResponse.json({ ok: true }); }
      switch (cmd) {
        case 'positions': body = ''; break;
        case 'pnl':       body = ''; break;
        case 'mandates':  body = await buildMandatesMessage(userId, chatId); break;
        case 'balance': case 'balances': case 'history':
                          body = await buildBalanceMessage(userId, chatId); break;
        case 'ticks':     body = await buildTicksMessage(userId, chatId); break;
        case 'pause':     body = await setMandateStatus(userId, arg, 'paused', chatId); break;
        case 'resume':    body = await setMandateStatus(userId, arg, 'active', chatId); break;
        case 'close':     body = await closeTickerCommand(userId, arg, chatId); break;
        case 'kill':      body = await killAll(userId, /flatten/i.test(arg), chatId); break;
        default:          body = 'Unknown command.';
      }
      await sendTelegramMessage(chatId, body);
    } catch (err: any) {
      console.error(`[/${cmd}]`, err);
      await sendTelegramMessage(chatId, `⚠️ Command failed: ${err?.message?.slice(0, 200) || 'unknown'}`);
    }
    return NextResponse.json({ ok: true });
  }

  if (/^\/start(?:@\w+)?\s*$/.test(text)) {
    await sendTelegramMessage(
      chatId,
      `👋 <b>Junto</b>\n\nTo link your account, open any newsletter on <a href="https://www.myjunto.xyz">myjunto.xyz</a>, hit <i>Subscribe</i>, switch to Telegram delivery, and copy the <code>/start</code> command into this chat.`,
    );
    return NextResponse.json({ ok: true });
  }

  // Everything else may be a question for the trader. Answer Telegram right away
  // (it resends updates that take too long) and reply when the answer is ready.
  const question = traderQuestion(msg, process.env.TELEGRAM_BOT_TOKEN?.split(':')[0]);
  if (question) {
    after(() => handleTraderMessage(msg, question).catch((err) => console.error('[trader chat]', err)));
  }

  return NextResponse.json({ ok: true });
}

interface TelegramUpdate {
  message?: {
    message_id?: number;
    text?: string;
    chat?: { id: number; title?: string; type?: string };
    from?: { id?: number; username?: string };
    reply_to_message?: { text?: string; caption?: string; from?: { id?: number } };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: {
      message_id: number;
      chat: { id: number };
    };
    from?: { id: number; username?: string };
  };
}
