import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageLabel, splitByAge } from './report-age';

const NOW = Date.parse('2026-12-10T12:00:00Z');

test('splitByAge keeps the last 30 days and moves the rest (and undated) to old', () => {
  const rows = [{ date: '2026-12-01' }, { date: '2026-11-10T13:00:00Z' }, { date: '2026-05-05' }, { date: 'garbage' }];
  const { fresh, old } = splitByAge(rows, NOW);
  assert.deepEqual(fresh.map((r) => r.date), ['2026-12-01', '2026-11-10T13:00:00Z']);
  assert.deepEqual(old.map((r) => r.date), ['2026-05-05', 'garbage']);
});

test('ageLabel uses weeks, months, then years', () => {
  assert.equal(ageLabel('2026-11-01', NOW), '6 wk old');
  assert.equal(ageLabel('2026-05-05', NOW), '7 mo old');
  assert.equal(ageLabel('2024-01-01', NOW), '2 yr old');
  assert.equal(ageLabel('nope', NOW), 'undated');
});
