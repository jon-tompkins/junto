import { test } from 'node:test';
import assert from 'node:assert/strict';
import { takeAllDecisions } from './decide';
import { drawdownTripped } from './autopilot';

const sig = (ticker: string, direction: any, urls = ['https://app.hyperliquid.xyz/explorer/address/0xabc']) =>
  ({ ticker, direction, conviction: 3 as const, rationale: 'roster opened', source_urls: urls });

test('takeAllDecisions: one decision per ticker, side = signal direction, max notional', () => {
  const out = takeAllDecisions([sig('eth', 'short'), sig('ETH', 'short'), sig('SOL', 'long')], { max_position_pct: 10 }, 500);
  assert.deepEqual(out.map((d) => [d.ticker, d.side]), [['ETH', 'short'], ['SOL', 'long']]);
  assert.equal(out[0].notional_usd, 50);
  assert.equal(out[0].conviction, 3);
});

test('takeAllDecisions: drops exit/hold and unattributed signals', () => {
  const out = takeAllDecisions([sig('BTC', 'exit'), sig('ZEC', 'short', []), sig('HYPE', 'hold')], { max_position_pct: 10 }, 500);
  assert.equal(out.length, 0);
});

test('drawdownTripped: trips below allotted × (1 − pct), off when unset', () => {
  assert.equal(drawdownTripped({ max_drawdown_pct: 30, capital_allotted_usd: 400 }, 279), true);
  assert.equal(drawdownTripped({ max_drawdown_pct: 30, capital_allotted_usd: 400 }, 281), false);
  assert.equal(drawdownTripped({ max_drawdown_pct: null, capital_allotted_usd: 400 }, 1), false);
  assert.equal(drawdownTripped({ max_drawdown_pct: 30, capital_allotted_usd: 400 }, 0), false);
});
