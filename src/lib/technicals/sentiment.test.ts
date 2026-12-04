import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crowdVsTape, readMemetics, readNarrative, type PositionLite } from './sentiment';

const NOW = Date.UTC(2026, 11, 4);
const ago = (n: number) => new Date(NOW - n * 864e5).toISOString().slice(0, 10);
const p = (stance: string, last: number, since = 60, conviction = 3): PositionLite => ({
  source_id: Math.random().toString(36), stance, conviction, since: ago(since), last_mentioned: ago(last),
});

test('narrative: stale positions ignored, thin under 2 voices', () => {
  const r = readNarrative([p('bullish', 2), p('bearish', 45)], NOW);
  assert.equal(r.state, 'thin');
  assert.equal(r.score, null);
});

test('narrative: conviction-weighted, half pull under 4 voices', () => {
  const r = readNarrative([p('bullish', 1, 60, 5), p('bullish', 3, 60, 4), p('bearish', 5, 60, 1)], NOW);
  assert.equal(r.state, 'bullish');
  assert.ok(r.net! > 0.7);
  assert.ok(r.score! > 0.7 && r.score! < 1); // halved: 3 voices
  const r4 = readNarrative([p('bearish', 1), p('bearish', 2), p('bearish', 3), p('neutral', 4)], NOW);
  assert.equal(r4.state, 'bearish');
  assert.equal(r4.score, -1.5);
});

test('memetics: heating borrows narrative sign; quiet scores null', () => {
  const bull = [p('bullish', 1, 3), p('bullish', 2, 4), p('bullish', 3), p('bullish', 4)];
  const m = readMemetics(bull, readNarrative(bull, NOW), NOW);
  assert.equal(m.state, 'heating');
  assert.equal(m.score, 1);
  const bear = bull.map((x) => ({ ...x, stance: 'bearish' }));
  assert.equal(readMemetics(bear, readNarrative(bear, NOW), NOW).score, -1);
  const quiet = [p('bullish', 40)];
  assert.equal(readMemetics(quiet, readNarrative(quiet, NOW), NOW).score, null);
});

test('memetics: cooling when most 30d voices went silent this week', () => {
  const pos = [p('bullish', 1), p('bullish', 12), p('bullish', 15), p('bullish', 20), p('bullish', 25)];
  const m = readMemetics(pos, readNarrative(pos, NOW), NOW);
  assert.equal(m.state, 'cooling');
  assert.equal(m.score, -1);
});

const nr = (net: number, live = 10) => ({ state: 'split' as const, net, bulls: 6, bears: 3, live, score: net * 2 });
test('crowdVsTape flags bullish crowd vs dropping tape', () => {
  assert.equal(crowdVsTape(nr(0.3), -2, 'Dropping')?.kind, 'crowd_bull_tape_bear');
});
test('crowdVsTape flags bearish crowd vs running tape', () => {
  assert.equal(crowdVsTape(nr(-0.4), 2, 'Running')?.kind, 'crowd_bear_tape_bull');
});
test('crowdVsTape stays quiet when aligned, mild, or thin', () => {
  assert.equal(crowdVsTape(nr(0.6), 2, 'Running'), null);
  assert.equal(crowdVsTape(nr(0.1), -2, 'Dropping'), null);
  assert.equal(crowdVsTape(nr(0.3), -0.5, 'Bottoming'), null);
  assert.equal(crowdVsTape(nr(0.6, 2), -2, 'Dropping'), null);
});
