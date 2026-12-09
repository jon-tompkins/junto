import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MCP_TOOLS, guardToolCall } from '../mcp/guard';
import { phaseTimeline, weekIndex, TREND_WEEKS } from './tickers';
import { PHASES } from '../technicals/phase';

const P = (name: string) => PHASES.indexOf(name as any);

test('get_tickers schema is strict, tickers-only, and logs a count', () => {
  const tool = MCP_TOOLS.find((t) => t.name === 'get_tickers')!;
  assert.ok(tool);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.inputSchema.required, ['tickers']);
  const tickers = Array.from({ length: 50 }, (_, i) => `T${i}`);
  const ok = guardToolCall({ name: 'get_tickers', arguments: { tickers, voices_per_ticker: 3 } });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.deepEqual(ok.logArgs, { tickers_count: 50, voices_per_ticker: 3 });
    assert.equal(JSON.stringify(ok.logArgs).includes('T1'), false);
  }
  assert.equal(guardToolCall({ name: 'get_tickers', arguments: { tickers: [...tickers, 'X'] } }).ok, false);
  assert.equal(guardToolCall({ name: 'get_tickers', arguments: { tickers: ['NVDA'], qty: 10 } }).ok, false);
  assert.equal(guardToolCall({ name: 'get_tickers', arguments: { tickers: [{ ticker: 'NVDA', weight: 0.2 }] } }).ok, false);
  assert.equal(guardToolCall({ name: 'get_tickers', arguments: { tickers: ['NVDA'], voices_per_ticker: 26 } }).ok, false);
});

test('weekIndex buckets the last N weeks, newest = 0', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  assert.equal(weekIndex('2026-12-09T00:00:00Z', now), 0);
  assert.equal(weekIndex('2026-12-01T00:00:00Z', now), 1);
  assert.equal(weekIndex(new Date(now - TREND_WEEKS * 7 * 864e5 - 1).toISOString(), now), -1);
  assert.equal(weekIndex('2026-12-10T00:00:00Z', now), -1);
  assert.equal(weekIndex(null, now), -1);
});

test('phaseTimeline: phase in force at window start, then turns', () => {
  const [a, b, c] = [PHASES[0], PHASES[1], PHASES[2]];
  const d = ['2026-10-01', '2026-10-10', '2026-10-20', '2026-10-21', '2026-11-05'];
  const p = [P(a), P(a), P(a), P(b), P(c)];
  assert.deepEqual(phaseTimeline(d, p, '2026-10-15'), [
    { phase: a, from: '2026-10-15' },
    { phase: b, from: '2026-10-21' },
    { phase: c, from: '2026-11-05' },
  ]);
  // turn exactly on the window's first day: no zero-length entry for the old phase
  assert.deepEqual(phaseTimeline(['2026-10-01', '2026-10-15'], [P(a), P(b)], '2026-10-15'), [{ phase: b, from: '2026-10-15' }]);
  // turn on the first in-window day
  assert.deepEqual(phaseTimeline(['2026-10-01', '2026-10-16'], [P(a), P(b)], '2026-10-15'), [
    { phase: a, from: '2026-10-15' },
    { phase: b, from: '2026-10-16' },
  ]);
  // no in-window data: phase at start carries
  assert.deepEqual(phaseTimeline(['2026-10-01'], [P(a)], '2026-10-15'), [{ phase: a, from: '2026-10-15' }]);
  // nulls skipped, missing series empty
  assert.deepEqual(phaseTimeline(['2026-10-16', '2026-10-17'], [null, P(b)], '2026-10-15'), [{ phase: b, from: '2026-10-17' }]);
  assert.deepEqual(phaseTimeline(null, null, '2026-10-15'), []);
});
