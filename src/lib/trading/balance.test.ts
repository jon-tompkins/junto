import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLedger, balanceSeries } from './hl-account';
import { tradeStats } from './balance-command';

const ME = '0xAbC0000000000000000000000000000000000001';
const me = ME.toLowerCase();
const e = (delta: any, time = 1) => ({ time, hash: '0x', delta });

test('bridge deposit and withdrawal (with fee)', () => {
  assert.deepEqual(classifyLedger(e({ type: 'deposit', usdc: '300' }), ME), { t: 1, kind: 'deposit', usd: 300, token: 'USDC' });
  assert.deepEqual(classifyLedger(e({ type: 'withdraw', usdc: '100', fee: '1' }), ME), { t: 1, kind: 'withdrawal', usd: 101, token: 'USDC' });
});
test('spot transfers in/out use usdcValue; airdrops worth 0 are ignored', () => {
  assert.equal(classifyLedger(e({ type: 'spotTransfer', token: 'HYPE', usdcValue: '77.5', user: '0x2222', destination: me }), ME)?.kind, 'deposit');
  const out = classifyLedger(e({ type: 'spotTransfer', token: 'USDC', amount: '1000', usdcValue: '1000', user: me, destination: '0x6aeb', fee: '0' }), ME);
  assert.deepEqual(out, { t: 1, kind: 'withdrawal', usd: 1000, token: 'USDC' });
  assert.equal(classifyLedger(e({ type: 'spotTransfer', token: 'MAX', usdcValue: '0.0', user: '0x2077', destination: me }), ME), null);
});
test('internal moves are not money in/out', () => {
  assert.equal(classifyLedger(e({ type: 'accountClassTransfer', usdc: '1001', toPerp: false }), ME), null);
  assert.equal(classifyLedger(e({ type: 'send', token: 'USDC', usdcValue: '100', user: me, destination: me }), ME), null);
  assert.equal(classifyLedger(e({ type: 'accountActivationGas', token: 'HYPE' }), ME), null);
});
test('net deposited = balance − P/L since window start', () => {
  const s = balanceSeries([[1, '0'], [2, '300'], [3, '330'], [4, '530']], [[1, '0'], [2, '0'], [3, '30'], [4, '30']]);
  assert.deepEqual(s.map((p) => p[2]), [0, 300, 300, 500]);
  // rebased: a window that starts with pnl 50 and balance 650
  const w = balanceSeries([[1, '650'], [2, '640']], [[1, '50'], [2, '40']]);
  assert.deepEqual(w.map((p) => p[2]), [650, 650]);
});
test('trade stats', () => {
  const now = Date.parse('2026-12-15T00:00:00Z');
  const s = tradeStats([
    { status: 'closed', realized_pnl_usd: 30, exit_at: '2026-12-14T00:00:00Z', ticker: 'btc', side: 'short' },
    { status: 'closed', realized_pnl_usd: -10, exit_at: '2026-11-01T00:00:00Z', ticker: 'eth', side: 'long' },
    { status: 'closed', realized_pnl_usd: 10, exit_at: '2026-12-01T00:00:00Z', ticker: 'sol', side: 'buy' },
    { status: 'open', realized_pnl_usd: null, exit_at: null, ticker: 'pump', side: 'short' },
  ], now);
  assert.equal(s.closed, 3); assert.equal(s.wins, 2); assert.equal(s.open, 1);
  assert.equal(s.realized, 30); assert.equal(s.profitFactor, 4);
  assert.equal(s.realized7d, 30); assert.equal(s.realized30d, 40);
  assert.equal(s.shortPnl, 30); assert.equal(s.longPnl, 0);
  assert.deepEqual(s.best, { ticker: 'BTC', pnl: 30 }); assert.deepEqual(s.worst, { ticker: 'ETH', pnl: -10 });
});
