import test from 'node:test';
import assert from 'node:assert/strict';
import { growthAt, relativeEngagement, usualEngagement, NEUTRAL_SIGNAL } from './engagement';
import { buildSourceContentPrompt } from '../synthesis/generator-v2';

const POSTED = '2026-12-14T15:00:00Z';
const tw = (likes: number, age = 90, over = {}) => ({
  posted_at: POSTED, fetched_at: new Date(Date.parse(POSTED) + age * 60_000).toISOString(), likes, retweets: 0, ...over,
});
const many = (likes: number, n = 10) => Array.from({ length: n }, () => tw(likes));

test('a usual post scores about 1 whatever the account size or pull age', () => {
  for (const likes of [5, 100, 20000]) {
    const usual = usualEngagement(many(likes))!;
    assert.ok(Math.abs(relativeEngagement(tw(likes), usual) - 1) < 0.01);
    const early = (likes * growthAt(20)) / growthAt(90);
    assert.ok(Math.abs(relativeEngagement(tw(early, 20), usual) - 1) < 0.01);
  }
});

test('small account beating its usual outranks a big account on a usual day', () => {
  const small = relativeEngagement(tw(120), usualEngagement(many(20)));
  const big = relativeEngagement(tw(5000), usualEngagement(many(5000)));
  assert.ok(small > 3 && big < 1.1);
});

test('tiny counts do not produce big multiples', () => {
  assert.ok(relativeEngagement(tw(3), usualEngagement(many(1))) < 1.3);
});

test('one viral post barely moves the usual', () => {
  assert.ok(usualEngagement([...many(100), tw(50_000)])! < 2 * usualEngagement(many(100))!);
});

test('retweets stay neutral and out of the usual; thin accounts are neutral', () => {
  const rts = Array.from({ length: 20 }, () => tw(90_000, 90, { is_retweet: true }));
  const usual = usualEngagement(many(10));
  assert.equal(usualEngagement([...many(10), ...rts]), usual);
  assert.equal(relativeEngagement(rts[0], usual), NEUTRAL_SIGNAL);
  assert.equal(usualEngagement(many(10, 3)), null);
  assert.equal(relativeEngagement(tw(900), null), NEUTRAL_SIGNAL);
});

test('dispatch prompt ranks on signal when present, raw counts otherwise', () => {
  const t = (content: string, likes: number, signal?: number) => ({ content, likes, retweets: 0, posted_at: POSTED, signal });
  const first = (p: string) => p.split('## TOP SIGNALS')[1].match(/<tweet>(.*?)<\/tweet>/)![1];
  assert.equal(first(buildSourceContentPrompt({ big: [t('usual', 5000, 1)], small: [t('breakout', 60, 4)] })), 'breakout');
  assert.equal(first(buildSourceContentPrompt({ big: [t('usual', 5000)], small: [t('breakout', 60)] })), 'usual');
});
