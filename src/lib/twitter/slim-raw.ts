// content_twitter.raw_data used to store the scraper's whole tweet payload:
// the author's full profile (bio, banner, pinned ids, counts), entities, media,
// cards and the same again for any quoted or retweeted tweet. That payload is
// most of the table's size, and every content read ships it back out. In Dec
// 2026 the project went over both its database size and egress quotas.
//
// slimRawTweet keeps only the fields the app reads back from raw_data:
//   - tweet-flags.ts: text / full_text, isRetweet, isReply, isQuote,
//     inReplyTo* ids, quoted_tweet / retweeted_tweet (text + author handle + id)
//   - collect-twitter backfill: author.profilePicture, author.name
//   - generate-ticker-report pickAuthor: author handle, name, followers
//   - source-roster-expansion: retweeted_tweet.author.userName,
//     entities.user_mentions[].screen_name
//   - stale-positions: retweeted_tweet text / full_text
// A new reader of raw_data must add its field here.

type Rec = Record<string, unknown>;

function asRecord(value: unknown): Rec | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null;
}

function pick(source: Rec, keys: readonly string[]): Rec {
  const out: Rec = {};
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) out[key] = source[key];
  }
  return out;
}

const TWEET_KEYS = [
  'id', 'id_str', 'tweetId', 'tweet_id',
  'text', 'full_text', 'fullText',
  'createdAt', 'conversationId',
  'likeCount', 'retweetCount', 'replyCount', 'quoteCount', 'viewCount',
  'isRetweet', 'is_retweet', 'isReply', 'is_reply', 'isQuote', 'is_quote',
  'inReplyToId', 'inReplyToStatusId', 'in_reply_to_status_id', 'in_reply_to_status_id_str',
  'inReplyToUsername', 'lang', 'url',
] as const;

const AUTHOR_KEYS = [
  'id', 'userName', 'username', 'screen_name', 'screenName', 'handle',
  'name', 'displayName', 'profilePicture',
  'followers', 'followersCount', 'isBlueVerified',
] as const;

const NESTED_KEYS = [
  'quoted_tweet', 'quotedTweet', 'quoted_status', 'quotedStatus',
  'retweeted_tweet', 'retweetedTweet', 'retweeted_status',
] as const;

function slimAuthor(value: unknown): Rec | undefined {
  const record = asRecord(value);
  return record ? pick(record, AUTHOR_KEYS) : undefined;
}

function slimMentions(entities: unknown): Rec | undefined {
  const record = asRecord(entities);
  const mentions = record?.user_mentions;
  if (!Array.isArray(mentions) || mentions.length === 0) return undefined;
  const kept = mentions
    .map((m) => asRecord(m))
    .filter((m): m is Rec => m != null)
    .map((m) => pick(m, ['screen_name', 'id_str']));
  return kept.length ? { user_mentions: kept } : undefined;
}

export function slimRawTweet(raw: unknown, depth = 0): Rec {
  const record = asRecord(raw);
  if (!record) return {};
  // pull-content stores YouTube insights with a small payload of its own; keep it.
  if (depth === 0 && typeof record.type === 'string' && record.type !== 'tweet') return record;
  const out = pick(record, TWEET_KEYS);
  const author = slimAuthor(record.author);
  if (author) out.author = author;
  const user = slimAuthor(record.user);
  if (user) out.user = user;
  const entities = slimMentions(record.entities);
  if (entities) out.entities = entities;
  if (depth < 2) {
    for (const key of NESTED_KEYS) {
      const nested = record[key];
      if (typeof nested === 'string') out[key] = nested;
      else if (asRecord(nested)) out[key] = slimRawTweet(nested, depth + 1);
    }
  }
  return out;
}
