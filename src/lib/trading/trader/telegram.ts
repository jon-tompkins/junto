// Telegram side of the trader chat. Plain text in your DM with the bot, /ask
// anywhere, or a reply to one of the bot's messages in a group. Admins only for now.
import { isAdminUser } from '@/lib/admin';
import { getUserIdByTelegramChatId } from '@/lib/telegram/link';
import { markdownToTelegramHtml, sendChatAction, sendTelegramMessage, splitForTelegram, type InlineKeyboardMarkup } from '@/lib/telegram/client';
import { askTrader, type TraderReply } from './chat';
import { decideProposal } from './playbook';

export interface IncomingMessage {
  message_id?: number;
  text?: string;
  chat?: { id: number; type?: string };
  from?: { id?: number };
  reply_to_message?: { text?: string; caption?: string; from?: { id?: number } };
}

/** The question in this message, or null when it isn't for the trader. */
export function traderQuestion(msg: IncomingMessage, botId: string | undefined): { text: string; explicit: boolean } | null {
  const text = (msg.text || '').trim();
  const ask = /^\/ask(?:@\w+)?(?:\s+([\s\S]+))?$/i.exec(text);
  if (ask) return { text: (ask[1] || '').trim(), explicit: true };
  if (!text || text.startsWith('/')) return null;
  // Private chats have the same id as the person; groups never do.
  if (msg.chat?.type === 'private' || (msg.chat?.id != null && msg.chat.id === msg.from?.id)) return { text, explicit: false };
  if (botId && String(msg.reply_to_message?.from?.id ?? '') === botId) return { text, explicit: false };
  return null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function sendMarkdown(chatId: number | string, md: string, replyMarkup?: InlineKeyboardMarkup): Promise<void> {
  const chunks = splitForTelegram(md, 3200); // split before converting so tags never break across messages
  for (let i = 0; i < chunks.length; i++) {
    const opts = i === chunks.length - 1 ? { replyMarkup } : {};
    await sendTelegramMessage(chatId, markdownToTelegramHtml(chunks[i]), opts)
      .catch(() => sendTelegramMessage(chatId, esc(chunks[i]), opts));
  }
}

export function proposalCard(name: string, p: NonNullable<TraderReply['proposal']>): string {
  const list = (xs: string[]) => xs.map((x) => `- ${x}`).join('\n');
  return [
    `**Playbook change for ${name}**`, p.summary,
    p.removed.length ? `**Comes out**\n${list(p.removed)}` : '',
    p.added.length ? `**Goes in**\n${list(p.added)}` : '',
    'Nothing changes unless you approve.',
  ].filter(Boolean).join('\n\n');
}

export async function handleTraderMessage(msg: IncomingMessage, q: { text: string; explicit: boolean }): Promise<void> {
  const chatId = msg.chat!.id;
  // Only ever the sender's own linked account: a group must not lend its owner's access.
  const userId = msg.from?.id ? await getUserIdByTelegramChatId(msg.from.id) : null;
  if (!userId || !(await isAdminUser(userId))) {
    if (q.explicit) await sendTelegramMessage(chatId, 'Talking to the trader is not open to this account yet.');
    return;
  }
  if (!q.text) {
    await sendTelegramMessage(chatId, 'Ask me anything about the strategy, e.g. <code>/ask why are we short BTC?</code>');
    return;
  }
  await sendChatAction(chatId).catch(() => {});
  const typing = setInterval(() => { sendChatAction(chatId).catch(() => {}); }, 4500);
  try {
    const r = await askTrader({ userId, chatId, text: q.text, messageId: msg.message_id, quoted: msg.reply_to_message?.text ?? msg.reply_to_message?.caption ?? null });
    if (!r) return;
    const isDm = chatId === msg.from?.id;
    await sendMarkdown(chatId, isDm && r.mandate ? `*${r.mandate.name}*\n${r.text}` : r.text);
    if (r.proposal?.id && r.mandate) {
      await sendMarkdown(chatId, proposalCard(r.mandate.name, r.proposal), { inline_keyboard: [[
        { text: '✅ Approve', callback_data: `trader_ok:${r.proposal.id}` },
        { text: '❌ Skip', callback_data: `trader_no:${r.proposal.id}` },
      ]] });
    }
  } catch (err) {
    console.error('[trader chat]', err);
    await sendTelegramMessage(chatId, '⚠️ I hit an error and could not answer. Nothing was changed. Try again in a minute.').catch(() => {});
  } finally {
    clearInterval(typing);
  }
}

/** Button press on a playbook card. `done` is false when the buttons should stay (wrong person, or nothing was saved). */
export async function handleTraderCallback(data: string, fromId: number | undefined): Promise<{ message: string; done: boolean }> {
  const m = /^trader_(ok|no):([0-9a-f-]{36})$/.exec(data);
  if (!m) return { message: 'Unknown button.', done: false };
  const userId = fromId ? await getUserIdByTelegramChatId(fromId) : null;
  if (!userId || !(await isAdminUser(userId))) return { message: 'Only the owner of this strategy can decide that.', done: false };
  const message = await decideProposal(m[2], m[1] === 'ok', userId);
  return { message, done: !/^(Only the owner|Could not|Saving the change failed)/.test(message) };
}
