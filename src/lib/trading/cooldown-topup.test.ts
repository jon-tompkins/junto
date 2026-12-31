import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cooldownTopUpRoom, cooldownApplies } from './autopilot';

test('cooldownTopUpRoom: same-side green position under max → room left', () => {
  // max margin $100, holding $150 notional at 3x = $50 margin → $50 room
  assert.deepEqual(cooldownTopUpRoom({ side: 'long', notional: 150, upl: 4 }, 'long', 100, 3), { room: 50 });
});

test('cooldownTopUpRoom: blocks losing, opposite, flat-after-stop, and full', () => {
  assert.deepEqual(cooldownTopUpRoom({ side: 'long', notional: 150, upl: -1 }, 'long', 100, 3), { blocked: 'position losing' });
  assert.deepEqual(cooldownTopUpRoom({ side: 'short', notional: 150, upl: 5 }, 'long', 100, 3), { blocked: 'holding short' });
  assert.deepEqual(cooldownTopUpRoom(undefined, 'long', 100, 3), { blocked: 'no open position' });
  assert.deepEqual(cooldownTopUpRoom({ side: 'long', notional: 290, upl: 5 }, 'long', 100, 3), { blocked: 'at max size' });
});

test('cooldownApplies: after any exit (win-exit carve-out reverted)', () => {
  assert.equal(cooldownApplies(true), true);
  assert.equal(cooldownApplies(false), true);
  assert.equal(cooldownApplies(undefined), true);
});
