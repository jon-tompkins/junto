import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeHitRate } from '../instruments';
import { scoreSourceSmartMoney, toOpenSmartCall, toSmartCall } from '../leaderboard';
import { isPositionActive } from '../position-freshness';
import { collapseThemePositions, comparisonKey, selectPosition } from '../positions/theme-keys';
import { earliestRawMention, formatExtractionTweetBlock, latestRawMention } from './tweet-stance';
import {
  SUPPORT_MAX_PER_SUBJECT,
  attachSupports,
  clearStance,
  extractRetweetSupports,
  formatBoostedBy,
  mergeSupports,
  planSupportsOnlyWrite,
  positionRecords,
  profileAfterRetweets,
  pruneSupports,
  splitProfileBlob,
  type SupportEntry,
} from './supports';

const NOW = Date.parse('2026-12-08T15:00:00.000Z');

const BOB_TEXT = 'Just closed all my gold shorts. Likely has more downside into DEC, but that\'s the meat of the move done.';
const BOB_QUOTE = 'Gold update. A green weekly candle likely just a normal counter-trend bounce within a weekly cycle decline.';

function retweet(over: {
  twitter_id: string;
  content: string;
  posted_at: string;
  raw_data: Record<string, unknown>;
}) {
  return {
    twitter_id: over.twitter_id,
    content: over.content,
    posted_at: over.posted_at,
    likes: 1,
    retweets: 0,
    is_retweet: true,
    raw_data: over.raw_data,
  };
}

test('a retweet produces a support entry and no position', () => {
  const tweet = retweet({
    twitter_id: '2123762648403571067',
    content: `RT @BobLoukas: ${BOB_TEXT}`,
    posted_at: '2026-11-20T12:57:00.000Z',
    raw_data: {
      id: '2123762648403571067',
      text: `RT @BobLoukas: ${BOB_TEXT}`,
      isRetweet: true,
      retweeted_tweet: {
        id: '2123762527037247851',
        text: BOB_TEXT,
        author: { userName: 'BobLoukas' },
        quoted_tweet: {
          id: '2119104603526467610',
          text: BOB_QUOTE,
          author: { userName: 'BobLoukas' },
        },
      },
    },
  });
  const positions = {
    BTC: {
      stance: 'bullish' as const,
      since: '2026-01-01',
      last_mentioned: '2026-12-01',
      entry_price: 100,
      entry_at: '2026-01-01T00:00:00.000Z',
    },
  };
  const result = profileAfterRetweets({ positions, tweets: [tweet], handle: 'crypto_condom', now: NOW });

  assert.equal(result.positions, positions);
  assert.deepEqual(Object.keys(result.positions), ['BTC']);
  assert.equal(result.positions.BTC.entry_price, 100);
  assert.equal(result.supports.length, 1);
  const support = result.supports[0];
  assert.equal(support.subject, 'gold');
  assert.equal(support.original_author, 'BobLoukas');
  assert.equal(support.tweet_id, '2123762527037247851');
  assert.equal(support.retweeted_at, '2026-11-20T12:57:00.000Z');
  assert.equal(support.original_stance, 'bearish');
  assert.equal('stance' in support, false);
  assert.equal('entry_price' in support, false);
  assert.equal('entry_at' in support, false);
  assert.equal('entry_tweet_id' in support, false);

  assert.equal(formatExtractionTweetBlock([tweet]), '');
  assert.equal(earliestRawMention([tweet], 'gold', ['gold']), null);
  assert.equal(latestRawMention([tweet], 'gold', ['gold']), null);

  const blob = attachSupports(positions, result.supports, NOW);
  assert.deepEqual(Object.keys(positionRecords(blob)), ['BTC']);
  assert.equal(selectPosition(blob as never, 'gold'), null);
  assert.equal(selectPosition(blob as never, 'BTC')?.key, 'BTC');
  assert.equal(liveCount(blob, 'gold'), 0);
  assert.equal(liveCount(blob, 'BTC'), 1);
});

test('closing shorts alone is a subject with no stance', () => {
  const text = 'Just closed all my gold shorts.';
  assert.equal(clearStance(text), undefined);
  const [support] = extractRetweetSupports([
    retweet({
      twitter_id: 'rt-1',
      content: `RT @BobLoukas: ${text}`,
      posted_at: '2026-12-01T00:00:00.000Z',
      raw_data: {
        isRetweet: true,
        retweeted_tweet: { text, author: { userName: 'BobLoukas' } },
      },
    }),
  ], 'crypto_condom');
  assert.equal(support.subject, 'gold');
  assert.equal(support.original_stance, undefined);
  assert.equal(support.tweet_id, 'rt-1');
});

test('a retweet of a quote keeps the retweeted text and the quoted text', () => {
  const tweet = retweet({
    twitter_id: 'rt-quote',
    content: 'RT @mid: my take is $TSLA',
    posted_at: '2026-12-02T00:00:00.000Z',
    raw_data: {
      isRetweet: true,
      retweeted_tweet: {
        id: 'mid-quote',
        text: 'my take is $TSLA',
        author: { userName: 'mid' },
        quoted_tweet: {
          text: 'Still long $NVDA',
          author: { userName: 'nvda_bull' },
        },
      },
    },
  });
  const supports = extractRetweetSupports([tweet], 'crypto_condom');
  assert.deepEqual(supports.map((s) => s.subject).sort(), ['NVDA', 'TSLA']);
  assert.equal(supports.every((s) => s.original_stance === 'bullish'), true);
  assert.equal(supports[0].original_author, 'mid');
  assert.equal(supports[0].tweet_id, 'mid-quote');
});

test('a retweet of a quote with no nested status still uses the quoted subject', () => {
  const supports = extractRetweetSupports([
    retweet({
      twitter_id: 'rt-of-quote',
      content: 'RT @BobLoukas: Just closed all my gold shorts. Likely has more downside into DEC...',
      posted_at: '2026-12-03T12:57:00.000Z',
      raw_data: {
        isQuote: true,
        quoted_tweet: {
          text: 'Just closed all my $GOLD shorts. Likely has more downside into DEC...',
          author: { userName: 'quotedauthor' },
        },
      },
    }),
  ], 'crypto_condom');
  assert.equal(supports.length, 1);
  assert.equal(supports[0].subject, 'gold');
  assert.equal(supports[0].original_author, 'BobLoukas');
  assert.equal(supports[0].original_stance, 'bearish');
});

test('self-retweets and own posts are ignored', () => {
  const self = retweet({
    twitter_id: 'self',
    content: 'RT @crypto_condom: Still long $NVDA',
    posted_at: '2026-12-02T00:00:00.000Z',
    raw_data: {
      isRetweet: true,
      retweeted_tweet: {
        text: 'Still long $NVDA',
        author: { userName: 'crypto_condom' },
        quoted_tweet: { text: 'Buy $ETH', author: { userName: 'someone' } },
      },
    },
  });
  const own = {
    twitter_id: 'own',
    content: 'Still long $NVDA',
    posted_at: '2026-12-02T00:00:00.000Z',
    is_retweet: false,
    raw_data: { text: 'Still long $NVDA', isRetweet: false },
  };
  assert.deepEqual(extractRetweetSupports([self, own], 'crypto_condom'), []);
  const quotedUs = retweet({
    twitter_id: 'quoted-us',
    content: 'RT @mid: agree, $ETH',
    posted_at: '2026-12-02T00:00:00.000Z',
    raw_data: {
      isRetweet: true,
      retweeted_tweet: {
        text: 'agree, $ETH',
        author: { userName: 'mid' },
        quoted_tweet: { text: 'Still long $ETH', author: { userName: 'crypto_condom' } },
      },
    },
  });
  const counted = extractRetweetSupports([quotedUs], 'crypto_condom');
  assert.deepEqual(counted.map((s) => s.subject), ['ETH']);
  assert.equal(counted[0].original_author, 'mid');
  assert.equal(clearStance('Still long $NVDA?'), undefined);
  assert.equal(clearStance('long $NVDA short $AMD'), undefined);
});

test('theme spelling follows the stored key and canonicalTicker', () => {
  const tweets = [
    retweet({
      twitter_id: 'rt-theme',
      content: 'RT @a: data_centers are the whole trade',
      posted_at: '2026-12-04T00:00:00.000Z',
      raw_data: {
        isRetweet: true,
        retweeted_tweet: { text: 'data_centers are the whole trade', author: { userName: 'a' } },
      },
    }),
    retweet({
      twitter_id: 'rt-spcx',
      content: 'RT @b: adding $SPCX',
      posted_at: '2026-12-04T01:00:00.000Z',
      raw_data: {
        isRetweet: true,
        retweeted_tweet: { text: 'adding $SPCX', author: { userName: 'b' } },
      },
    }),
    retweet({
      twitter_id: 'rt-oai',
      content: 'RT @c: $OAI is the one',
      posted_at: '2026-12-04T02:00:00.000Z',
      raw_data: {
        isRetweet: true,
        retweeted_tweet: { text: '$OAI is the one', author: { userName: 'c' } },
      },
    }),
  ];
  const supports = extractRetweetSupports(tweets, 'reader', ['data centers', 'SPCX']);
  const byTweet = new Map(supports.map((s) => [s.tweet_id, s.subject]));
  assert.equal(byTweet.get('rt-theme'), 'data centers');
  assert.equal(byTweet.get('rt-spcx'), 'SPCX');
  assert.equal(byTweet.get('rt-oai'), 'OpenAI');
  assert.equal(supports.find((s) => s.tweet_id === 'rt-spcx')?.original_stance, 'bullish');
});

test('supports age out after 30 days and cap at 50', () => {
  const young = new Date(NOW - 29 * 86_400_000).toISOString();
  const old = new Date(NOW - 30 * 86_400_000).toISOString();
  const aged = pruneSupports([
    { subject: 'NVDA', original_author: 'a', tweet_id: 'young', retweeted_at: young },
    { subject: 'NVDA', original_author: 'a', tweet_id: 'old', retweeted_at: old },
  ], NOW);
  assert.deepEqual(aged.map((s) => s.tweet_id), ['young']);

  const many: SupportEntry[] = [
    ...Array.from({ length: SUPPORT_MAX_PER_SUBJECT + 5 }, (_, i) => ({
      subject: 'NVDA',
      original_author: 'a',
      tweet_id: `nvda-${i}`,
      retweeted_at: new Date(NOW - i * 3_600_000).toISOString(),
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      subject: 'AMD',
      original_author: 'a',
      tweet_id: `amd-${i}`,
      retweeted_at: new Date(NOW - (SUPPORT_MAX_PER_SUBJECT + 6 + i) * 3_600_000).toISOString(),
    })),
  ];
  const capped = pruneSupports(many, NOW);
  assert.equal(capped.filter((s) => s.subject === 'NVDA').length, SUPPORT_MAX_PER_SUBJECT);
  assert.equal(capped.filter((s) => s.subject === 'AMD').length, 3);
  assert.equal(capped[0].tweet_id, 'nvda-0');

  const once = mergeSupports([], extractRetweetSupports([
    retweet({
      twitter_id: 'dup',
      content: 'RT @a: $NVDA',
      posted_at: young,
      raw_data: { isRetweet: true, retweeted_tweet: { text: '$NVDA', author: { userName: 'a' } } },
    }),
  ], 'reader'), NOW);
  const twice = mergeSupports(once, once, NOW);
  assert.equal(twice.length, 1);
});

test('scoring functions ignore supports', () => {
  const support = {
    subject: 'NVDA',
    original_stance: 'bullish' as const,
    original_author: 'a',
    tweet_id: 's1',
    retweeted_at: '2026-12-01T00:00:00.000Z',
  };
  assert.equal(toOpenSmartCall(support as never, { now: NOW }), null);
  assert.equal(toSmartCall(support as never), null);

  const real = {
    ticker: 'NVDA',
    since: '2026-10-01',
    last_mentioned: '2026-12-01',
    is_reaction: false,
    mark_alpha_pct: 12,
  };
  const alone = scoreSourceSmartMoney([], [real], { now: NOW });
  const withSupport = scoreSourceSmartMoney([], [real, support as never], { now: NOW });
  assert.deepEqual(withSupport, alone);
  assert.equal(alone.smart?.open, 1);
  assert.equal(alone.is_smart_money, false);

  const rate = summarizeHitRate([
    { ticker: 'NVDA', outcome: 'win', return_pct: 4, entry_date: '2026-01-01' },
  ]);
  assert.equal(rate.wins, 1);
  assert.equal(rate.scored, 1);

  const positions = {
    NVDA: { stance: 'bullish', since: '2026-10-01', last_mentioned: '2026-12-01', entry_price: 100 },
    SUPPORTS: { stance: 'bullish', since: '2026-12-01', last_mentioned: '2026-12-01', asset_class: 'sector' },
  };
  const blob = attachSupports(positions, [{ ...support, subject: 'gold', original_stance: 'bearish' }], NOW);
  assert.equal(blob.supports, undefined);
  assert.ok(Array.isArray(blob._supports));
  assert.equal(typeof blob._supports_at, 'string');
  assert.deepEqual(Object.keys(positionRecords(blob)).sort(), ['NVDA', 'SUPPORTS']);
  const collapsed = collapseThemePositions(blob as never);
  assert.equal(collapsed._supports, undefined);
  assert.equal(selectPosition(blob as never, 'SUPPORTS')?.position.stance, 'bullish');
  assert.equal(selectPosition(blob as never, 'gold'), null);
  assert.equal(liveCount(blob, 'gold'), 0);
  assert.equal(liveCount(blob, 'NVDA'), 1);
  assert.equal(liveCount(blob, 'SUPPORTS'), 1);
});

test('bare all-caps words are not subjects', () => {
  const supports = extractRetweetSupports([
    retweet({
      twitter_id: 'nsa',
      content: 'RT @a: NSA is watching gold and BTC',
      posted_at: '2026-12-05T00:00:00.000Z',
      raw_data: {
        isRetweet: true,
        retweeted_tweet: { text: 'NSA is watching gold and BTC', author: { userName: 'a' } },
      },
    }),
    retweet({
      twitter_id: 'cashtag',
      content: 'RT @a: $NSA',
      posted_at: '2026-12-05T01:00:00.000Z',
      raw_data: {
        isRetweet: true,
        retweeted_tweet: { text: '$NSA', author: { userName: 'a' } },
      },
    }),
  ], 'reader');
  const byTweet = new Map<string, string[]>();
  for (const entry of supports) {
    const list = byTweet.get(entry.tweet_id) ?? [];
    list.push(entry.subject);
    byTweet.set(entry.tweet_id, list);
  }
  assert.deepEqual(byTweet.get('nsa')?.sort(), ['BTC', 'gold']);
  assert.deepEqual(byTweet.get('cashtag'), ['NSA']);
});

test('a retweet-only window leaves last_updated unchanged and does not create a profile', () => {
  const tweet = retweet({
    twitter_id: 'only-rt',
    content: 'RT @a: $NVDA',
    posted_at: '2026-12-06T00:00:00.000Z',
    raw_data: { isRetweet: true, retweeted_tweet: { text: '$NVDA', author: { userName: 'a' } } },
  });
  const lastUpdated = '2026-11-01T00:00:00.000Z';
  const positions = { BTC: { stance: 'bullish', since: '2026-12-01', last_mentioned: '2026-12-01' } };
  const plan = planSupportsOnlyWrite({
    hasProfile: true,
    lastUpdated,
    positions,
    existingSupports: [],
    tweets: [tweet],
    handle: 'reader',
    now: NOW,
  });
  assert.ok(plan);
  assert.equal(plan.lastUpdated, lastUpdated);
  assert.deepEqual(Object.keys(plan.patch), ['positions']);
  assert.equal('last_updated' in plan.patch, false);
  const written = plan.patch.positions;
  assert.ok(Array.isArray(written._supports));
  assert.equal(typeof written._supports_at, 'string');
  assert.equal((written.BTC as { stance: string }).stance, 'bullish');

  const missing = planSupportsOnlyWrite({
    hasProfile: false,
    positions: {},
    existingSupports: [],
    tweets: [tweet],
    handle: 'reader',
    now: NOW,
  });
  assert.equal(missing, null);
});

test('a legacy supports array is read and rewritten under _supports', () => {
  const young = new Date(NOW - 2 * 86_400_000).toISOString();
  const split = splitProfileBlob({
    NVDA: { stance: 'bullish', since: '2026-12-01' },
    supports: [{ subject: 'gold', original_author: 'a', tweet_id: 'old', retweeted_at: young, stance: 'bearish' }],
  });
  assert.equal(split.positions.supports, undefined);
  assert.equal(split.supports[0]?.original_stance, 'bearish');
  const blob = attachSupports(split.positions, split.supports, NOW);
  assert.equal(blob.supports, undefined);
  assert.equal((blob._supports as SupportEntry[])[0]?.original_stance, 'bearish');
});

test('shouted filler words are not subjects', () => {
  const supports = extractRetweetSupports([
    retweet({
      twitter_id: 'shout',
      content: 'RT @a: WE ARE BUYING $NVDA',
      posted_at: '2026-12-05T00:00:00.000Z',
      raw_data: {
        isRetweet: true,
        retweeted_tweet: { text: 'WE ARE BUYING $NVDA', author: { userName: 'a' } },
      },
    }),
  ], 'reader');
  assert.deepEqual(supports.map((s) => s.subject), ['NVDA']);
});

test('formatBoostedBy labels retweets as unscored', () => {
  assert.equal(formatBoostedBy([]), null);
  assert.equal(formatBoostedBy(['alice']), 'Also boosted by @alice (retweets, unscored).');
  assert.equal(formatBoostedBy(['@a', 'b']), 'Also boosted by @a, @b (retweets, unscored).');
  assert.equal(
    formatBoostedBy(['a', 'b', 'c', 'd']),
    'Also boosted by @a, @b, @c and 1 other (retweets, unscored).',
  );
});

function liveCount(blob: Record<string, unknown>, ticker: string): number {
  const positions = collapseThemePositions(blob as never);
  let n = 0;
  for (const [key, pos] of Object.entries(positions)) {
    if (comparisonKey(key) !== comparisonKey(ticker)) continue;
    if (!pos?.stance || !isPositionActive(pos, NOW)) continue;
    n += 1;
  }
  return n;
}
