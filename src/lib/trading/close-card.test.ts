import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeStats, fmtPct, fmtHeld } from './close-card';

test('closeStats: PUMP 10x short ROE from fill price, not rounded entry', () => {
  const t = { ticker: 'pump', side: 'short', qty: 156298, leverage: 10, entry_price: 0.0024, execution_price: 0.00247, entry_at: '2026-12-14T11:37:39Z' };
  const s = closeStats(t, 0.002256, 26.87, '2026-12-15T03:11:39Z');
  assert.equal(s.ticker, 'PUMP');
  assert.ok(Math.abs(s.roe! - 0.696) < 0.005, String(s.roe));
  assert.ok(s.move! > 0.08 && s.move! < 0.09);
  assert.equal(fmtHeld(s.heldMs!), '15h 34m');
  assert.equal(fmtPct(s.roe!), '+69.6%');
});

test('closeStats: no pnl falls back to levered move; losses are negative', () => {
  const s = closeStats({ ticker: 'BTC', side: 'long', qty: 0, leverage: 5, entry_price: 100 }, 90, null);
  assert.ok(Math.abs(s.roe! + 0.5) < 1e-9);
  assert.equal(fmtPct(s.roe!), '−50.0%');
});

test('closeStats: trims count toward margin via closedQty (no ROE inflation)', () => {
  const t = { ticker: 'BTC', side: 'short', qty: 0.00795, leverage: 10, execution_price: 46210 };
  const s = closeStats(t, 45000, 20, null, 0.02223);
  assert.ok(Math.abs(s.roe! - 20 / ((46210 * 0.02223) / 10)) < 1e-9);
});
