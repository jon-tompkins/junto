import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeHitRate } from '../instruments';
import { scoreSourceSmartMoney, toOpenSmartCall, toSmartCall } from '../leaderboard';
import { isPositionActive } from '../position-freshness';
import { collapseThemePositions, comparisonKey, selectPosition } from '../positions/theme-keys';
import { earliestRawMention, formatExtractionTweetBlock, latestRawMention } from './tweet-stance';
import {
  SUPPORT_MAX_PER_SOURCE,
  attachSupports,
  clearStance,
  extractRetweetSupports,
  formatBoostedBy,
  mergeSupports,
  positionRecords,
  profileAfterRetweets,
  pruneSupports,
  type SupportEntry,
} from './supports';

const NOW = Date.parse('2026-12-08T15:00:00.000Z');

const BOB_TEXT = 'Just closed all my gold shorts. Likely has more downside into DEC...';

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
        id: 'orig-gold',
        text: BOB_TEXT,
        author: { userName: 'BobLoukas' },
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
  assert.equal(support.tweet_id, 'orig-gold');
  assert.equal(support.retweeted_at, '2026-11-20T12:57:00.000Z');
  assert.equal(support.stance, 'bearish');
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
  assert.equal(support.stance, undefined);
  assert.equal(support.tweet_id, 'rt-1');
});

test('a retweet of a quote uses the quoted tweet as the subject', () => {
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
  assert.deepEqual(supports.map((s) => s.subject), ['NVDA']);
  assert.equal(supports[0].stance, 'bullish');
  assert.equal(supports[0].original_author, 'nvda_bull');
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
  assert.equal(supports[0].original_author, 'quotedauthor');
  assert.equal(supports[0].stance, 'bearish');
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
  assert.equal(supports.find((s) => s.tweet_id === 'rt-spcx')?.stance, 'bullish');
});

test('supports age out after 30 days and cap at 50', () => {
  const young = new Date(NOW - 29 * 86_400_000).toISOString();
  const old = new Date(NOW - 30 * 86_400_000).toISOString();
  const aged = pruneSupports([
    { subject: 'NVDA', original_author: 'a', tweet_id: 'young', retweeted_at: young },
    { subject: 'NVDA', original_author: 'a', tweet_id: 'old', retweeted_at: old },
  ], NOW);
  assert.deepEqual(aged.map((s) => s.tweet_id), ['young']);

  const many: SupportEntry[] = Array.from({ length: SUPPORT_MAX_PER_SOURCE + 1 }, (_, i) => ({
    subject: 'NVDA',
    original_author: 'a',
    tweet_id: String(i),
    retweeted_at: new Date(NOW - i * 3_600_000).toISOString(),
  }));
  const capped = pruneSupports(many, NOW);
  assert.equal(capped.length, SUPPORT_MAX_PER_SOURCE);
  assert.equal(capped[0].tweet_id, '0');
  assert.equal(capped.some((s) => s.tweet_id === String(SUPPORT_MAX_PER_SOURCE)), false);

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
    stance: 'bullish' as const,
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
    support: { stance: 'bullish', since: '2026-12-01', last_mentioned: '2026-12-01', asset_class: 'sector' },
  };
  const blob = attachSupports(positions, [{ ...support, subject: 'gold', stance: 'bearish' }], NOW);
  assert.deepEqual(Object.keys(positionRecords(blob)).sort(), ['NVDA', 'support']);
  const collapsed = collapseThemePositions(blob as never);
  assert.equal(Array.isArray(collapsed.supports), false);
  assert.equal(collapsed.support?.stance, 'bullish');
  assert.equal(selectPosition(blob as never, 'gold'), null);
  assert.equal(liveCount(blob, 'gold'), 0);
  assert.equal(liveCount(blob, 'NVDA'), 1);
  assert.equal(liveCount(blob, 'support'), 1);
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
