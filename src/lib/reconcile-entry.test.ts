import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileEntry } from './prices';

test('reconcileEntry keeps close-enough stored entries', () => {
  assert.deepEqual(reconcileEntry(100, 120), { entry: 100, repriced: false });
  assert.deepEqual(reconcileEntry(100, 80), { entry: 100, repriced: false });
});
test('reconcileEntry swaps mismatched instruments / bad prints', () => {
  assert.deepEqual(reconcileEntry(1.74, 98), { entry: 98, repriced: true }); // CAKE token vs stock
  assert.deepEqual(reconcileEntry(1487, 60), { entry: 60, repriced: true }); // SNDK bad print
  assert.deepEqual(reconcileEntry(14.22, 25), { entry: 25, repriced: true }); // ETHA
});
test('reconcileEntry falls back sensibly on missing data', () => {
  assert.deepEqual(reconcileEntry(50, null), { entry: 50, repriced: false });
  assert.deepEqual(reconcileEntry(null, 40), { entry: 40, repriced: true });
  assert.deepEqual(reconcileEntry(null, null), { entry: null, repriced: false });
});
