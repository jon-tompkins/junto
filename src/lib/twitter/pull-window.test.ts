import test from 'node:test';
import assert from 'node:assert/strict';
import { pullSinceByHandle, PULL_OVERLAP_MS, MAX_LOOKBACK_MS, FIRST_PULL_LOOKBACK_MS, PARTIAL_RETRY_MS } from './pull-window';

const NOW = Date.parse('2026-12-14T15:00:00Z');
const MIN = 60_000;
const ago = (min: number) => new Date(NOW - min * MIN).toISOString();
const src = (h: string, updated_at: string | null = ago(20)) => ({ handle_or_url: h, updated_at });
const run = (min: number, handles: string[], error: string | null = null) => ({
  started_at: ago(min), error, handle_source_map: Object.fromEntries(handles.map((h) => [h, 'id'])),
});
const back = (iso: string) => NOW - Date.parse(iso);

test('resumes from the latest collected run plus overlap, whatever the row order', () => {
  const r = pullSinceByHandle([src('@Foo')], [run(90, ['foo']), run(30, ['foo']), run(60, ['foo'])], NOW);
  assert.equal(back(r.foo), 30 * MIN + PULL_OVERLAP_MS);
});

test('missing (failed or pending) runs are covered by the next pull', () => {
  const r = pullSinceByHandle([src('foo')], [run(300, ['foo'])], NOW);
  assert.equal(back(r.foo), 300 * MIN + PULL_OVERLAP_MS);
});

test('windows are per handle: a new source does not widen the others', () => {
  const r = pullSinceByHandle([src('foo'), src('newbie', null)], [run(30, ['foo'])], NOW);
  assert.equal(back(r.foo), 30 * MIN + PULL_OVERLAP_MS);
  assert.equal(back(r.newbie), FIRST_PULL_LOOKBACK_MS);
});

test('a known source with no recent run is capped at the max look-back', () => {
  assert.equal(back(pullSinceByHandle([src('foo')], [], NOW).foo), MAX_LOOKBACK_MS);
});

test('a partial run is retried over a bounded window', () => {
  const recent = pullSinceByHandle([src('foo')], [run(60, ['foo']), run(30, ['foo'], '1/2 failed')], NOW);
  assert.equal(back(recent.foo), 60 * MIN + PULL_OVERLAP_MS);
  const chronic = pullSinceByHandle([src('foo')], [run(30, ['foo'], 'x'), run(900, ['foo'])], NOW);
  assert.equal(back(chronic.foo), PARTIAL_RETRY_MS);
});
