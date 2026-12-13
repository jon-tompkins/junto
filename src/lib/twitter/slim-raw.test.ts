import test from 'node:test';
import assert from 'node:assert/strict';
import { slimRawTweet } from './slim-raw';
import { isPureRetweet, quoteFromRaw, replyFlagFromRaw, retweetFromRaw } from './tweet-flags';

const author = {
  id: '1',
  userName: 'alice',
  name: 'Alice',
  profilePicture: 'https://pbs.example/a.jpg',
  followers: 1200,
  description: 'a long bio '.repeat(50),
  coverPicture: 'https://pbs.example/banner.jpg',
  pinnedTweetIds: ['9', '8'],
  profile_bio: { description: 'x', entities: { url: { urls: [] } } },
};

const payload = {
  id: '100',
  text: 'Adding $BTC here',
  createdAt: 'Sat Dec 12 10:00:00 +0000 2026',
  likeCount: 5,
  isReply: 'true',
  inReplyToId: '99',
  isQuote: true,
  author,
  entities: { user_mentions: [{ screen_name: 'bob', id_str: '2', indices: [0, 4] }], hashtags: [{ text: 'x' }] },
  extendedEntities: { media: [{ url: 'https://pbs.example/m.jpg' }] },
  card: { big: 'x'.repeat(500) },
  quoted_tweet: { id: '50', text: 'BTC to 200k', author: { ...author, userName: 'carol' } },
  retweeted_tweet: { id: '60', full_text: 'ETH is cheap', author: { ...author, userName: 'dave' } },
};

test('slimRawTweet drops bulky fields', () => {
  const slim = slimRawTweet(payload) as Record<string, any>;
  assert.equal(slim.extendedEntities, undefined);
  assert.equal(slim.card, undefined);
  assert.equal(slim.author.description, undefined);
  assert.equal(slim.author.coverPicture, undefined);
  assert.equal(slim.quoted_tweet.author.description, undefined);
  assert.deepEqual(slim.entities, { user_mentions: [{ screen_name: 'bob', id_str: '2' }] });
  assert.ok(JSON.stringify(slim).length < JSON.stringify(payload).length / 3);
});

test('slimRawTweet keeps every field the readers use', () => {
  const slim = slimRawTweet(payload) as Record<string, any>;
  assert.deepEqual(quoteFromRaw(slim), quoteFromRaw(payload));
  assert.equal(replyFlagFromRaw(slim), replyFlagFromRaw(payload));
  assert.equal(isPureRetweet({ raw_data: slim }), isPureRetweet({ raw_data: payload }));
  assert.deepEqual(retweetFromRaw(slim), retweetFromRaw(payload));
  assert.equal(slim.author.profilePicture, author.profilePicture);
  assert.equal(slim.author.name, 'Alice');
  assert.equal(slim.author.followers, 1200);
  assert.equal(slim.retweeted_tweet.author.userName, 'dave');
});

test('slimRawTweet tolerates junk', () => {
  assert.deepEqual(slimRawTweet(null), {});
  assert.deepEqual(slimRawTweet('x'), {});
  assert.deepEqual(slimRawTweet([1, 2]), {});
});

test('slimRawTweet leaves YouTube insight payloads alone', () => {
  const yt = { type: 'youtube_insight', videoId: 'abc', videoTitle: 'T', channelName: 'C', videoUrl: 'https://youtube.example/abc' };
  assert.deepEqual(slimRawTweet(yt), yt);
});
