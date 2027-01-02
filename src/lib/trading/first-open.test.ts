import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstOpenRef, earliestFirstOpen, gateEntry } from './autopilot';

const f = (dir: string, px: number, time: number, startPosition: number, coin = 'ZEC') => ({ coin, dir, px: String(px), sz: '1', time, startPosition: String(startPosition) });

test('firstOpenRef: the open from flat, not later adds', () => {
  const fills = [f('Open Long', 400, 1, 0), f('Open Long', 520, 2, 10), f('Open Long', 610, 3, 25)];
  assert.deepEqual(firstOpenRef(fills, 'zec', 'long'), { px: 400, time: 1 });
});

test('firstOpenRef: re-entry after a flat uses the newest open from flat', () => {
  const fills = [f('Open Long', 300, 1, 0), f('Close Long', 350, 2, 5), f('Open Long', 420, 3, 0), f('Open Long', 480, 4, 3)];
  assert.deepEqual(firstOpenRef(fills, 'ZEC', 'long'), { px: 420, time: 3 });
});

test('firstOpenRef: ignores other side, other coin, missing startPosition', () => {
  const fills = [f('Open Short', 400, 1, 0), f('Open Long', 400, 1, 0, 'ETH'), { coin: 'ZEC', dir: 'Open Long', px: '1', sz: '1', time: 5 }];
  assert.equal(firstOpenRef(fills, 'ZEC', 'long'), null);
});

test('earliestFirstOpen: earliest holder wins; no-fill holder falls back to avg entry at window start', () => {
  assert.equal(earliestFirstOpen([{ ref: { px: 500, time: 200 }, avgEntry: 550 }, { ref: { px: 450, time: 100 }, avgEntry: 470 }], 0), 450);
  assert.equal(earliestFirstOpen([{ ref: { px: 500, time: 200 }, avgEntry: 550 }, { ref: null, avgEntry: 380 }], 50), 380);
  assert.equal(earliestFirstOpen([{ ref: null, avgEntry: 0 }], 0), null);
});

test('gateEntry: skips past the first open even with heavy consensus (no chase allowance)', () => {
  const wp = new Map<string, any[]>(['0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40), '0x' + 'c'.repeat(40)].map((a) => [a, [{ coin: 'ZEC', szi: 10, positionValue: 5e6, entryPx: 600 }]]));
  const ctx: any = { walletPositions: wp, equity: 1000, openNotional: 0, entriesToday: 0, lastEntryByCoin: new Map(), dayVolume: new Map() };
  const mandate: any = { max_entry_chase_pct: 2, max_total_leverage: 10 };
  const decision: any = { ticker: 'ZEC', side: 'long', source_urls: [...wp.keys()].map((a) => `https://hypurrscan.io/address/${a}`) };
  const skip = gateEntry(mandate, ctx, decision, 612, 50, 5, 500);
  assert.equal(skip.ok, false);
  assert.match(skip.reason!, /first trader's open/);
  const ok = gateEntry(mandate, ctx, decision, 505, 50, 5, 500);
  assert.equal(ok.ok, true);
  assert.equal(ok.firstOpen?.px, 500);
});
