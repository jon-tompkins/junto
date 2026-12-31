import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestAddRef, ADD_BURST_MS, ADD_LOOKBACK_MS } from './autopilot';

const now = 1_800_000_000_000;
const f = (dir: string, px: number, sz: number, ago: number, coin = 'ZEC') => ({ coin, dir, px: String(px), sz: String(sz), time: now - ago });

test('latestAddRef: VWAP of the most recent burst, older adds ignored', () => {
  const r = latestAddRef([
    f('Open Long', 780, 100, 40 * 3_600_000),   // old entry, outside burst
    f('Open Long', 940, 10, 30 * 60_000),
    f('Open Long', 960, 30, 5 * 60_000),
  ], 'ZEC', 'long', now);
  assert.ok(r);
  assert.equal(r!.px, (940 * 10 + 960 * 30) / 40);
  assert.equal(r!.time, now - 5 * 60_000);
});

test('latestAddRef: filters side, coin, closes and lookback', () => {
  assert.equal(latestAddRef([
    f('Open Short', 900, 5, 1000),
    f('Close Long', 950, 5, 1000),
    f('Open Long', 900, 5, 1000, 'BTC'),
    f('Open Long', 700, 5, ADD_LOOKBACK_MS + 1),
  ], 'ZEC', 'long', now), null);
  const s = latestAddRef([f('Open Short', 900, 5, 1000), f('Open Short', 800, 5, ADD_BURST_MS + 2000)], 'zec', 'short', now);
  assert.equal(s!.px, 900);
});
