import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFullConvictionOverride } from './decide';
import { unanimousFullConviction } from './catch-up';

const sig = (ticker: string, direction: any, conviction: any, urls = ['https://hypurrscan.io/address/0xabc']) =>
  ({ ticker, direction, conviction, rationale: '[catch-up] roster 7v0', source_urls: urls });

test('override: rejected conviction-5 signal is opened at conviction 4', () => {
  const reasons = new Map([['BTC', 'decide: longs are losing']]);
  const out = applyFullConvictionOverride([sig('BTC', 'long', 5)], [], reasons, { max_position_pct: 10 }, 1000);
  assert.equal(out.length, 1);
  assert.equal(out[0].side, 'long');
  assert.equal(out[0].conviction, 4);
  assert.match(out[0].entry_thesis, /longs are losing/);
  assert.equal(reasons.has('BTC'), false);
});

test('override: accepted conviction-5 can only be trimmed one step', () => {
  const d: any = { ticker: 'BTC', side: 'long', notional_usd: 1, entry_thesis: 'x', invalidation: '', stop_pct: 7, target_pct: 15, expected_hold_days: 3, source_urls: ['u'], conviction: 2 };
  const out = applyFullConvictionOverride([sig('BTC', 'long', 5)], [d], new Map(), { max_position_pct: 10 }, 1000);
  assert.equal(out[0].conviction, 4);
});

test('override: below-5 rejections and unattributed signals stay rejected', () => {
  const out = applyFullConvictionOverride([sig('ETH', 'short', 4), sig('SOL', 'long', 5, [])], [], new Map(), { max_position_pct: 10 }, 1000);
  assert.equal(out.length, 0);
});

test('unanimousFullConviction: 5+ aligned, 0 opposed, conviction 5', () => {
  assert.equal(unanimousFullConviction({ n: 7, other: 0, conviction: 5 }), true);
  assert.equal(unanimousFullConviction({ n: 4, other: 0, conviction: 5 }), false);
  assert.equal(unanimousFullConviction({ n: 7, other: 1, conviction: 5 }), false);
  assert.equal(unanimousFullConviction({ n: 7, other: 0, conviction: 4 }), false);
});
