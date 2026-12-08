// Unscored retweet supports.
//
// A pure retweet is not a position: it does not update stance, mentions,
// last_mentioned, entry_at, or entry_price, and it is not synced to
// source_positions. It is a weak signal that this account amplified someone
// else's tweet. Those signals live in the existing profile JSON
// (source_analyst_profiles.positions) under `_supports`, plus `_supports_at`.
// The leading underscore is not a ticker, so a position named SUPPORTS does
// not share the key. Reads still accept a legacy `supports` array. Not a
// new column.
//
// Callers that read positions must skip arrays. `_supports` and a theme
// named "support" share a comparison key, so the array must not enter a
// theme group.

import { isAlwaysPrivateKey, canonicalTicker, isTickerShaped, privateCompanySubject } from '../instruments';
import { AMBIGUOUS_TICKERS, isKnownCryptoTicker } from '../prices';
import { comparisonKey, isPreservedKey, normalizeThemeKey } from '../positions/theme-keys';
import { isPureRetweet, retweetFromRaw } from '../twitter/tweet-flags';
import type { StanceTweet } from './tweet-stance';

/** Profile JSON key for the supports array. Not a ticker symbol. */
export const SUPPORTS_KEY = '_supports';

/** When the supports array was last written. Kept inside the JSON so the write does not touch last_updated. */
export const SUPPORTS_AT_KEY = '_supports_at';

/** First-draft key. Reads accept it; writes replace it with SUPPORTS_KEY. */
const LEGACY_SUPPORTS_KEY = 'supports';

/** Drop supports older than this. Age is measured from retweeted_at. */
export const SUPPORT_MAX_AGE_DAYS = 30;

/** Hard cap so one account's retweets cannot grow the profile blob without bound. */
export const SUPPORT_MAX_PER_SOURCE = 50;

/** One subject cannot fill the whole cap. Newest retweets of other subjects still fit. */
export const SUPPORT_MAX_PER_SUBJECT = 10;

const RESERVED_KEYS = new Set([SUPPORTS_KEY, SUPPORTS_AT_KEY, LEGACY_SUPPORTS_KEY]);

export function isReservedProfileKey(key: string): boolean {
  return RESERVED_KEYS.has(key);
}

export interface SupportEntry {
  /** Ticker or theme the original tweet is about. Spelling follows an existing key when one matches. */
  subject: string;
  /** Set only when the original tweet's direction is unambiguous. Not this account's stance. */
  original_stance?: 'bullish' | 'bearish';
  /** Author of the retweeted status. No leading @. */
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

// Coins that are also ordinary words. A bare "ONE" is not a subject.
const CRYPTO_BARE_SKIP = new Set(['ONE', 'OP', 'W', 'ALL']);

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
  const hits = known.filter((key) => key && !RESERVED_KEYS.has(key) && comparisonKey(key) === cmp);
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
 * Tickers and themes in one tweet. A subject has to be a $cashtag, a known
 * coin, a lexicon theme (gold, semiconductors, …), or a theme/ticker key
 * this source already stores. Bare ALL-CAPS words such as NSA are not subjects.
 * Theme phrases use the same comparison key as position themes, so
 * "data centers" and "data_centers" are one subject.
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
    if (!key || RESERVED_KEYS.has(key)) continue;
    if (isPreservedKey(key)) {
      if (body.includes(key)) add(key);
      continue;
    }
    if (isTickerShaped(key)) continue;
    const phrase = normalizeThemeKey(key);
    if (phrase.length < 3) continue;
    if (hasPhrase(padded, key)) add(key);
  }

  // Known coins written in caps ("BTC"), not arbitrary caps ("NSA", "DEC").
  for (const match of body.matchAll(/\b([A-Z]{2,10}(?:\.[A-Z]{1,3})?)\b/g)) {
    if (CRYPTO_BARE_SKIP.has(match[1]) || !isKnownCryptoTicker(match[1])) continue;
    add(match[1]);
  }

  // Tickers this source already tracks, written in any case ("nvda").
  // Short symbols stay cashtag-or-caps only — "on" must not match ON.
  for (const key of knownKeys) {
    if (!key || RESERVED_KEYS.has(key) || !isTickerShaped(key) || isPreservedKey(key)) continue;
    const sym = canonicalTicker(key);
    if (sym.length < 3 || CRYPTO_BARE_SKIP.has(sym) || AMBIGUOUS_TICKERS.has(sym)) continue;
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
  // A self-retweet is this account amplifying its own status. Skip it.
  // Retweeting someone who quoted this account still counts: the other
  // person's commentary and the quoted text are both part of the subject.
  if (isSelf(intermediate, handle)) return null;
  const commentary = (rt?.text || prefix?.[2] || '').trim();
  const quoteText = rt?.quote.text?.trim() || '';
  const text = [commentary, quoteText].filter(Boolean).join('\n').slice(0, 4000);
  const author = (intermediate || '').replace(/^@/, '').trim();
  if (!author || !text) return null;
  return { text, author: author.slice(0, 30), originalId: rt?.id ?? null };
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
      if (stance) entry.original_stance = stance;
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
  // `stance` is the first-draft field name. New writes use original_stance.
  const rawStance = row.original_stance ?? row.stance;
  if (typeof rawStance === 'string' && STANCES.has(rawStance)) entry.original_stance = rawStance as 'bullish' | 'bearish';
  return entry;
}

function supportAgeDays(iso: string, now: number): number | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return (now - t) / 86_400_000;
}

/**
 * Keep the last SUPPORT_MAX_AGE_DAYS. Newest first. At most
 * SUPPORT_MAX_PER_SUBJECT entries share a comparison key, then the list
 * stops at SUPPORT_MAX_PER_SOURCE. Skipping a full subject lets an older
 * retweet of a different subject stay.
 */
export function pruneSupports(entries: readonly SupportEntry[], now = Date.now()): SupportEntry[] {
  const fresh = entries.filter((entry) => {
    const age = supportAgeDays(entry.retweeted_at, now);
    return age != null && age >= 0 && age < SUPPORT_MAX_AGE_DAYS;
  });
  fresh.sort((a, b) => {
    const byTime = b.retweeted_at.localeCompare(a.retweeted_at);
    if (byTime !== 0) return byTime;
    const byTweet = a.tweet_id.localeCompare(b.tweet_id);
    if (byTweet !== 0) return byTweet;
    return a.subject.localeCompare(b.subject);
  });
  const counts = new Map<string, number>();
  const kept: SupportEntry[] = [];
  for (const entry of fresh) {
    const cmp = comparisonKey(entry.subject) || entry.subject;
    const n = counts.get(cmp) ?? 0;
    if (n >= SUPPORT_MAX_PER_SUBJECT) continue;
    counts.set(cmp, n + 1);
    kept.push(entry);
    if (kept.length >= SUPPORT_MAX_PER_SOURCE) break;
  }
  return kept;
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
    `${entry.tweet_id}\0${entry.subject}\0${entry.original_stance ?? ''}\0${entry.original_author}\0${entry.retweeted_at}`;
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
  let legacy: SupportEntry[] = [];
  for (const [key, value] of Object.entries(blob as Record<string, unknown>)) {
    if ((key === SUPPORTS_KEY || key === LEGACY_SUPPORTS_KEY) && Array.isArray(value)) {
      const parsed = value.map(parseSupport).filter((entry): entry is SupportEntry => entry != null);
      if (key === SUPPORTS_KEY) supports = parsed;
      else legacy = parsed;
      continue;
    }
    if (key === SUPPORTS_AT_KEY) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) positions[key] = value;
  }
  return { positions, supports: pruneSupports(supports.length ? supports : legacy) };
}

/** Write the array under SUPPORTS_KEY and a timestamp under SUPPORTS_AT_KEY. Drops the legacy key. */
export function attachSupports<T>(
  positions: Record<string, T>,
  supports: readonly SupportEntry[],
  now = Date.now(),
): Record<string, T | SupportEntry[] | string> {
  const blob: Record<string, T | SupportEntry[] | string> = {};
  for (const [key, value] of Object.entries(positions)) {
    if (RESERVED_KEYS.has(key)) continue;
    blob[key] = value;
  }
  const pruned = pruneSupports(supports.map(parseSupport).filter((entry): entry is SupportEntry => entry != null), now);
  if (pruned.length) {
    blob[SUPPORTS_KEY] = pruned;
    blob[SUPPORTS_AT_KEY] = new Date(now).toISOString();
  }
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
    if (RESERVED_KEYS.has(key)) continue;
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
  const known = Object.keys(args.positions).filter((key) => !RESERVED_KEYS.has(key));
  const incoming = extractRetweetSupports(args.tweets, args.handle, known);
  return {
    positions: args.positions,
    supports: mergeSupports(args.existingSupports ?? [], incoming, args.now),
  };
}

export interface SupportsOnlyPlan {
  /** The profile clock, unchanged. A supports-only write must not set last_updated. */
  lastUpdated: string;
  /** The only column the write sets. */
  patch: { positions: Record<string, unknown> };
}

/**
 * What a retweet-only pass may write. Null when there is no profile yet
 * (creating one would hide the source from the missing-profile sweep) or
 * when the supports array would not change. The patch never includes
 * last_updated.
 */
export function planSupportsOnlyWrite(args: {
  hasProfile: boolean;
  lastUpdated?: string | null;
  positions: Record<string, unknown>;
  existingSupports: readonly SupportEntry[];
  tweets: readonly StanceTweet[];
  handle: string;
  now?: number;
}): SupportsOnlyPlan | null {
  if (!args.hasProfile) return null;
  const now = args.now ?? Date.now();
  const known = Object.keys(args.positions).filter((key) => !RESERVED_KEYS.has(key));
  const next = mergeSupports(
    args.existingSupports,
    extractRetweetSupports(args.tweets, args.handle, known),
    now,
  );
  if (sameSupports(args.existingSupports, next)) return null;
  return {
    lastUpdated: args.lastUpdated ?? '',
    patch: { positions: attachSupports(args.positions, next, now) },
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
