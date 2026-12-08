// Unscored retweet supports.
//
// A pure retweet is not a position: it does not update stance, mentions,
// last_mentioned, entry_at, or entry_price, and it is not synced to
// source_positions. It is a weak signal that this account amplified someone
// else's tweet. Those signals live in the existing profile JSON
// (source_analyst_profiles.positions) under the reserved key `supports`, as
// an array — not a new column.
//
// The key is reserved. A theme literally named "supports" cannot be stored
// beside the array. Callers that read positions must skip arrays so the
// bucket cannot collapse into the theme "support" (same comparison key).

import { isAlwaysPrivateKey, canonicalTicker, isTickerShaped, privateCompanySubject } from '../instruments';
import { AMBIGUOUS_TICKERS } from '../prices';
import { comparisonKey, isPreservedKey, normalizeThemeKey } from '../positions/theme-keys';
import { isPureRetweet, retweetFromRaw } from '../twitter/tweet-flags';
import type { StanceTweet } from './tweet-stance';

export const SUPPORTS_KEY = 'supports';

/** Drop supports older than this. Age is measured from retweeted_at. */
export const SUPPORT_MAX_AGE_DAYS = 30;

/** Hard cap so one account's retweets cannot grow the profile blob without bound. */
export const SUPPORT_MAX_PER_SOURCE = 50;

export interface SupportEntry {
  /** Ticker or theme the original tweet is about. Spelling follows an existing key when one matches. */
  subject: string;
  /** Set only when the original tweet's direction is unambiguous. */
  stance?: 'bullish' | 'bearish';
  /** Author of the text the subject was read from. No leading @. */
  original_author: string;
  /**
   * Original status id when the payload has one, otherwise this account's
   * retweet id. Re-scans of the same retweet collapse to one row.
   */
  tweet_id: string;
  /** When this account retweeted it (ISO timestamp). */
  retweeted_at: string;
}

const STANCES = new Set(['bullish', 'bearish']);

// Phrases the position prompt already treats as themes, plus the coin names
// it tells the model to store as tickers. `phrase` is what we look for after
// normalizeThemeKey; `subject` is what we store when nothing else is known.
const THEME_SUBJECTS: { phrase: string; subject: string }[] = [
  { phrase: 'bitcoin', subject: 'BTC' },
  { phrase: 'ethereum', subject: 'ETH' },
  { phrase: 'solana', subject: 'SOL' },
  { phrase: 'gold', subject: 'gold' },
  { phrase: 'silver', subject: 'silver' },
  { phrase: 'oil', subject: 'oil' },
  { phrase: 'uranium', subject: 'uranium' },
  { phrase: 'fertilizer', subject: 'fertilizer' },
  { phrase: 'copper', subject: 'copper' },
  { phrase: 'semiconductor', subject: 'semiconductors' },
  { phrase: 'defense', subject: 'defense' },
  { phrase: 'biotech', subject: 'biotech' },
  { phrase: 'energy', subject: 'energy' },
  { phrase: 'defi', subject: 'DeFi' },
  { phrase: 'altcoin', subject: 'altcoins' },
  { phrase: 'nfts', subject: 'NFTs' },
  { phrase: 'nft', subject: 'NFTs' },
  { phrase: 'ai', subject: 'AI' },
];

// All-caps tokens that are not tickers. Months show up in price commentary
// ("downside into DEC") and must not become subjects.
const BARE_SKIP = new Set([
  'AI', 'ALL', 'ALSO', 'AM', 'AND', 'APR', 'ARE', 'ATH', 'ATL', 'AUG', 'BIG',
  'BUT', 'BUY', 'CAN', 'CEO', 'CFO', 'COO', 'CPI', 'CTO', 'DAY', 'DD', 'DEC',
  'DOWN', 'DXY', 'EOD', 'EOY', 'EPS', 'ETF', 'EUR', 'FED', 'FEB', 'FOMC', 'FOR',
  'FROM', 'FYI', 'GBP', 'GDP', 'HAS', 'HAVE', 'HIGH', 'HOW', 'IMO', 'INTO', 'IPO',
  'ITS', 'JAN', 'JPY', 'JUL', 'JUN', 'JUST', 'LAST', 'LONG', 'LOW', 'MAR', 'MAY',
  'MORE', 'NEW', 'NEXT', 'NOT', 'NOV', 'NOW', 'OCT', 'OFF', 'ONLY', 'OTC', 'OUR',
  'OUT', 'PCE', 'PM', 'PR', 'PT', 'QOQ', 'RT', 'SEC', 'SELL', 'SEP', 'SHORT',
  'STILL', 'TA', 'THAT', 'THE', 'THIS', 'TOP', 'TV', 'UK', 'UP', 'US', 'USA',
  'USD', 'WAS', 'WE', 'WHY', 'WITH', 'YTD', 'YOY', 'YOUR',
]);

const RT_PREFIX = /^RT @([A-Za-z0-9_]{1,15}):\s*([\s\S]*)$/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSelf(author: string | null | undefined, handle: string): boolean {
  const self = handle.trim().replace(/^@/, '').toLowerCase();
  if (!self || !author) return false;
  return author.replace(/^@/, '').trim().toLowerCase() === self;
}

function paddedNorm(text: string): string {
  return ` ${normalizeThemeKey(text)} `;
}

function hasPhrase(padded: string, phrase: string): boolean {
  const norm = normalizeThemeKey(phrase);
  if (!norm) return false;
  return padded.includes(` ${norm} `);
}

function preferredKnown(raw: string, known: readonly string[]): string | null {
  const cmp = comparisonKey(raw);
  if (!cmp) return null;
  const hits = known.filter((key) => key && key !== SUPPORTS_KEY && comparisonKey(key) === cmp);
  if (!hits.length) return null;
  const sym = canonicalTicker(raw);
  if (isTickerShaped(sym) && !AMBIGUOUS_TICKERS.has(sym)) {
    const exact = hits.find((key) => key === sym || key === raw.trim());
    if (exact) return exact;
  }
  const theme = hits.find((key) => !isTickerShaped(key));
  return theme ?? hits[0];
}

function lexiconSubject(raw: string): string | null {
  const cmp = comparisonKey(raw);
  const hit = THEME_SUBJECTS.find((theme) => comparisonKey(theme.subject) === cmp || comparisonKey(theme.phrase) === cmp);
  return hit?.subject ?? null;
}

/** Spelling to store. Existing profile keys win, then the theme lexicon, then canonicalTicker. */
export function supportSubjectSpelling(raw: string, known: readonly string[] = []): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  const knownHit = preferredKnown(trimmed, known);
  if (knownHit) return knownHit;
  if (isAlwaysPrivateKey(trimmed)) return privateCompanySubject(trimmed) || trimmed.replace(/^\$+/, '');
  const lex = lexiconSubject(trimmed);
  if (lex) return lex;
  const sym = canonicalTicker(trimmed);
  if (AMBIGUOUS_TICKERS.has(sym)) return sym.toLowerCase();
  if (isTickerShaped(trimmed) || isTickerShaped(sym)) return sym;
  return trimmed.replace(/^\$+/, '');
}

/**
 * Tickers and themes in one tweet. Cashtags go through canonicalTicker.
 * Theme phrases use the same comparison key as position themes, so
 * "data centers" and "data_centers" are one subject. Known keys keep the
 * spelling already stored for this source.
 */
export function subjectsInText(text: string, knownKeys: readonly string[] = []): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const subject = supportSubjectSpelling(raw, [...knownKeys, ...found]);
    const cmp = comparisonKey(subject);
    if (!subject || !cmp || seen.has(cmp)) return;
    if (subject.length > 80) return;
    seen.add(cmp);
    found.push(subject);
  };

  const body = text.slice(0, 2000);
  for (const match of body.matchAll(/\$([A-Za-z][A-Za-z0-9.]{0,9})\b/g)) {
    add(match[1]);
  }

  const padded = paddedNorm(body);
  for (const theme of THEME_SUBJECTS) {
    if (hasPhrase(padded, theme.phrase)) add(theme.subject);
  }

  for (const key of knownKeys) {
    if (!key || key === SUPPORTS_KEY) continue;
    if (isPreservedKey(key)) {
      if (body.includes(key)) add(key);
      continue;
    }
    if (isTickerShaped(key)) continue;
    const phrase = normalizeThemeKey(key);
    if (phrase.length < 3) continue;
    if (hasPhrase(padded, key)) add(key);
  }

  for (const match of body.matchAll(/\b([A-Z]{2,5}(?:\.[A-Z]{1,3})?)\b/g)) {
    if (BARE_SKIP.has(match[1])) continue;
    add(match[1]);
  }

  // Known tickers already on this source, written in any case ("nvda").
  // Short symbols stay cashtag-or-caps only — "on" must not match ON.
  for (const key of knownKeys) {
    if (!key || !isTickerShaped(key) || isPreservedKey(key)) continue;
    const sym = canonicalTicker(key);
    if (sym.length < 3 || BARE_SKIP.has(sym) || AMBIGUOUS_TICKERS.has(sym)) continue;
    if (new RegExp(`\\b${escapeRe(sym)}\\b`, 'i').test(body)) add(key);
  }

  return found;
}

/**
 * Direction of the original tweet, or undefined when it is mixed, a question,
 * or only an exit ("closed shorts" is not a bearish call).
 */
export function clearStance(text: string): 'bullish' | 'bearish' | undefined {
  if (!text || text.includes('?')) return undefined;
  const cleaned = text.replace(
    /\b(?:clos(?:e|ed|ing)|cover(?:ed|ing)?)\b[^.!?\n]{0,80}\bshorts?\b/gi,
    ' ',
  );
  const bull = /\b(?:bullish|buying|bought|added|adding|breakout|long(?!\s+(?:term|time|way|ago)))\b/i.test(cleaned);
  const bear = /\b(?:bearish|shorting|selling|sold|downside|short(?!\s+(?:term|time)))\b/i.test(cleaned);
  if (bull === bear) return undefined;
  return bull ? 'bullish' : 'bearish';
}

function tweetIdOf(tweet: StanceTweet, originalId: string | null): string | null {
  if (originalId) return originalId.slice(0, 40);
  if (tweet.twitter_id && tweet.twitter_id.trim()) return tweet.twitter_id.trim().slice(0, 40);
  const raw = tweet.raw_data;
  const id = raw?.id ?? raw?.id_str;
  if (typeof id === 'string' && id.trim()) return id.trim().slice(0, 40);
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  return null;
}

function endorsedTweet(
  tweet: StanceTweet,
  handle: string,
): { text: string; author: string; originalId: string | null } | null {
  if (!isPureRetweet(tweet)) return null;
  const rt = retweetFromRaw(tweet.raw_data);
  const prefix = RT_PREFIX.exec((tweet.content || '').trim());
  const intermediate = rt?.author || prefix?.[1] || null;
  // A self-retweet is this account amplifying itself. Ignore it even when
  // the self-post quotes someone else.
  if (isSelf(intermediate, handle)) return null;
  const quoteText = rt?.quote.text?.trim() || '';
  const useQuote = quoteText.length > 0;
  const author = ((useQuote ? rt?.quote.author : null) || intermediate || '').replace(/^@/, '').trim();
  const text = (useQuote ? quoteText : (rt?.text || prefix?.[2] || '')).trim();
  if (!author || !text || isSelf(author, handle)) return null;
  return { text: text.slice(0, 2000), author: author.slice(0, 30), originalId: rt?.id ?? null };
}

/** One support per subject for each pure retweet. Own posts, replies, and self-retweets contribute nothing. */
export function extractRetweetSupports(
  tweets: readonly StanceTweet[],
  handle: string,
  knownKeys: readonly string[] = [],
): SupportEntry[] {
  const incoming: SupportEntry[] = [];
  for (const tweet of tweets) {
    const endorsed = endorsedTweet(tweet, handle);
    if (!endorsed) continue;
    const tweetId = tweetIdOf(tweet, endorsed.originalId);
    if (!tweetId) continue;
    const when = Date.parse(tweet.posted_at || '');
    if (Number.isNaN(when)) continue;
    const stance = clearStance(endorsed.text);
    for (const subject of subjectsInText(endorsed.text, knownKeys)) {
      const entry: SupportEntry = {
        subject,
        original_author: endorsed.author,
        tweet_id: tweetId,
        retweeted_at: new Date(when).toISOString(),
      };
      if (stance) entry.stance = stance;
      incoming.push(entry);
    }
  }
  return incoming;
}

export function parseSupport(value: unknown): SupportEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const subject = typeof row.subject === 'string' ? row.subject.trim() : '';
  const original_author = typeof row.original_author === 'string' ? row.original_author.trim().replace(/^@/, '') : '';
  const tweet_id = typeof row.tweet_id === 'string' ? row.tweet_id.trim() : '';
  const retweeted_at = typeof row.retweeted_at === 'string' ? row.retweeted_at.trim() : '';
  if (!subject || subject.length > 80 || !original_author || original_author.length > 30) return null;
  if (!tweet_id || tweet_id.length > 40 || !retweeted_at || Number.isNaN(Date.parse(retweeted_at))) return null;
  const entry: SupportEntry = { subject, original_author, tweet_id, retweeted_at };
  if (typeof row.stance === 'string' && STANCES.has(row.stance)) entry.stance = row.stance as 'bullish' | 'bearish';
  return entry;
}

function supportAgeDays(iso: string, now: number): number | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return (now - t) / 86_400_000;
}

/** Keep the last SUPPORT_MAX_AGE_DAYS, newest first, capped at SUPPORT_MAX_PER_SOURCE. */
export function pruneSupports(entries: readonly SupportEntry[], now = Date.now()): SupportEntry[] {
  const kept = entries.filter((entry) => {
    const age = supportAgeDays(entry.retweeted_at, now);
    return age != null && age >= 0 && age < SUPPORT_MAX_AGE_DAYS;
  });
  kept.sort((a, b) => {
    const byTime = b.retweeted_at.localeCompare(a.retweeted_at);
    if (byTime !== 0) return byTime;
    const byTweet = a.tweet_id.localeCompare(b.tweet_id);
    if (byTweet !== 0) return byTweet;
    return a.subject.localeCompare(b.subject);
  });
  return kept.slice(0, SUPPORT_MAX_PER_SOURCE);
}

function dedupeKey(entry: SupportEntry): string {
  return `${entry.tweet_id}\0${comparisonKey(entry.subject)}`;
}

/** Union by tweet id + subject. Incoming wins on a duplicate. Then age and cap. */
export function mergeSupports(
  existing: readonly SupportEntry[],
  incoming: readonly SupportEntry[],
  now = Date.now(),
): SupportEntry[] {
  const map = new Map<string, SupportEntry>();
  for (const entry of existing) {
    const parsed = parseSupport(entry);
    if (parsed) map.set(dedupeKey(parsed), parsed);
  }
  for (const entry of incoming) {
    const parsed = parseSupport(entry);
    if (parsed) map.set(dedupeKey(parsed), parsed);
  }
  return pruneSupports([...map.values()], now);
}

export function sameSupports(a: readonly SupportEntry[], b: readonly SupportEntry[]): boolean {
  if (a.length !== b.length) return false;
  const key = (entry: SupportEntry) =>
    `${entry.tweet_id}\0${entry.subject}\0${entry.stance ?? ''}\0${entry.original_author}\0${entry.retweeted_at}`;
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  return left.every((value, i) => value === right[i]);
}

export function splitProfileBlob(blob: unknown): {
  positions: Record<string, unknown>;
  supports: SupportEntry[];
} {
  const positions: Record<string, unknown> = {};
  if (!blob || typeof blob !== 'object' || Array.isArray(blob)) return { positions, supports: [] };
  let supports: SupportEntry[] = [];
  for (const [key, value] of Object.entries(blob as Record<string, unknown>)) {
    if (key === SUPPORTS_KEY && Array.isArray(value)) {
      supports = value.map(parseSupport).filter((entry): entry is SupportEntry => entry != null);
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) positions[key] = value;
  }
  return { positions, supports: pruneSupports(supports) };
}

/** Write the array back under SUPPORTS_KEY. Position keys are copied without that key. */
export function attachSupports<T>(
  positions: Record<string, T>,
  supports: readonly SupportEntry[],
  now = Date.now(),
): Record<string, T | SupportEntry[]> {
  const blob: Record<string, T | SupportEntry[]> = {};
  for (const [key, value] of Object.entries(positions)) {
    if (key === SUPPORTS_KEY) continue;
    blob[key] = value;
  }
  const pruned = pruneSupports(supports.map(parseSupport).filter((entry): entry is SupportEntry => entry != null), now);
  if (pruned.length) blob[SUPPORTS_KEY] = pruned;
  return blob;
}

/**
 * Position map safe to sync into source_positions. The supports array is not
 * a ticker and must not become a row (that row would be scored).
 */
export function positionRecords<T>(blob: Record<string, T> | null | undefined): Record<string, T> {
  const out: Record<string, T> = {};
  if (!blob) return out;
  for (const [key, value] of Object.entries(blob)) {
    if (key === SUPPORTS_KEY && Array.isArray(value)) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    out[key] = value;
  }
  return out;
}

export function supportsForSubject(
  entries: readonly SupportEntry[],
  subject: string,
  now = Date.now(),
): SupportEntry[] {
  const want = comparisonKey(subject);
  if (!want) return [];
  return pruneSupports(entries, now).filter((entry) => comparisonKey(entry.subject) === want);
}

/**
 * Positions in, supports out. The position object is not copied and not mutated:
 * a retweet cannot add a key, a stance, or an entry price.
 */
export function profileAfterRetweets<T>(args: {
  positions: Record<string, T>;
  existingSupports?: readonly SupportEntry[];
  tweets: readonly StanceTweet[];
  handle: string;
  now?: number;
}): { positions: Record<string, T>; supports: SupportEntry[] } {
  const known = Object.keys(args.positions).filter((key) => key !== SUPPORTS_KEY);
  const incoming = extractRetweetSupports(args.tweets, args.handle, known);
  return {
    positions: args.positions,
    supports: mergeSupports(args.existingSupports ?? [], incoming, args.now),
  };
}

/** One line for the ticker page. Null when nobody boosted it. */
export function formatBoostedBy(handles: readonly string[]): string | null {
  const clean = handles
    .map((handle) => handle.trim().replace(/^@/, ''))
    .filter((handle) => handle.length > 0 && !handle.includes('/'));
  if (!clean.length) return null;
  const shown = clean.slice(0, 3).map((handle) => `@${handle}`);
  const extra = clean.length - shown.length;
  const list = shown.join(', ');
  const tail = extra > 0 ? ` and ${extra} other${extra === 1 ? '' : 's'}` : '';
  return `Also boosted by ${list}${tail} (retweets, unscored).`;
}
