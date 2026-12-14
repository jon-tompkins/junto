import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Tiny stand-in for the database: enough of the query builder for these paths.
const db: Record<string, any[]> = {};
let failUpdate: string | null = null;
const audits: any[] = [];
function from(table: string) {
  const f: ((r: any) => boolean)[] = [];
  let op: 'select' | 'insert' | 'update' = 'select', payload: any, desc = false;
  const run = () => {
    const rows = (db[table] ??= []);
    if (op === 'insert') {
      if (table === 'trader_messages' && payload.telegram_message_id != null && rows.some((r) => r.telegram_message_id === payload.telegram_message_id)) return { data: null, error: { code: '23505', message: 'dup' } };
      const row = { id: payload.id ?? `${table}-${rows.length + 1}`, status: 'pending', ...payload }; rows.push(row); return { data: [row], error: null };
    }
    const hit = rows.filter((r) => f.every((x) => x(r)));
    if (op === 'update') {
      if (failUpdate === table) return { data: null, error: { message: 'down' } };
      hit.forEach((r) => Object.assign(r, payload));
    }
    return { data: (desc ? [...hit].reverse() : hit).map((r) => ({ ...r })), error: null };
  };
  const q: any = {
    select: () => q, insert: (p: any) => { op = 'insert'; payload = p; return q; }, update: (p: any) => { op = 'update'; payload = p; return q; },
    eq: (k: string, v: any) => { f.push((r) => r[k] === v); return q; },
    order: (_: string, o?: any) => { desc = o?.ascending === false; return q; }, limit: () => q,
    maybeSingle: async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; },
    single: async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; },
    then: (ok: any, no: any) => Promise.resolve(run()).then(ok, no),
  };
  return q;
}
let modelReply: any;
let sent: any;
const linked: Record<string, string> = { '1': 'owner', '2': 'stranger' };
const tg: any[] = [];
mock.module('@/lib/db/client', { namedExports: { getSupabase: () => ({ from }) } });
mock.module('@/lib/synthesis/client', { namedExports: { getAnthropic: () => ({ messages: { create: async (b: any) => { sent = b; return modelReply; } } }) } });
mock.module('@/lib/costs', { namedExports: { recordCost: () => {}, dollarsToCents: (n: number) => n * 100 } });
mock.module('../live-guard-store', { namedExports: { audit: async (e: any) => { audits.push(e); } } });
mock.module('./context', { namedExports: { buildTraderContext: async (m: any) => `BOOK OF ${m.name}` } });
mock.module('../telegram-commands', { namedExports: { scopeToChat: (ms: any[], c: any) => { const b = ms.filter((m) => m.telegram_chat_id === String(c)); return b.length ? b : ms; } } });
mock.module('@/lib/admin', { namedExports: { isAdminUser: async (u: string) => u === 'owner' } });
mock.module('@/lib/telegram/link', { namedExports: { getUserIdByTelegramChatId: async (id: any) => linked[String(id)] ?? null } });
mock.module('@/lib/telegram/client', { namedExports: {
  sendTelegramMessage: async (chat: any, html: string, o: any = {}) => { tg.push({ chat, html, buttons: o.replyMarkup }); }, sendChatAction: async () => {},
  markdownToTelegramHtml: (s: string) => s, splitForTelegram: (s: string) => [s],
} });

const PLAY = 'Follow the traders. Never use more than 2x. Keep stops on.';
const ID = '11111111-1111-1111-1111-111111111111';
const say = (text: string, tool?: any, stop_reason = 'end_turn') => { modelReply = { stop_reason, usage: {}, content: [{ type: 'text', text }, ...(tool ? [{ type: 'tool_use', name: 'propose_playbook_change', input: tool }] : [])] }; };
beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  db.trading_mandates = [
    { id: 'top', user_id: 'owner', status: 'active', name: 'HL Top Traders - Live', guidelines: PLAY, telegram_chat_id: '-5', execution_mode: 'full_auto', decide_mode: 'llm' },
    { id: 'all', user_id: 'owner', status: 'active', name: 'HL Take-All (A/B)', guidelines: 'x', telegram_chat_id: '-6', execution_mode: 'full_auto', decide_mode: 'take_all' },
  ];
  failUpdate = null; audits.length = 0; tg.length = 0; sent = null;
});

test('picks the strategy from the chat, then the name, then the last one discussed', async () => {
  const { pickMandate } = await import('./chat');
  const ms = db.trading_mandates as any;
  assert.equal(pickMandate(ms, '-6', 'how are the top traders doing', null)?.id, 'all');
  assert.equal(pickMandate(ms, '1', 'how is take-all doing?', null)?.id, 'all');
  assert.equal(pickMandate(ms, '1', 'why?', 'all')?.id, 'all');
  assert.equal(pickMandate(ms, '1', 'why?', null)?.id, 'top');
  assert.equal(pickMandate([], '1', 'why?', null), null);
});

test('only private text, /ask, or a reply to our bot is a question', async () => {
  const { traderQuestion } = await import('./telegram');
  const dm = { chat: { id: 1, type: 'private' }, from: { id: 1 } }, group = { chat: { id: -5, type: 'group' }, from: { id: 1 } };
  assert.deepEqual(traderQuestion({ ...dm, text: 'why short?' }, '99'), { text: 'why short?', explicit: false });
  assert.equal(traderQuestion({ ...dm, text: '/nonsense' }, '99'), null);
  assert.equal(traderQuestion({ ...group, text: 'lunch?' }, '99'), null);
  assert.deepEqual(traderQuestion({ ...group, text: '/ask@bot why\nshort?' }, '99'), { text: 'why\nshort?', explicit: true });
  assert.equal(traderQuestion({ ...group, text: 'why?', reply_to_message: { from: { id: 98 } } }, '99'), null);
  assert.ok(traderQuestion({ ...group, text: 'why?', reply_to_message: { from: { id: 99 } } }, '99'));
});

test('an answer is saved, a redelivered message is answered once, history is replayed', async () => {
  const { askTrader } = await import('./chat');
  say('Because the traders are short.');
  const ask = (messageId: number, text: string) => askTrader({ userId: 'owner', chatId: '-5', text, messageId });
  assert.equal((await ask(7, 'why short?'))?.text, 'Because the traders are short.');
  assert.equal(await ask(7, 'why short?'), null);
  await ask(8, 'and now?');
  assert.deepEqual(sent.messages.map((m: any) => m.role), ['user', 'assistant', 'user']);
  assert.match(sent.messages[2].content, /BOOK OF HL Top Traders/);
  assert.equal(db.trader_messages.length, 4);
});

test('the only tool is the playbook suggestion', async () => {
  const { askTrader } = await import('./chat');
  say('ok');
  await askTrader({ userId: 'owner', chatId: '-5', text: 'buy BTC' });
  assert.deepEqual(sent.tools.map((t: any) => t.name), ['propose_playbook_change']);
});

test('a suggestion shows dropped rules and changes nothing by itself', async () => {
  const { askTrader } = await import('./chat');
  say('Sure.', { summary: 'Allow 3x.', new_playbook: 'Follow the traders. Never use more than 3x.' });
  const r = await askTrader({ userId: 'owner', chatId: '-5', text: 'do it' });
  assert.deepEqual(r?.proposal?.removed, ['Never use more than 2x.', 'Keep stops on.']); // the stop rule vanished unasked
  assert.deepEqual(r?.proposal?.added, ['Never use more than 3x.']);
  assert.equal(db.trading_mandates[0].guidelines, PLAY);
  assert.equal(db.trader_playbook_proposals[0].status, 'pending');
});

test('empty, cut-off and take-all suggestions are never saved', async () => {
  const { askTrader } = await import('./chat');
  say('Sure.', { summary: 's', new_playbook: ' ' });
  assert.match((await askTrader({ userId: 'owner', chatId: '-5', text: 'a' }))!.text, /nothing to approve/);
  say('Sure.', { summary: 's', new_playbook: 'Follow' }, 'max_tokens');
  assert.equal((await askTrader({ userId: 'owner', chatId: '-5', text: 'a' }))!.proposal, null);
  say('Sure.', { summary: 's', new_playbook: 'New rule.' });
  assert.equal((await askTrader({ userId: 'owner', chatId: '-6', text: 'a' }))!.proposal, null);
  assert.equal(db.trader_playbook_proposals, undefined);
});

test('a preview saves nothing', async () => {
  const { askTrader } = await import('./chat');
  say('Sure.', { summary: 's', new_playbook: 'New rule.' });
  const r = await askTrader({ userId: 'owner', chatId: '-5', text: 'a', dryRun: true });
  assert.equal(r?.proposal?.id, null);
  assert.equal(db.trader_playbook_proposals, undefined);
  assert.equal(db.trader_messages?.length ?? 0, 0);
});

const proposal = () => { db.trader_playbook_proposals = [{ id: ID, mandate_id: 'top', user_id: 'owner', summary: 's', old_guidelines: PLAY, new_guidelines: 'New.', status: 'pending' }]; };

test('approve applies once and is audited', async () => {
  const { decideProposal } = await import('./playbook');
  proposal();
  assert.match(await decideProposal(ID, true, 'owner'), /^Done/);
  assert.equal(db.trading_mandates[0].guidelines, 'New.');
  assert.equal(audits[0].detail.old, PLAY);
  assert.match(await decideProposal(ID, true, 'owner'), /Already decided/);
  assert.equal(audits.length, 1);
});

test('skip, someone else, an edited playbook, and a failed save all leave it alone', async () => {
  const { decideProposal } = await import('./playbook');
  proposal();
  assert.match(await decideProposal(ID, true, 'stranger'), /Only the owner/);
  assert.equal(db.trader_playbook_proposals[0].status, 'pending');
  failUpdate = 'trading_mandates';
  assert.match(await decideProposal(ID, true, 'owner'), /failed/);
  assert.equal(db.trader_playbook_proposals[0].status, 'pending');
  failUpdate = null;
  await decideProposal(ID, false, 'owner');
  assert.equal(db.trading_mandates[0].guidelines, PLAY);
  proposal(); db.trading_mandates[0].guidelines = 'Edited on the site.';
  assert.match(await decideProposal(ID, true, 'owner'), /edited after/);
  assert.equal(db.trading_mandates[0].guidelines, 'Edited on the site.');
});

test('telegram: strangers in the group get nothing, the owner gets the card with buttons', async () => {
  const { handleTraderMessage, handleTraderCallback } = await import('./telegram');
  say('Sure.', { summary: 'Allow 3x.', new_playbook: PLAY.replace('2x', '3x') });
  const msg = (from: number) => ({ chat: { id: -5, type: 'group' }, from: { id: from }, text: 'do it', message_id: from });
  await handleTraderMessage(msg(2), { text: 'do it', explicit: false });
  assert.equal(tg.length, 0);
  await handleTraderMessage(msg(1), { text: 'do it', explicit: false });
  assert.equal(tg.length, 2);
  assert.match(tg[1].html, /Comes out[\s\S]*2x[\s\S]*Goes in[\s\S]*3x/);
  assert.match(tg[1].buttons.inline_keyboard[0][0].callback_data, /^trader_ok:/);
  proposal();
  assert.equal((await handleTraderCallback(`trader_ok:${ID}`, 2)).done, false);
  assert.equal(db.trading_mandates[0].guidelines, PLAY);
  assert.equal((await handleTraderCallback(`trader_ok:${ID}`, 1)).done, true);
  assert.equal(db.trading_mandates[0].guidelines, 'New.');
});
