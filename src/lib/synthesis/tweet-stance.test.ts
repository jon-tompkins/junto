import test from 'node:test';
import assert from 'node:assert/strict';
import type { ContentTwitter } from '../../types';
import { mapProfileTweets, selectProfileSynthesisTweets } from '../db/content-twitter';
import { toFetchedTweet } from '../twitter/apify-client';
import {
  countRawMentions,
  earliestRawMention,
  EXTRACTION_USER_INSTRUCTION,
  formatExtractionTweetBlock,
  latestRawMention,
  ownCashtagCounts,
  PROFILE_EXTRACTION_SYSTEM_PROMPT,
  QUOTED_TEXT_MAX_CHARS,
  quotedTextOnlyEvidence,
  STANCE_ATTRIBUTION_RULE,
  type StanceTweet,
} from './tweet-stance';

// crypto_condom retweet of @BobLoukas, content_twitter 2123762648403571067.
// The only source of the false `gold` bearish position.
const BOB_RT_TEXT = 'RT @BobLoukas: Just closed all my gold shorts. Likely has more downside into DEC...';
const BOB_RT_RAW = {
  id: '2123762648403571067',
  text: BOB_RT_TEXT,
  createdAt: 'Thu Nov 20 12:57:00 +0000 2026',
  likeCount: 4,
  retweetCount: 1,
  replyCount: 0,
  author: { userName: 'crypto_condom', name: 'Crypto Condom' },
  isRetweet: true,
  isReply: false,
  isQuote: false,
  retweeted_tweet: {
    id: '2123762527037247851',
    text: 'Just closed all my gold shorts. Likely has more downside into DEC...',
    author: { userName: 'BobLoukas' },
    // BobLoukas's status is itself a quote. The quoted text is not this account's words.
    quoted_tweet: {
      id: '2119104603526467610',
      text: "Gold update. A green weekly candle likely just a normal counter-trend bounce within a weekly cycle decline.\n\nStick to clean trends until the market 'really' tells you otherwise.",
      author: { userName: 'BobLoukas' },
    },
  },
};

const NVDA_OWN = 'Still long. $NVDA is the cleanest add here.';
const NVDA_QUOTED = 'Closing $NVDA and adding $TSLA shorts.';

function row(over: Partial<ContentTwitter> & Pick<ContentTwitter, 'twitter_id' | 'content' | 'posted_at'>): ContentTwitter {
  return {
    id: over.twitter_id,
    source_id: 'src',
    likes: 0,
    retweets: 0,
    replies: 0,
    is_retweet: false,
    is_reply: false,
    thread_id: null,
    raw_data: {},
    fetched_at: over.posted_at,
    ...over,
  };
}

test('BobLoukas gold retweet cannot create, refresh, count, or anchor a gold position', () => {
  const fetched = toFetchedTweet(BOB_RT_RAW, 0);
  assert.equal(fetched.is_retweet, true);
  assert.equal(fetched.is_reply, false);
  assert.equal(fetched.is_quote_tweet, false);
  assert.equal(fetched.twitter_id, '2123762648403571067');

  // Stored shape: quote/reply columns do not exist or were never set. The
  // retweet flag and raw_data are what extraction actually reads back.
  const bob = row({
    twitter_id: '2123762648403571067',
    content: BOB_RT_TEXT,
    posted_at: '2026-11-20T12:57:00.000Z',
    is_retweet: true,
    likes: 4,
    retweets: 1,
    raw_data: BOB_RT_RAW,
  });
  const own = row({
    twitter_id: 'own-gold',
    content: 'Adding physical gold on this dip.',
    posted_at: '2026-12-01T15:00:00.000Z',
    likes: 2,
    raw_data: { text: 'Adding physical gold on this dip.', isRetweet: false, isReply: false, isQuote: false },
  });
  const youtube = row({
    twitter_id: 'yt-abc-0',
    content: 'Video insight about demand',
    posted_at: '2026-11-01T00:00:00.000Z',
    raw_data: { type: 'youtube_insight', videoId: 'abc' },
  });
  // Newer and far more engaged than either original post. Must not take the slot.
  const viralRt = row({
    ...bob,
    posted_at: '2026-12-08T12:00:00.000Z',
    likes: 5000,
    retweets: 800,
  });

  const selected = selectProfileSynthesisTweets([viralRt, own, youtube], { recent: 1, topEngagement: 1 });
  const selectedIds = selected.map((t) => t.twitter_id).sort();
  assert.deepEqual(selectedIds, ['own-gold', 'yt-abc-0']);

  const onlyRt = mapProfileTweets([bob]);
  assert.equal(formatExtractionTweetBlock(onlyRt), '');
  assert.equal(ownCashtagCounts(onlyRt).size, 0);
  // Alias "gold" is what made this retweet match. It must not.
  assert.equal(latestRawMention(onlyRt, 'gold', ['gold']), null);
  assert.equal(earliestRawMention(onlyRt, 'gold', ['gold']), null);
  assert.equal(countRawMentions(onlyRt, 'gold', ['gold'], '2026-11-01'), 0);

  // An earlier retweet must not anchor entry, and a later one must not refresh.
  const window = mapProfileTweets([bob, own]);
  assert.equal(countRawMentions(window, 'gold', ['gold'], '2026-11-01'), 1);
  assert.equal(latestRawMention(window, 'gold', ['gold']), '2026-12-01');
  assert.equal(earliestRawMention(window, 'gold', ['gold']), '2026-12-01T15:00:00.000Z');
  const block = formatExtractionTweetBlock(window);
  assert.match(block, /Adding physical gold on this dip\./);
  assert.doesNotMatch(block, /BobLoukas/);
  assert.doesNotMatch(block, /gold shorts/);
  assert.doesNotMatch(block, /Gold update/);
});

test('a quote tweet counts the account\'s own bullish commentary and labels the quoted text', () => {
  const raw = {
    id: 'q-nvda',
    text: NVDA_OWN,
    createdAt: 'Wed Dec 02 15:00:00 +0000 2026',
    likeCount: 12,
    retweetCount: 1,
    replyCount: 0,
    isRetweet: false,
    isReply: false,
    isQuote: true,
    quoted_tweet: {
      text: NVDA_QUOTED,
      author: { userName: 'someanalyst' },
    },
  };
  const fetched = toFetchedTweet(raw, 0);
  assert.equal(fetched.is_retweet, false);
  assert.equal(fetched.is_reply, false);
  assert.equal(fetched.is_quote_tweet, true);
  assert.equal(fetched.quoted_tweet_content, NVDA_QUOTED);

  // No quote column: extraction reads quoted_tweet off raw_data.
  const [stored] = mapProfileTweets([
    row({
      twitter_id: 'q-nvda',
      content: NVDA_OWN,
      posted_at: '2026-12-02T15:00:00.000Z',
      likes: 12,
      retweets: 1,
      is_reply: false,
      raw_data: raw,
    }),
  ]);
  assert.equal(stored.is_quote_tweet, true);
  assert.equal(stored.quoted_tweet_content, NVDA_QUOTED);
  assert.equal(stored.quote_author, 'someanalyst');

  const block = formatExtractionTweetBlock([stored]);
  assert.match(block, /Still long\. \$NVDA is the cleanest add here\./);
  assert.match(block, /> Quoting @someanalyst \(not this account's words\): "Closing \$NVDA and adding \$TSLA shorts\."/);
  // Own cashtag counts once. The quoted author's $TSLA (and their $NVDA) does not.
  assert.equal(countRawMentions([stored], 'NVDA', undefined, '2026-11-01'), 1);
  assert.equal(countRawMentions([stored], 'TSLA', undefined, '2026-11-01'), 0);
  assert.equal(latestRawMention([stored], 'NVDA'), '2026-12-02');
  assert.equal(earliestRawMention([stored], 'NVDA'), '2026-12-02T15:00:00.000Z');
  assert.equal(earliestRawMention([stored], 'TSLA'), null);
  assert.equal(latestRawMention([stored], 'TSLA'), null);
  const tags = ownCashtagCounts([stored]);
  assert.equal(tags.get('NVDA'), 1);
  assert.equal(tags.has('TSLA'), false);

  // CamelCase quotedTweet (proxy / older payloads) and a missing author.
  const legacy = toFetchedTweet({
    id: '7',
    text: 'My take: still long $AMD.',
    quotedTweet: { text: 'AMD is a zero.' },
  }, 0);
  assert.equal(legacy.is_quote_tweet, true);
  assert.equal(legacy.quoted_tweet_content, 'AMD is a zero.');
  const legacyBlock = formatExtractionTweetBlock([{
    content: legacy.content,
    posted_at: '2026-12-02T00:00:00.000Z',
    likes: 1,
    retweets: 0,
    quoted_tweet_content: legacy.quoted_tweet_content,
  }]);
  assert.match(legacyBlock, /> Quoting another account \(not this account's words\): "AMD is a zero\."/);
});

test('a reply is flagged from isReply and inReplyToId, not inReplyToStatusId', () => {
  // Repro: raw isReply true, column was false because the code read inReplyToStatusId.
  const reply = toFetchedTweet({
    id: '2123483428972822697',
    text: '@BobLoukas @nvidia @Cisco Good catch. Still long $NVDA.',
    createdAt: 'Wed Nov 19 16:04:00 +0000 2026',
    likeCount: 3,
    retweetCount: 0,
    replyCount: 1,
    isReply: true,
    isRetweet: false,
    isQuote: false,
  }, 0);
  assert.equal(reply.is_reply, true);
  assert.equal(reply.is_retweet, false);
  assert.equal(reply.is_quote_tweet, false);
  assert.equal(reply.quoted_tweet_content, null);
  assert.equal('inReplyToStatusId' in reply.raw_data, false);

  // Postgres `raw_data->>'isReply'` is the text "true" for a jsonb boolean.
  assert.equal(toFetchedTweet({ id: '2', text: '@someone agreed, long $ETH', isReply: 'true', inReplyToId: '9' }, 0).is_reply, true);
  assert.equal(toFetchedTweet({ id: '3', text: 'plain post', isReply: false, isRetweet: false, isQuote: false }, 0).is_reply, false);
  assert.equal(toFetchedTweet({ id: '4', text: 'plain post', isReply: 'false', isRetweet: 'false', isQuote: 'false' }, 0).is_reply, false);
  assert.equal(toFetchedTweet({ id: '4b', text: 'plain post', isRetweet: 'false' }, 0).is_retweet, false);
  // Id alone is a reply when the boolean is missing or false.
  assert.equal(toFetchedTweet({ id: '5', text: '@a replying', isReply: false, inReplyToId: '99' }, 0).is_reply, true);
  assert.equal(toFetchedTweet({ id: '5b', text: '@a replying', inReplyToId: 12345 }, 0).is_reply, true);
  // Legacy proxy/bird field still counts.
  assert.equal(toFetchedTweet({ id: '6', text: '@a replying', inReplyToStatusId: '99' }, 0).is_reply, true);

  // Historical row: is_reply column false, actor flag only in raw_data.
  const [stored] = mapProfileTweets([
    row({
      twitter_id: '2123483428972822697',
      content: '@BobLoukas @nvidia @Cisco Good catch. Still long $NVDA.',
      posted_at: '2026-11-19T16:04:00.000Z',
      is_reply: false,
      raw_data: { isReply: 'true', inReplyToId: '2123480000000000000', text: '@BobLoukas @nvidia @Cisco Good catch. Still long $NVDA.' },
    }),
  ]);
  assert.equal(stored.is_reply, true);
  assert.equal(stored.is_retweet, false);
  // A reply is this account's own words, so it stays in the extraction input.
  assert.match(formatExtractionTweetBlock([stored]), /Good catch\. Still long \$NVDA\./);
});

test('a retweet is not counted in mentions and does not move last_mentioned or the entry anchor', () => {
  const tweets: StanceTweet[] = [
    {
      content: 'RT @other: $IREN is done',
      posted_at: '2026-11-20T12:00:00.000Z',
      likes: 0,
      retweets: 0,
      is_retweet: true,
    },
    {
      content: '$IREN looking heavy, still short',
      posted_at: '2026-12-01T12:00:00.000Z',
      likes: 2,
      retweets: 0,
      is_retweet: false,
    },
    {
      // Column missed the flag. The "RT @" prefix still excludes it.
      content: 'RT @other: $IREN breaking down again',
      posted_at: '2026-12-08T12:00:00.000Z',
      likes: 50,
      retweets: 10,
      is_retweet: false,
      raw_data: {},
    },
    {
      // Actor set isRetweet but the text is not prefixed "RT @".
      content: 'Just closed all my gold shorts.',
      posted_at: '2026-12-09T12:00:00.000Z',
      likes: 1,
      retweets: 0,
      is_retweet: false,
      raw_data: {
        isRetweet: 'true',
        retweeted_tweet: { text: 'Just closed all my gold shorts.', author: { userName: 'BobLoukas' } },
      },
    },
  ];

  assert.equal(countRawMentions(tweets, 'IREN', undefined, '2026-11-01'), 1);
  assert.equal(latestRawMention(tweets, 'IREN'), '2026-12-01');
  assert.equal(earliestRawMention(tweets, 'IREN'), '2026-12-01T12:00:00.000Z');
  assert.equal(countRawMentions(tweets, 'gold', ['gold'], '2026-11-01'), 0);
  assert.equal(latestRawMention(tweets, 'gold', ['gold']), null);
  assert.equal(earliestRawMention(tweets, 'gold', ['gold']), null);

  const block = formatExtractionTweetBlock(tweets);
  assert.match(block, /\$IREN looking heavy, still short/);
  assert.doesNotMatch(block, /RT @other/);
  assert.doesNotMatch(block, /gold shorts/);

  const tags = ownCashtagCounts(tweets);
  assert.equal(tags.get('IREN'), 1);
  assert.equal(tags.has('SPY'), false);

  const flagged = toFetchedTweet({
    id: '8',
    text: 'Just closed all my gold shorts.',
    isRetweet: 'true',
    retweeted_tweet: { text: 'Just closed all my gold shorts.', author: { userName: 'BobLoukas' } },
  }, 0);
  assert.equal(flagged.is_retweet, true);
  assert.equal(formatExtractionTweetBlock([{
    content: flagged.content,
    posted_at: '2026-11-20T12:57:00.000Z',
    is_retweet: flagged.is_retweet,
    raw_data: flagged.raw_data,
  }]), '');
});

test('a retweet of a quote with no retweeted_tweet is caught by the RT @ prefix and does not create or refresh a position', () => {
  // is_retweet column missed, actor isRetweet absent, no retweeted_tweet.
  // The original was itself a quote, so quoted_tweet is present. The "RT @"
  // prefix is the only retweet signal.
  const rtOfQuote: StanceTweet = {
    content: 'RT @BobLoukas: Just closed all my gold shorts. Likely has more downside into DEC...',
    posted_at: '2026-12-03T12:57:00.000Z',
    likes: 20,
    retweets: 4,
    is_retweet: false,
    raw_data: {
      isQuote: true,
      quoted_tweet: {
        text: 'Just closed all my $GOLD shorts. Likely has more downside into DEC...',
        author: { userName: 'quotedauthor' },
      },
    },
  };
  assert.equal('retweeted_tweet' in (rtOfQuote.raw_data ?? {}), false);
  assert.equal(rtOfQuote.raw_data?.isRetweet, undefined);

  const own = {
    content: 'Adding physical gold on this dip.',
    posted_at: '2026-12-01T15:00:00.000Z',
    likes: 1,
    retweets: 0,
    is_retweet: false,
  } satisfies StanceTweet;

  assert.equal(formatExtractionTweetBlock([rtOfQuote]), '');
  assert.doesNotMatch(formatExtractionTweetBlock([rtOfQuote, own]), /Quoting @/);
  assert.doesNotMatch(formatExtractionTweetBlock([rtOfQuote, own]), /BobLoukas/);
  assert.equal(countRawMentions([rtOfQuote, own], 'gold', ['gold'], '2026-11-01'), 1);
  assert.equal(latestRawMention([rtOfQuote], 'gold', ['gold']), null);
  assert.equal(earliestRawMention([rtOfQuote], 'gold', ['GOLD']), null);
  assert.equal(countRawMentions([rtOfQuote], 'GOLD', ['gold'], '2026-11-01'), 0);
  // The later retweet must not move last_mentioned past the account's own post.
  assert.equal(latestRawMention([rtOfQuote, own], 'gold', ['gold']), '2026-12-01');
  assert.equal(earliestRawMention([rtOfQuote, own], 'gold', ['gold']), '2026-12-01T15:00:00.000Z');
  // An RT of a quote is not this account quoting, so it is not entry evidence.
  assert.equal(quotedTextOnlyEvidence([rtOfQuote], 'GOLD', ['gold']), false);

  const stored = row({
    twitter_id: 'rt-of-quote',
    content: rtOfQuote.content,
    posted_at: rtOfQuote.posted_at,
    likes: 20,
    retweets: 4,
    is_retweet: false,
    raw_data: rtOfQuote.raw_data ?? {},
  });
  const selected = selectProfileSynthesisTweets([stored], { recent: 5, topEngagement: 5 });
  assert.deepEqual(selected, []);
});

test('quoted text sent to the model is capped at 1500 characters', () => {
  const huge = `Closing $${'GOLD'} shorts. ${'x'.repeat(24837)}`;
  const block = formatExtractionTweetBlock([{
    content: 'Worth a look.',
    posted_at: '2026-12-02T15:00:00.000Z',
    likes: 1,
    retweets: 0,
    quoted_tweet_content: huge,
    quote_author: 'someanalyst',
  }]);
  assert.match(block, /Worth a look\./);
  const marker = 'Quoting @someanalyst (not this account\'s words): "';
  const start = block.indexOf(marker);
  assert.ok(start >= 0);
  const body = block.slice(start + marker.length, block.lastIndexOf('"'));
  assert.equal(body.length, QUOTED_TEXT_MAX_CHARS);
  assert.equal(body.endsWith('…'), true);
  assert.match(body, /^Closing \$GOLD shorts\./);
});

test('a ticker that appears only in quoted text is not entry evidence', () => {
  const quoteOnly: StanceTweet = {
    content: 'Worth reading.',
    posted_at: '2026-12-02T15:00:00.000Z',
    likes: 3,
    retweets: 0,
    is_retweet: false,
    quoted_tweet_content: 'Closing $TSLA and adding shorts.',
    quote_author: 'someanalyst',
  };
  assert.equal(quotedTextOnlyEvidence([quoteOnly], 'TSLA'), true);
  assert.equal(earliestRawMention([quoteOnly], 'TSLA'), null);
  assert.equal(latestRawMention([quoteOnly], 'TSLA'), null);
  assert.equal(countRawMentions([quoteOnly], 'TSLA', undefined, '2026-11-01'), 0);
  // Not mentioned anywhere: not "quoted only", so a real own call can still be priced.
  assert.equal(quotedTextOnlyEvidence([quoteOnly], 'NVDA'), false);

  const ownAndQuote: StanceTweet = {
    content: 'Still long. $NVDA is the cleanest add here.',
    posted_at: '2026-12-02T15:00:00.000Z',
    likes: 3,
    retweets: 0,
    quoted_tweet_content: 'Closing $NVDA and adding $TSLA shorts.',
    quote_author: 'someanalyst',
  };
  assert.equal(quotedTextOnlyEvidence([ownAndQuote], 'NVDA'), false);
  assert.equal(quotedTextOnlyEvidence([ownAndQuote], 'TSLA'), true);
  assert.equal(earliestRawMention([ownAndQuote], 'NVDA'), '2026-12-02T15:00:00.000Z');
});

test('the extraction prompt only attributes the account\'s own words', () => {
  assert.ok(PROFILE_EXTRACTION_SYSTEM_PROMPT.includes(STANCE_ATTRIBUTION_RULE));
  assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /only this account's own words count as its stance/);
  assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /Reporting someone else's trade \(e\.g\. "X closed shorts"\) is not this account's position/);
  assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /Closing shorts is not a bearish call/);
  assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /not this account's words/);
  assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /reuse an existing theme key exactly/);
  assert.match(PROFILE_EXTRACTION_SYSTEM_PROMPT, /data centers/);
  assert.match(EXTRACTION_USER_INSTRUCTION, /own stance/);
  assert.match(EXTRACTION_USER_INSTRUCTION, /someone else's trade/);
  assert.match(EXTRACTION_USER_INSTRUCTION, /closing shorts as a bearish call/);
});
