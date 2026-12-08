import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeTape, planVolStop, ladderInProgress, MAX_VOL_STOP_PCT } from './autopilot';

const bar = (h: number, l: number, c: number, v = 1000) => ({ h, l, c, v });

test('summarizeTape: range vs last close, dead + missing bars counted', () => {
  const t = summarizeTape([bar(10, 9, 9.5, 0), bar(10.5, 9.5, 10), bar(10.2, 9.8, 10)], 5);
  assert.equal(t.bars, 3);
  assert.equal(t.deadMinutes, 1 + 2);
  assert.ok(Math.abs(t.rangePct - 15) < 1e-9);
});

test('planVolStop: calm tape keeps the base stop at full size', () => {
  const p = planVolStop(5, { rangePct: 1, deadMinutes: 0, bars: 15 });
  assert.deepEqual(p, { ok: true, stopPct: 5, scale: 1 });
});

test('planVolStop: noisy tape widens stop and shrinks size, same $ risk', () => {
  const p = planVolStop(5, { rangePct: 8, deadMinutes: 0, bars: 15 });
  assert.equal(p.ok, true);
  assert.equal(p.stopPct, 12);
  assert.ok(Math.abs(p.scale * p.stopPct - 5) < 1e-9); // notional × stop unchanged
});

test('planVolStop: too wild or thin → skip (the ZETA case)', () => {
  assert.equal(planVolStop(5, { rangePct: (MAX_VOL_STOP_PCT + 1) / 1.5, deadMinutes: 0, bars: 15 }).ok, false);
  const thin = planVolStop(5, { rangePct: 1, deadMinutes: 3, bars: 15 });
  assert.equal(thin.ok, false);
  assert.match(thin.reason!, /thin market/);
});

test('ladderInProgress: adds in 3 distinct recent minutes, last one fresh → ladder', () => {
  const now = Date.parse('2026-12-08T18:34:19Z');
  const f = (iso: string, dir = 'Open Short', coin = 'ZETA') => ({ coin, dir, time: Date.parse(iso) });
  const fills = [f('2026-12-08T18:32:49Z'), f('2026-12-08T18:33:46Z'), f('2026-12-08T18:34:06Z'), f('2026-12-08T18:30:00Z', 'Open Long'), f('2026-12-08T18:31:00Z', 'Open Short', 'BTC')];
  assert.equal(ladderInProgress(fills, 'ZETA', 'short', now).ladder, true);
  assert.equal(ladderInProgress(fills, 'ZETA', 'long', now).ladder, false);
  // Quiet for 5+ minutes → done scaling, ok to follow.
  assert.equal(ladderInProgress(fills, 'ZETA', 'short', now + 6 * 60_000).ladder, false);
  // A single order filling in one minute isn't a ladder.
  assert.equal(ladderInProgress([f('2026-12-08T18:34:00Z'), f('2026-12-08T18:34:05Z')], 'ZETA', 'short', now).ladder, false);
});
