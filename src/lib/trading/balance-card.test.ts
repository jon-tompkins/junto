import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sparkPaths } from './balance-card';

test('sparkPaths: scales both lines into the box, null for <2 points', () => {
  assert.equal(sparkPaths([[0, 100, 100]]), null);
  const p = sparkPaths([[0, 100, 100], [10, 200, 150]], 100, 50)!;
  const nums = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);
  for (const n of [...nums(p.bal), ...nums(p.dep)]) assert.ok(n >= 0 && n <= 100, String(n));
  assert.ok(p.bal.startsWith('M0.0 ') && p.bal.includes('L100.0 '));
  assert.ok(nums(p.bal)[3] < nums(p.dep)[3]); // higher balance draws above (smaller y) the deposit line
});
