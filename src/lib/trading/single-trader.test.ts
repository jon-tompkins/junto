import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countAlignedHolders, singleTraderScale } from './autopilot';

test('singleTraderScale halves one-holder entries only', () => {
  assert.equal(singleTraderScale(0), 0.5);
  assert.equal(singleTraderScale(1), 0.5);
  assert.equal(singleTraderScale(2), 1);
});

test('countAlignedHolders counts side-matching holders of the coin', () => {
  const m = new Map<string, any[]>([
    ['a', [{ coin: 'BTC', szi: 1 }]],
    ['b', [{ coin: 'BTC', szi: -2 }]],
    ['c', [{ coin: 'btc', szi: 0.5 }, { coin: 'ETH', szi: 3 }]],
    ['d', []],
  ]);
  assert.equal(countAlignedHolders(m, 'BTC', 'long'), 2);
  assert.equal(countAlignedHolders(m, 'BTC', 'short'), 1);
  assert.equal(countAlignedHolders(m, 'ETH', 'short'), 0);
});

test('countAlignedHolders ignores dust positions', () => {
  const m = new Map<string, any[]>([
    ['a', [{ coin: 'BTC', szi: 1, positionValue: 90_000 }]],
    ['b', [{ coin: 'BTC', szi: 0.001, positionValue: 90 }]],
  ]);
  assert.equal(countAlignedHolders(m, 'BTC', 'long'), 1);
});
