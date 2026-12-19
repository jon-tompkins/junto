import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyLimit, HISTORY_DEFAULT, HISTORY_MAX } from './history-card';

test('historyLimit: default, numeric arg, cap', () => {
  assert.equal(historyLimit(''), HISTORY_DEFAULT);
  assert.equal(historyLimit('text'), HISTORY_DEFAULT);
  assert.equal(historyLimit('80'), 80);
  assert.equal(historyLimit('999'), HISTORY_MAX);
});
