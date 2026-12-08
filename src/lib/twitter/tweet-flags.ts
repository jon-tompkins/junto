// Flags on a tweet from the Apify actor
// (kaitoeasyapi/twitter-x-data-tweet-scraper-pay-per-result-cheapest).
//
// The actor emits isRetweet / isReply / isQuote, inReplyToId, quoted_tweet and
// retweeted_tweet. Older code read inReplyToStatusId and quotedTweet, which this
// actor does not send, so is_reply was always false and quote text was dropped.
// A few non-actor payloads (the Twitter proxy, bird) still use those older names;
// both shapes are accepted.

export interface MappedActorTweet {
  content: string;
  is_retweet: boolean;
  is_reply: boolean;
  is_quote_tweet: boolean;
  quoted_tweet_content: string | null;
  quote_author: string | null;
}

export interface QuoteContext {
  isQuote: boolean;
  text: string | null;
  author: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/** Actor booleans arrive as real booleans or as the strings "true" / "false". */
export function actorFlagTrue(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    return s === 'true' || s === '1';
  }
  return false;
}

function nestedText(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  const record = asRecord(value);
  if (!record) return null;
  for (const key of ['text', 'full_text', 'fullText']) {
    const text = record[key];
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  return null;
}

function nestedAuthor(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return null;
  const author = asRecord(record.author) ?? asRecord(record.user);
  if (!author) return null;
  for (const key of ['userName', 'username', 'screen_name', 'screenName']) {
    const handle = author[key];
    if (typeof handle === 'string' && handle.trim()) return handle.trim().replace(/^@/, '');
  }
  return null;
}

function nestedTweet(raw: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (raw[key] != null) return raw[key];
  }
  return null;
}

const EMPTY_QUOTE: QuoteContext = { isQuote: false, text: null, author: null };

export interface RetweetContext {
  text: string | null;
  author: string | null;
  /** Id of the original status, when the payload has one. */
  id: string | null;
  /** Quote nested inside the retweeted status, or on the outer payload. */
  quote: QuoteContext;
}

function nestedId(record: Record<string, unknown>): string | null {
  const id = record.id ?? record.id_str ?? record.tweetId ?? record.tweet_id;
  if (typeof id === 'string' && id.trim()) return id.trim();
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  return null;
}

/**
 * The status that was retweeted. Quote text, when present, is the quoted
 * tweet inside that status (a retweet of a quote). Null when the payload
 * has no nested retweet and no quote.
 */
export function retweetFromRaw(raw: unknown): RetweetContext | null {
  const record = asRecord(raw);
  if (!record) return null;
  const nested = asRecord(nestedTweet(record, ['retweeted_tweet', 'retweetedTweet', 'retweeted_status']));
  const nestedQuote = nested ? quoteFromRaw(nested) : EMPTY_QUOTE;
  const outerQuote = quoteFromRaw(record);
  const quote = nestedQuote.text ? nestedQuote : outerQuote;
  const text = nested ? nestedText(nested) : null;
  const author = nested ? nestedAuthor(nested) : null;
  const id = nested ? nestedId(nested) : null;
  if (!text && !author && !quote.text && !id) return null;
  return { text, author, id, quote };
}

/** Quote body + author from raw_data. No is_quote column exists; this is the read path. */
export function quoteFromRaw(raw: unknown): QuoteContext {
  const record = asRecord(raw);
  if (!record) return EMPTY_QUOTE;
  const nested = nestedTweet(record, ['quoted_tweet', 'quotedTweet', 'quoted_status', 'quotedStatus']);
  const text = nestedText(nested);
  const author = nestedAuthor(nested);
  const isQuote = actorFlagTrue(record.isQuote) || actorFlagTrue(record.is_quote) || text != null;
  return { isQuote, text, author };
}

export function replyFlagFromRaw(raw: unknown): boolean {
  const record = asRecord(raw);
  if (!record) return false;
  if (actorFlagTrue(record.isReply) || actorFlagTrue(record.is_reply)) return true;
  const id = record.inReplyToId ?? record.inReplyToStatusId ?? record.in_reply_to_status_id ?? record.in_reply_to_status_id_str;
  if (typeof id === 'string') return id.trim().length > 0;
  if (typeof id === 'number') return Number.isFinite(id) && id !== 0;
  return false;
}

/**
 * A pure retweet carries none of this account's words.
 * True when the stored flag is set, the text is an "RT @" wrapper, the actor
 * set isRetweet, or the payload nests retweeted_tweet.
 */
export function isPureRetweet(tweet: {
  is_retweet?: boolean | null;
  content?: string | null;
  raw_data?: unknown;
}): boolean {
  if (tweet.is_retweet === true) return true;
  const content = tweet.content ?? '';
  if (content.startsWith('RT @')) return true;
  const raw = asRecord(tweet.raw_data);
  if (!raw) return false;
  if (actorFlagTrue(raw.isRetweet) || actorFlagTrue(raw.is_retweet)) return true;
  const nested = nestedTweet(raw, ['retweeted_tweet', 'retweetedTweet', 'retweeted_status']);
  return nestedText(nested) != null || nestedAuthor(nested) != null;
}

export function mapActorTweet(raw: unknown): MappedActorTweet {
  const record = asRecord(raw) ?? {};
  const text = record.text;
  const fullText = record.full_text ?? record.fullText;
  const content = typeof text === 'string' ? text : typeof fullText === 'string' ? fullText : '';
  const quote = quoteFromRaw(record);
  return {
    content,
    is_retweet: isPureRetweet({ content, raw_data: record }),
    is_reply: replyFlagFromRaw(record),
    is_quote_tweet: quote.isQuote,
    quoted_tweet_content: quote.text,
    quote_author: quote.author,
  };
}
