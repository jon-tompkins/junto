import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { isEarlyEntry, earlyEventAllowed, earlyEventFresh, run24hPct, earlyRunBlock, earlySizeFraction, profitAddDue } from './early-entry';

const SLEEVE = { id: '28ba099e-0213-447f-b150-35aad7433e24', broker: 'hyperliquid' };
beforeEach(() => { delete process.env.HL_EARLY_ENTRY; });

test('only the Take-All sleeve is early-entry, and the kill switch turns it off', () => {
  assert.equal(isEarlyEntry(SLEEVE), true);
  assert.equal(isEarlyEntry({ ...SLEEVE, id: 'd05f43e2-main' }), false);
  assert.equal(isEarlyEntry({ ...SLEEVE, broker: 'alpaca' }), false);
  process.env.HL_EARLY_ENTRY = 'off';
  assert.equal(isEarlyEntry(SLEEVE), false);
});

test('fresh opens and flips trigger; adds do not', () => {
  assert.equal(earlyEventAllowed('opened'), true);
  assert.equal(earlyEventAllowed('flipped'), true);
  assert.equal(earlyEventAllowed('increased'), false);
});

test('24h run is measured in the trade direction', () => {
  assert.ok(Math.abs(run24hPct('long', 107, 100)! - 7) < 1e-9);
  assert.ok(Math.abs(run24hPct('short', 93, 100)! - 7) < 1e-9);
  assert.ok(run24hPct('short', 107, 100)! < 0);
  assert.equal(run24hPct('long', 100, null), null);
});

test('extended coins are skipped, unknown fails closed', () => {
  assert.match(earlyRunBlock('long', 106.5, 100)!, /ran 6.5%/);
  assert.equal(earlyRunBlock('long', 105.9, 100), null);
  assert.equal(earlyRunBlock('short', 110, 100), null); // moved against a short = fine
  assert.match(earlyRunBlock('long', 100, undefined)!, /unknown/);
});

test('half size alone, full with 2+ wallets', () => {
  assert.equal(earlySizeFraction(1), 0.5);
  assert.equal(earlySizeFraction(0), 0.5);
  assert.equal(earlySizeFraction(2), 1);
});

test('profit add: at the arm level, once, only with room', () => {
  const base = { side: 'long', avgEntry: 100, mark: 105, armPct: 5, curMargin: 8, maxMargin: 16, alreadyAdded: false };
  assert.equal(profitAddDue(base), true);
  assert.equal(profitAddDue({ ...base, mark: 104.9 }), false);
  assert.equal(profitAddDue({ ...base, alreadyAdded: true }), false);
  assert.equal(profitAddDue({ ...base, curMargin: 14 }), false);
  assert.equal(profitAddDue({ ...base, side: 'short', mark: 95 }), true);
  assert.equal(profitAddDue({ ...base, side: 'short', mark: 105 }), false);
});

test('opens older than 90 min are stale; exits always pass', () => {
  const now = Date.parse('2027-01-02T04:00:00Z');
  assert.equal(earlyEventFresh('opened', '2027-01-02T03:00:00Z', now), true);
  assert.equal(earlyEventFresh('opened', '2027-01-02T02:29:00Z', now), false);
  assert.equal(earlyEventFresh('opened', '2027-01-01T17:20:00Z', now), false);
  assert.equal(earlyEventFresh('opened', 'garbage', now), false);
  assert.equal(earlyEventFresh('closed', '2027-01-01T00:00:00Z', now), true);
});
