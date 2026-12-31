import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockAlertWorthy, blockLabel, formatBlockAlert } from './block-alerts';

test('blockAlertWorthy: chase/engine at conv>=3, noise and low conviction skipped', () => {
  assert.equal(blockAlertWorthy("gate: price already 8.6% past traders' latest add (max 2%)", 4), true);
  assert.equal(blockAlertWorthy('decide: correlation budget consumed', 3), true);
  assert.equal(blockAlertWorthy('decide: correlation budget consumed', 2), false);
  assert.equal(blockAlertWorthy('gate: BTC cooldown (8h)', 5), false);
  assert.equal(blockAlertWorthy('conviction 2 below floor 3', 3), false);
  assert.equal(blockAlertWorthy('catch-up stale: no aligned roster open/add in 24h', 4), false);
});

test('formatBlockAlert', () => {
  const t = formatBlockAlert('HL Top', { ticker: 'zec', side: 'long', conviction: 4 }, "gate: price already 8.6% past traders' entry (max 2%)", 860.57);
  assert.match(t, /chase gate/);
  assert.match(t, /ZEC long · conv 4 @ \$860\.57/);
  assert.equal(blockLabel('decide: x'), 'engine rejected');
});
