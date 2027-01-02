import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordText, rosterText, section, settingsText } from './context';

const day = 86_400_000, now = Date.parse('2026-12-14T12:00:00Z');
const t = (pnl: number | null, side: 'long' | 'short', daysAgo: number) => ({ realized_pnl_usd: pnl, side, exit_at: new Date(now - daysAgo * day).toISOString() });

test('record splits by side and window and shows the result without the best trade', () => {
  const out = recordText([t(107, 'short', 2), t(-30, 'long', 3), t(-10, 'short', 20), t(null, 'long', 1)], now);
  assert.match(out, /all time: 3 trades, 1 winners, \$67\.00/);
  assert.match(out, /last 7 days: 2 trades, 1 winners, \$77\.00/);
  assert.match(out, /without the single best trade: 2 trades, 0 winners, -\$40\.00/);
  assert.match(out, /1 closed trades have no recorded result/);
});

test('a failed section says unavailable, an empty one says none', async () => {
  assert.match(await section('A', async () => { throw new Error('x'); }), /UNAVAILABLE/);
  assert.match(await section('A', async () => ''), /\(none\)/);
});

test('stops are given in price terms, and take-all says the playbook is not read', () => {
  const m: any = { broker: 'hyperliquid', mode: 'live', execution_mode: 'full_auto', status: 'active', hl_max_leverage: 10, trailing_stop_pct: 50, trailing_stop_exit_pct: 10 };
  assert.match(settingsText(m), /Stop 5\.0% from entry in price terms\. Once a trade is up 5\.0% the stop trails 3\.0% behind the best price/);
  assert.match(settingsText(m), /one stop costs at most 3\.25% of the account/);
  process.env.HL_PROFIT_LOCK = 'off';
  try {
    assert.match(settingsText(m), /Trailing stop 5\.0% in price terms, tightened to 1\.0%/);
  } finally {
    delete process.env.HL_PROFIT_LOCK;
  }
  assert.match(settingsText({ ...m, decide_mode: 'take_all' }), /playbook edits would change nothing/);
});

test('roster lists the most widely held coins first', () => {
  const h = (value: number) => ({ address: 'a', value, pct: 1 });
  const out = rosterText(new Map([['SOL', { long: [h(9e6)], short: [] }], ['BTC', { long: [h(1e6)], short: [h(2e6), h(1e6)] }]]));
  assert.match(out, /^- BTC: 1 long \(\$1\.00M\) vs 2 short \(\$3\.00M\)\n- SOL/);
});
