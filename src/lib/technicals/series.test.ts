import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSeries, phaseRuns, rollingSma, SERIES_LEN } from './series';
import { classifyPhase, PHASES } from './phase';

test('rollingSma: null until full window, then trailing mean', () => {
  assert.deepEqual(rollingSma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
});

test('buildSeries: trims to SERIES_LEN, last phase matches classifier', () => {
  const n = 320, d: string[] = [], c: number[] = [];
  for (let i = 0; i < n; i++) {
    d.push(new Date(Date.UTC(2026, 0, 1) + i * 864e5).toISOString().slice(0, 10));
    c.push(100 * 1.004 ** i * (1 + (i % 2 ? 0.004 : -0.004)));
  }
  const s = buildSeries({ d, c })!;
  assert.equal(s.c.length, SERIES_LEN);
  assert.equal(s.d.at(-1), d.at(-1));
  assert.ok(s.s200.at(-1)! > 0);
  assert.equal(PHASES[s.p.at(-1)!], classifyPhase({ d, c })!.phase);
  const runs = phaseRuns(s);
  assert.ok(runs.length >= 1);
  assert.equal(runs.at(-1)!.to, SERIES_LEN - 1);
});
