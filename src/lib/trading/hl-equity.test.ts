import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hlAccountTotals, isUnifiedAbstraction } from './hl-equity';

test('unified account: equity is the spot USDC total, cash is total minus hold', () => {
  // Shape seen live on a unified wallet with open perps: perp accountValue is a
  // slice of the same pool, not extra money.
  const r = hlAccountTotals({ perpAccountValue: 210, perpWithdrawable: 0, spotUsdcTotal: 1400, spotUsdcHold: 180, unified: true });
  assert.equal(r.equity, 1400);
  assert.equal(r.cash, 1220);
});

test('unified account: an unrealized loss is counted once, not twice', () => {
  // Day starts flat at 1500. A position then loses 60: spot total drops to 1440
  // and the perp account value drops by the same 60 before the next settlement.
  const start = hlAccountTotals({ perpAccountValue: 0, perpWithdrawable: 0, spotUsdcTotal: 1500, spotUsdcHold: 0, unified: true });
  const after = hlAccountTotals({ perpAccountValue: 140, perpWithdrawable: 0, spotUsdcTotal: 1440, spotUsdcHold: 200, unified: true });
  assert.equal(start.equity - after.equity, 60);
  // The legacy formula read the same state as a 120 loss (1500 → 1380).
  const legacy = hlAccountTotals({ perpAccountValue: 140, perpWithdrawable: 0, spotUsdcTotal: 1440, spotUsdcHold: 200, unified: false });
  assert.equal(legacy.equity, 1380);
});

test('standard account: perp account value plus free spot USDC', () => {
  const r = hlAccountTotals({ perpAccountValue: 800, perpWithdrawable: 500, spotUsdcTotal: 300, spotUsdcHold: 50, unified: false });
  assert.equal(r.equity, 1050);
  assert.equal(r.cash, 750);
});

test('unknown mode falls back to the standard formula', () => {
  const r = hlAccountTotals({ perpAccountValue: 800, perpWithdrawable: 500, spotUsdcTotal: 300, spotUsdcHold: 50, unified: null });
  assert.equal(r.equity, 1050);
});

test('hold larger than total never goes negative', () => {
  assert.equal(hlAccountTotals({ perpAccountValue: 0, perpWithdrawable: 0, spotUsdcTotal: 100, spotUsdcHold: 150, unified: true }).cash, 0);
});

test('recognises unified and portfolio-margin modes', () => {
  assert.ok(isUnifiedAbstraction('unifiedAccount'));
  assert.ok(isUnifiedAbstraction('portfolioMargin'));
  assert.ok(!isUnifiedAbstraction('default'));
  assert.ok(!isUnifiedAbstraction(undefined));
});
