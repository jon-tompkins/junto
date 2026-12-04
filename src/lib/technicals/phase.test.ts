import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPhase, stackScore, type Bars } from './phase';

// Deterministic synthetic charts: a path function + small alternating wiggle.
function bars(n: number, f: (i: number) => number): Bars {
  const d: string[] = [], c: number[] = [];
  for (let i = 0; i < n; i++) {
    d.push(new Date(Date.UTC(2026, 0, 1) + i * 864e5).toISOString().slice(0, 10));
    c.push(f(i) * (1 + (i % 2 ? 0.004 : -0.004)));
  }
  return { d, c };
}

test('too little history → null', () => {
  assert.equal(classifyPhase(bars(30, () => 100)), null);
});

test('steady climb → running', () => {
  assert.equal(classifyPhase(bars(260, (i) => 100 * 1.004 ** i))!.phase, 'running');
});

test('steady decline → dropping', () => {
  assert.equal(classifyPhase(bars(260, (i) => 100 * 0.996 ** i))!.phase, 'dropping');
});

test('flat → crabbing', () => {
  assert.equal(classifyPhase(bars(260, () => 100))!.phase, 'crabbing');
});

test('long base then pop through the range high → breaking out', () => {
  const r = classifyPhase(bars(260, (i) => (i < 255 ? 100 + 3 * Math.sin(i / 6) : 104 + (i - 254) * 1.5)))!;
  assert.equal(r.phase, 'breaking_out');
});

test('uptrend that lost its 50-day → rolling over', () => {
  const r = classifyPhase(bars(260, (i) => (i < 240 ? 100 * 1.003 ** i : 100 * 1.003 ** 240 * 0.993 ** (i - 240))))!;
  assert.equal(r.phase, 'rolling_over');
});

test('downtrend that stopped making lows and reclaimed the 20-day → bottoming', () => {
  const r = classifyPhase(bars(260, (i) => (i < 225 ? 100 * 0.996 ** i : 100 * 0.996 ** 225 * (1 + 0.0015 * (i - 225)))))!;
  assert.equal(r.phase, 'bottoming');
});

test('stackScore weights tiers and skips missing ones', () => {
  assert.equal(stackScore([{ weight: 1, phase: 'dropping' }, { weight: 1, phase: 'running' }]), 0);
  assert.equal(stackScore([{ weight: 1, phase: null }, { weight: 2, phase: 'running' }]), 2);
  assert.equal(stackScore([]), null);
});

test('sharp bounce off a fresh low in a downtrend → bottoming, not dropping', () => {
  const r = classifyPhase(bars(260, (i) => (i < 252 ? 100 * 0.995 ** i : 100 * 0.995 ** 252 * (1 + 0.035 * (i - 252)))))!;
  assert.equal(r.phase, 'bottoming');
});

test('stackScore folds in explicit scores for phase-less tiers', () => {
  assert.equal(stackScore([{ weight: 1, phase: 'running', score: null }, { weight: 1, phase: null, score: -2 }]), 0);
  assert.equal(stackScore([{ weight: 1, phase: null, score: null }]), null);
});
