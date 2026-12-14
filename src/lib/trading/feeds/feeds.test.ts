import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// Which source types the fake junto holds, and what each loader returns.
let sourceTypes: string[] = [];
let catchUp: () => Promise<any[]> = async () => [];
const sig = (ticker: string, rationale = 'x') => ({ ticker, direction: 'long', conviction: 4, rationale, source_urls: ['u'] });

mock.module('../extract-wallets', { namedExports: {
  isWalletJunto: async () => sourceTypes.includes('hyperliquid_wallet'),
  loadWalletSignals: async () => ({ signals: [sig('BTC')], reviewedEventIds: ['e1', 'e2'], eventCount: 1 }),
} });
mock.module('../extract-webhooks', { namedExports: {
  isWebhookJunto: async () => sourceTypes.includes('external_signal_webhook'),
  loadWebhookSignals: async () => ({ signals: [sig('AAPL')], reviewedEventIds: ['w1'], eventCount: 3 }),
} });
mock.module('../extract', { namedExports: {
  loadJuntoSnapshot: async () => ({ contentBlock: '', tweetCount: 7, reviewedTwitterIds: ['t1'], urlsBySymbol: {} }),
  extractSignals: async () => { throw new Error('model down'); },
} });
mock.module('../catch-up', { namedExports: { loadCatchUpSignals: async () => catchUp() } });

const mandate = (over: object = {}) => ({ id: 'm', junto_id: 'j', broker: 'hyperliquid', decide_mode: 'llm', ...over }) as any;
const load = async (m: any, window: any = 'mid') => {
  const { resolveFeed } = await import('./index');
  let reviewed = -1;
  const feed = (await resolveFeed(m))!;
  const run = feed.load(m, { window, ownTickers: new Set(), onReviewed: (n) => { reviewed = n; } });
  return { kind: feed.kind, run, reviewed: () => reviewed };
};

test('nothing plugged in means no feed', async () => {
  const { resolveFeed } = await import('./index');
  assert.equal(await resolveFeed(mandate({ junto_id: null })), null);
});

test('wallet feed adds catch-ups, without repeating a fresh coin', async () => {
  sourceTypes = ['hyperliquid_wallet'];
  catchUp = async () => [sig('btc', 'dupe'), sig('ETH')];
  const f = await load(mandate());
  const r = await f.run;
  assert.equal(f.kind, 'wallets');
  assert.deepEqual(r.signals.map((s) => s.ticker), ['BTC', 'ETH']);
  assert.deepEqual(r.reviewedIds, ['e1', 'e2']);
  assert.equal(f.reviewed(), 1);
});

test('a failed catch-up keeps the fresh wallet signals', async () => {
  sourceTypes = ['hyperliquid_wallet'];
  catchUp = async () => { throw new Error('boom'); };
  const r = await (await load(mandate())).run;
  assert.deepEqual(r.signals.map((s) => s.ticker), ['BTC']);
  assert.deepEqual(r.errors, ['catch_up: boom']);
});

test('no catch-ups at the close, for take-all, or while HL entries are paused', async () => {
  sourceTypes = ['hyperliquid_wallet'];
  catchUp = async () => [sig('ETH')];
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const tickers = async (m: any, w?: string) => (await (await load(m, w)).run).signals.map((s) => s.ticker);
  assert.deepEqual(await tickers(mandate(), 'close'), ['BTC']);
  assert.deepEqual(await tickers(mandate({ decide_mode: 'take_all' })), ['BTC']);
  assert.deepEqual(await tickers(mandate({ entries_paused_until: later })), ['BTC']);
});

test('webhook feed', async () => {
  sourceTypes = ['external_signal_webhook'];
  const f = await load(mandate());
  assert.equal(f.kind, 'webhook');
  assert.deepEqual((await f.run).reviewedIds, ['w1']);
  assert.equal(f.reviewed(), 3);
});

test('myJunto posts: the count is reported even when reading them fails', async () => {
  sourceTypes = ['twitter'];
  const f = await load(mandate());
  assert.equal(f.kind, 'junto_posts');
  await assert.rejects(f.run, /model down/);
  assert.equal(f.reviewed(), 7);
});
