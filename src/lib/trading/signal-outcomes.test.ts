import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreSignal, traderFromUrls, signalKind } from './signal-outcomes';

const H = 3_600_000, B = 300_000;
const mk = (n: number, px: (i: number) => number) =>
  Array.from({ length: n }, (_, i) => ({ t: i * B, o: px(i), h: px(i) + 1, l: px(i) - 1, c: px(i) }));

test('short is positive when price falls; horizons gated by now', () => {
  const bars = mk(600, (i) => 100 - i * 0.01);
  const s = scoreSignal('short', 0, bars, 5 * H)!;
  assert.ok(s.ret_4h! > 0);
  assert.equal(s.ret_24h, null);
});

test('rejects bars that do not cover the tick (truncated history)', () => {
  const bars = mk(100, () => 100).map((b) => ({ ...b, t: b.t + 100 * H }));
  assert.equal(scoreSignal('long', 0, bars, 200 * H), null);
});

test('trader + kind parsing', () => {
  assert.equal(traderFromUrls(['https://hypurrscan.io/address/0x72774e2fe1992d5da8c6e9cef73fd2ab980c0b98']), '0x72774e');
  assert.equal(signalKind('[catch-up] roster is 3 short'), 'catch_up');
  assert.equal(signalKind('0x72 opened short ETH'), 'event');
});
