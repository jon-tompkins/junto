import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trimPnl } from './rebalance';

test('trimPnl: Dec 17 BTC 10x short trim locks gross minus exit fee', () => {
  const r = trimPnl({ side: 'short', avgEntry: 46210, exitPx: 45209, qty: 0.01428, leverage: 10, remainingMargin: 36 })!;
  assert.ok(Math.abs(r.pnl - 14.0) < 0.01, String(r.pnl)); // HL: closedPnl 14.294 − fee 0.29
  assert.ok(Math.abs(r.roe - 0.212) < 0.002, String(r.roe));
  assert.match(r.text, /^locked \+\$14\.00 \(\+21% on trimmed margin\) · \$36 margin still open$/);
});

test('trimPnl: losing long trim is negative; bad input → null', () => {
  const r = trimPnl({ side: 'long', avgEntry: 100, exitPx: 95, qty: 2, leverage: 5, remainingMargin: null })!;
  assert.ok(r.pnl < 0 && r.text.startsWith('locked −$'));
  assert.equal(trimPnl({ side: 'long', avgEntry: 0, exitPx: 95, qty: 2, leverage: 5, remainingMargin: null }), null);
});
